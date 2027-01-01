<?php

declare(strict_types=1);

namespace App\Service;

use Symfony\Component\DependencyInjection\Attribute\Autowire;

/** Validated, immutable compatibility statement embedded in each Docker image. */
final class DockerReleaseContract
{
    /** @var array<string, mixed>|null */
    private ?array $contract = null;

    public function __construct(
        #[Autowire('%kernel.project_dir%/resources/docker/release-contract-v1.json')]
        private readonly string $path,
    ) {}

    /** @return array<string, mixed> */
    public function read(): array
    {
        if ($this->contract !== null) {
            return $this->contract;
        }
        if (!is_file($this->path) || is_link($this->path) || !is_readable($this->path) || filesize($this->path) > 32_768) {
            throw new \RuntimeException('The embedded Docker release contract is unavailable.');
        }
        try {
            $contract = json_decode((string) file_get_contents($this->path), true, 32, JSON_THROW_ON_ERROR);
        } catch (\JsonException $exception) {
            throw new \RuntimeException('The embedded Docker release contract is malformed.', 0, $exception);
        }
        $schema = is_array($contract['legacySchema'] ?? null) ? $contract['legacySchema'] : [];
        $floor = is_array($contract['rollbackFloor'] ?? null) ? $contract['rollbackFloor'] : [];
        $automaticSchema = is_array($contract['automaticSchema'] ?? null) ? $contract['automaticSchema'] : [];
        if (!is_array($contract)
            || ($contract['profile'] ?? null) !== 'yenda-docker-release-contract-v1'
            || ($contract['version'] ?? null) !== YendaReleaseVersion::VERSION
            || ($contract['build'] ?? null) !== YendaReleaseVersion::BUILD
            || ($contract['installationProfile'] ?? null) !== DockerInstallationStateStore::PROFILE
            || ($schema['profile'] ?? null) !== LegacyBaseSchemaInstaller::PROFILE
            || preg_match('/^[0-9a-f]{64}$/D', (string) ($schema['fingerprint'] ?? '')) !== 1
            || !is_array($contract['readableInstalledReleases'] ?? null)
            || !$this->validRelease($floor)
            || ($automaticSchema['profile'] ?? null) !== DockerSchemaExtensionInstaller::PROFILE
            || preg_match('/^DoctrineMigrations\\\\Version\d{14}$/D', (string) ($automaticSchema['doctrineLatest'] ?? '')) !== 1
            || !is_bool($automaticSchema['changesPersistentStructures'] ?? null)
            || ($automaticSchema['backwardReadable'] ?? null) !== true
            || !array_key_exists('persistentUpgrade', $contract)
            || ($contract['persistentUpgrade'] ?? null) !== null
        ) {
            throw new \RuntimeException('The embedded Docker release contract failed validation.');
        }
        foreach ($contract['readableInstalledReleases'] as $release) {
            if (!is_array($release)
                || preg_match('/^\d+\.\d+\.\d+$/D', (string) ($release['version'] ?? '')) !== 1
                || !is_int($release['minimumBuild'] ?? null)
                || !is_int($release['maximumBuild'] ?? null)
                || $release['minimumBuild'] < 1
                || $release['maximumBuild'] < $release['minimumBuild']
            ) {
                throw new \RuntimeException('The Docker readable-release inventory is invalid.');
            }
        }
        $this->contract = $contract;

        return $contract;
    }

    public function accepts(string $version, int $build): bool
    {
        foreach ($this->read()['readableInstalledReleases'] as $release) {
            if ($release['version'] === $version && $build >= $release['minimumBuild'] && $build <= $release['maximumBuild']) {
                return true;
            }
        }

        return false;
    }

    /** @return array{version: string, build: int} */
    public function target(): array
    {
        $contract = $this->read();
        return ['version' => (string) $contract['version'], 'build' => (int) $contract['build']];
    }

    /** @return array{profile: string, fingerprint: string} */
    public function schema(): array
    {
        /** @var array{profile: string, fingerprint: string} $schema */
        $schema = $this->read()['legacySchema'];
        return $schema;
    }

    public function needsPersistentUpgrade(): bool
    {
        return $this->read()['persistentUpgrade'] !== null;
    }

    /** @return array{profile:string,doctrineLatest:string,changesPersistentStructures:bool,backwardReadable:bool} */
    public function automaticSchema(): array
    {
        /** @var array{profile:string,doctrineLatest:string,changesPersistentStructures:bool,backwardReadable:bool} $plan */
        $plan = $this->read()['automaticSchema'];
        return $plan;
    }

    /** @param array<string, mixed> $release */
    private function validRelease(array $release): bool
    {
        return preg_match('/^\d+\.\d+\.\d+$/D', (string) ($release['version'] ?? '')) === 1
            && is_int($release['build'] ?? null)
            && $release['build'] > 0;
    }
}
