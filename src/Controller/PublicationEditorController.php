<?php

declare(strict_types=1);

namespace App\Controller;

use App\Service\PublicationDependencyAnalyzer;
use App\Service\PublicationDraftException;
use App\Service\PublicationDraftRegistry;
use App\Service\PublicationDraftStore;
use App\Service\PublicationDraftValidator;
use App\Service\PublicationEditorReadModel;
use App\Service\PublicationRightsReviewService;
use Psr\Log\LoggerInterface;
use Symfony\Bundle\FrameworkBundle\Controller\AbstractController;
use Symfony\Component\HttpFoundation\BinaryFileResponse;
use Symfony\Component\HttpFoundation\File\Exception\FileException;
use Symfony\Component\HttpFoundation\JsonResponse;
use Symfony\Component\HttpFoundation\Request;
use Symfony\Component\HttpFoundation\Response;
use Symfony\Component\HttpFoundation\Exception\BadRequestException;
use Symfony\Component\Routing\Attribute\Route;

/** Thin, session-only HTTP adapter over the authoritative T4c1 services. */
#[Route('/api/editor/projects/{projectId<\d+>}/publications', name: 'publication_editor_')]
final class PublicationEditorController extends AbstractController
{
    private const MAX_BODY_BYTES = 1048576;

    public function __construct(
        private readonly PublicationDraftRegistry $registry,
        private readonly PublicationDraftStore $store,
        private readonly PublicationDependencyAnalyzer $dependencies,
        private readonly PublicationRightsReviewService $rights,
        private readonly PublicationDraftValidator $validator,
        private readonly PublicationEditorReadModel $readModel,
        private readonly LoggerInterface $logger,
    ) {
    }

    #[Route('', name: 'collection', methods: ['GET'])]
    public function collection(int $projectId, Request $request): JsonResponse
    {
        return $this->execute(fn (): array => $this->readModel->collection(
            $projectId,
            $this->actor($request),
            $request->query->getBoolean('includeDiscarded'),
        ));
    }

    #[Route('', name: 'create', methods: ['POST'])]
    public function create(int $projectId, Request $request): JsonResponse
    {
        return $this->execute(function () use ($projectId, $request): array {
            $body = $this->body($request, ['label']);
            $label = $this->string($body, 'label', 1, 4096);
            $created = $this->registry->createPublicationWithDefaultLabel($projectId, $this->actor($request), $label);

            return ['publication' => $this->readModel->publication($projectId, (string) $created['publicationUuid'], $this->actor($request))];
        }, Response::HTTP_CREATED);
    }

    #[Route('/{publicationUuid}', name: 'get', methods: ['GET'])]
    public function getPublication(int $projectId, string $publicationUuid, Request $request): JsonResponse
    {
        return $this->execute(fn (): array => $this->readModel->publication($projectId, $publicationUuid, $this->actor($request)));
    }

    #[Route('/{publicationUuid}/details', name: 'details', methods: ['PATCH'])]
    public function details(int $projectId, string $publicationUuid, Request $request): JsonResponse
    {
        return $this->mutation($projectId, $publicationUuid, $request, ['expectedDraftVersion', 'labels', 'summaries'], function (array $body, int $actor, int $version): array {
            return $this->registry->setLabelAndSummary(
                (string) $body['_publicationUuid'],
                $actor,
                $version,
                $this->languageMap($body['labels'] ?? null),
                $this->languageMap($body['summaries'] ?? []),
            );
        });
    }

    #[Route('/{publicationUuid}/selection', name: 'selection', methods: ['GET'])]
    public function selection(int $projectId, string $publicationUuid, Request $request): JsonResponse
    {
        return $this->execute(fn (): array => $this->readModel->selection(
            $projectId,
            $publicationUuid,
            $this->actor($request),
            $request->query->getInt('page', 1),
            $request->query->getInt('pageSize', 40),
            $request->query->getString('q'),
            $request->query->get('objectUuid'),
            $request->query->get('viewUuid'),
            $request->query->getInt('layerPage', 1),
            $request->query->getInt('layerPageSize', 50),
        ));
    }

