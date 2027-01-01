<?php

declare(strict_types=1);

namespace App\Service;

use Symfony\Component\DependencyInjection\Attribute\Autowire;

/** T4d2 orchestration: frozen handle -> private immutable VALIDATED candidate. */
final class PublicationRevisionMaterializer
{
    private const HEARTBEAT_INTERVAL_SECONDS = 60.0;

    public function __construct(
        private readonly PublicationArtifactRegistryReadiness $readiness,
        private readonly PublicationRevisionBuildService $builds,
        private readonly PublicationRevisionProjector $projector,
        private readonly PublicationDeterministicJson $json,
        private readonly PublicationRevisionIntegrity $integrity,
        private readonly PublicationRevisionArtifactValidator $validator,
        private readonly PublicationRevisionStorage $storage,
        private readonly PublicationMediaFingerprintReader $media,
        private readonly PublicationMediaCas $cas,
        private readonly PublicationOrigin $origin,
        #[Autowire('%env(bool:YENDA_PUBLICATION_ENABLED)%')] private readonly bool $enabled,
    ) {}

    /**
     * @param null|callable(string,array<string,mixed>):void $failureInjector test-only crash injection
     * @return array<string,mixed>
     */
    public function materialize(int $projectId, string $publicationUuid, int $expectedDraftVersion, int $actorUserId, ?callable $failureInjector = null, ?callable $progress = null): array
    {
        if (!$this->enabled) { throw PublicationRevisionException::disabled(); }
        $this->readiness->assertAvailable();
        $handle = $this->builds->startBuild($projectId, $publicationUuid, $expectedDraftVersion, $actorUserId, $progress);
        $revision = (array) $handle['revision'];
        $revisionUuid = (string) $revision['revisionUuid'];
        $leaseToken = (string) $handle['leaseToken'];
        $staging = null; $promoted = false; $databaseValidated = false; $failureReason = 'MATERIALIZATION_FAILED';
        $started = hrtime(true); $peakMemoryBefore = memory_get_peak_usage(true); $lastHeartbeat = microtime(true); $jsonBytes = 0; $totalMediaBytes = 0; $casReused = 0;
        try {
            $staging = $this->storage->createStaging($revisionUuid);
            $origin = $this->origin->get();
            $projection = $this->projector->project((array) $handle['sourceModel'], $origin, $revisionUuid, $revision);
            $artifacts = [];
            $jsonArtifacts = (array) $projection['artifacts'];
            $this->report($progress, 'representation', 0, count($jsonArtifacts), ['revisionUuid' => $revisionUuid]);
            $this->checkpoint($failureInjector, 'before_first_json_write', ['revisionUuid' => $revisionUuid]);
            foreach ($jsonArtifacts as $index => $artifact) {
                $bytes = $this->json->encode((array) $artifact['resource']);
                $this->storage->writeArtifact($staging, (string) $artifact['path'], $bytes);
                $jsonBytes += strlen($bytes);
                $artifacts[] = [
                    'path' => (string) $artifact['path'], 'mediaType' => (string) $artifact['mediaType'], 'byteLength' => strlen($bytes),
                    'sha256' => hash('sha256', $bytes), 'kind' => (string) $artifact['kind'],
                ];
                if ($index === intdiv(max(1, count($jsonArtifacts)), 2)) { $this->checkpoint($failureInjector, 'mid_json_tree', ['completed' => $index + 1]); }
                $this->heartbeatIfDue($revisionUuid, $leaseToken, $actorUserId, $lastHeartbeat);
                $this->report($progress, 'representation', $index + 1, count($jsonArtifacts), ['revisionUuid' => $revisionUuid]);
            }

            $sources = $this->indexByView((array) ($handle['mediaSources'] ?? []));
            $evidence = $this->indexByView((array) ($handle['mediaEvidence'] ?? []));
            if (array_keys($sources) !== array_keys($evidence)) { throw new \RuntimeException('Frozen media acquisition input is inconsistent.'); }
            $mediaIndex = 0; $mediaTotal = count($evidence);
            foreach ($evidence as $viewUuid => $item) {
                $stagedPath = $this->storage->prepareFilePath($staging, 'media-stage/'.$viewUuid.'.jpg');
                $observed = false;
                $copied = $this->media->copyStable($sources[$viewUuid], $item, $stagedPath, function (int $bytes) use (&$observed, $failureInjector, $revisionUuid, $leaseToken, $actorUserId, &$lastHeartbeat): void {
                    if (!$observed) { $observed = true; $this->checkpoint($failureInjector, 'during_media_staging_copy', ['bytes' => $bytes]); }
                    $this->heartbeatIfDue($revisionUuid, $leaseToken, $actorUserId, $lastHeartbeat);
                });
                $cas = $this->cas->install($stagedPath, $copied, fn (string $stage) => $this->checkpoint($failureInjector, $stage, ['viewUuid' => $viewUuid]));
                if ($cas['reused']) { ++$casReused; }
                $totalMediaBytes += (int) $copied['byteLength'];
                $artifacts[] = [
                    'path' => 'view/'.$viewUuid.'/image/full.jpg', 'mediaType' => 'image/jpeg', 'byteLength' => (int) $copied['byteLength'],
                    'sha256' => (string) $copied['sha256'], 'width' => (int) $copied['width'], 'height' => (int) $copied['height'], 'kind' => 'image',
                ];
                @unlink($stagedPath);
                ++$mediaIndex;
                $this->report($progress, 'media-copy', $mediaIndex, $mediaTotal, ['revisionUuid' => $revisionUuid]);
            }
            $mediaStage = $staging.DIRECTORY_SEPARATOR.'media-stage';
            if (is_dir($mediaStage)) { @rmdir($mediaStage); }

            $failureReason = 'INTEGRITY_FAILED';
            $this->checkpoint($failureInjector, 'during_integrity_calculation', ['artifactCount' => count($artifacts)]);
            $document = $this->integrity->create($revision, $origin, (string) $handle['sourceFingerprint'], (array) $projection['summary'], $artifacts, (array) $projection['externalReferences']);
            $this->storage->writeArtifact($staging, 'integrity.json', $this->integrity->encode($document));
            $failureReason = 'ARTIFACT_VALIDATION_FAILED';
            $candidateEvidence = $this->validator->validate($staging, $revisionUuid);

            $failureReason = 'MATERIALIZATION_FAILED';
            $this->checkpoint($failureInjector, 'before_final_source_revalidation', []);
            $this->builds->verifyCurrentSource($revisionUuid, $leaseToken, $actorUserId, (array) $handle['mediaEvidence'], $progress);
            $this->checkpoint($failureInjector, 'after_final_source_revalidation', []);
            $failureReason = 'CANDIDATE_COMMIT_FAILED';
            $this->checkpoint($failureInjector, 'before_validated_rename', []);
            $validated = $this->storage->promoteToValidated($staging, $revisionUuid);
            $staging = null; $promoted = true;
            $this->checkpoint($failureInjector, 'after_validated_rename_before_database', []);
            $candidateEvidence = $this->validator->validate($validated, $revisionUuid, true);
            $this->assertEvidenceMatchesRevision($candidateEvidence, $revision);
            $this->builds->commitValidated($revisionUuid, $leaseToken, $actorUserId, $candidateEvidence);
            $databaseValidated = true;
            $this->report($progress, 'ready', 1, 1, ['revisionUuid' => $revisionUuid]);
            $this->checkpoint($failureInjector, 'after_database_validated', []);

            return [
                'revision' => $this->builds->getRevision($revisionUuid),
                'integrity' => ['profile' => PublicationRevisionIntegrity::PROFILE, 'revisionDigest' => $candidateEvidence['revisionDigest'], 'artifactCount' => $candidateEvidence['artifactCount'], 'mediaCount' => $candidateEvidence['mediaCount']],
                'performance' => [
                    'counts' => $handle['performance']['counts'], 'annotationCount' => $projection['summary']['selection']['annotations'],
					'jsonArtifactCount' => count($jsonArtifacts), 'jsonBytes' => $jsonBytes, 'mediaBytes' => $totalMediaBytes,
					'mediaGiB' => round($totalMediaBytes / 1073741824, 6), 'sourceReadBytes' => $totalMediaBytes * 8,
                    'sourceQueryCount' => $handle['performance']['queryCount'], 'incrementalSourceMemory' => $handle['performance']['incrementalMemory'],
                    'peakMemoryDelta' => max(0, memory_get_peak_usage(true) - $peakMemoryBefore),
                    'elapsedMilliseconds' => (int) ((hrtime(true) - $started) / 1_000_000), 'casReused' => $casReused,
                    'sourceImagePassesPerView' => ['t4d1PreBuild' => 4, 't4d2StagingCopy' => 2, 't4d2FinalRevalidation' => 2, 'total' => 8],
                ],
            ];
        } catch (\Throwable $exception) {
            if (is_string($staging)) { $this->storage->removeStaging($staging); }
            if (!$promoted && !$databaseValidated) {
                try {
                    if (($this->builds->getRevision($revisionUuid)['state'] ?? null) === PublicationRevisionBuildService::STATE_BUILDING) {
                        $reason = $exception instanceof PublicationPreviewCancelledException ? 'BUILD_CANCELLED'
                            : ($exception instanceof PublicationRevisionException && $exception->reasonCode === 'source_changed_during_build' ? 'SOURCE_CHANGED_DURING_BUILD'
                            : ($exception instanceof PublicationRevisionException && $exception->reasonCode === 'media_changed_during_build' ? 'MEDIA_CHANGED_DURING_BUILD' : $failureReason));
                        $this->builds->failMaterialization($revisionUuid, $leaseToken, $reason, $actorUserId);
                    }
                } catch (\Throwable) {}
            }
            if ($exception instanceof PublicationPreviewCancelledException) { throw $exception; }
            if ($exception instanceof PublicationRevisionException) { throw $exception; }
            throw PublicationRevisionException::failed($promoted ? 'CANDIDATE_COMMIT_FAILED' : 'MATERIALIZATION_FAILED', $revisionUuid);
        }
    }

