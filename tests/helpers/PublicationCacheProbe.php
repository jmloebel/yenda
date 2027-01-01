<?php

declare(strict_types=1);

use App\Controller\PublicationRevisionController;
use App\Service\PublicationRevisionAccessService;
use Symfony\Component\HttpFoundation\BinaryFileResponse;
use Symfony\Component\HttpFoundation\Request;
use Symfony\Component\HttpFoundation\Response;
use Symfony\Component\HttpKernel\HttpCache\HttpCache;
use Symfony\Component\HttpKernel\HttpCache\Store;
use Symfony\Component\HttpKernel\HttpKernelInterface;

/** Real DB/registry origin behind Symfony's executable HTTP cache, never a header-only mock. */
final class PublicationCacheProbe
{
    private readonly HttpCache $cache;
    private readonly HttpKernelInterface $origin;
    private readonly PublicationRevisionController $privateController;
    private readonly array $paths;
    private array $snapshots = [];

    public function __construct(
        HttpKernelInterface $kernel,
        Psr\Container\ContainerInterface $container,
        private readonly string $root,
        private readonly string $publicationUuid,
        private readonly string $revisionUuid,
        private readonly string $viewUuid,
        private readonly int $memberId,
        private readonly int $outsiderId,
    ) {
        $this->origin = new class($kernel) implements HttpKernelInterface {
            public array $statuses = [];
            public function __construct(private readonly HttpKernelInterface $kernel) {}
            public function handle(Request $request, int $type = self::MAIN_REQUEST, bool $catch = true): Response
            {
                $response = $this->kernel->handle($request, $type, $catch);
                $this->statuses[] = $response->getStatusCode();
                // Materialize the streamed wire body for the in-process reverse
                // proxy, just as it would arrive over an HTTP connection.
                if ($response instanceof BinaryFileResponse) {
                    ob_start(); $response->sendContent(); $body = ob_get_clean();
                    return new Response($body, $response->getStatusCode(), $response->headers->all());
                }
                return $response;
            }
        };
        $this->cache = new HttpCache($this->origin, new Store($root.'/withdrawal-cache'), options: ['debug' => true]);
        $base = '/iiif/3/publication/'.$publicationUuid.'/revision/'.$revisionUuid;
        $this->paths = ['json' => $base.'/collection', 'graph' => $base.'/graph', 'image' => $base.'/view/'.$viewUuid.'/image/full.jpg'];
        // Same real services, but deployment consent disabled. No DB state is edited.
        $access = new PublicationRevisionAccessService(
            $container->get('doctrine')->getConnection(), $container->get(App\Service\PublicationArtifactRegistryReadiness::class),
            $container->get(App\Service\PublicationDraftAuthorization::class), $container->get(App\Service\PublicationRevisionStorage::class),
            $container->get(App\Service\PublicationRevisionArtifactValidator::class), $container->get(App\Service\PublicationMediaCas::class),
            $container->get(App\Service\PublicationOrigin::class), false,
        );
        $this->privateController = new PublicationRevisionController($access, $container->get(App\Service\IiifPresentationContentNegotiator::class), new Psr\Log\NullLogger());
    }