	#[Route('/{publicationUuid}/objects/{objectUuid}/thumbnail', name: 'object_thumbnail', methods: ['GET'], requirements: ['objectUuid' => '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'])]
	public function objectThumbnail(int $projectId, string $publicationUuid, string $objectUuid, Request $request): Response
	{
		try {
			$path = $this->readModel->objectThumbnail($projectId, $publicationUuid, $this->actor($request), $objectUuid);
			if ($path === null) {
				return $this->thumbnailFailure(Response::HTTP_NOT_FOUND);
			}
			$response = new BinaryFileResponse($path, public: false);
			$response->headers->set('Content-Type', 'image/jpeg');
			$response->headers->set('Cache-Control', 'private, max-age=300');
			$response->headers->set('X-Content-Type-Options', 'nosniff');
			return $response;
		} catch (PublicationDraftException $exception) {
			$status = $exception->statusCode === Response::HTTP_FORBIDDEN ? Response::HTTP_FORBIDDEN : Response::HTTP_NOT_FOUND;
			return $this->thumbnailFailure($status);
		} catch (FileException) {
			return $this->thumbnailFailure(Response::HTTP_NOT_FOUND);
		} catch (\Throwable) {
			$this->logger->error('Publication editor thumbnail request failed.', ['reason' => 'publication_thumbnail_unavailable']);
			return $this->thumbnailFailure(Response::HTTP_SERVICE_UNAVAILABLE);
		}
	}

	private function thumbnailFailure(int $status): Response
	{
		return new Response('', $status, [
			'Cache-Control' => 'no-store, private',
			'Pragma' => 'no-cache',
			'X-Content-Type-Options' => 'nosniff',
		]);
	}

    #[Route('/{publicationUuid}/selection/seed/objects', name: 'seed_objects', methods: ['POST'])]
    public function seedObjects(int $projectId, string $publicationUuid, Request $request): JsonResponse
    {
        return $this->mutation($projectId, $publicationUuid, $request, ['expectedDraftVersion', 'objectUuids'], fn (array $body, int $actor, int $version): array => $this->registry->seedObjects(
            $publicationUuid,
            $actor,
            $version,
            $this->stringList($body['objectUuids'] ?? null, 1, 20000),
        ));
    }

    #[Route('/{publicationUuid}/selection/seed/group', name: 'seed_group', methods: ['POST'])]
    public function seedGroup(int $projectId, string $publicationUuid, Request $request): JsonResponse
    {
        return $this->mutation($projectId, $publicationUuid, $request, ['expectedDraftVersion', 'groupUuid'], fn (array $body, int $actor, int $version): array => $this->registry->seedGroup(
            $publicationUuid,
            $actor,
            $version,
            $this->string($body, 'groupUuid', 36, 36),
        ));
    }

    #[Route('/{publicationUuid}/selection/seed/project', name: 'seed_project', methods: ['POST'])]
    public function seedProject(int $projectId, string $publicationUuid, Request $request): JsonResponse
    {
        return $this->mutation($projectId, $publicationUuid, $request, ['expectedDraftVersion'], fn (array $body, int $actor, int $version): array => $this->registry->seedWholeProject($publicationUuid, $actor, $version));
    }

    #[Route('/{publicationUuid}/selection/reseed/preview', name: 'reseed_preview', methods: ['POST'])]
    public function reseedPreview(int $projectId, string $publicationUuid, Request $request): JsonResponse
    {
        return $this->execute(function () use ($projectId, $publicationUuid, $request): array {
            $this->readModel->assertPublicationScope($projectId, $publicationUuid, $this->actor($request));
            $body = $this->body($request, ['expectedDraftVersion', 'seedKind', 'groupUuid']);
            $expected = $this->expectedVersion($body);
            $preview = $this->registry->previewReseedDiff(
                $publicationUuid,
                $this->actor($request),
                strtoupper($this->string($body, 'seedKind', 5, 32)),
                isset($body['groupUuid']) ? $this->nullableString($body['groupUuid'], 36) : null,
            );
            if ((int) $preview['draftVersion'] !== $expected) {
                throw PublicationDraftException::conflict();
            }

            return $this->readModel->enrichReseedPreview($projectId, $preview);
        }, Response::HTTP_OK, $publicationUuid, $request);
    }

