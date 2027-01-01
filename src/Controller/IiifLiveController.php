<?php

declare(strict_types=1);

namespace App\Controller;

use App\Service\IiifLiveAnnotationProjector;
use App\Service\IiifLiveProjectionException;
use App\Service\IiifLiveProjector;
use Symfony\Bundle\FrameworkBundle\Controller\AbstractController;
use Symfony\Component\HttpFoundation\BinaryFileResponse;
use Symfony\Component\HttpFoundation\JsonResponse;
use Symfony\Component\HttpFoundation\Request;
use Symfony\Component\HttpFoundation\Response;
use Symfony\Component\Routing\Attribute\Route;

#[Route('/api/iiif/3/live', name: 'api_iiif_live_')]
final class IiifLiveController extends AbstractController
{
    private const UUID_REQUIREMENT = '[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[1-5][0-9A-Fa-f]{3}-[89AaBb][0-9A-Fa-f]{3}-[0-9A-Fa-f]{12}';
    private const PRESENTATION_CONTENT_TYPE = 'application/ld+json;profile="http://iiif.io/api/presentation/3/context.json"';

    public function __construct(
        private readonly IiifLiveProjector $projector,
        private readonly IiifLiveAnnotationProjector $annotationProjector,
    ) {
    }

    #[Route('/project/{projectId}/collection', name: 'collection', methods: ['GET'], requirements: ['projectId' => '[1-9]\d*'])]
    public function collection(Request $request, int $projectId): Response
    {
        return $this->presentation($request, fn (): array => $this->projector->collection($projectId));
    }

    #[Route('/project/{projectId}/object/{objectUuid}/manifest', name: 'manifest', methods: ['GET'], requirements: ['projectId' => '[1-9]\d*', 'objectUuid' => self::UUID_REQUIREMENT])]
    public function manifest(Request $request, int $projectId, string $objectUuid): Response
    {
        return $this->presentation($request, fn (): array => $this->projector->manifest($projectId, $objectUuid));
    }

    #[Route('/project/{projectId}/view/{viewUuid}/canvas', name: 'canvas', methods: ['GET'], requirements: ['projectId' => '[1-9]\d*', 'viewUuid' => self::UUID_REQUIREMENT])]
    public function canvas(Request $request, int $projectId, string $viewUuid): Response
    {
        return $this->presentation($request, fn (): array => $this->projector->canvas($projectId, $viewUuid));
    }

    #[Route('/project/{projectId}/view/{viewUuid}/annotation-page/painting', name: 'painting_page', methods: ['GET'], requirements: ['projectId' => '[1-9]\d*', 'viewUuid' => self::UUID_REQUIREMENT])]
    public function paintingPage(Request $request, int $projectId, string $viewUuid): Response
    {
        return $this->presentation($request, fn (): array => $this->projector->paintingPage($projectId, $viewUuid));
    }

    #[Route('/project/{projectId}/view/{viewUuid}/annotation-page/painting/annotation', name: 'painting_annotation', methods: ['GET'], requirements: ['projectId' => '[1-9]\d*', 'viewUuid' => self::UUID_REQUIREMENT])]
    public function paintingAnnotation(Request $request, int $projectId, string $viewUuid): Response
    {
        return $this->presentation($request, fn (): array => $this->projector->paintingAnnotation($projectId, $viewUuid));
    }

    #[Route('/project/{projectId}/view/{viewUuid}/annotation-page/layers', name: 'layer_page', methods: ['GET'], requirements: ['projectId' => '[1-9]\d*', 'viewUuid' => self::UUID_REQUIREMENT])]
    public function layerPage(Request $request, int $projectId, string $viewUuid): Response
    {
        return $this->presentation($request, fn (): array => $this->annotationProjector->layerPage($projectId, $viewUuid));
    }

    #[Route('/project/{projectId}/layer/{layerUuid}/annotation', name: 'layer_annotation', methods: ['GET'], requirements: ['projectId' => '[1-9]\d*', 'layerUuid' => self::UUID_REQUIREMENT])]
    public function layerAnnotation(Request $request, int $projectId, string $layerUuid): Response
    {
        return $this->presentation($request, fn (): array => $this->annotationProjector->region($projectId, $layerUuid));
    }