    public function beforeWithdrawal(): array
    {
        $results = [];
        foreach ($this->paths as $kind => $path) {
            $full = $this->fetch($kind); $this->snapshots[$kind] = $full;
            $results[$kind.' public bytes require revalidation without transformation'] = $full->getStatusCode() === 200
                && $full->headers->hasCacheControlDirective('no-cache') && $full->headers->hasCacheControlDirective('must-revalidate')
                && $full->headers->hasCacheControlDirective('no-transform') && $full->getMaxAge() === 0
                && !$full->headers->hasCacheControlDirective('immutable') && $full->headers->get('Access-Control-Allow-Origin') === '*'
                && $full->getEtag() === '"sha256-'.hash('sha256', $full->getContent()).'"';
            foreach (['strong' => $full->getEtag(), 'weak' => 'W/'.$full->getEtag(), 'list' => '"another-tag", '.$full->getEtag(), 'wildcard' => '*'] as $label => $tag) {
                $conditional = $this->fetch($kind, ['If-None-Match' => $tag]);
                $results[$kind.' conditional '.$label] = $conditional->getStatusCode() === 304 && $conditional->getContent() === ''
                    && $conditional->getEtag() === $full->getEtag() && $conditional->headers->get('Cache-Control') === $full->headers->get('Cache-Control')
                    && $conditional->headers->get('Access-Control-Allow-Origin') === '*' && $conditional->getVary() === $full->getVary();
            }
            $mismatch = $this->fetch($kind, ['If-None-Match' => '"another-tag"', 'If-Modified-Since' => 'Thu, 01 Jan 2099 00:00:00 GMT']);
            $dateOnly = $this->fetch($kind, ['If-Modified-Since' => 'Thu, 01 Jan 2099 00:00:00 GMT']);
            $results[$kind.' old or date-only validators cannot replace digest checks'] = $mismatch->getStatusCode() === 200
                && $mismatch->getContent() === $full->getContent() && $dateOnly->getStatusCode() === 200 && !$full->headers->has('Last-Modified');
            $head = $this->fetch($kind, [], 'HEAD');
            $headMatch = $this->fetch($kind, ['If-None-Match' => $full->getEtag()], 'HEAD');
            $results[$kind.' HEAD validates without returning research content'] = $head->getStatusCode() === 200 && $head->getContent() === ''
                && $head->getEtag() === $full->getEtag() && $headMatch->getStatusCode() === 304 && $headMatch->getContent() === '';

            // Populate a real cache, then prove a normal second request contacts
            // the origin and receives 304 rather than being served fresh locally.
            $first = $this->fetch($kind, cache: true); $originCount = count($this->origin->statuses);
            $second = $this->fetch($kind, cache: true);
            $results[$kind.' populated HTTP cache revalidates before byte reuse'] = $first->getContent() === $full->getContent()
                && $second->getContent() === $full->getContent() && count($this->origin->statuses) === $originCount + 1
                && end($this->origin->statuses) === 304;
            $private = $this->privateFetch($kind, $this->memberId);
            $anonymous = $this->privateFetch($kind, null); $outsider = $this->privateFetch($kind, $this->outsiderId);
            $results[$kind.' disabled public gate never validates former public caches'] = $private->getStatusCode() === 200
                && $private->headers->hasCacheControlDirective('no-store') && !$private->headers->has('Access-Control-Allow-Origin')
                && $anonymous->getStatusCode() === 404 && $outsider->getStatusCode() === 404
                && $anonymous->getContent() === '' && $outsider->getContent() === '';
        }
        $image = $this->snapshots['image']; $tag = $image->getEtag();
        $range = $this->fetch('image', ['Range' => 'bytes=0-9', 'If-Range' => $tag]);
        $suffix = $this->fetch('image', ['Range' => 'bytes=-10']);
        $mismatch = $this->fetch('image', ['Range' => 'bytes=0-9', 'If-Range' => '"another-tag"']);
        $weak = $this->fetch('image', ['Range' => 'bytes=0-9', 'If-Range' => 'W/'.$tag]);
        $conditionalRange = $this->fetch('image', ['Range' => 'bytes=0-9', 'If-None-Match' => $tag]);
        $unsatisfiable = $this->fetch('image', ['Range' => 'bytes=999999-1000000']);
        $results['JPEG ranges preserve exact bytes and strong If-Range semantics'] = $range->getStatusCode() === 206
            && $range->getContent() === substr($image->getContent(), 0, 10) && $range->headers->get('Content-Range') === 'bytes 0-9/'.strlen($image->getContent())
            && $range->headers->get('Cache-Control') === $image->headers->get('Cache-Control')
            && $suffix->getStatusCode() === 206 && $suffix->getContent() === substr($image->getContent(), -10)
            && $mismatch->getStatusCode() === 200 && $weak->getStatusCode() === 200 && $mismatch->getContent() === $image->getContent()
            && $conditionalRange->getStatusCode() === 304 && $conditionalRange->getContent() === ''
            && $unsatisfiable->getStatusCode() === 416 && $unsatisfiable->getContent() === '';
        $path = $this->root.'/publications/revisions/'.$this->revisionUuid.'/collection.json';
        $original = file_get_contents($path);
        try {
            chmod($path, 0600); file_put_contents($path, '{}'); chmod($path, 0400);
            $corrupt = $this->fetch('json', ['If-None-Match' => $this->snapshots['json']->getEtag()]);
            $cachedCorrupt = $this->fetch('json', cache: true);
            $results['integrity failure precedes 304 and a cache must not serve stale on error'] = $corrupt->getStatusCode() === 503
                && $corrupt->getContent() === '' && !$corrupt->headers->has('ETag') && $corrupt->headers->hasCacheControlDirective('no-store')
                && $cachedCorrupt->getStatusCode() === 503 && $cachedCorrupt->getContent() !== $original;
        } finally { chmod($path, 0600); file_put_contents($path, $original); chmod($path, 0400); }
        // Retain a populated current cache entry for the following withdrawal checks.
        $restored = $this->fetch('json', cache: true);
        $results['restoring fixture bytes retains the original immutable validator'] = $restored->getContent() === $original && $restored->getEtag() === $this->snapshots['json']->getEtag();
        return $results;
    }