    #[Route('/{publicationUuid}/selection/reseed/apply', name: 'reseed_apply', methods: ['POST'])]
    public function reseedApply(int $projectId, string $publicationUuid, Request $request): JsonResponse
    {
        return $this->mutation($projectId, $publicationUuid, $request, ['expectedDraftVersion', 'seedKind', 'groupUuid', 'confirmationToken'], fn (array $body, int $actor, int $version): array => $this->registry->applyReseedDiff(
            $publicationUuid,
            $actor,
            $version,
            strtoupper($this->string($body, 'seedKind', 5, 32)),
            isset($body['groupUuid']) ? $this->nullableString($body['groupUuid'], 36) : null,
            $this->string($body, 'confirmationToken', 64, 64),
        ));
    }

    #[Route('/{publicationUuid}/selection/object/{entityUuid}', name: 'object_decision', methods: ['PATCH'])]
    public function objectDecision(int $projectId, string $publicationUuid, string $entityUuid, Request $request): JsonResponse
    {
        return $this->selectionDecision('OBJECT', $projectId, $publicationUuid, $entityUuid, $request);
    }

    #[Route('/{publicationUuid}/selection/view/{entityUuid}', name: 'view_decision', methods: ['PATCH'])]
    public function viewDecision(int $projectId, string $publicationUuid, string $entityUuid, Request $request): JsonResponse
    {
        return $this->selectionDecision('VIEW', $projectId, $publicationUuid, $entityUuid, $request);
    }

    #[Route('/{publicationUuid}/selection/layer/{entityUuid}', name: 'layer_decision', methods: ['PATCH'])]
    public function layerDecision(int $projectId, string $publicationUuid, string $entityUuid, Request $request): JsonResponse
    {
        return $this->selectionDecision('LAYER', $projectId, $publicationUuid, $entityUuid, $request);
    }

    #[Route('/{publicationUuid}/selection/reorder', name: 'reorder', methods: ['POST'])]
    public function reorder(int $projectId, string $publicationUuid, Request $request): JsonResponse
    {
        return $this->mutation($projectId, $publicationUuid, $request, ['expectedDraftVersion', 'orderedObjectUuids'], fn (array $body, int $actor, int $version): array => $this->registry->reorderObjects(
            $publicationUuid,
            $actor,
            $version,
            $this->stringList($body['orderedObjectUuids'] ?? null, 1, 20000),
        ));
    }

    #[Route('/{publicationUuid}/dependencies', name: 'dependencies', methods: ['GET'])]
    public function dependencies(int $projectId, string $publicationUuid, Request $request): JsonResponse
    {
        return $this->execute(function () use ($projectId, $publicationUuid, $request): array {
            $this->readModel->assertPublicationScope($projectId, $publicationUuid, $this->actor($request));
            return $this->readModel->enrichDependencies($projectId, $this->dependencies->analyzeDependencies($publicationUuid, $this->actor($request)));
        });
    }

    #[Route('/{publicationUuid}/dependencies/analyze', name: 'analyze', methods: ['POST'])]
    public function analyze(int $projectId, string $publicationUuid, Request $request): JsonResponse
    {
        return $this->execute(function () use ($projectId, $publicationUuid, $request): array {
            $this->readModel->assertPublicationScope($projectId, $publicationUuid, $this->actor($request));
            $body = $this->body($request, ['expectedDraftVersion']);
            $analysis = $this->dependencies->applyProductDefaults($publicationUuid, $this->actor($request), $this->expectedVersion($body));
            return $this->readModel->enrichDependencies($projectId, $analysis);
        });
    }

