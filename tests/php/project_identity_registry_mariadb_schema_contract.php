<?php

declare(strict_types=1);

require dirname(__DIR__, 2).'/vendor/autoload.php';

use App\Service\ProjectIdentityRegistrySchema;
use Doctrine\DBAL\Connection;
use Doctrine\DBAL\Driver\PDO\MySQL\Driver as MySQLDriver;
use Doctrine\DBAL\DriverManager;
use Doctrine\DBAL\Platforms\AbstractPlatform;
use Doctrine\DBAL\Platforms\MariaDBPlatform;
use Doctrine\DBAL\Schema\AbstractSchemaManager;

$sqlite = DriverManager::getConnection(['driver' => 'pdo_sqlite', 'memory' => true]);
$sqlite->executeStatement('CREATE TABLE yenda_project_identity (id INTEGER PRIMARY KEY)');
$schemaManager = $sqlite->createSchemaManager();

$column = static fn (
    string $name,
    string $type,
    string $nullable,
    mixed $default,
    string $extra = '',
    ?string $charset = null,
    ?string $collation = null,
): array => [
    'COLUMN_NAME' => $name,
    'COLUMN_TYPE' => $type,
    'IS_NULLABLE' => $nullable,
    'COLUMN_DEFAULT' => $default,
    'EXTRA' => $extra,
    'CHARACTER_SET_NAME' => $charset,
    'COLLATION_NAME' => $collation,
];

$mariaDbColumns = [
    $column('id', 'bigint(20) unsigned', 'NO', null, 'auto_increment'),
    $column('schema_version', 'smallint(5) unsigned', 'NO', '1'),
    $column('project_uuid', 'binary(16)', 'NO', null),
    $column('local_project_id', 'bigint(20)', 'YES', 'NULL'),
    $column('provenance_kind', 'varchar(32)', 'NO', null, '', 'ascii', 'ascii_bin'),
    $column('source_project_uuid', 'binary(16)', 'YES', 'NULL'),
    $column('lifecycle_state', 'varchar(16)', 'NO', null, '', 'ascii', 'ascii_bin'),
    $column('created_at', 'bigint(20)', 'NO', null),
    $column('created_by_user_id', 'bigint(20)', 'YES', 'NULL'),
];

$newConnection = static fn (array $columns): Connection => new class($schemaManager, $columns) extends Connection {
    /** @param list<array<string, mixed>> $columns */
    public function __construct(
        private readonly AbstractSchemaManager $metadataSchemaManager,
        private readonly array $columns,
    ) {
        parent::__construct([], new MySQLDriver());
    }

    public function getDatabasePlatform(): AbstractPlatform
    {
        return new MariaDBPlatform();
    }

    public function createSchemaManager(): AbstractSchemaManager
    {
        return $this->metadataSchemaManager;
    }

    public function fetchAllAssociative(string $query, array $params = [], array $types = []): array
    {
        if (str_contains($query, 'information_schema.COLUMNS')) {
            return $this->columns;
        }

        if (str_contains($query, 'information_schema.STATISTICS')) {
            return [
                ['INDEX_NAME' => 'PRIMARY', 'NON_UNIQUE' => 0, 'COLUMNS_IN_INDEX' => 'id'],
                ['INDEX_NAME' => 'UNIQ_yenda_project_identity_uuid', 'NON_UNIQUE' => 0, 'COLUMNS_IN_INDEX' => 'project_uuid'],
                ['INDEX_NAME' => 'UNIQ_yenda_project_identity_local_project', 'NON_UNIQUE' => 0, 'COLUMNS_IN_INDEX' => 'local_project_id'],
                ['INDEX_NAME' => 'IDX_yenda_project_identity_source', 'NON_UNIQUE' => 1, 'COLUMNS_IN_INDEX' => 'source_project_uuid'],
            ];
        }

        throw new LogicException('Unexpected metadata query: '.$query);
    }

    public function fetchAssociative(string $query, array $params = [], array $types = []): array|false
    {
        if (str_contains($query, 'information_schema.TABLES')) {
            return ['ENGINE' => 'InnoDB', 'TABLE_COMMENT' => ProjectIdentityRegistrySchema::PROFILE];
        }

        throw new LogicException('Unexpected metadata query: '.$query);
    }

    public function fetchOne(string $query, array $params = [], array $types = []): mixed
    {
        if (str_contains($query, 'information_schema.REFERENTIAL_CONSTRAINTS')) {
            return 0;
        }

        throw new LogicException('Unexpected metadata query: '.$query);
    }
};

$mariaDbStatus = (new ProjectIdentityRegistrySchema($newConnection($mariaDbColumns)))->status();

$nativeNullColumns = array_map(static function (array $metadata): array {
    if ($metadata['COLUMN_DEFAULT'] === 'NULL') {
        $metadata['COLUMN_DEFAULT'] = null;
    }

    return $metadata;
}, $mariaDbColumns);
$nativeNullStatus = (new ProjectIdentityRegistrySchema($newConnection($nativeNullColumns)))->status();

$nonNullDefaultColumns = $mariaDbColumns;
$nonNullDefaultColumns[3]['COLUMN_DEFAULT'] = '0';
$nonNullDefaultStatus = (new ProjectIdentityRegistrySchema($newConnection($nonNullDefaultColumns)))->status();

$results = [
    'mariaDbStringNullDefaultsMatchProfile' => $mariaDbStatus['compatible'],
    'nativeNullDefaultsStillMatchProfile' => $nativeNullStatus['compatible'],
    'nonNullDefaultStillFailsClosed' => !$nonNullDefaultStatus['compatible']
        && in_array('Column local_project_id does not match profile v1.', $nonNullDefaultStatus['errors'], true),
];

$failed = array_keys(array_filter($results, static fn (bool $passed): bool => !$passed));
if ($failed !== []) {
    fwrite(STDERR, 'Failed MariaDB schema assertions: '.implode(', ', $failed).PHP_EOL);
    exit(1);
}

echo json_encode($results, JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES);