    public function afterWithdrawal(): array
    {
        $results = [];
        foreach ($this->paths as $kind => $path) {
            $tag = $this->snapshots[$kind]->getEtag();
            $gone = $this->fetch($kind, ['If-None-Match' => $tag, 'Range' => 'bytes=0-9', 'If-Range' => $tag]);
            $head = $this->fetch($kind, ['If-None-Match' => '*'], 'HEAD');
            $cached = $this->fetch($kind, cache: true);
            $results[$kind.' withdrawal takes precedence over validators and ranges'] = $gone->getStatusCode() === 410
                && !$gone->headers->has('ETag') && !$gone->headers->has('Content-Range')
                && $head->getStatusCode() === 410 && $head->getContent() === '' && $gone->headers->hasCacheControlDirective('no-cache');
            $results[$kind.' populated HTTP cache cannot replay withdrawn bytes'] = $cached->getStatusCode() === 410
                && $cached->getContent() !== $this->snapshots[$kind]->getContent() && end($this->origin->statuses) === 410;
            $body = json_decode($gone->getContent(), true, 16, JSON_THROW_ON_ERROR);
            $results[$kind.' public tombstone is bounded'] = array_diff(array_keys($body), ['type', 'title', 'status', 'revision', 'withdrawnAt', 'category']) === []
                && $body['status'] === 410 && $body['revision'] === $this->revisionUuid;
            $member = $this->privateFetch($kind, $this->memberId); $outsider = $this->privateFetch($kind, $this->outsiderId); $anonymous = $this->privateFetch($kind, null);
            $results[$kind.' private tombstone requires project membership'] = $member->getStatusCode() === 410 && $member->headers->hasCacheControlDirective('no-store')
                && !$member->headers->has('Access-Control-Allow-Origin') && $outsider->getStatusCode() === 404 && $outsider->getContent() === '' && $anonymous->getStatusCode() === 404;
        }
        $results['withdrawal and HTTP revalidation never rewrite immutable artifacts'] = file_get_contents($this->root.'/publications/revisions/'.$this->revisionUuid.'/collection.json') === $this->snapshots['json']->getContent()
            && file_get_contents($this->root.'/publications/revisions/'.$this->revisionUuid.'/graph.jsonld') === $this->snapshots['graph']->getContent();
        return $results;
    }

    private function request(string $kind, array $headers = [], string $method = 'GET'): Request
    {
        $request = Request::create('http://127.0.0.1:8098'.$this->paths[$kind], $method, server: ['REMOTE_ADDR' => '2001:db8::45']);
        $request->headers->set('Accept', $kind === 'image' ? 'image/jpeg' : 'application/ld+json');
        foreach ($headers as $key => $value) { $request->headers->set($key, $value); }
        return $request;
    }

    private function fetch(string $kind, array $headers = [], string $method = 'GET', bool $cache = false): Response
    {
        return ($cache ? $this->cache : $this->origin)->handle($this->request($kind, $headers, $method));
    }

    private function privateFetch(string $kind, ?int $actor): Response
    {
        $request = $this->request($kind, ['If-None-Match' => $this->snapshots[$kind]->getEtag()]);
        if ($actor !== null) { $request->attributes->set('yenda.userID', $actor); }
        $response = match ($kind) {
            'image' => $this->privateController->image($request, $this->publicationUuid, $this->revisionUuid, $this->viewUuid),
            'graph' => $this->privateController->graph($request, $this->publicationUuid, $this->revisionUuid),
            default => $this->privateController->collection($request, $this->publicationUuid, $this->revisionUuid),
        };
        return $response->prepare($request);
    }
}