    #[Route('/{publicationUuid}/dependencies/{decisionKey}/preview-add', name: 'dependency_preview_add', methods: ['POST'])]
    public function previewAdd(int $projectId, string $publicationUuid, string $decisionKey, Request $request): JsonResponse
    {
        return $this->execute(function () use ($projectId, $publicationUuid, $decisionKey, $request): array {
            $this->readModel->assertPublicationScope($projectId, $publicationUuid, $this->actor($request));
            $body = $this->body($request, ['expectedDraftVersion']);
            $preview = $this->dependencies->previewAddDestination($publicationUuid, $this->actor($request), $this->decisionKey($decisionKey));
            if ((int) $preview['draftVersion'] !== $this->expectedVersion($body)) {
                throw PublicationDraftException::conflict();
            }
            return $this->readModel->enrichDependencyAdditionPreview($projectId, $preview);
        }, Response::HTTP_OK, $publicationUuid, $request);
    }

    #[Route('/{publicationUuid}/dependencies/{decisionKey}/resolve', name: 'dependency_resolve', methods: ['POST'])]
    public function resolveDependency(int $projectId, string $publicationUuid, string $decisionKey, Request $request): JsonResponse
    {
        return $this->mutation($projectId, $publicationUuid, $request, ['expectedDraftVersion', 'decision', 'confirmationToken'], function (array $body, int $actor, int $version) use ($publicationUuid, $decisionKey): array {
            $decision = strtoupper($this->string($body, 'decision', 4, 32));
            if ($decision === 'ADD_DESTINATION') {
                return $this->dependencies->confirmAddDestination(
                    $publicationUuid,
                    $actor,
                    $version,
                    $this->decisionKey($decisionKey),
                    $this->string($body, 'confirmationToken', 64, 64),
                    $this->registry,
                );
            }
            return $this->dependencies->resolveDependency($publicationUuid, $actor, $version, $this->decisionKey($decisionKey), $decision);
        });
    }

    #[Route('/{publicationUuid}/tags/bulk-review', name: 'tags_bulk', methods: ['POST'])]
    public function bulkTags(int $projectId, string $publicationUuid, Request $request): JsonResponse
    {
        return $this->mutation($projectId, $publicationUuid, $request, ['expectedDraftVersion', 'dependencyKeys', 'decision'], fn (array $body, int $actor, int $version): array => $this->dependencies->bulkConfirmTags(
            $publicationUuid,
            $actor,
            $version,
            $this->stringList($body['dependencyKeys'] ?? null, 1, 500000, 64),
            strtoupper($this->string($body, 'decision', 4, 16)),
        ));
    }

    #[Route('/{publicationUuid}/rights', name: 'rights', methods: ['GET'])]
    public function rights(int $projectId, string $publicationUuid, Request $request): JsonResponse
    {
        return $this->execute(function () use ($projectId, $publicationUuid, $request): array {
            $this->readModel->assertPublicationScope($projectId, $publicationUuid, $this->actor($request));
            return $this->readModel->enrichRights($projectId, $this->rights->getEditorState($publicationUuid, $this->actor($request)));
        });
    }

    #[Route('/{publicationUuid}/rights/publication', name: 'rights_publication', methods: ['PATCH'])]
    public function publicationRights(int $projectId, string $publicationUuid, Request $request): JsonResponse
    {
        return $this->rightsMutation('PUBLICATION', $projectId, $publicationUuid, null, $request);
    }

    #[Route('/{publicationUuid}/rights/object/{entityUuid}', name: 'rights_object', methods: ['PATCH'])]
    public function objectRights(int $projectId, string $publicationUuid, string $entityUuid, Request $request): JsonResponse
    {
        return $this->rightsMutation('OBJECT', $projectId, $publicationUuid, $entityUuid, $request);
    }

    #[Route('/{publicationUuid}/rights/view/{entityUuid}', name: 'rights_view', methods: ['PATCH'])]
    public function viewRights(int $projectId, string $publicationUuid, string $entityUuid, Request $request): JsonResponse
    {
        return $this->rightsMutation('VIEW', $projectId, $publicationUuid, $entityUuid, $request);
    }

