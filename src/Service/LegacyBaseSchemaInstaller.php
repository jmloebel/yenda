<?php

declare(strict_types=1);

namespace App\Service;

use Doctrine\DBAL\Platforms\AbstractMySQLPlatform;
use Doctrine\ORM\EntityManagerInterface;
use Doctrine\ORM\Tools\SchemaTool;
use Symfony\Component\DependencyInjection\Attribute\Autowire;

/** Explicit empty-database installer; it is never invoked by web or startup. */
final class LegacyBaseSchemaInstaller
{
    public const PROFILE = 'yenda-legacy-doctrine-mysql-v1';

    public function __construct(
        private readonly EntityManagerInterface $entityManager,
        #[Autowire('%kernel.project_dir%/resources/schema/yenda-legacy-v1.mysql.sql')]
        private readonly string $schemaFile,
    ) {}

    /** @return array{state: 'empty'|'partial'|'complete'|'incompatible', tables: list<string>, missing: list<string>, unknown: list<string>, synchronized: bool} */
    public function inspect(): array
    {
        $this->assertPlatform();
        $connection = $this->entityManager->getConnection();
        $configuration = $connection->getConfiguration();
        $previousFilter = $configuration->getSchemaAssetsFilter();
        $actual = $this->actualTables();
        sort($actual, SORT_STRING);
        $expected = $this->expectedTables();
        $missing = array_values(array_diff($expected, $actual));
        $unknown = array_values(array_diff($actual, $expected, DockerSchemaExtensionInstaller::tables(), [DockerDoctrineMigrationRunner::METADATA_TABLE]));
        if ($actual === []) {
            return ['state' => 'empty', 'tables' => [], 'missing' => $expected, 'unknown' => [], 'synchronized' => false];
        }
        if ($missing !== [] || $unknown !== []) {
            return [
                'state' => $unknown === [] ? 'partial' : 'incompatible',
                'tables' => $actual,
                'missing' => $missing,
                'unknown' => $unknown,
                'synchronized' => false,
            ];
        }
        // Compare only the authoritative ORM tables. The additive registries
        // and migration history have their own exact validators; including them
        // here would make SchemaTool propose dropping legitimate non-ORM tables.
        try {
            $configuration->setSchemaAssetsFilter(static fn (string $name): bool => in_array(strtolower($name), $expected, true));
            $synchronized = $this->schemaTool()->getUpdateSchemaSql($this->metadata()) === [];
        } finally {
            $configuration->setSchemaAssetsFilter($previousFilter);
        }

        return [
            'state' => $synchronized ? 'complete' : 'incompatible',
            'tables' => $actual,
            'missing' => [],
            'unknown' => [],
            'synchronized' => $synchronized,
        ];
    }

    public function install(): void
    {
        if ($this->inspect()['state'] !== 'empty') {
            throw new \DomainException('The canonical base schema can only be installed into an empty database.');
        }
        foreach ($this->statements() as $statement) {
            $this->entityManager->getConnection()->executeStatement($statement);
        }
        if ($this->inspect()['state'] !== 'complete') {
            throw new \RuntimeException('The installed canonical base schema did not pass structural validation.');
        }
    }

    /**
     * Remove only this installer's known, still-empty objects after a failed
     * brand-new attempt. Any unknown object or row makes cleanup refuse.
     */
    public function cleanupEmptyAttempt(): bool
    {
        $connection = $this->entityManager->getConnection();
        $actual = $this->actualTables();
        $expected = $this->expectedTables();
        if (array_diff($actual, $expected) !== []) { return false; }
        foreach ($actual as $table) {
            if ((int) $connection->fetchOne('SELECT COUNT(*) FROM `'.$table.'`') !== 0) {
                return false;
            }
        }
        try {
            $connection->executeStatement('SET FOREIGN_KEY_CHECKS = 0');
            foreach (array_reverse($actual) as $table) {
                $connection->executeStatement('DROP TABLE `'.$table.'`');
            }
        } catch (\Throwable) {
            return false;
        } finally {
            try { $connection->executeStatement('SET FOREIGN_KEY_CHECKS = 1'); } catch (\Throwable) {}
        }

        return $this->inspect()['state'] === 'empty';
    }

    public function fingerprint(): string
    {
        $schema = $this->schemaContents();

        return hash('sha256', str_replace("\r\n", "\n", trim($schema)."\n"));
    }

    /** @return list<string> */
    public function expectedTables(): array
    {
        preg_match_all('/^CREATE TABLE ([a-zA-Z0-9_]+) /m', $this->schemaContents(), $matches);
        $tables = array_map('strtolower', $matches[1] ?? []);
        sort($tables, SORT_STRING);
        if (count($tables) !== 22 || count(array_unique($tables)) !== 22) {
            throw new \RuntimeException('Canonical legacy schema package has an invalid table inventory.');
        }

        return $tables;
    }

    /** @return list<string> */
    private function statements(): array
    {
        $statements = preg_split('/;\s*(?:\n|$)/', trim($this->schemaContents()));
        if (!is_array($statements)) { throw new \RuntimeException('Canonical legacy schema package could not be parsed.'); }
        $statements = array_values(array_filter(array_map('trim', $statements), static fn (string $sql): bool => $sql !== ''));
        if (count($statements) < 40) {
            throw new \RuntimeException('Canonical legacy schema package is incomplete.');
        }

        return $statements;
    }

    private function schemaContents(): string
    {
        if (!is_file($this->schemaFile) || !is_readable($this->schemaFile) || filesize($this->schemaFile) > 128_000) {
            throw new \RuntimeException('Canonical legacy schema package is unavailable.');
        }
        $schema = file_get_contents($this->schemaFile);
        if (!is_string($schema) || $schema === '') {
            throw new \RuntimeException('Canonical legacy schema package is empty.');
        }

        return $schema;
    }

    private function assertPlatform(): void
    {
        if (!$this->entityManager->getConnection()->getDatabasePlatform() instanceof AbstractMySQLPlatform) {
            throw new \RuntimeException('The canonical Docker base schema requires MySQL/MariaDB.');
        }
    }

    /** Inventory cannot hide an unknown/non-empty table behind a caller filter. @return list<string> */
    private function actualTables(): array
    {
        $connection = $this->entityManager->getConnection();
        $configuration = $connection->getConfiguration();
        $previousFilter = $configuration->getSchemaAssetsFilter();
        try {
            $configuration->setSchemaAssetsFilter(static fn (): bool => true);
            return array_map('strtolower', $connection->createSchemaManager()->listTableNames());
        } finally {
            $configuration->setSchemaAssetsFilter($previousFilter);
        }
    }

    /** @return list<\Doctrine\ORM\Mapping\ClassMetadata<object>> */
    private function metadata(): array
    {
        return $this->entityManager->getMetadataFactory()->getAllMetadata();
    }

    private function schemaTool(): SchemaTool
    {
        return new SchemaTool($this->entityManager);
    }
}
