<?php

declare(strict_types=1);

namespace App\Service;

use App\Entity\legacy\YLFlexMetadataSet;
use App\Entity\legacy\YLFlexMetadataTemplate;
use App\Entity\legacy\YLProject;
use Doctrine\DBAL\ArrayParameterType;
use Doctrine\DBAL\Connection;
use Doctrine\ORM\EntityManagerInterface;

/**
 * Applies the Java template/field fan-out contract without hydrating every
 * object and metadata record in a project. Schema and object metadata always
 * change in the same transaction.
 */
final class LegacyTemplateLifecycle
{
    private const BATCH_SIZE = 500;

    /**
     * @param list<YLFlexMetadataSet> $entries
     */
    public function addTemplate(
        EntityManagerInterface $entityManager,
        YLProject $project,
        YLFlexMetadataTemplate $template,
        array $entries,
    ): void {
        $connection = $entityManager->getConnection();

        try {
            $connection->beginTransaction();
            $project->getTemplates()->add($template);
            $entityManager->persist($template);
            $entityManager->persist($project);
            $entityManager->flush();

            foreach ($entries as $entry) {
                $entry->setTemplate($template);
                $entityManager->persist($entry);
                $entityManager->flush();
                $template->addEntry($entry);
            }

            $entityManager->persist($template);
            $entityManager->flush();
            $this->addTemplateFieldsToObjects($connection, $project->getId(), $template);
            $connection->commit();
        } catch (\Throwable $exception) {
            $this->rollbackAndClear($entityManager, $connection);

            throw $exception;
        }
    }

    public function removeTemplate(
        EntityManagerInterface $entityManager,
        YLProject $project,
        YLFlexMetadataTemplate $template,
    ): void {
        $connection = $entityManager->getConnection();

        try {
            $connection->beginTransaction();
            $this->deleteObjectFields(
                $connection,
                $project->getId(),
                $template->getNamespacePrefix().'.',
                true,
            );
            $project->getTemplates()->removeElement($template);
            $entityManager->remove($template);
            $entityManager->persist($project);
            $entityManager->flush();
            $connection->commit();
        } catch (\Throwable $exception) {
            $this->rollbackAndClear($entityManager, $connection);

            throw $exception;
        }
    }

    public function addSet(
        EntityManagerInterface $entityManager,
        YLProject $project,
        YLFlexMetadataTemplate $template,
        YLFlexMetadataSet $set,
    ): void {
        $connection = $entityManager->getConnection();

        try {
            $connection->beginTransaction();
            $entityManager->persist($set);
            $entityManager->flush();
            $template->addEntry($set);
            $entityManager->persist($template);
            $entityManager->persist($project);
            $entityManager->flush();
            $this->addFieldToExistingObjectRecords(
                $connection,
                $project->getId(),
                $template->getNamespacePrefix().'.'.$set->getTagname(),
            );
            $connection->commit();
        } catch (\Throwable $exception) {
            $this->rollbackAndClear($entityManager, $connection);

            throw $exception;
        }
    }

    public function removeSet(
        EntityManagerInterface $entityManager,
        YLProject $project,
        YLFlexMetadataTemplate $template,
        YLFlexMetadataSet $set,
    ): void {
        $connection = $entityManager->getConnection();

        try {
            $connection->beginTransaction();
            $this->deleteObjectFields(
                $connection,
                $project->getId(),
                $template->getNamespacePrefix().'.'.$set->getTagname(),
                false,
            );
            $template->removeEntry($set);
            $entityManager->remove($set);
            $entityManager->persist($template);
            $entityManager->persist($project);
            $entityManager->flush();
            $connection->commit();
        } catch (\Throwable $exception) {
            $this->rollbackAndClear($entityManager, $connection);

            throw $exception;
        }
    }

    private function addTemplateFieldsToObjects(
        Connection $connection,
        int $projectId,
        YLFlexMetadataTemplate $template,
    ): void {
        $fields = [];
        foreach ($template->getEntries() as $entry) {
            if ($entry instanceof YLFlexMetadataSet) {
                $fields[] = $template->getNamespacePrefix().'.'.$entry->getTagname();
            }
        }

        $languages = array_values(array_filter(
            $connection->fetchFirstColumn(
                'SELECT languageid FROM yllanguage WHERE project_id = :projectID ORDER BY id',
                ['projectID' => $projectId],
            ),
            static fn (mixed $language): bool => is_string($language),
        ));
        if ($languages === []) {
            return;
        }

        $lastObjectId = 0;
        do {
            $objectIds = array_map(
                'intval',
                $connection->fetchFirstColumn(
                    <<<'SQL'
SELECT b.id
FROM ylbase b
WHERE b.project_id = :projectID
  AND b.base = 'YLObject'
  AND b.id > :lastObjectID
ORDER BY b.id
LIMIT 500
SQL,
                    [
                        'projectID' => $projectId,
                        'lastObjectID' => $lastObjectId,
                    ],
                ),
            );
            if ($objectIds === []) {
                break;
            }
            $lastObjectId = max($objectIds);

            $recordsByOwnerAndLanguage = [];
            foreach ($connection->executeQuery(
                <<<'SQL'
SELECT r.id AS record_id, r.OWNER_id AS owner_id, r.language
FROM ylflexmetadatarecord r
WHERE r.OWNER_id IN (?)
  AND r.language IN (?)
ORDER BY r.id
SQL,
                [$objectIds, $languages],
                [ArrayParameterType::INTEGER, ArrayParameterType::STRING],
            )->fetchAllAssociative() as $record) {
                $ownerId = isset($record['owner_id']) && is_numeric($record['owner_id']) ? (int) $record['owner_id'] : 0;
                $language = $record['language'] ?? null;
                $recordId = isset($record['record_id']) && is_numeric($record['record_id']) ? (int) $record['record_id'] : 0;
                if ($ownerId > 0 && is_string($language) && in_array($language, $languages, true) && $recordId > 0) {
                    // MetadataHelper keeps the last matching record if legacy
                    // data contains duplicates, so preserve that behavior.
                    $recordsByOwnerAndLanguage[$ownerId][$language] = $recordId;
                }
            }

            foreach ($objectIds as $objectId) {
                foreach ($languages as $language) {
                    $recordId = $recordsByOwnerAndLanguage[$objectId][$language] ?? null;
                    if (!is_int($recordId)) {
                        $connection->insert('ylflexmetadatarecord', [
                            'language' => $language,
                            'OWNER_id' => $objectId,
                        ]);
                        $generatedId = $connection->lastInsertId();
                        if (!is_numeric($generatedId) || (int) $generatedId <= 0) {
                            throw new \RuntimeException('Could not resolve the generated metadata record identifier.');
                        }
                        $recordId = (int) $generatedId;
                    }

                    foreach ($fields as $field) {
                        $this->insertField($connection, $recordId, $field);
                    }
                }
            }
        } while (count($objectIds) === self::BATCH_SIZE);
    }