    #[Route('/{publicationUuid}/rights/views/bulk-review', name: 'rights_bulk', methods: ['POST'], priority: 10)]
    public function bulkRights(int $projectId, string $publicationUuid, Request $request): JsonResponse
    {
        return $this->execute(function () use ($projectId, $publicationUuid, $request): array {
            $this->readModel->assertPublicationScope($projectId, $publicationUuid, $this->actor($request));
            $body = $this->body($request, ['expectedDraftVersion', 'mode', 'objectUuid', 'viewUuids']);
            $expected = $this->expectedVersion($body);
            $mode = strtoupper($this->string($body, 'mode', 7, 16));
            if ($mode === 'PREVIEW') {
                $preview = $this->rights->previewBulkViewRights(
                    $publicationUuid,
                    $this->actor($request),
                    isset($body['objectUuid']) ? $this->nullableString($body['objectUuid'], 36) : null,
                );
                if ((int) $preview['draftVersion'] !== $expected) {
                    throw PublicationDraftException::conflict();
                }
                return $preview;
            }
            if ($mode !== 'CONFIRM') {
                throw PublicationDraftException::invalid('view_rights_bulk_mode_invalid');
            }
            return $this->mutationResult($this->rights->bulkConfirmViewRights(
                $publicationUuid,
                $this->actor($request),
                $expected,
                $this->stringList($body['viewUuids'] ?? null, 1, 100000),
            ));
        }, Response::HTTP_OK, $publicationUuid, $request);
    }

    #[Route('/{publicationUuid}/validate', name: 'validate', methods: ['POST'])]
    public function validate(int $projectId, string $publicationUuid, Request $request): JsonResponse
    {
        return $this->execute(function () use ($projectId, $publicationUuid, $request): array {
            $this->readModel->assertPublicationScope($projectId, $publicationUuid, $this->actor($request));
            return $this->validator->validateDraft($publicationUuid, $this->actor($request));
        });
    }

    #[Route('/{publicationUuid}/review', name: 'review', methods: ['GET'])]
    public function review(int $projectId, string $publicationUuid, Request $request): JsonResponse
    {
        return $this->execute(fn (): array => $this->readModel->review($projectId, $publicationUuid, $this->actor($request)));
    }

    #[Route('/{publicationUuid}/discard', name: 'discard', methods: ['POST'])]
    public function discard(int $projectId, string $publicationUuid, Request $request): JsonResponse
    {
        return $this->mutation($projectId, $publicationUuid, $request, ['expectedDraftVersion', 'confirmation'], function (array $body, int $actor, int $version) use ($publicationUuid): array {
            if (($body['confirmation'] ?? null) !== $publicationUuid) {
                throw PublicationDraftException::invalid('publication_discard_confirmation_invalid');
            }
            return $this->registry->discardPublication($publicationUuid, $actor, $version);
        });
    }

    private function selectionDecision(string $type, int $projectId, string $publicationUuid, string $entityUuid, Request $request): JsonResponse
    {
        return $this->mutation($projectId, $publicationUuid, $request, ['expectedDraftVersion', 'included', 'reasonCode'], function (array $body, int $actor, int $version) use ($type, $publicationUuid, $entityUuid): array {
            if (!is_bool($body['included'] ?? null)) {
                throw PublicationDraftException::malformed('selection_decision_invalid');
            }
            $reason = isset($body['reasonCode']) ? $this->nullableString($body['reasonCode'], 64) : null;
            return match ($type) {
                'OBJECT' => $this->registry->setObjectDecision($publicationUuid, $actor, $version, $entityUuid, $body['included'], $reason),
                'VIEW' => $this->registry->setViewDecision($publicationUuid, $actor, $version, $entityUuid, $body['included'], $reason),
                'LAYER' => $this->registry->setLayerDecision($publicationUuid, $actor, $version, $entityUuid, $body['included'], $reason),
            };
        });
    }

