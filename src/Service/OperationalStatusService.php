<?php

namespace App\Service;

use App\Repository\YendaStorageManager;
use Doctrine\Persistence\ManagerRegistry;
use Symfony\Component\DependencyInjection\Attribute\Autowire;

final class OperationalStatusService
{
    public const SCHEMA_VERSION = 1;

    public function __construct(
        private readonly ManagerRegistry $doctrine,
        private readonly LegacyExportJobStore $exportJobStore,
        private readonly OperationalHeartbeatStore $heartbeatStore,
        #[Autowire('%kernel.project_dir%')]
        private readonly string $projectDirectory,
        #[Autowire('%kernel.environment%')]
        private readonly string $environment,
        private readonly ?OperationalIncidentStore $incidentStore = null,
        private readonly ?OperationalAssuranceEvidenceStore $assuranceEvidenceStore = null,
    ) {
    }

    public function getSystemStatus(?\DateTimeImmutable $now = null): array
    {
        $now ??= new \DateTimeImmutable();
        $incidentLog = $this->recentIncidents(null, true, $now);
        $checks = [
            $this->applicationCheck($now),
            $this->databaseCheck($now),
            $this->storageCheck($now),
            $this->exportQueueCheck(null, $now),
            $this->heartbeatCheck('export-worker', 'exportWorker', false, $now),
            $this->heartbeatCheck('notification-server', 'notifications', false, $now),
            $this->incidentCheck($incidentLog, $now),
            ...$this->assuranceChecks($now),
        ];

        return $this->response('system', $checks, $incidentLog, $now);
    }

    public function getProjectStatus(int $projectId, ?\DateTimeImmutable $now = null): array
    {
        $now ??= new \DateTimeImmutable();
        $incidentLog = $this->recentIncidents($projectId, false, $now);
        $checks = [
            $this->projectCheck($projectId, $now),
            $this->storageCheck($now),
            $this->exportQueueCheck($projectId, $now),
            $this->heartbeatCheck('export-worker', 'exportWorker', false, $now),
            $this->heartbeatCheck('notification-server', 'notifications', false, $now),
            $this->incidentCheck($incidentLog, $now),
        ];

        return $this->response('project', $checks, $incidentLog, $now);
    }

    private function response(string $scope, array $checks, array $incidentLog, \DateTimeImmutable $now): array
    {
        return [
            'schemaVersion' => self::SCHEMA_VERSION,
            'scope' => $scope,
            'generatedAt' => $now->format(DATE_ATOM),
            'overall' => $this->overallState($checks),
            'checks' => array_values($checks),
            'incidentLog' => $incidentLog,
            'extensions' => array_map(
                static fn (string $id): array => [
                    'id' => $id,
                    'state' => 'unknown',
                    'required' => false,
                    'configured' => false,
                    'observedAt' => null,
                    'ageSeconds' => null,
                    'evidence' => 'not_configured',
                    'data' => [],
                ],
                ['searchIndex', 'iiif', 'researchAssistance'],
            ),
        ];
    }

    private function recentIncidents(?int $projectId, bool $includeProjectId, \DateTimeImmutable $now): array
    {
        if ($this->incidentStore === null) {
            return [
                'available' => false,
                'retentionDays' => OperationalIncidentStore::RETENTION_DAYS,
                'total' => 0,
                'truncated' => false,
                'items' => [],
            ];
        }
        try {
            $projection = $this->incidentStore->readRecent($projectId, 12, $now);
        } catch (\Throwable) {
            $projection = [
                'available' => false,
                'retentionDays' => OperationalIncidentStore::RETENTION_DAYS,
                'total' => 0,
                'truncated' => false,
                'items' => [],
            ];
        }

        $items = [];
        foreach ($projection['items'] ?? [] as $item) {
            if (!is_array($item) || !OperationalIncidentStore::isCorrelationId($item['correlationId'] ?? null)) {
                continue;
            }
            $safe = [
                'correlationId' => $item['correlationId'],
                'category' => $item['category'],
                'severity' => $item['severity'],
                'source' => $item['source'],
                'occurredAt' => $item['occurredAt'],
                'ageSeconds' => max(0, (int) ($item['ageSeconds'] ?? 0)),
            ];
            if ($includeProjectId && is_int($item['projectId'] ?? null) && $item['projectId'] > 0) {
                $safe['projectId'] = $item['projectId'];
            }
            $items[] = $safe;
        }

        return [
            'available' => ($projection['available'] ?? false) === true,
            'retentionDays' => OperationalIncidentStore::RETENTION_DAYS,
            'total' => max(0, (int) ($projection['total'] ?? 0)),
            'truncated' => ($projection['truncated'] ?? false) === true,
            'items' => $items,
        ];
    }

