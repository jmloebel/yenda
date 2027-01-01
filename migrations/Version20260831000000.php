<?php

declare(strict_types=1);

namespace DoctrineMigrations;

use App\Migration\DockerAutomaticMigration;
use Doctrine\DBAL\Schema\Schema;
use Doctrine\Migrations\AbstractMigration;

/** Establishes the first versioned Docker upgrade baseline without changing legacy research tables. */
final class Version20260831000000 extends AbstractMigration implements DockerAutomaticMigration
{
    public function getDescription(): string
    {
        return 'Record the Yenda Docker schema lifecycle baseline; no research or legacy schema mutation.';
    }

    public function isBackwardCompatible(): bool
    {
        return true;
    }

    public function up(Schema $schema): void
    {
        // The reviewed base and additive v1 profiles predate Doctrine migration
        // custody. They are installed and verified by their exact installers;
        // this no-op version gives all later Docker upgrades one durable origin.
    }

    public function down(Schema $schema): void
    {
        // A baseline marker has no schema operation to reverse.
    }
}
