<?php

declare(strict_types=1);

namespace App\Controller;

use App\Service\IiifPresentationContentNegotiator;
use App\Service\PublicationRevisionAccessService;
use App\Service\PublicationRevisionException;
use Psr\Log\LoggerInterface;
use Symfony\Bundle\FrameworkBundle\Controller\AbstractController;
use Symfony\Component\HttpFoundation\BinaryFileResponse;
use Symfony\Component\HttpFoundation\Request;
use Symfony\Component\HttpFoundation\Response;
use Symfony\Component\Routing\Attribute\Route;

#[Route('/iiif/3/publication/{publicationUuid}/revision/{revisionUuid}', name: 'iiif_publication_revision_', requirements: ['publicationUuid' => self::UUID, 'revisionUuid' => self::UUID])]
final class PublicationRevisionController extends AbstractController
{
    private const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}';

    public function __construct(
        private readonly PublicationRevisionAccessService $access,
        private readonly IiifPresentationContentNegotiator $negotiator,
        private readonly LoggerInterface $logger,
    ) {}

    #[Route('/collection', name: 'collection', methods: ['GET'])]
    public function collection(Request $request, string $publicationUuid, string $revisionUuid): Response { return $this->presentation($request, $publicationUuid, $revisionUuid, 'collection.json', 'collection'); }

    #[Route('/object/{objectUuid}/manifest', name: 'manifest', methods: ['GET'], requirements: ['objectUuid' => self::UUID])]
    public function manifest(Request $request, string $publicationUuid, string $revisionUuid, string $objectUuid): Response { return $this->presentation($request, $publicationUuid, $revisionUuid, 'object/'.$objectUuid.'/manifest.json', 'manifest'); }

    #[Route('/view/{viewUuid}/canvas', name: 'canvas', methods: ['GET'], requirements: ['viewUuid' => self::UUID])]
    public function canvas(Request $request, string $publicationUuid, string $revisionUuid, string $viewUuid): Response { return $this->presentation($request, $publicationUuid, $revisionUuid, 'view/'.$viewUuid.'/canvas.json', 'canvas'); }

    #[Route('/view/{viewUuid}/annotation-page/painting', name: 'painting_page', methods: ['GET'], requirements: ['viewUuid' => self::UUID])]
    public function paintingPage(Request $request, string $publicationUuid, string $revisionUuid, string $viewUuid): Response { return $this->presentation($request, $publicationUuid, $revisionUuid, 'view/'.$viewUuid.'/annotation-page/painting.json', 'painting-page'); }

    #[Route('/view/{viewUuid}/annotation-page/painting/annotation', name: 'painting_annotation', methods: ['GET'], requirements: ['viewUuid' => self::UUID])]
    public function paintingAnnotation(Request $request, string $publicationUuid, string $revisionUuid, string $viewUuid): Response { return $this->presentation($request, $publicationUuid, $revisionUuid, 'view/'.$viewUuid.'/annotation/painting.json', 'painting-annotation'); }

    #[Route('/view/{viewUuid}/annotation-page/layers', name: 'layers_page', methods: ['GET'], requirements: ['viewUuid' => self::UUID])]
    public function layersPage(Request $request, string $publicationUuid, string $revisionUuid, string $viewUuid): Response { return $this->presentation($request, $publicationUuid, $revisionUuid, 'view/'.$viewUuid.'/annotation-page/layers.json', 'layer-page'); }

    #[Route('/layer/{layerUuid}/annotation', name: 'layer_annotation', methods: ['GET'], requirements: ['layerUuid' => self::UUID])]
    public function layerAnnotation(Request $request, string $publicationUuid, string $revisionUuid, string $layerUuid): Response { return $this->presentation($request, $publicationUuid, $revisionUuid, 'layer/'.$layerUuid.'/annotation.json', 'layer-annotation'); }

    #[Route('/layer/{layerUuid}/annotation/link', name: 'link_annotation', methods: ['GET'], requirements: ['layerUuid' => self::UUID])]
    public function linkAnnotation(Request $request, string $publicationUuid, string $revisionUuid, string $layerUuid): Response { return $this->presentation($request, $publicationUuid, $revisionUuid, 'layer/'.$layerUuid.'/annotation/link.json', 'link-annotation'); }

    #[Route('/layer/{layerUuid}/annotation/tag/{tagUuid}', name: 'tag_annotation', methods: ['GET'], requirements: ['layerUuid' => self::UUID, 'tagUuid' => self::UUID])]
    public function tagAnnotation(Request $request, string $publicationUuid, string $revisionUuid, string $layerUuid, string $tagUuid): Response { return $this->presentation($request, $publicationUuid, $revisionUuid, 'layer/'.$layerUuid.'/annotation/tag/'.$tagUuid.'.json', 'tag-annotation'); }

    #[Route('/view/{viewUuid}/image/full.jpg', name: 'image', methods: ['GET'], requirements: ['viewUuid' => self::UUID])]
    public function image(Request $request, string $publicationUuid, string $revisionUuid, string $viewUuid): Response
    {
        try {
            $image = $this->access->image($publicationUuid, $revisionUuid, $this->actor($request), $viewUuid);
            // Artifact filesystem timestamps are not representation validators.
            $response = new BinaryFileResponse($image['path'], autoLastModified: false);
            $response->headers->set('Content-Type', 'image/jpeg');
            $response->headers->set('Content-Disposition', 'inline');
            $response->headers->set('Content-Length', (string) $image['byteLength']);
            $response->setEtag('sha256-'.(string) $image['sha256'], false);
            return $this->resourceResponse($response, $request, false, (bool) $image['public']);
        } catch (PublicationRevisionException $exception) { return $this->error($exception, false); }
        catch (\Throwable) { $this->logFailure(); return $this->error(PublicationRevisionException::unavailable(), false); }
    }

    #[Route('/graph', name: 'research_graph', methods: ['GET'])]
    public function graph(Request $request, string $publicationUuid, string $revisionUuid): Response
    {
        if (!$this->acceptsJsonLd((string) $request->headers->get('Accept', ''))) {
            return $this->protect(new Response('', Response::HTTP_NOT_ACCEPTABLE), true, false);
        }
        try {
            $resource = $this->access->graph($publicationUuid, $revisionUuid, $this->actor($request));
            $response = new Response($resource['bytes'], Response::HTTP_OK, ['Content-Type' => $resource['mediaType']]);
            $response->setEtag('sha256-'.hash('sha256', (string) $resource['bytes']), false);
            return $this->resourceResponse($response, $request, true, (bool) $resource['public']);
        } catch (PublicationRevisionException $exception) { return $this->error($exception, true); }
        catch (\Throwable) { $this->logFailure(); return $this->error(PublicationRevisionException::unavailable(), true); }
    }

    private function presentation(Request $request, string $publicationUuid, string $revisionUuid, string $path, string $kind): Response
    {
        $contentType = $this->negotiator->negotiate((string) $request->headers->get('Accept', ''));
        if ($contentType === null) { return $this->protect(new Response('', Response::HTTP_NOT_ACCEPTABLE), true, false); }
        try {
            $resource = $this->access->json($publicationUuid, $revisionUuid, $this->actor($request), $path, $kind);
            $response = new Response($resource['bytes'], Response::HTTP_OK, ['Content-Type' => $contentType]);
            $response->setEtag('sha256-'.hash('sha256', (string) $resource['bytes']), false);
            return $this->resourceResponse($response, $request, true, (bool) $resource['public']);
        } catch (PublicationRevisionException $exception) { return $this->error($exception, true); }
        catch (\Throwable) { $this->logFailure(); return $this->error(PublicationRevisionException::unavailable(), true); }
    }

    private function actor(Request $request): ?int
    {
        $actor = $request->attributes->get('yenda.userID');
        return is_numeric($actor) && (int) $actor > 0 ? (int) $actor : null;
    }

    private function acceptsJsonLd(string $accept): bool
    {
        $accept = strtolower(trim($accept));
        return $accept === '' || str_contains($accept, '*/*') || str_contains($accept, 'application/ld+json') || str_contains($accept, 'application/json');
    }

    private function error(PublicationRevisionException $exception, bool $varyAccept): Response
    {
        if ($exception->statusCode === Response::HTTP_GONE && $exception->revisionUuid !== null) {
            $payload = ['type' => 'about:blank', 'title' => 'Publication revision withdrawn', 'status' => 410, 'revision' => $exception->revisionUuid];
            if (($exception->withdrawnAt ?? 0) > 0) { $payload['withdrawnAt'] = gmdate('Y-m-d\TH:i:s\Z', intdiv($exception->withdrawnAt, 1000)); }
            if ($exception->withdrawalCategory !== null) { $payload['category'] = strtolower($exception->withdrawalCategory); }
            $response = new Response(json_encode($payload, JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES), 410, ['Content-Type' => 'application/problem+json']);
            return $this->protect($response, $varyAccept, $exception->publicTombstone);
        }
        $status = in_array($exception->statusCode, [404, 503], true) ? $exception->statusCode : Response::HTTP_NOT_FOUND;
        if ($status === Response::HTTP_SERVICE_UNAVAILABLE) { $this->logFailure(); }
        return $this->protect(new Response('', $status), $varyAccept, false);
    }

    private function protect(Response $response, bool $varyAccept, bool $public): Response
    {
        // Immutable bytes do not imply permanently public availability. Every
        // cache reuse must revalidate state, including JPEG ranges and tombstones.
        $response->headers->set('Cache-Control', $public ? 'public, no-cache, max-age=0, must-revalidate, no-transform' : 'no-store, private');
        if ($public) { $response->headers->set('Access-Control-Allow-Origin', '*'); }
        else { $response->headers->set('Pragma', 'no-cache'); }
        $response->headers->set('X-Content-Type-Options', 'nosniff');
        if ($public) {
            if ($varyAccept) { $response->headers->set('Vary', 'Accept'); }
            else { $response->headers->remove('Vary'); }
        } else {
            $response->headers->set('Vary', $varyAccept ? 'Accept, Cookie' : 'Cookie');
        }
        $response->headers->remove('WWW-Authenticate');
        return $response;
    }

    private function resourceResponse(Response $response, Request $request, bool $varyAccept, bool $public): Response
    {
        $this->protect($response, $varyAccept, $public);
        // Access, lifecycle and exact-byte integrity checks have already passed.
        // A former public ETag must never bypass withdrawal, a disabled gate or
        // private authorization. Private responses remain full no-store replies.
        if ($public) { $response->isNotModified($request); }
        return $response;
    }

    private function logFailure(): void { $this->logger->error('Immutable private Revision request failed closed.', ['reason' => 'publication_revision_unavailable']); }
}