    /** Safely recover rename-before-DB crashes, or fail only expired incomplete builds. */
    public function reconcile(int $limit = 1000): array
    {
        $this->readiness->assertAvailable();
        $recovered = 0; $failed = 0; $pending = 0;
        foreach ($this->builds->buildingAttempts($limit) as $attempt) {
            $revisionUuid = $attempt['revisionUuid'];
            $candidate = $this->storage->validatedPath($revisionUuid);
            if (is_dir($candidate) && !is_link($candidate)) {
                try {
                    $evidence = $this->validator->validate($candidate, $revisionUuid, true);
                    $revision = $this->builds->getRevision($revisionUuid);
                    $this->assertEvidenceMatchesRevision($evidence, $revision);
                    if ($this->builds->recoverValidated($revisionUuid, $evidence)) { ++$recovered; continue; }
                } catch (\Throwable) {
                    // Presence alone is never recovery evidence.
                }
            }
            if ($attempt['leaseExpiresAt'] < (int) floor(microtime(true) * 1000)) {
                if ($this->builds->failExpiredReconciled($revisionUuid, is_dir($candidate) ? 'ARTIFACT_VALIDATION_FAILED' : 'BUILD_LEASE_EXPIRED')) { ++$failed; }
            } else { ++$pending; }
        }
        return ['recovered' => $recovered, 'failed' => $failed, 'pending' => $pending];
    }