    private function rightsMutation(string $type, int $projectId, string $publicationUuid, ?string $entityUuid, Request $request): JsonResponse
    {
        return $this->mutation($projectId, $publicationUuid, $request, ['expectedDraftVersion', 'configuration'], function (array $body, int $actor, int $version) use ($type, $publicationUuid, $entityUuid): array {
            if (!is_array($body['configuration'] ?? null)) {
                throw PublicationDraftException::malformed('rights_configuration_invalid');
            }
            return match ($type) {
                'PUBLICATION' => $this->rights->setPublicationRights($publicationUuid, $actor, $version, $body['configuration']),
                'OBJECT' => $this->rights->setObjectRightsOverride($publicationUuid, $actor, $version, (string) $entityUuid, $body['configuration']),
                'VIEW' => $this->rights->setViewRightsOverride($publicationUuid, $actor, $version, (string) $entityUuid, $body['configuration']),
            };
        });
    }

    /** @param list<string> $allowed @param callable(array<string,mixed>,int,int):array<string,mixed> $operation */
    private function mutation(int $projectId, string $publicationUuid, Request $request, array $allowed, callable $operation): JsonResponse
    {
        return $this->execute(function () use ($projectId, $publicationUuid, $request, $allowed, $operation): array {
            $this->readModel->assertPublicationScope($projectId, $publicationUuid, $this->actor($request));
            $body = $this->body($request, $allowed);
            $body['_publicationUuid'] = $publicationUuid;
            return $this->mutationResult($operation($body, $this->actor($request), $this->expectedVersion($body)));
        }, Response::HTTP_OK, $publicationUuid, $request);
    }

    /** @param array{version:int,result:mixed} $result @return array<string,mixed> */
    private function mutationResult(array $result): array
    {
        return ['draftVersion' => (int) $result['version'], 'result' => $result['result']];
    }

    /** @param callable():array<string,mixed> $operation */
    private function execute(callable $operation, int $successStatus = Response::HTTP_OK, ?string $publicationUuid = null, ?Request $request = null): JsonResponse
    {
        try {
            return $this->privateJson($operation(), $successStatus);
        } catch (PublicationDraftException $exception) {
            $payload = ['error' => $exception->reasonCode];
            if ($exception->reasonCode === 'publication_draft_version_conflict' && $publicationUuid !== null && $request instanceof Request) {
                $submitted = null;
                try {
                    $decoded = json_decode($request->getContent(), true, 32, JSON_THROW_ON_ERROR);
                    $submitted = is_numeric($decoded['expectedDraftVersion'] ?? null) ? (int) $decoded['expectedDraftVersion'] : null;
                    $current = $this->store->load($publicationUuid, false);
                    $payload['submittedDraftVersion'] = $submitted;
                    $payload['currentDraftVersion'] = (int) $current['draft_version'];
                } catch (\Throwable) {
                    // The stable reason code is sufficient when bounded version
                    // evidence cannot be obtained safely.
                }
            }
            return $this->privateJson($payload, $exception->statusCode);
        } catch (\JsonException) {
            return $this->privateJson(['error' => 'publication_editor_json_invalid'], Response::HTTP_BAD_REQUEST);
        } catch (BadRequestException) {
            return $this->privateJson(['error' => 'publication_editor_query_invalid'], Response::HTTP_BAD_REQUEST);
        } catch (\Throwable) {
            $this->logger->error('Private Publication editor operation failed.', ['reason' => 'unexpected_editor_failure']);
            return $this->privateJson(['error' => 'publication_editor_unavailable'], Response::HTTP_SERVICE_UNAVAILABLE);
        }
    }

    /** @param list<string> $allowed @return array<string,mixed> */
    private function body(Request $request, array $allowed): array
    {
        $contentType = strtolower((string) $request->headers->get('Content-Type'));
        if (!str_starts_with($contentType, 'application/json')) {
            throw PublicationDraftException::malformed('publication_editor_json_required');
        }
        $declaredLength = $request->headers->get('Content-Length');
        if (is_numeric($declaredLength) && (int) $declaredLength > self::MAX_BODY_BYTES) {
            throw PublicationDraftException::boundExceeded('publication_editor_payload_too_large');
        }
        $content = $request->getContent();
        if (strlen($content) > self::MAX_BODY_BYTES) {
            throw PublicationDraftException::boundExceeded('publication_editor_payload_too_large');
        }
        $decoded = $content === '' ? [] : json_decode($content, true, 32, JSON_THROW_ON_ERROR);
        if (!is_array($decoded) || array_is_list($decoded)) {
            throw PublicationDraftException::malformed('publication_editor_payload_invalid');
        }
        foreach (array_keys($decoded) as $key) {
            if (!is_string($key) || !in_array($key, $allowed, true)) {
                throw PublicationDraftException::malformed('publication_editor_payload_invalid');
            }
        }

        return $decoded;
    }