    private function incidentCheck(array $incidentLog, \DateTimeImmutable $now): array
    {
        $available = ($incidentLog['available'] ?? false) === true;
        $count = max(0, (int) ($incidentLog['total'] ?? 0));
        $state = !$available ? 'unknown' : ($count > 0 ? 'degraded' : 'healthy');

        return [
            'id' => 'recentIncidents',
            'state' => $state,
            'required' => true,
            'configured' => true,
            'observedAt' => $available ? $now->format(DATE_ATOM) : null,
            'ageSeconds' => $available ? 0 : null,
            'evidence' => $available ? 'live' : 'missing',
            'data' => [
                'count' => $count,
                'retentionDays' => OperationalIncidentStore::RETENTION_DAYS,
            ],
        ];
    }

    /** @return list<array> */
    private function assuranceChecks(\DateTimeImmutable $now): array
    {
        if ($this->assuranceEvidenceStore === null) {
            return array_map(
                static fn (string $id): array => [
                    'id' => $id,
                    'state' => 'unknown',
                    'required' => false,
                    'configured' => false,
                    'observedAt' => null,
                    'ageSeconds' => null,
                    'evidence' => 'not_configured',
                    'data' => [],
                ],
                ['backupEvidence', 'restoreDrillEvidence', 'mediaFixityEvidence'],
            );
        }
        try {
            return $this->assuranceEvidenceStore->checks($now);
        } catch (\Throwable) {
            return array_map(
                static fn (string $id): array => [
                    'id' => $id,
                    'state' => 'unknown',
                    'required' => false,
                    'configured' => true,
                    'observedAt' => null,
                    'ageSeconds' => null,
                    'evidence' => 'invalid',
                    'data' => [],
                ],
                ['backupEvidence', 'restoreDrillEvidence', 'mediaFixityEvidence'],
            );
        }
    }

    private function applicationCheck(\DateTimeImmutable $now): array
    {
        $release = basename($this->projectDirectory);
        if (preg_match('/^\d{8}T\d{6}Z-[0-9a-f]{12}$/', $release) !== 1) {
            $release = 'development';
        }

        return $this->liveCheck('application', 'healthy', true, $now, [
            'serviceVersion' => '0.6.0',
            'release' => $release,
            'environment' => in_array($this->environment, ['prod', 'test', 'dev'], true) ? $this->environment : 'other',
            'phpVersion' => PHP_MAJOR_VERSION.'.'.PHP_MINOR_VERSION,
        ]);
    }

    private function databaseCheck(\DateTimeImmutable $now): array
    {
        try {
            $connection = $this->doctrine->getConnection();
            $value = $connection->executeQuery('SELECT 1')->fetchOne();
            $state = (int) $value === 1 ? 'healthy' : 'unavailable';
        } catch (\Throwable) {
            $state = 'unavailable';
        }

        return $this->liveCheck('database', $state, true, $now);
    }

    private function projectCheck(int $projectId, \DateTimeImmutable $now): array
    {
        try {
            $connection = $this->doctrine->getConnection();
            $value = $connection->executeQuery(
                'SELECT 1 FROM ylproject WHERE id = ?',
                [$projectId],
            )->fetchOne();
            $state = (int) $value === 1 ? 'healthy' : 'unavailable';
        } catch (\Throwable) {
            $state = 'unavailable';
        }

        return $this->liveCheck('project', $state, true, $now);
    }

    private function storageCheck(\DateTimeImmutable $now): array
    {
        try {
            $directory = YendaStorageManager::getRepositoryLocation();
            if (!is_dir($directory) || !is_readable($directory)) {
                $state = 'unavailable';
            } elseif (!is_writable($directory)) {
                $state = 'degraded';
            } else {
                $state = 'healthy';
            }
        } catch (\Throwable) {
            $state = 'unavailable';
        }

        return $this->liveCheck('mediaStorage', $state, true, $now);
    }

