<?php

declare(strict_types=1);

namespace App\Controller;

use App\Service\PublicationDeterministicJson;
use App\Service\PublicationOrigin;
use App\Service\PublicationResearchGraphProfile;
use Symfony\Bundle\FrameworkBundle\Controller\AbstractController;
use Symfony\Component\HttpFoundation\Request;
use Symfony\Component\HttpFoundation\Response;
use Symfony\Component\Routing\Attribute\Route;

/** Public versioned vocabulary/profile metadata; it contains no research data. */
final class PublicationResearchGraphProfileController extends AbstractController
{
    public function __construct(
        private readonly PublicationOrigin $origin,
        private readonly PublicationResearchGraphProfile $profile,
        private readonly PublicationDeterministicJson $json,
    ) {}

    #[Route('/contexts/yenda-research-graph/1', name: 'yenda_research_graph_context_v1', methods: ['GET'])]
    public function context(Request $request): Response
    {
        return $this->document($request, fn (string $origin): array => $this->profile->context($origin), 'application/ld+json;profile="http://www.w3.org/ns/json-ld#context"');
    }

    #[Route('/profiles/yenda-research-graph/1', name: 'yenda_research_graph_profile_v1', methods: ['GET'])]
    public function profile(Request $request): Response
    {
        return $this->document($request, fn (string $origin): array => $this->profile->profile($origin), 'application/ld+json');
    }

    /** @param callable(string):array<string,mixed> $factory */
    private function document(Request $request, callable $factory, string $contentType): Response
    {
        $accept = strtolower((string) $request->headers->get('Accept', ''));
        if ($accept !== '' && !str_contains($accept, '*/*') && !str_contains($accept, 'application/ld+json') && !str_contains($accept, 'application/json')) {
            return $this->protect(new Response('', Response::HTTP_NOT_ACCEPTABLE), $contentType);
        }
        try { $bytes = $this->json->encode($factory($this->origin->get())); }
        catch (\Throwable) { return $this->protect(new Response('', Response::HTTP_NOT_FOUND), $contentType); }
        $response = new Response($bytes, Response::HTTP_OK, ['Content-Type' => $contentType]);
        $response->setEtag('sha256-'.hash('sha256', $bytes), false);
        return $this->protect($response, $contentType);
    }

    private function protect(Response $response, string $contentType): Response
    {
        if ($response->getStatusCode() === Response::HTTP_OK) { $response->headers->set('Cache-Control', 'public, max-age=31536000, immutable'); $response->headers->set('Access-Control-Allow-Origin', '*'); }
        else { $response->headers->set('Cache-Control', 'no-store'); }
        $response->headers->set('Vary', 'Accept');
        $response->headers->set('X-Content-Type-Options', 'nosniff');
        if (!$response->headers->has('Content-Type')) { $response->headers->set('Content-Type', $contentType); }
        return $response;
    }
}
