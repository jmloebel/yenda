<?php

declare(strict_types=1);

namespace App\Service;

use Doctrine\DBAL\ArrayParameterType;
use Doctrine\DBAL\Connection;
use Doctrine\DBAL\Result;

/**
 * Scalar, project-scoped reads for the private live Presentation projection.
 * No method hydrates a Doctrine research entity or writes authoritative data.
 */
final class IiifLiveReadModel
{
    public const COLLECTION_MAX_QUERY_COUNT = 7;
    public const MANIFEST_MAX_QUERY_COUNT = 7;
    public const VIEW_MAX_QUERY_COUNT = 5;

    private int $lastQueryCount = 0;

    public function __construct(private readonly Connection $connection)
    {
    }

    /**
     * @return array{
     *   context:array<string,mixed>, objects:list<array<string,mixed>>,
     *   contents:list<array<string,mixed>>, titles:array<int,array<string,array<string,string>>>,
     *   trashIds:array<int,true>
     * }|null
     */
    public function collectionSnapshot(int $projectId): ?array
    {
        $this->lastQueryCount = 0;
        $context = $this->loadProjectContext($projectId, true);
        if ($context === null) {
            return null;
        }

        $objects = $this->query(
            <<<'SQL'
SELECT base.id, base.uuid, object_row.DEFAULTVIEW_id AS default_view_id, object_row.sortorder
FROM ylbase base
INNER JOIN ylobject object_row ON object_row.id = base.id
WHERE base.project_id = :project
ORDER BY base.id
SQL,
            ['project' => $projectId],
        )->fetchAllAssociative();

        $contents = $this->loadProjectObjectContents($projectId);
        $titles = $this->loadTitles($projectId, null, (string) $context['objectTitleField']);
        $trashIds = $this->loadTrashIds($projectId, null);

        return compact('context', 'objects', 'contents', 'titles', 'trashIds');
    }

    /**
     * @return array{
     *   context:array<string,mixed>, matches:list<array<string,mixed>>,
     *   contents:list<array<string,mixed>>, titles:array<int,array<string,array<string,string>>>,
     *   trashIds:array<int,true>
     * }|null
     */
    public function objectSnapshot(int $projectId, string $objectUuid): ?array
    {
        $this->lastQueryCount = 0;
        $context = $this->loadProjectContext($projectId, false);
        if ($context === null) {
            return null;
        }

        $matches = $this->query(
            <<<'SQL'
SELECT base.id, base.uuid, object_row.DEFAULTVIEW_id AS default_view_id, object_row.sortorder
FROM ylbase base
INNER JOIN ylobject object_row ON object_row.id = base.id
WHERE base.project_id = :project AND LOWER(base.uuid) = :uuid
ORDER BY base.id
SQL,
            ['project' => $projectId, 'uuid' => strtolower($objectUuid)],
        )->fetchAllAssociative();

        if (count($matches) !== 1 || !is_numeric($matches[0]['id'] ?? null)) {
            return [
                'context' => $context,
                'matches' => $matches,
                'contents' => [],
                'titles' => [],
                'trashIds' => [],
                'viewUuidCounts' => [],
            ];
        }

        $objectId = (int) $matches[0]['id'];
        $contents = $this->loadObjectContents($projectId, $objectId);
        $ids = [$objectId];
        foreach ($contents as $content) {
            if (is_numeric($content['content_id'] ?? null)) {
                $ids[] = (int) $content['content_id'];
            }
        }
        $ids = array_values(array_unique($ids));
        $titles = $this->loadTitles($projectId, $ids, (string) $context['objectTitleField']);
        $trashIds = $this->loadTrashIds($projectId, $ids);
        $viewUuidCounts = $this->loadViewUuidCounts($projectId, $contents);

        return compact('context', 'matches', 'contents', 'titles', 'trashIds', 'viewUuidCounts');
    }

    /**
     * @return array{
     *   context:array<string,mixed>, matches:list<array<string,mixed>>,
     *   titles:array<int,array<string,array<string,string>>>, trashIds:array<int,true>
     * }|null
     */
    public function viewSnapshot(int $projectId, string $viewUuid): ?array
    {
        $this->lastQueryCount = 0;
        $context = $this->loadProjectContext($projectId, false);
        if ($context === null) {
            return null;
        }

        $matches = $this->query(
            <<<'SQL'
SELECT view_base.id, view_base.uuid, view_base.project_id AS view_project_id,
       view.width, view.height, view.hash, view.filename,
       content.OBJECT_id AS object_id, object_row.id AS valid_object_id,
       object_base.project_id AS object_project_id
FROM ylbase view_base
INNER JOIN ylview view ON view.id = view_base.id
INNER JOIN ylobjectcontent content ON content.id = view.id
LEFT JOIN ylbase object_base ON object_base.id = content.OBJECT_id
LEFT JOIN ylobject object_row ON object_row.id = content.OBJECT_id
WHERE view_base.project_id = :project AND LOWER(view_base.uuid) = :uuid
ORDER BY view_base.id
SQL,
            ['project' => $projectId, 'uuid' => strtolower($viewUuid)],
        )->fetchAllAssociative();

        if (count($matches) !== 1 || !is_numeric($matches[0]['id'] ?? null)) {
            return [
                'context' => $context,
                'matches' => $matches,
                'titles' => [],
                'trashIds' => [],
            ];
        }

        $viewId = (int) $matches[0]['id'];
        $objectId = is_numeric($matches[0]['object_id'] ?? null) ? (int) $matches[0]['object_id'] : 0;
        $ids = array_values(array_filter([$viewId, $objectId], static fn (int $id): bool => $id > 0));
        $titles = $this->loadTitles($projectId, [$viewId], (string) $context['objectTitleField']);
        $trashIds = $this->loadTrashIds($projectId, $ids);

        return compact('context', 'matches', 'titles', 'trashIds');
    }

