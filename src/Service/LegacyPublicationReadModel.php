<?php

namespace App\Service;

use App\Entity\legacy\GroupTypes;
use Doctrine\DBAL\ArrayParameterType;
use Doctrine\DBAL\Connection;

/**
 * Supplies the small, read-only parts of a legacy project needed while a
 * publication is bootstrapped.
 *
 * These queries deliberately bypass ORM entity hydration. YLProject points at
 * polymorphic legacy entities, so loading it solely to inspect a preference or
 * foreign-key ID can otherwise pull a large object graph into Doctrine's
 * UnitOfWork before publication data is even assembled.
 */
final class LegacyPublicationReadModel
{
    private const PUBLICATION_PREFERENCES = [
        'admin.preview.objectTitleField',
        'admin.publication.token',
        'groupSortOrder',
        'templateSortOrder',
    ];

    public function __construct(private readonly Connection $connection)
    {
    }

    /**
     * @return array{projectId: int, value: ?string}|null
     */
    public function findPreference(int $projectId, string $key): ?array
    {
        $query = $this->connection->createQueryBuilder()
            ->select('p.id AS project_id', 'preference.value AS preference_value')
            ->from('ylproject', 'p')
            ->leftJoin(
                'p',
                'ylpreference',
                'preference',
                'preference.PROJECT_id = p.id AND preference.keyname = :preference_key'
            )
            ->where('p.id = :project_id')
            ->orderBy('preference.id', 'ASC')
            ->setMaxResults(1)
            ->setParameter('project_id', $projectId)
            ->setParameter('preference_key', $key);

        $row = $query->executeQuery()->fetchAssociative();
        if ($row === false) {
            return null;
        }

        return [
            'projectId' => (int) $row['project_id'],
            'value' => is_string($row['preference_value']) ? $row['preference_value'] : null,
        ];
    }

    /**
     * @return array{
     *     projectId: int,
     *     startObjectId: int,
     *     defaultLanguage: ?string,
     *     languages: list<string>,
     *     titles: array<string, string>,
     *     preferences: array<string, string>
     * }|null
     */
    public function findProjectContext(int $projectId): ?array
    {
        $project = $this->connection->createQueryBuilder()
            ->select(
                'p.id AS project_id',
                'p.STARTOBJECT_id AS start_object_id',
                'default_language.languageid AS default_language'
            )
            ->from('ylproject', 'p')
            ->leftJoin('p', 'yllanguage', 'default_language', 'default_language.id = p.DEFAULTLANGUAGE_id')
            ->where('p.id = :project_id')
            ->setParameter('project_id', $projectId)
            ->executeQuery()
            ->fetchAssociative();

        if ($project === false) {
            return null;
        }

        $languageRows = $this->connection->createQueryBuilder()
            ->select('language.languageid')
            ->from('yllanguage', 'language')
            ->where('language.project_id = :project_id')
            ->orderBy('language.id', 'ASC')
            ->setParameter('project_id', $projectId)
            ->executeQuery()
            ->fetchFirstColumn();

        $titleRows = $this->connection->createQueryBuilder()
            ->select('metadata.languageid', 'metadata.title')
            ->from('ylprojectmetadata', 'metadata')
            ->where('metadata.PROJECT_id = :project_id')
            ->orderBy('metadata.id', 'ASC')
            ->setParameter('project_id', $projectId)
            ->executeQuery()
            ->fetchAllAssociative();

        $preferenceRows = $this->connection->createQueryBuilder()
            ->select('preference.keyname', 'preference.value')
            ->from('ylpreference', 'preference')
            ->where('preference.PROJECT_id = :project_id')
            ->andWhere('preference.keyname IN (:preference_keys)')
            ->orderBy('preference.id', 'ASC')
            ->setParameter('project_id', $projectId)
            ->setParameter('preference_keys', self::PUBLICATION_PREFERENCES, ArrayParameterType::STRING)
            ->executeQuery()
            ->fetchAllAssociative();

        $titles = [];
        foreach ($titleRows as $row) {
            if (is_string($row['languageid']) && is_string($row['title'])) {
                $titles[$row['languageid']] = $row['title'];
            }
        }

        $preferences = [];
        foreach ($preferenceRows as $row) {
            if (
                is_string($row['keyname'])
                && is_string($row['value'])
                && !array_key_exists($row['keyname'], $preferences)
            ) {
                $preferences[$row['keyname']] = $row['value'];
            }
        }

        return [
            'projectId' => (int) $project['project_id'],
            'startObjectId' => is_numeric($project['start_object_id']) ? (int) $project['start_object_id'] : 0,
            'defaultLanguage' => is_string($project['default_language']) ? $project['default_language'] : null,
            'languages' => array_values(array_filter($languageRows, 'is_string')),
            'titles' => $titles,
            'preferences' => $preferences,
        ];
    }

