<?php

declare(strict_types=1);

namespace App\Service;

use Doctrine\DBAL\Connection;
use Symfony\Component\DependencyInjection\Attribute\Autowire;

final class ResearchAssistanceRegistryReadiness
{
    public function __construct(
        private readonly ResearchAssistanceRegistrySchema $schema,
        private readonly Connection $connection,
        #[Autowire('%env(bool:YENDA_RESEARCH_ASSISTANCE_ENABLED)%')]
        private readonly bool $enabled,
    ) {}

    public function isEnabled(): bool { return $this->enabled; }

    /**
     * Inspect only the additive registry contract, independently of the feature
     * gate. Project deletion needs this so disabling assistance cannot leave
     * provenance rows orphaned behind an authoritative Project deletion.
     *
     * @return array{installed:bool,compatible:bool,errors:list<string>,profile:string}
     */
    public function schemaStatus(): array
    {
        return $this->schema->status();
    }

    /** @return array{ok:bool,enabled:bool,message:string} */
    public function check(): array
    {
        if (!$this->enabled) return ['ok'=>true,'enabled'=>false,'message'=>'disabled; additive assistance schema is not required'];
        $status = $this->schema->status();
        if (!$status['compatible']) return ['ok'=>false,'enabled'=>true,'message'=>implode(' ', $status['errors'])];
        try {
            $invalid = (int) $this->connection->fetchOne(
                'SELECT COUNT(*) FROM '.ResearchAssistanceRegistrySchema::PROJECT_TASK.' WHERE schema_version <> :version OR NOT ((task_code = :polygonTask AND provider_profile_id = :polygonProfile) OR (task_code = :transcriptionTask AND provider_profile_id = :transcriptionProfile) OR (task_code = :metadataTask AND provider_profile_id = :metadataProfile))',
                ['version'=>1,'polygonTask'=>ResearchAssistanceRegistry::TASK,'polygonProfile'=>ResearchAssistanceRegistry::PROFILE,'transcriptionTask'=>ResearchAssistanceRegistry::TRANSCRIPTION_TASK,'transcriptionProfile'=>ResearchAssistanceRegistry::TRANSCRIPTION_PROFILE,'metadataTask'=>ResearchAssistanceRegistry::METADATA_TASK,'metadataProfile'=>ResearchAssistanceRegistry::METADATA_PROFILE],
            );
            $invalid += (int) $this->connection->fetchOne(
                'SELECT COUNT(*) FROM '.ResearchAssistanceRegistrySchema::SUGGESTION.' WHERE schema_version <> :version OR NOT ((task_code = :polygonTask AND provider_class = :polygonProvider AND provider_profile_id = :polygonProfile) OR (task_code = :transcriptionTask AND provider_class = :transcriptionProvider AND provider_profile_id = :transcriptionProfile) OR (task_code = :metadataTask AND provider_class = :metadataProvider AND provider_profile_id = :metadataProfile)) OR LENGTH(suggestion_uuid) <> 16 OR LENGTH(generator_digest) <> 32 OR LENGTH(source_uuid) <> 16 OR LENGTH(source_fingerprint) <> 32 OR LENGTH(target_uuid) <> 16 OR LENGTH(target_before_fingerprint) <> 32 OR LENGTH(proposal_digest) <> 32 OR lifecycle_state NOT IN (:requested,:running,:ready,:adopted,:applied,:rejected,:failed,:cancelled,:expired,:stale)',
                ['version'=>1,'polygonTask'=>ResearchAssistanceRegistry::TASK,'polygonProvider'=>'browser-local','polygonProfile'=>ResearchAssistanceRegistry::PROFILE,'transcriptionTask'=>ResearchAssistanceRegistry::TRANSCRIPTION_TASK,'transcriptionProvider'=>'self-hosted-worker','transcriptionProfile'=>ResearchAssistanceRegistry::TRANSCRIPTION_PROFILE,'metadataTask'=>ResearchAssistanceRegistry::METADATA_TASK,'metadataProvider'=>'self-hosted-worker','metadataProfile'=>ResearchAssistanceRegistry::METADATA_PROFILE,'requested'=>'REQUESTED','running'=>'RUNNING','ready'=>'READY','adopted'=>'ADOPTED_TO_DRAFT','applied'=>'APPLIED','rejected'=>'REJECTED','failed'=>'FAILED','cancelled'=>'CANCELLED','expired'=>'EXPIRED','stale'=>'STALE'],
            );
        } catch (\Throwable $exception) {
            return ['ok'=>false,'enabled'=>true,'message'=>'Research assistance consistency inspection failed: '.$exception->getMessage()];
        }
        return ['ok'=>$invalid === 0,'enabled'=>true,'message'=>$invalid === 0 ? ResearchAssistanceRegistrySchema::PROFILE.' installed and internally consistent (private suggestions only)' : sprintf('%s contains %d invalid row(s).', ResearchAssistanceRegistrySchema::PROFILE, $invalid)];
    }

    public function assertReady(): void
    {
        if (!$this->enabled) throw ResearchAssistanceException::disabled();
        if (!$this->check()['ok']) throw ResearchAssistanceException::unavailable();
    }
}