    public function lastQueryCount(): int
    {
        return $this->lastQueryCount;
    }

    /** @return array<string,mixed>|null */
    private function loadProjectContext(int $projectId, bool $includeProjectTitles): ?array
    {
        $project = $this->query(
            <<<'SQL'
SELECT project_row.id, project_row.STARTOBJECT_id AS start_object_id,
       default_language.languageid AS default_language,
       title_preference.value AS object_title_field
FROM ylproject project_row
LEFT JOIN yllanguage default_language ON default_language.id = project_row.DEFAULTLANGUAGE_id
LEFT JOIN ylpreference title_preference
       ON title_preference.PROJECT_id = project_row.id
      AND title_preference.keyname = :title_preference
WHERE project_row.id = :project
ORDER BY title_preference.id DESC
SQL,
            ['project' => $projectId, 'title_preference' => 'admin.preview.objectTitleField'],
        )->fetchAssociative();
        if ($project === false) {
            return null;
        }

        $languageRows = $this->query(
            'SELECT languageid FROM yllanguage WHERE project_id = :project ORDER BY id',
            ['project' => $projectId],
        )->fetchFirstColumn();
        $languages = [];
        foreach ($languageRows as $language) {
            $language = trim((string) $language);
            if ($language !== '' && !in_array($language, $languages, true)) {
                $languages[] = $language;
            }
        }

        $projectTitles = [];
        if ($includeProjectTitles) {
            $rows = $this->query(
                'SELECT languageid, title FROM ylprojectmetadata WHERE PROJECT_id = :project ORDER BY id',
                ['project' => $projectId],
            )->fetchAllAssociative();
            foreach ($rows as $row) {
                $language = trim((string) ($row['languageid'] ?? ''));
                if ($language !== '' && is_string($row['title'] ?? null)) {
                    $projectTitles[$language] = $row['title'];
                }
            }
        }

        $defaultLanguage = trim((string) ($project['default_language'] ?? ''));
        if ($defaultLanguage === '') {
            $defaultLanguage = $languages[0] ?? '';
        }
        $objectTitleField = trim((string) ($project['object_title_field'] ?? ''));
        if ($objectTitleField === '') {
            $objectTitleField = 'dc.title';
        }

        return [
            'projectId' => (int) $project['id'],
            'startObjectId' => is_numeric($project['start_object_id'] ?? null) ? (int) $project['start_object_id'] : 0,
            'defaultLanguage' => $defaultLanguage,
            'languages' => $languages,
            'objectTitleField' => $objectTitleField,
            'projectTitles' => $projectTitles,
        ];
    }

    /** @return list<array<string,mixed>> */
    private function loadProjectObjectContents(int $projectId): array
    {
        return $this->query(
            <<<'SQL'
SELECT content_base.id AS content_id, content_base.uuid AS content_uuid,
       content_base.base AS content_type, content_base.project_id AS content_project_id,
       content.OBJECT_id AS object_id, object_row.id AS valid_object_id,
       object_base.project_id AS object_project_id,
       view.width, view.height, view.hash, view.filename
FROM ylobjectcontent content
INNER JOIN ylbase content_base ON content_base.id = content.id
LEFT JOIN ylview view ON view.id = content.id
LEFT JOIN ylbase object_base ON object_base.id = content.OBJECT_id
LEFT JOIN ylobject object_row ON object_row.id = content.OBJECT_id
WHERE content_base.project_id = :project OR object_base.project_id = :project
ORDER BY content_base.id
SQL,
            ['project' => $projectId],
        )->fetchAllAssociative();
    }

    /** @return list<array<string,mixed>> */
    private function loadObjectContents(int $projectId, int $objectId): array
    {
        return $this->query(
            <<<'SQL'
SELECT content_base.id AS content_id, content_base.uuid AS content_uuid,
       content_base.base AS content_type, content_base.project_id AS content_project_id,
       content.OBJECT_id AS object_id, object_row.id AS valid_object_id,
       object_base.project_id AS object_project_id,
       view.width, view.height, view.hash, view.filename
FROM ylobjectcontent content
INNER JOIN ylbase content_base ON content_base.id = content.id
LEFT JOIN ylview view ON view.id = content.id
LEFT JOIN ylbase object_base ON object_base.id = content.OBJECT_id
LEFT JOIN ylobject object_row ON object_row.id = content.OBJECT_id
WHERE content.OBJECT_id = :object
  AND (content_base.project_id = :project OR object_base.project_id = :project)
ORDER BY content_base.id
SQL,
            ['project' => $projectId, 'object' => $objectId],
        )->fetchAllAssociative();
    }