    #[Route('/project/{projectId}/layer/{layerUuid}/annotation/link', name: 'layer_link_annotation', methods: ['GET'], requirements: ['projectId' => '[1-9]\d*', 'layerUuid' => self::UUID_REQUIREMENT])]
    public function layerLinkAnnotation(Request $request, int $projectId, string $layerUuid): Response
    {
        return $this->presentation($request, fn (): array => $this->annotationProjector->link($projectId, $layerUuid));
    }

    #[Route('/project/{projectId}/layer/{layerUuid}/annotation/tag/{tagUuid}', name: 'layer_tag_annotation', methods: ['GET'], requirements: ['projectId' => '[1-9]\d*', 'layerUuid' => self::UUID_REQUIREMENT, 'tagUuid' => self::UUID_REQUIREMENT])]
    public function layerTagAnnotation(Request $request, int $projectId, string $layerUuid, string $tagUuid): Response
    {
        return $this->presentation($request, fn (): array => $this->annotationProjector->tag($projectId, $layerUuid, $tagUuid));
    }

    #[Route('/project/{projectId}/view/{viewUuid}/image/full.jpg', name: 'image', methods: ['GET'], requirements: ['projectId' => '[1-9]\d*', 'viewUuid' => self::UUID_REQUIREMENT])]
    public function image(int $projectId, string $viewUuid): Response
    {
        try {
            $media = $this->projector->image($projectId, $viewUuid);
            $response = new BinaryFileResponse($media['path']);
            $response->headers->set('Content-Type', $media['mediaType']);
            $response->headers->set('Content-Disposition', 'inline');
            $this->protect($response, false);

            return $response;
        } catch (IiifLiveProjectionException $exception) {
            return $this->error($exception);
        }
    }

    /** @param callable():array<string,mixed> $projection */
    private function presentation(Request $request, callable $projection): Response
    {
        $contentType = $this->negotiatePresentationContentType($request);
        if ($contentType === null) {
            $response = new Response('', Response::HTTP_NOT_ACCEPTABLE);
            $this->protect($response, true);

            return $response;
        }

        try {
            $response = new JsonResponse($projection(), Response::HTTP_OK, [], false);
            $response->headers->set('Content-Type', $contentType);
            $this->protect($response, true);

            return $response;
        } catch (IiifLiveProjectionException $exception) {
            return $this->error($exception);
        }
    }

    private function negotiatePresentationContentType(Request $request): ?string
    {
        $accept = trim((string) $request->headers->get('Accept', ''));
        if ($accept === '' || $accept === '*/*') {
            return self::PRESENTATION_CONTENT_TYPE;
        }

        $bestType = null;
        $bestQuality = -1.0;
        foreach (explode(',', $accept) as $candidate) {
            $parts = array_map('trim', explode(';', $candidate));
            $mediaType = strtolower(array_shift($parts) ?? '');
            $quality = 1.0;
            foreach ($parts as $parameter) {
                if (preg_match('/^q\s*=\s*(0(?:\.\d+)?|1(?:\.0+)?)$/i', $parameter, $match) === 1) {
                    $quality = (float) $match[1];
                }
            }
            if ($quality <= $bestQuality || $quality <= 0) {
                continue;
            }
            if (in_array($mediaType, ['application/ld+json', '*/*', 'application/*'], true)) {
                $bestType = self::PRESENTATION_CONTENT_TYPE;
                $bestQuality = $quality;
            } elseif ($mediaType === 'application/json') {
                $bestType = 'application/json';
                $bestQuality = $quality;
            }
        }

        return $bestType;
    }

    private function error(IiifLiveProjectionException $exception): Response
    {
        if ($exception->statusCode === Response::HTTP_NOT_FOUND) {
            $response = new Response('', $exception->statusCode);
        } else {
            $response = new JsonResponse(['error' => $exception->safeCode], $exception->statusCode);
        }
        $this->protect($response, true);

        return $response;
    }

    private function protect(Response $response, bool $varyAccept): void
    {
        $response->headers->set('Cache-Control', 'no-store, private');
        $response->headers->set('Pragma', 'no-cache');
        $response->headers->set('Vary', $varyAccept ? 'Accept, Authorization, Cookie' : 'Authorization, Cookie');
    }
}
