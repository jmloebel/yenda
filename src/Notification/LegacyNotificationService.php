<?php

namespace App\Notification;

use App\Entity\legacy\GroupTypes;
use App\Entity\legacy\YLBase;
use App\Entity\legacy\YLGroup;
use App\Entity\legacy\YLLayer;
use App\Entity\legacy\YLLightTable;
use App\Entity\legacy\YLObject;
use App\Entity\legacy\YLObjectContent;
use App\Entity\legacy\YLURL;
use App\Entity\legacy\YLUser;
use App\Entity\legacy\YLView;
use App\Security\BrowserNotificationTokenStore;
use App\Security\LegacyCredentialAuthenticator;
use App\util\MetadataHelper;
use Psr\Log\LoggerInterface;
use Symfony\Component\DependencyInjection\Attribute\Autowire;
use Symfony\Component\Serializer\SerializerInterface;

final class LegacyNotificationService
{
    private const OUTBOX_TTL_SECONDS = 300;

    private const ENTITY_DESCRIPTOR_TYPE = 'legacy-entity';

    private readonly string $outboxDirectory;

    private readonly ?BrowserNotificationTokenStore $browserNotificationTokens;

    public function __construct(
        private readonly LegacyCredentialAuthenticator $credentialAuthenticator,
        private readonly SerializerInterface $serializer,
        private readonly LoggerInterface $logger,
        #[Autowire('%kernel.project_dir%')]
        string $projectDir,
        ?BrowserNotificationTokenStore $browserNotificationTokens = null,
    ) {
        $this->outboxDirectory = $projectDir . '/var/legacy-notifications/outbox';
        $this->browserNotificationTokens = $browserNotificationTokens;
    }

    public function notifyUserAction(?YLUser $dbUser, string $action, int $projectId, mixed $data = null): void
    {
        if (!$dbUser instanceof YLUser || $action === '' || $projectId <= 0) {
            return;
        }

        $this->queuePayload(
            $this->createPayload(LegacyNotificationUser::fromEntity($dbUser), $action, $projectId, $data)
        );
    }

    public function createPayload(LegacyNotificationUser $user, string $message, int $projectId, mixed $data = null): array
    {
        $payload = [
            'from' => $user->toArray(),
            'timestamp' => $this->createTimestamp(),
            'message' => $message,
            'projectID' => $projectId,
        ];

        if ($data !== null) {
            $payload['data'] = $this->normalizeData($data);
        }

        return $payload;
    }

    public function encodePayload(array $payload): string
    {
        return json_encode($payload, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_THROW_ON_ERROR);
    }

    /**
     * Build the compact, stable entity reference used by browser notifications.
     *
     * Notification payloads must remain useful after the entity was deleted and
     * must not serialize a complete Doctrine graph merely to name one element.
     *
     * @return array<string, int|string>
     */
    public function describeEntity(YLBase $base): array
    {
        $descriptor = [
            '_type' => self::ENTITY_DESCRIPTOR_TYPE,
            'schemaVersion' => 1,
            'id' => $base->getId(),
            'uuid' => $base->getUUID(),
            'base' => $base->getBase(),
            'projectID' => $base->getProjectID(),
            'label' => $this->resolveEntityLabel($base),
        ];

        if ($base instanceof YLObjectContent) {
            $descriptor['relatedID'] = $base->getObject()->getId();
        } elseif ($base instanceof YLLayer && $base->hasView()) {
            $descriptor['relatedID'] = $base->getView()->getId();
        }

        if ($base instanceof YLGroup) {
            $descriptor['groupType'] = match ($base->getType()) {
                GroupTypes::HIGROUP_IMPORT => 'import',
                GroupTypes::HIGROUP_TRASH => 'trash',
                GroupTypes::HIGROUP_TAG => 'tag',
                default => 'regular',
            };
        }

        return $descriptor;
    }

    public function validateCredentials(?string $credentials, string $clientIdentifier = 'websocket-unknown'): ?YLUser
    {
        if (is_string($credentials) && str_starts_with($credentials, 'session:')) {
            return $this->browserNotificationTokens?->resolve(substr($credentials, strlen('session:')));
        }
        if ($credentials === null || substr_count($credentials, ':') === 0) {
            return $this->credentialAuthenticator->authenticate('', '', $clientIdentifier)->user;
        }

        [$username, $password] = explode(':', $credentials, 2);
        return $this->credentialAuthenticator->authenticate($username, $password, $clientIdentifier)->user;
    }

    public function readQueuedPayloads(int $notBeforeTimestamp, array $processedFiles = []): array
    {
        $this->ensureOutboxDirectory();

        $events = [];
        $files = glob($this->outboxDirectory . '/*.json') ?: [];
        sort($files, SORT_STRING);

        foreach ($files as $filePath) {
            $fileName = basename($filePath);
            if (isset($processedFiles[$fileName])) {
                continue;
            }

            $timestamp = $this->extractTimestampFromFileName($fileName);
            if ($timestamp === null || $timestamp < $notBeforeTimestamp) {
                continue;
            }

            $contents = @file_get_contents($filePath);
            if (!is_string($contents) || $contents === '') {
                continue;
            }

            try {
                $payload = json_decode($contents, true, 512, JSON_THROW_ON_ERROR);
            } catch (\JsonException $exception) {
                $this->logger->warning('Skipping malformed legacy notification event.', [
                    'file' => $fileName,
                    'exception' => $exception->getMessage(),
                ]);

                continue;
            }

            if (!is_array($payload) || !isset($payload['message'], $payload['projectID'], $payload['from'])) {
                continue;
            }

            $events[] = [
                'file' => $fileName,
                'payload' => $payload,
            ];
        }

        return $events;
    }