    private function addFieldToExistingObjectRecords(
        Connection $connection,
        int $projectId,
        string $field,
    ): void {
        $languages = array_values(array_filter(
            $connection->fetchFirstColumn(
                'SELECT languageid FROM yllanguage WHERE project_id = :projectID ORDER BY id',
                ['projectID' => $projectId],
            ),
            static fn (mixed $language): bool => is_string($language),
        ));
        if ($languages === []) {
            return;
        }

        $lastObjectId = 0;
        do {
            $objectIds = array_map(
                'intval',
                $connection->fetchFirstColumn(
                    <<<'SQL'
SELECT b.id
FROM ylbase b
WHERE b.project_id = :projectID
  AND b.base = 'YLObject'
  AND b.id > :lastObjectID
ORDER BY b.id
LIMIT 500
SQL,
                    [
                        'projectID' => $projectId,
                        'lastObjectID' => $lastObjectId,
                    ],
                ),
            );
            if ($objectIds === []) {
                break;
            }
            $lastObjectId = max($objectIds);

            $recordsByOwnerAndLanguage = [];
            foreach ($connection->executeQuery(
                <<<'SQL'
SELECT r.id AS record_id, r.OWNER_id AS owner_id, r.language
FROM ylflexmetadatarecord r
WHERE r.OWNER_id IN (?)
  AND r.language IN (?)
ORDER BY r.id
SQL,
                [$objectIds, $languages],
                [ArrayParameterType::INTEGER, ArrayParameterType::STRING],
            )->fetchAllAssociative() as $record) {
                $ownerId = isset($record['owner_id']) && is_numeric($record['owner_id']) ? (int) $record['owner_id'] : 0;
                $language = $record['language'] ?? null;
                $recordId = isset($record['record_id']) && is_numeric($record['record_id']) ? (int) $record['record_id'] : 0;
                if ($ownerId > 0 && is_string($language) && in_array($language, $languages, true) && $recordId > 0) {
                    $recordsByOwnerAndLanguage[$ownerId][$language] = $recordId;
                }
            }

            foreach ($recordsByOwnerAndLanguage as $recordsByLanguage) {
                foreach ($recordsByLanguage as $recordId) {
                    $this->insertField($connection, $recordId, $field);
                }
            }
        } while (count($objectIds) === self::BATCH_SIZE);
    }

    private function deleteObjectFields(
        Connection $connection,
        int $projectId,
        string $field,
        bool $prefixMatch,
    ): void {
        $lastKeyValueId = 0;
        do {
            $rows = $connection->fetchAllAssociative(
                <<<'SQL'
SELECT kv.id AS key_value_id, kv.keyname
FROM keyvaluepair kv
INNER JOIN ylflexmetadatarecord r ON r.id = kv.PARENT_id
INNER JOIN ylbase b ON b.id = r.OWNER_id
WHERE b.project_id = :projectID
  AND b.base = 'YLObject'
  AND kv.id > :lastKeyValueID
ORDER BY kv.id
LIMIT 500
SQL,
                [
                    'projectID' => $projectId,
                    'lastKeyValueID' => $lastKeyValueId,
                ],
            );
            if ($rows === []) {
                break;
            }

            $keyValueIds = [];
            foreach ($rows as $row) {
                $keyValueId = isset($row['key_value_id']) && is_numeric($row['key_value_id'])
                    ? (int) $row['key_value_id']
                    : 0;
                if ($keyValueId <= 0) {
                    continue;
                }
                $lastKeyValueId = $keyValueId;
                $keyName = $row['keyname'] ?? null;
                if (!is_string($keyName)) {
                    continue;
                }
                if (($prefixMatch && str_starts_with($keyName, $field)) || (!$prefixMatch && $keyName === $field)) {
                    $keyValueIds[] = $keyValueId;
                }
            }

            if ($keyValueIds !== []) {
                $connection->executeStatement(
                    'DELETE FROM keyvaluepair WHERE id IN (?)',
                    [$keyValueIds],
                    [ArrayParameterType::INTEGER],
                );
            }
        } while (count($rows) === self::BATCH_SIZE);
    }

    private function insertField(Connection $connection, int $recordId, string $field): void
    {
        $connection->insert('keyvaluepair', [
            'keyname' => $field,
            'value' => '',
            'PARENT_id' => $recordId,
        ]);
    }

    private function rollbackAndClear(EntityManagerInterface $entityManager, Connection $connection): void
    {
        if ($connection->isTransactionActive()) {
            $connection->rollBack();
        }
        $entityManager->clear();
    }
}