    /**
     * @param list<int> $groupIds
     * @return array<int, list<int>>
     */
    public function findGroupContentIds(array $groupIds): array
    {
        if ($groupIds === []) {
            return [];
        }

        $rows = $this->connection->createQueryBuilder()
            ->select('membership.YLGroup_id AS group_id', 'membership.contents_id AS content_id')
            ->from('ylgroup_ylbase', 'membership')
            ->where('membership.YLGroup_id IN (:group_ids)')
            ->setParameter('group_ids', $groupIds, ArrayParameterType::INTEGER)
            ->executeQuery()
            ->fetchAllAssociative();

        $contents = [];
        foreach ($rows as $row) {
            if (!is_numeric($row['group_id']) || !is_numeric($row['content_id'])) {
                continue;
            }

            $contents[(int) $row['group_id']][] = (int) $row['content_id'];
        }

        return $contents;
    }

    /** @return list<int> */
    public function findTrashedContentIds(int $projectId): array
    {
        return array_map('intval', $this->connection->createQueryBuilder()
            ->select('membership.contents_id')
            ->from('ylgroup_ylbase', 'membership')
            ->innerJoin('membership', 'ylgroup', 'g', 'g.id = membership.YLGroup_id')
            ->innerJoin('g', 'ylbase', 'b', 'b.id = g.id')
            ->where('b.project_id = :project')->andWhere('g.type = :trash')
            ->setParameter('project', $projectId)->setParameter('trash', GroupTypes::HIGROUP_TRASH->value)
            ->executeQuery()->fetchFirstColumn());
    }

    /**
     * Builds the serializer-compatible metadata shape without registering one
     * Doctrine entity for every metadata record and key/value pair.
     *
     * @return array<int, list<array{
     *     id: int,
     *     language: string,
     *     contents: list<array{id: int, key: string, value: string}>
     * }>>
     */
    public function findMetadataByOwner(int $projectId): array
    {
        $result = $this->connection->createQueryBuilder()
            ->select(
                'record.OWNER_id AS owner_id',
                'record.id AS record_id',
                'record.language',
                'entry.id AS entry_id',
                'entry.keyname AS entry_key',
                'entry.value AS entry_value'
            )
            ->from('ylflexmetadatarecord', 'record')
            ->innerJoin('record', 'ylbase', 'owner', 'owner.id = record.OWNER_id')
            ->leftJoin('record', 'keyvaluepair', 'entry', 'entry.PARENT_id = record.id')
            ->where('owner.project_id = :project_id')
            ->orderBy('record.id', 'ASC')
            ->addOrderBy('entry.id', 'ASC')
            ->setParameter('project_id', $projectId)
            ->executeQuery();

        $metadata = [];
        $currentRecordId = null;
        $currentOwnerId = null;
        $currentRecordIndex = null;

        foreach ($result->iterateAssociative() as $row) {
            if (!is_numeric($row['owner_id']) || !is_numeric($row['record_id']) || !is_string($row['language'])) {
                continue;
            }

            $ownerId = (int) $row['owner_id'];
            $recordId = (int) $row['record_id'];
            if ($recordId !== $currentRecordId) {
                $metadata[$ownerId][] = [
                    'id' => $recordId,
                    'language' => $row['language'],
                    'contents' => [],
                ];
                $currentRecordId = $recordId;
                $currentOwnerId = $ownerId;
                $currentRecordIndex = array_key_last($metadata[$ownerId]);
            }

            if (
                $currentOwnerId === null
                || $currentRecordIndex === null
                || !is_numeric($row['entry_id'])
                || !is_string($row['entry_key'])
                || !is_string($row['entry_value'])
            ) {
                continue;
            }

            $metadata[$currentOwnerId][$currentRecordIndex]['contents'][] = [
                'id' => (int) $row['entry_id'],
                'key' => $row['entry_key'],
                'value' => $row['entry_value'],
            ];
        }

        return $metadata;
    }
}