    private function actor(Request $request): int
    {
        $actor = $request->attributes->get('yenda.userID');
        if (!is_numeric($actor) || (int) $actor < 1) {
            throw PublicationDraftException::forbidden();
        }
        return (int) $actor;
    }

    /** @param array<string,mixed> $body */
    private function expectedVersion(array $body): int
    {
        $version = $body['expectedDraftVersion'] ?? null;
        if (!is_int($version) || $version < 1) {
            throw PublicationDraftException::malformed('expected_draft_version_required');
        }
        return $version;
    }

    /** @param array<string,mixed> $body */
    private function string(array $body, string $key, int $minimum, int $maximum): string
    {
        $value = $body[$key] ?? null;
        if (!is_string($value) || !mb_check_encoding($value, 'UTF-8')) {
            throw PublicationDraftException::malformed('publication_editor_input_invalid');
        }
        $value = trim($value);
        if (mb_strlen($value) < $minimum || mb_strlen($value) > $maximum) {
            throw PublicationDraftException::malformed('publication_editor_input_invalid');
        }
        return $value;
    }

    private function nullableString(mixed $value, int $maximum): ?string
    {
        if ($value === null || $value === '') {
            return null;
        }
        if (!is_string($value) || !mb_check_encoding($value, 'UTF-8') || mb_strlen($value) > $maximum) {
            throw PublicationDraftException::malformed('publication_editor_input_invalid');
        }
        return trim($value);
    }

    /** @return array<string,string> */
    private function languageMap(mixed $value): array
    {
        if (!is_array($value) || ($value !== [] && array_is_list($value))) {
            throw PublicationDraftException::malformed('publication_text_language_invalid');
        }
        foreach ($value as $language => $text) {
            if (!is_string($language) || !is_string($text)) {
                throw PublicationDraftException::malformed('publication_text_language_invalid');
            }
        }
        return $value;
    }

    /** @return list<string> */
    private function stringList(mixed $value, int $minimum, int $maximum, int $itemMaximum = 36): array
    {
        if (!is_array($value) || !array_is_list($value) || count($value) < $minimum || count($value) > $maximum) {
            throw PublicationDraftException::malformed('publication_editor_list_invalid');
        }
        foreach ($value as $item) {
            if (!is_string($item) || $item === '' || strlen($item) > $itemMaximum) {
                throw PublicationDraftException::malformed('publication_editor_list_invalid');
            }
        }
        return $value;
    }

    private function decisionKey(string $key): string
    {
        if (preg_match('/\A[a-f0-9]{64}\z/D', $key) !== 1) {
            throw PublicationDraftException::notFound();
        }
        return $key;
    }

    private function privateJson(array $payload, int $status): JsonResponse
    {
        unset($payload['createdByUserId'], $payload['updatedByUserId']);
        if (is_array($payload['publication'] ?? null)) {
            unset($payload['publication']['createdByUserId'], $payload['publication']['updatedByUserId']);
        }
        if (is_array($payload['items'] ?? null)) {
            foreach ($payload['items'] as &$item) {
                if (is_array($item)) {
                    unset($item['createdByUserId'], $item['updatedByUserId']);
                }
            }
            unset($item);
        }
        $response = $this->json($payload, $status);
        $response->headers->set('Cache-Control', 'no-store, private');
        $response->headers->set('Pragma', 'no-cache');
        $response->headers->set('X-Content-Type-Options', 'nosniff');
        return $response;
    }
}