    /**
     * @param list<int>|null $ownerIds
     * @return array<int,array<string,array<string,string>>>
     */
    private function loadTitles(int $projectId, ?array $ownerIds, string $objectTitleField): array
    {
        $parameters = [
            'project' => $projectId,
            'keys' => ['HIBase.title', 'dc.title'],
        ];
        $types = ['keys' => ArrayParameterType::STRING];
        if ($objectTitleField !== '' && !in_array($objectTitleField, $parameters['keys'], true)) {
            $parameters['keys'][] = $objectTitleField;
        }

        $sql = <<<'SQL'
SELECT record.OWNER_id AS owner_id, record.language, entry.keyname, entry.value
FROM ylflexmetadatarecord record
INNER JOIN ylbase owner ON owner.id = record.OWNER_id
INNER JOIN keyvaluepair entry ON entry.PARENT_id = record.id
WHERE owner.project_id = :project
  AND entry.keyname IN (:keys)
SQL;
        if ($ownerIds !== null) {
            if ($ownerIds === []) {
                return [];
            }
            $sql .= ' AND record.OWNER_id IN (:owners)';
            $parameters['owners'] = $ownerIds;
            $types['owners'] = ArrayParameterType::INTEGER;
        } else {
            $sql .= " AND owner.base IN ('YLObject', 'YLView')";
        }
        $sql .= ' ORDER BY record.OWNER_id, record.id, entry.id';

        $rows = $this->query($sql, $parameters, $types)->iterateAssociative();
        $titles = [];
        foreach ($rows as $row) {
            if (!is_numeric($row['owner_id'] ?? null)
                || !is_string($row['language'] ?? null)
                || !is_string($row['keyname'] ?? null)
            ) {
                continue;
            }
            $titles[(int) $row['owner_id']][trim($row['language'])][$row['keyname']] = (string) ($row['value'] ?? '');
        }

        return $titles;
    }

    /**
     * @param list<int>|null $contentIds
     * @return array<int,true>
     */
    private function loadTrashIds(int $projectId, ?array $contentIds): array
    {
        $parameters = ['project' => $projectId, 'trash_type' => 2];
        $types = [];
        $sql = <<<'SQL'
SELECT membership.contents_id
FROM ylgroup_ylbase membership
INNER JOIN ylgroup trash_group ON trash_group.id = membership.YLGroup_id
INNER JOIN ylbase trash_base ON trash_base.id = trash_group.id
WHERE trash_base.project_id = :project AND trash_group.type = :trash_type
SQL;
        if ($contentIds !== null) {
            if ($contentIds === []) {
                return [];
            }
            $sql .= ' AND membership.contents_id IN (:contents)';
            $parameters['contents'] = $contentIds;
            $types['contents'] = ArrayParameterType::INTEGER;
        }

        $ids = [];
        foreach ($this->query($sql, $parameters, $types)->fetchFirstColumn() as $id) {
            if (is_numeric($id)) {
                $ids[(int) $id] = true;
            }
        }

        return $ids;
    }

    /**
     * @param list<array<string,mixed>> $contents
     * @return array<string,int>
     */
    private function loadViewUuidCounts(int $projectId, array $contents): array
    {
        $uuids = [];
        foreach ($contents as $content) {
            if (($content['content_type'] ?? null) !== 'YLView'
                || (int) ($content['content_project_id'] ?? 0) !== $projectId
            ) {
                continue;
            }
            $uuid = strtolower(trim((string) ($content['content_uuid'] ?? '')));
            if ($uuid !== '') {
                $uuids[$uuid] = $uuid;
            }
        }
        if ($uuids === []) {
            // Keep the direct Manifest query count at its documented upper
            // bound only when there are candidate Views to disambiguate.
            return [];
        }

        $rows = $this->query(
            <<<'SQL'
SELECT LOWER(base.uuid) AS normalized_uuid, COUNT(*) AS amount
FROM ylbase base
INNER JOIN ylview view ON view.id = base.id
WHERE base.project_id = :project AND LOWER(base.uuid) IN (:uuids)
GROUP BY LOWER(base.uuid)
SQL,
            ['project' => $projectId, 'uuids' => array_values($uuids)],
            ['uuids' => ArrayParameterType::STRING],
        )->fetchAllAssociative();
        $counts = [];
        foreach ($rows as $row) {
            if (is_string($row['normalized_uuid'] ?? null) && is_numeric($row['amount'] ?? null)) {
                $counts[strtolower($row['normalized_uuid'])] = (int) $row['amount'];
            }
        }

        return $counts;
    }

    /** @param array<string,mixed> $parameters @param array<string,mixed> $types */
    private function query(string $sql, array $parameters = [], array $types = []): Result
    {
        ++$this->lastQueryCount;

        return $this->connection->executeQuery($sql, $parameters, $types);
    }
}