    public function cleanupOutbox(int $ttlSeconds = self::OUTBOX_TTL_SECONDS): void
    {
        $this->ensureOutboxDirectory();

        $cutoff = $this->createTimestamp() - ($ttlSeconds * 1000);
        foreach (glob($this->outboxDirectory . '/*.json') ?: [] as $filePath) {
            $timestamp = $this->extractTimestampFromFileName(basename($filePath));
            if ($timestamp !== null && $timestamp < $cutoff) {
                @unlink($filePath);
            }
        }
    }

    public function createTimestamp(): int
    {
        return (int) floor(microtime(true) * 1000);
    }

    public function getOutboxDirectory(): string
    {
        return $this->outboxDirectory;
    }

    private function queuePayload(array $payload): void
    {
        $this->ensureOutboxDirectory();

        $fileName = sprintf('%013d-%s.json', $payload['timestamp'] ?? $this->createTimestamp(), bin2hex(random_bytes(6)));
        $targetPath = $this->outboxDirectory . '/' . $fileName;
        $tempPath = tempnam($this->outboxDirectory, 'legacy-notification-');

        if ($tempPath === false) {
            $this->logger->warning('Could not allocate temporary file for legacy notification payload.');

            return;
        }

        try {
            file_put_contents($tempPath, $this->encodePayload($payload), LOCK_EX);
            rename($tempPath, $targetPath);
            $this->cleanupOutbox();
        } catch (\Throwable $exception) {
            @unlink($tempPath);
            $this->logger->warning('Failed to spool legacy notification payload.', [
                'exception' => $exception->getMessage(),
                'message' => $payload['message'] ?? null,
                'projectID' => $payload['projectID'] ?? null,
            ]);
        }
    }

    private function normalizeData(mixed $data): mixed
    {
        if ($data === null || is_scalar($data)) {
            return $data;
        }

        if ($data instanceof LegacyNotificationUser) {
            return $data->toArray();
        }

        if ($data instanceof YLBase) {
            try {
                return $this->describeEntity($data);
            } catch (\Throwable $exception) {
                $this->logger->warning('Failed to describe legacy notification entity.', [
                    'exception' => $exception->getMessage(),
                    'type' => get_debug_type($data),
                ]);

                return [
                    '_type' => self::ENTITY_DESCRIPTOR_TYPE,
                    'schemaVersion' => 1,
                    'id' => $data->getId(),
                    'base' => $data->getBase(),
                ];
            }
        }

        if (is_array($data)) {
            $normalized = [];
            foreach ($data as $key => $value) {
                $normalized[$key] = $this->normalizeData($value);
            }

            return $normalized;
        }

        try {
            $json = $this->serializer->serialize($data, 'json', [
                'skip_null_values' => true,
                'circular_reference_handler' => static function (object $object): mixed {
                    if (method_exists($object, 'getUUID')) {
                        return $object->getUUID();
                    }

                    if (method_exists($object, 'getId')) {
                        return $object->getId();
                    }

                    return spl_object_id($object);
                },
            ]);

            return json_decode($json, true, 512, JSON_THROW_ON_ERROR);
        } catch (\Throwable $exception) {
            $this->logger->warning('Failed to normalize legacy notification payload data.', [
                'exception' => $exception->getMessage(),
                'type' => get_debug_type($data),
            ]);

            if (is_object($data) && method_exists($data, 'getId')) {
                return ['id' => $data->getId()];
            }

            return null;
        }
    }

    private function resolveEntityLabel(YLBase $base): string
    {
        $label = null;
        if ($base instanceof YLURL) {
            $label = trim($base->getTitle()) !== '' ? $base->getTitle() : $base->getUrl();
        } elseif ($base instanceof YLLightTable) {
            $label = $base->getTitle();
        } else {
            try {
                $record = MetadataHelper::getDefaultMetadataRecord(
                    $base,
                    $base->getProject()->getDefaultLanguage(),
                );
                if ($record !== null) {
                    $label = $record->findValue('HIBase', 'title');
                    if (($label === null || trim((string) $label) === '') && $base instanceof YLObject) {
                        $label = $record->findValue('dc', 'title');
                    }
                }
            } catch (\Throwable) {
                // UUID and type remain reliable fallbacks for repaired legacy rows.
            }
        }

        if (($label === null || trim((string) $label) === '') && $base instanceof YLView) {
            $label = $base->getFilename();
        }
        if ($label === null || trim((string) $label) === '') {
            $label = $base->getUUID();
        }

        $label = html_entity_decode(strip_tags((string) $label), ENT_QUOTES | ENT_HTML5, 'UTF-8');
        $label = preg_replace('/\s+/u', ' ', trim($label)) ?? trim($label);
        if ($label === '') {
            $label = '#'.$base->getId();
        }

        return function_exists('mb_substr') ? mb_substr($label, 0, 256) : substr($label, 0, 256);
    }

    private function ensureOutboxDirectory(): void
    {
        if (!is_dir($this->outboxDirectory)) {
            mkdir($this->outboxDirectory, 0777, true);
        }
    }

    private function extractTimestampFromFileName(string $fileName): ?int
    {
        $prefix = strstr($fileName, '-', true);

        return $prefix !== false && ctype_digit($prefix) ? (int) $prefix : null;
    }

}