    private function exportQueueCheck(?int $projectId, \DateTimeImmutable $now): array
    {
        try {
            $summary = $this->exportJobStore->summarize($projectId, $now);
        } catch (\Throwable) {
            $summary = [
                'available' => false,
                'counts' => ['queued' => 0, 'running' => 0, 'complete' => 0, 'failed' => 0, 'cancelled' => 0],
                'stalled' => 0,
                'latestUpdatedAt' => null,
            ];
        }
        $state = 'healthy';
        if (!$summary['available']) {
            $state = 'unavailable';
        } elseif ($summary['stalled'] > 0 || ($summary['counts']['failed'] ?? 0) > 0) {
            $state = 'degraded';
        }

        return $this->liveCheck('exportQueue', $state, true, $now, [
            'counts' => $summary['counts'],
            'stalled' => $summary['stalled'],
            'latestActivityAt' => $summary['latestUpdatedAt'],
        ]);
    }

    private function heartbeatCheck(
        string $component,
        string $checkId,
        bool $required,
        \DateTimeImmutable $now,
    ): array {
        try {
            $record = $this->heartbeatStore->read($component);
        } catch (\Throwable) {
            $record = null;
        }
        if ($record === null) {
            return [
                'id' => $checkId,
                'state' => 'unknown',
                'required' => $required,
                'configured' => true,
                'observedAt' => null,
                'ageSeconds' => null,
                'evidence' => 'missing',
                'data' => [],
            ];
        }

        $observedTimestamp = strtotime($record['observedAt']);
        $age = $observedTimestamp === false ? null : max(0, $now->getTimestamp() - $observedTimestamp);
        [$state, $evidence] = $checkId === 'notifications'
            ? $this->notificationHeartbeatState($record['state'], $age)
            : $this->workerHeartbeatState($record['state'], $age);

        return [
            'id' => $checkId,
            'state' => $state,
            'required' => $required,
            'configured' => true,
            'observedAt' => $record['observedAt'],
            'ageSeconds' => $age,
            'evidence' => $evidence,
            'data' => $record['metrics'],
        ];
    }

    /** @return array{string, string} */
    private function notificationHeartbeatState(string $heartbeatState, ?int $age): array
    {
        if ($age === null) {
            return ['unknown', 'invalid'];
        }
        if ($heartbeatState !== 'running') {
            return [in_array($heartbeatState, ['failed', 'stopped'], true) ? 'unavailable' : 'unknown', 'recent'];
        }
        if ($age <= 15) {
            return ['healthy', 'recent'];
        }
        if ($age <= 60) {
            return ['degraded', 'stale'];
        }

        return ['unavailable', 'stale'];
    }

    /** @return array{string, string} */
    private function workerHeartbeatState(string $heartbeatState, ?int $age): array
    {
        if ($age === null) {
            return ['unknown', 'invalid'];
        }
        if ($heartbeatState === 'running' && $age <= 30) {
            return ['healthy', 'recent'];
        }
        if ($heartbeatState === 'succeeded' && $age <= 86400) {
            return ['healthy', 'recent'];
        }
        if ($heartbeatState === 'failed' && $age <= 86400) {
            return ['degraded', 'recent'];
        }

        return ['unknown', 'stale'];
    }

    private function liveCheck(
        string $id,
        string $state,
        bool $required,
        \DateTimeImmutable $now,
        array $data = [],
    ): array {
        return [
            'id' => $id,
            'state' => $state,
            'required' => $required,
            'configured' => true,
            'observedAt' => $now->format(DATE_ATOM),
            'ageSeconds' => 0,
            'evidence' => 'live',
            'data' => $data,
        ];
    }

    private function overallState(array $checks): string
    {
        $severity = ['healthy' => 0, 'unknown' => 1, 'degraded' => 2, 'unavailable' => 3];
        $overall = 'healthy';
        foreach ($checks as $check) {
            if (($check['required'] ?? false) !== true) {
                continue;
            }
            $state = is_string($check['state'] ?? null) && isset($severity[$check['state']])
                ? $check['state']
                : 'unknown';
            if ($severity[$state] > $severity[$overall]) {
                $overall = $state;
            }
        }

        return $overall;
    }
}