    private function assertEvidenceMatchesRevision(array $evidence, array $revision): void
    {
        foreach (['revisionUuid', 'publicationUuid', 'projectUuid'] as $field) {
            if (!hash_equals(strtolower((string) ($revision[$field] ?? '')), strtolower((string) ($evidence[$field] ?? '')))) { throw new \RuntimeException('Candidate identity does not match Revision registry.'); }
        }
        if (!hash_equals(strtolower((string) ($revision['sourceFingerprint'] ?? '')), strtolower((string) ($evidence['sourceFingerprint'] ?? '')))) { throw new \RuntimeException('Candidate source fingerprint does not match Revision registry.'); }
    }

    private function indexByView(array $rows): array
    {
        $result = [];
        foreach ($rows as $row) { $uuid = strtolower((string) ($row['viewUuid'] ?? '')); if ($uuid === '' || isset($result[$uuid])) { throw new \RuntimeException('Media evidence identity is missing or duplicated.'); } $result[$uuid] = $row; }
        ksort($result, SORT_STRING); return $result;
    }

    private function heartbeatIfDue(string $uuid, string $token, int $actor, float &$last): void
    {
        $now = microtime(true);
        if (($now - $last) >= self::HEARTBEAT_INTERVAL_SECONDS) { $this->builds->heartbeat($uuid, $token, $actor); $last = $now; }
    }

    private function checkpoint(?callable $injector, string $stage, array $context): void
    {
        if ($injector !== null) { $injector($stage, $context); }
    }

    /** @param null|callable(string,int,int,array<string,mixed>):void $progress */
    private function report(?callable $progress, string $phase, int $completed, int $total, array $context = []): void
    {
        if ($progress !== null) { $progress($phase, $completed, max(1, $total), $context); }
    }
}
