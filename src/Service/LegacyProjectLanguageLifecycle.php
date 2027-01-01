<?php

declare(strict_types=1);

namespace App\Service;

use App\Entity\legacy\YLLanguage;
use App\Entity\legacy\YLProject;
use App\Entity\legacy\YLProjectMetadata;
use Doctrine\DBAL\ArrayParameterType;
use Doctrine\DBAL\Connection;
use Doctrine\ORM\EntityManagerInterface;

/**
 * Applies the Java project-language contract without hydrating the complete
 * project content graph. All database and metadata changes share one commit.
 */
final class LegacyProjectLanguageLifecycle
{
    private const BATCH_SIZE = 500;

    public function addLanguage(
        EntityManagerInterface $entityManager,
        YLProject $project,
        string $language,
    ): YLLanguage {
        $newLanguage = new YLLanguage($language);
        $newLanguage->setProject($project);
        $project->getLanguages()->add($newLanguage);

        $projectMetadata = new YLProjectMetadata($language, '', $project);
        $project->getMetadata()->add($projectMetadata);

        $connection = $entityManager->getConnection();
        try {
            $connection->beginTransaction();
            $entityManager->persist($newLanguage);
            $entityManager->persist($projectMetadata);
            $entityManager->persist($project);
            $entityManager->flush();

            $this->createContentMetadata($connection, $project->getId(), $language);
            $connection->commit();
        } catch (\Throwable $exception) {
            if ($connection->isTransactionActive()) {
                $connection->rollBack();
            }
            $entityManager->clear();

            throw $exception;
        }

        return $newLanguage;
    }

    public function removeLanguage(
        EntityManagerInterface $entityManager,
        YLProject $project,
        YLLanguage $language,
    ): void {
        $connection = $entityManager->getConnection();
        try {
            $connection->beginTransaction();

            foreach ($project->getMetadata() as $projectMetadata) {
                if (!$projectMetadata instanceof YLProjectMetadata
                    || strcasecmp($projectMetadata->getLanguageID(), $language->getLanguageId()) !== 0) {
                    continue;
                }

                $project->getMetadata()->removeElement($projectMetadata);
                $entityManager->remove($projectMetadata);
            }

            do {
                $recordIds = array_map(
                    'intval',
                    $connection->fetchFirstColumn(
                        <<<'SQL'
SELECT r.id
FROM ylflexmetadatarecord r
INNER JOIN ylbase b ON b.id = r.OWNER_id
WHERE b.project_id = :projectID
  AND LOWER(r.language) = LOWER(:language)
  AND b.base <> 'YLURL'
  AND b.base <> 'YLLightTable'
ORDER BY r.id
LIMIT 500
SQL,
                        [
                            'projectID' => $project->getId(),
                            'language' => $language->getLanguageId(),
                        ],
                    ),
                );
                if ($recordIds === []) {
                    break;
                }
                $connection->executeStatement(
                    'DELETE FROM keyvaluepair WHERE PARENT_id IN (?)',
                    [$recordIds],
                    [ArrayParameterType::INTEGER],
                );
                $connection->executeStatement(
                    'DELETE FROM ylflexmetadatarecord WHERE id IN (?)',
                    [$recordIds],
                    [ArrayParameterType::INTEGER],
                );
            } while (count($recordIds) === self::BATCH_SIZE);

            $project->getLanguages()->removeElement($language);
            $entityManager->remove($language);
            $entityManager->persist($project);
            $entityManager->flush();
            $connection->commit();
        } catch (\Throwable $exception) {
            if ($connection->isTransactionActive()) {
                $connection->rollBack();
            }
            $entityManager->clear();

            throw $exception;
        }
    }

    private function createContentMetadata(Connection $connection, int $projectId, string $language): void
    {
        $objectFields = [];
        foreach ($connection->fetchAllAssociative(
            <<<'SQL'
SELECT t.namespaceprefix, s.tagname
FROM ylflexmetadatatemplate t
INNER JOIN ylflexmetadataset s ON s.TEMPLATE_id = t.id
WHERE t.PROJECT_id = :projectID
ORDER BY t.id, s.id
SQL,
            ['projectID' => $projectId],
        ) as $field) {
            $namespacePrefix = $field['namespaceprefix'] ?? null;
            $tagName = $field['tagname'] ?? null;
            if (!is_string($namespacePrefix) || !is_string($tagName) || $namespacePrefix === 'HIBase') {
                continue;
            }
            $objectFields[] = $namespacePrefix.'.'.$tagName;
        }

        $lastBaseId = 0;
        do {
            $bases = $connection->fetchAllAssociative(
                <<<'SQL'
SELECT b.id, b.base
FROM ylbase b
WHERE b.project_id = :projectID
  AND b.id > :lastBaseID
  AND NOT EXISTS (
      SELECT 1
      FROM ylflexmetadatarecord r
      WHERE r.OWNER_id = b.id
        AND LOWER(r.language) = LOWER(:language)
  )
ORDER BY b.id
LIMIT 500
SQL,
                [
                    'projectID' => $projectId,
                    'lastBaseID' => $lastBaseId,
                    'language' => $language,
                ],
            );
            foreach ($bases as $base) {
                $baseId = isset($base['id']) && is_numeric($base['id']) ? (int) $base['id'] : 0;
                $baseType = $base['base'] ?? null;
                if ($baseId <= 0) {
                    continue;
                }
                $lastBaseId = $baseId;
                if (!is_string($baseType)) {
                    continue;
                }

                $fields = match ($baseType) {
                    'YLGroup', 'YLLayer' => ['HIBase.title', 'HIBase.comment'],
                    'YLInscription', 'YLText' => ['HIBase.title', 'HIBase.content'],
                    'YLView' => ['HIBase.title', 'HIBase.source', 'HIBase.comment'],
                    'YLObject' => $objectFields,
                    'YLURL', 'YLLightTable' => null,
                    default => [],
                };
                if ($fields === null) {
                    continue;
                }

                $connection->insert('ylflexmetadatarecord', [
                    'language' => $language,
                    'OWNER_id' => $baseId,
                ]);
                $recordId = $connection->lastInsertId();
                if (!is_numeric($recordId) || (int) $recordId <= 0) {
                    throw new \RuntimeException('Could not resolve the generated metadata record identifier.');
                }

                foreach ($fields as $field) {
                    $connection->insert('keyvaluepair', [
                        'keyname' => $field,
                        'value' => '',
                        'PARENT_id' => (int) $recordId,
                    ]);
                }
            }
        } while (count($bases) === self::BATCH_SIZE);
    }
}
