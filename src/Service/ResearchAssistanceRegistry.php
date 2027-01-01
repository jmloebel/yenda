<?php

declare(strict_types=1);

namespace App\Service;

use Doctrine\DBAL\Connection;
use Doctrine\DBAL\ParameterType;
use Ramsey\Uuid\Uuid;

/** Private, bounded registry and atomic adoption handshakes for reviewed assistance. */
final class ResearchAssistanceRegistry
{
    public const TASK = 'polygon';
    public const PROFILE = 'browser-local-polygon-v1';
    public const POLICY = 'human-review-polygon-v1';
    public const TRANSCRIPTION_TASK = 'transcription';
    public const TRANSCRIPTION_PROFILE = 'tesseract-5-fast-deu-eng-v1';
    public const TRANSCRIPTION_POLICY = 'human-review-transcription-v1';
    public const METADATA_TASK = 'metadata-value';
    public const METADATA_PROFILE = 'local-evidence-extraction-v1';
    public const METADATA_POLICY = 'human-review-metadata-value-v1';
    public const ADOPTION_HEADER = 'X-Yenda-Assistance-Adoption';
    private const SUGGESTION_TTL_MS = 604800000;
    private const ADOPTION_TTL_MS = 900000;
    private const TRANSCRIPTION_REQUEST_TTL_MS = 3600000;
    private const TRANSCRIPTION_MAX_SCALARS = 32768;
    private const TRANSCRIPTION_MAX_BYTES = 131072;
    private const LEGACY_RICH_TEXT_MAX_BYTES = 128000;
    private const METADATA_MAX_SCALARS = 8192;
    private const METADATA_MAX_BYTES = 32768;
    private const OCR_LANGUAGES = ['de'=>'deu','en'=>'eng'];

    /** @var array<string,array{name:string,version:string,digest:string}> */
    private const GENERATORS = [
        'mediapipe-magic-touch-v1' => [
            'name' => 'mediapipe-magic-touch',
            'version' => 'float32-1',
            'digest' => 'e24338a717c1b7ad8d159666677ef400babb7f33b8ad60c4d96db4ecf694cd25',
        ],
        'yenda-color-region-v1' => [
            'name' => 'yenda-color-region',
            'version' => '1',
            'digest' => '240446114642a1a005d73b0ac7d74368ac7e1c9d9d476337b5cf22dd6dc2e97c',
        ],
    ];

    public function __construct(
        private readonly Connection $connection,
        private readonly ResearchAssistanceRegistryReadiness $readiness,
        private readonly ResearchAssistanceAuthorization $authorization,
        private readonly ResearchAssistanceFingerprint $fingerprints,
        private readonly ResearchAssistancePolygonValidator $polygons,
    ) {}

    /** @return array{available:bool,enabled:bool,task:string,providerProfile:string,canConfigure:bool} */
    public function configuration(int $projectId, int $actor): array
    {
        $this->authorization->assertCanView($projectId, $actor);
        $canConfigure = true;
        try { $this->authorization->assertCanConfigure($projectId, $actor); } catch (ResearchAssistanceException) { $canConfigure = false; }
        $check = $this->readiness->check();
        if (!$check['enabled'] || !$check['ok']) return ['available'=>false,'enabled'=>false,'task'=>self::TASK,'providerProfile'=>self::PROFILE,'canConfigure'=>$canConfigure];
        $enabled = (int) $this->connection->fetchOne('SELECT COUNT(*) FROM '.ResearchAssistanceRegistrySchema::PROJECT_TASK.' WHERE project_id = :project AND task_code = :task AND provider_profile_id = :profile', ['project'=>$projectId,'task'=>self::TASK,'profile'=>self::PROFILE]) === 1;
        return ['available'=>true,'enabled'=>$enabled,'task'=>self::TASK,'providerProfile'=>self::PROFILE,'canConfigure'=>$canConfigure];
    }

    /** @return array{available:bool,enabled:bool,task:string,providerProfile:string,canConfigure:bool} */
    public function configure(int $projectId, int $actor, bool $enabled): array
    {
        $this->configureTask($projectId,$actor,$enabled,self::TASK,self::PROFILE);
        return $this->configuration($projectId, $actor);
    }

    /** @return array{available:bool,enabled:bool,task:string,providerProfile:string,canConfigure:bool,languages:list<string>} */
    public function transcriptionConfiguration(int $projectId, int $actor): array
    {
        $base = $this->taskConfiguration($projectId,$actor,self::TRANSCRIPTION_TASK,self::TRANSCRIPTION_PROFILE);
        return $base + ['languages'=>array_keys(self::OCR_LANGUAGES)];
    }

    /** @return array{available:bool,enabled:bool,task:string,providerProfile:string,canConfigure:bool,languages:list<string>} */
    public function configureTranscription(int $projectId,int $actor,bool $enabled): array
    {
        $this->configureTask($projectId,$actor,$enabled,self::TRANSCRIPTION_TASK,self::TRANSCRIPTION_PROFILE);
        return $this->transcriptionConfiguration($projectId,$actor);
    }

    /** @return array{available:bool,enabled:bool,task:string,providerProfile:string,canConfigure:bool,kind:string} */
    public function metadataConfiguration(int $projectId,int $actor): array
    {
        return $this->taskConfiguration($projectId,$actor,self::METADATA_TASK,self::METADATA_PROFILE)
            + ['kind'=>'extractive'];
    }

    /** @return array{available:bool,enabled:bool,task:string,providerProfile:string,canConfigure:bool,kind:string} */
    public function configureMetadata(int $projectId,int $actor,bool $enabled): array
    {
        $this->configureTask($projectId,$actor,$enabled,self::METADATA_TASK,self::METADATA_PROFILE);
        return $this->metadataConfiguration($projectId,$actor);
    }

    private function configureTask(int $projectId,int $actor,bool $enabled,string $task,string $profile): void
    {
        $this->authorization->assertCanConfigure($projectId, $actor);
        $this->readiness->assertReady();
        $this->connection->transactional(function () use ($projectId, $actor, $enabled, $task, $profile): void {
            $now = $this->now();
            $exists = (int) $this->connection->fetchOne(
                'SELECT COUNT(*) FROM '.ResearchAssistanceRegistrySchema::PROJECT_TASK.' WHERE project_id = :project AND task_code = :task'.$this->forUpdate(),
                ['project'=>$projectId,'task'=>$task],
            );
            if ($enabled) {
                if ($exists === 0) {
                    $this->connection->insert(ResearchAssistanceRegistrySchema::PROJECT_TASK, ['project_id'=>$projectId,'task_code'=>$task,'schema_version'=>1,'provider_profile_id'=>$profile,'enabled_at'=>$now,'enabled_by_user_id'=>$actor,'updated_at'=>$now,'updated_by_user_id'=>$actor]);
                } else {
                    $this->connection->update(ResearchAssistanceRegistrySchema::PROJECT_TASK, ['provider_profile_id'=>$profile,'updated_at'=>$now,'updated_by_user_id'=>$actor], ['project_id'=>$projectId,'task_code'=>$task]);
                }
                return;
            }

            $active = $this->connection->fetchAllAssociative(
                'SELECT * FROM '.ResearchAssistanceRegistrySchema::SUGGESTION.' WHERE project_id = :project AND task_code = :task AND lifecycle_state IN (:requested,:running,:ready,:adopted)'.$this->forUpdate(),
                ['project'=>$projectId,'task'=>$task,'requested'=>'REQUESTED','running'=>'RUNNING','ready'=>'READY','adopted'=>'ADOPTED_TO_DRAFT'],
            );
            foreach ($active as $row) {
                $this->transition($row, 'CANCELLED', $actor, 'project_disabled');
            }
            $this->connection->delete(ResearchAssistanceRegistrySchema::PROJECT_TASK, ['project_id'=>$projectId,'task_code'=>$task]);
        });
    }

    /** @return array{available:bool,enabled:bool,task:string,providerProfile:string,canConfigure:bool} */
    private function taskConfiguration(int $projectId,int $actor,string $task,string $profile): array
    {
        $this->authorization->assertCanView($projectId,$actor);
        $canConfigure=true;
        try { $this->authorization->assertCanConfigure($projectId,$actor); } catch (ResearchAssistanceException) { $canConfigure=false; }
        $check=$this->readiness->check();
        if (!$check['enabled'] || !$check['ok']) return ['available'=>false,'enabled'=>false,'task'=>$task,'providerProfile'=>$profile,'canConfigure'=>$canConfigure];
        $enabled=(int)$this->connection->fetchOne('SELECT COUNT(*) FROM '.ResearchAssistanceRegistrySchema::PROJECT_TASK.' WHERE project_id = :project AND task_code = :task AND provider_profile_id = :profile',['project'=>$projectId,'task'=>$task,'profile'=>$profile])===1;
        return ['available'=>true,'enabled'=>$enabled,'task'=>$task,'providerProfile'=>$profile,'canConfigure'=>$canConfigure];
    }

    /** @return array<string,mixed> */
    public function registerPolygon(int $projectId, int $actor, int $viewId, int $layerId, int $seedX, int $seedY, string $proposal, string $generatorProfile): array
    {
        $this->readiness->assertReady();
        $this->authorization->assertCanUse($projectId, $actor);
        $this->polygons->validateProposal($proposal);
        if (!isset(self::GENERATORS[$generatorProfile])) throw ResearchAssistanceException::invalid('research_assistance_generator_invalid');
        $facts = $this->layerFacts($projectId, $viewId, $layerId);
        if ($seedX < 0 || $seedX >= $facts['width'] || $seedY < 0 || $seedY >= $facts['height']) throw ResearchAssistanceException::invalid('research_assistance_seed_out_of_bounds');
        $evidence = json_encode(['seedX'=>$seedX,'seedY'=>$seedY], JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES);
        if (strlen($evidence) > ResearchAssistancePolygonValidator::MAX_EVIDENCE_BYTES) throw ResearchAssistanceException::boundExceeded('research_assistance_evidence_too_large');
        $generator = self::GENERATORS[$generatorProfile];
        $uuid = Uuid::uuid4();
        $now = $this->now();

        $this->connection->beginTransaction();
        try {
            $this->assertTaskEnabled($projectId, true);
            $this->expireActiveForTarget($projectId, $actor, $layerId, $now);
            $active = (int) $this->connection->fetchOne('SELECT COUNT(*) FROM '.ResearchAssistanceRegistrySchema::SUGGESTION.' WHERE project_id = :project AND requested_by_user_id = :actor AND target_type = :type AND target_id = :target AND lifecycle_state IN (:ready, :adopted)', ['project'=>$projectId,'actor'=>$actor,'type'=>'LAYER','target'=>$layerId,'ready'=>'READY','adopted'=>'ADOPTED_TO_DRAFT']);
            if ($active > 0) throw ResearchAssistanceException::conflict('research_assistance_target_has_active_suggestion');
            $this->connection->insert(ResearchAssistanceRegistrySchema::SUGGESTION, [
                'schema_version'=>1,'suggestion_uuid'=>$uuid->getBytes(),'project_id'=>$projectId,'requested_by_user_id'=>$actor,'task_code'=>self::TASK,
                'provider_class'=>'browser-local','provider_profile_id'=>self::PROFILE,'policy_id'=>self::POLICY,
                'generator_name'=>$generator['name'],'generator_version'=>$generator['version'],'generator_digest'=>hex2bin($generator['digest']),
                'lifecycle_state'=>'READY','source_type'=>'VIEW','source_id'=>$viewId,'source_uuid'=>$facts['viewUuidBytes'],'source_fingerprint'=>$this->sourceFingerprint($facts,$seedX,$seedY),
                'target_type'=>'LAYER','target_id'=>$layerId,'target_uuid'=>$facts['layerUuidBytes'],'target_record_id'=>null,'target_key'=>'polygons','target_language'=>null,'target_before_fingerprint'=>$this->targetFingerprint($facts),
                'proposal_media_type'=>'application/vnd.yenda.legacy-polygon','proposal_digest'=>hash('sha256',$proposal,true),'proposal_payload'=>$proposal,'evidence_payload'=>$evidence,
                'requested_at'=>$now,'started_at'=>$now,'ready_at'=>$now,'expires_at'=>$now+self::SUGGESTION_TTL_MS,'decided_at'=>null,'decided_by_user_id'=>null,'corrected'=>0,'final_value_digest'=>null,'adoption_token_digest'=>null,'adoption_expires_at'=>null,'applied_at'=>null,'failure_code'=>null,
            ], ['suggestion_uuid'=>ParameterType::BINARY,'generator_digest'=>ParameterType::BINARY,'source_uuid'=>ParameterType::BINARY,'source_fingerprint'=>ParameterType::BINARY,'target_uuid'=>ParameterType::BINARY,'target_before_fingerprint'=>ParameterType::BINARY,'proposal_digest'=>ParameterType::BINARY]);
            $id = (int) $this->connection->lastInsertId();
            $this->event($id,$actor,'REQUESTED',null,'REQUESTED',null,$now);
            $this->event($id,$actor,'READY','REQUESTED','READY',null,$now);
            $this->connection->commit();
        } catch (\Throwable $exception) {
            if ($this->connection->isTransactionActive()) $this->connection->rollBack();
            throw $exception;
        }
        return ['suggestionId'=>$uuid->toString(),'state'=>'READY','expiresAt'=>$now+self::SUGGESTION_TTL_MS,'proposal'=>$proposal,'generatorProfile'=>$generatorProfile];
    }

    /** @param array{x:int,y:int,width:int,height:int,rotation:int} $region @return array<string,mixed> */
    public function requestTranscription(
        int $projectId,
        int $actor,
        int $viewId,
        int $targetId,
        int $recordId,
        string $targetKey,
        string $targetLanguage,
        string $ocrLanguage,
        array $region,
        string $targetType='LAYER',
    ): array {
        $this->readiness->assertReady();
        $this->authorization->assertCanUse($projectId,$actor);
        if (!isset(self::OCR_LANGUAGES[$ocrLanguage])) throw ResearchAssistanceException::invalid('research_assistance_ocr_language_unsupported');
        $supportedTarget=($targetType==='LAYER' && $targetKey==='HIBase.comment')
            || ($targetType==='INSCRIPTION' && $targetKey==='HIBase.content');
        if (!in_array($targetLanguage,['de','en'],true) || !$supportedTarget) throw ResearchAssistanceException::invalid('research_assistance_target_unsupported');
        $facts=$this->transcriptionFacts($projectId,$viewId,$targetId,$recordId,$targetKey,$targetLanguage,$targetType);
        $region=$this->validatedRegion($region,$facts['width'],$facts['height']);
        $evidence=json_encode(['region'=>$region,'ocrLanguage'=>$ocrLanguage,'engineLanguage'=>self::OCR_LANGUAGES[$ocrLanguage],'targetType'=>$targetType,'targetKey'=>$targetKey,'targetLanguage'=>$targetLanguage,'preserveLayoutAndStyle'=>$targetType==='INSCRIPTION'],JSON_THROW_ON_ERROR|JSON_UNESCAPED_SLASHES);
        if (strlen($evidence)>32768) throw ResearchAssistanceException::boundExceeded('research_assistance_evidence_too_large');
        $uuid=Uuid::uuid4(); $now=$this->now();
        $pendingDigest=hash('sha256',self::TRANSCRIPTION_PROFILE."\0pending",true);

        $this->connection->beginTransaction();
        try {
            $this->assertTaskEnabled($projectId,true,self::TRANSCRIPTION_TASK,self::TRANSCRIPTION_PROFILE);
            $this->expireTranscriptionWork($now);
            $userActive=(int)$this->connection->fetchOne('SELECT COUNT(*) FROM '.ResearchAssistanceRegistrySchema::SUGGESTION.' WHERE task_code = :task AND requested_by_user_id = :actor AND lifecycle_state IN (:requested,:running)',['task'=>self::TRANSCRIPTION_TASK,'actor'=>$actor,'requested'=>'REQUESTED','running'=>'RUNNING']);
            $projectActive=(int)$this->connection->fetchOne('SELECT COUNT(*) FROM '.ResearchAssistanceRegistrySchema::SUGGESTION.' WHERE task_code = :task AND project_id = :project AND lifecycle_state IN (:requested,:running)',['task'=>self::TRANSCRIPTION_TASK,'project'=>$projectId,'requested'=>'REQUESTED','running'=>'RUNNING']);
            $globalActive=(int)$this->connection->fetchOne('SELECT COUNT(*) FROM '.ResearchAssistanceRegistrySchema::SUGGESTION.' WHERE task_code = :task AND lifecycle_state IN (:requested,:running)',['task'=>self::TRANSCRIPTION_TASK,'requested'=>'REQUESTED','running'=>'RUNNING']);
            if ($userActive>=2 || $projectActive>=8 || $globalActive>=16) throw ResearchAssistanceException::conflict('research_assistance_ocr_capacity_reached');
            $targetActive=(int)$this->connection->fetchOne('SELECT COUNT(*) FROM '.ResearchAssistanceRegistrySchema::SUGGESTION.' WHERE task_code = :task AND project_id = :project AND requested_by_user_id = :actor AND target_record_id = :record AND target_key = :key AND target_language = :language AND lifecycle_state IN (:requested,:running,:ready,:adopted)',['task'=>self::TRANSCRIPTION_TASK,'project'=>$projectId,'actor'=>$actor,'record'=>$recordId,'key'=>$targetKey,'language'=>$targetLanguage,'requested'=>'REQUESTED','running'=>'RUNNING','ready'=>'READY','adopted'=>'ADOPTED_TO_DRAFT']);
            if ($targetActive>0) throw ResearchAssistanceException::conflict('research_assistance_target_has_active_suggestion');
            $this->connection->insert(ResearchAssistanceRegistrySchema::SUGGESTION,[
                'schema_version'=>1,'suggestion_uuid'=>$uuid->getBytes(),'project_id'=>$projectId,'requested_by_user_id'=>$actor,'task_code'=>self::TRANSCRIPTION_TASK,
                'provider_class'=>'self-hosted-worker','provider_profile_id'=>self::TRANSCRIPTION_PROFILE,'policy_id'=>self::TRANSCRIPTION_POLICY,
                'generator_name'=>'tesseract','generator_version'=>'pending','generator_digest'=>$pendingDigest,
                'lifecycle_state'=>'REQUESTED','source_type'=>'VIEW','source_id'=>$viewId,'source_uuid'=>$facts['viewUuidBytes'],'source_fingerprint'=>$this->transcriptionSourceFingerprint($facts,$region,$ocrLanguage),
                'target_type'=>$targetType,'target_id'=>$targetId,'target_uuid'=>$facts['targetUuidBytes'],'target_record_id'=>$recordId,'target_key'=>$targetKey,'target_language'=>$targetLanguage,'target_before_fingerprint'=>$this->metadataTargetFingerprint($facts),
                'proposal_media_type'=>'text/plain; charset=utf-8','proposal_digest'=>hash('sha256','',true),'proposal_payload'=>'','evidence_payload'=>$evidence,
                'requested_at'=>$now,'started_at'=>null,'ready_at'=>null,'expires_at'=>$now+self::TRANSCRIPTION_REQUEST_TTL_MS,'decided_at'=>null,'decided_by_user_id'=>null,'corrected'=>0,'final_value_digest'=>null,'adoption_token_digest'=>null,'adoption_expires_at'=>null,'applied_at'=>null,'failure_code'=>null,
            ],['suggestion_uuid'=>ParameterType::BINARY,'generator_digest'=>ParameterType::BINARY,'source_uuid'=>ParameterType::BINARY,'source_fingerprint'=>ParameterType::BINARY,'target_uuid'=>ParameterType::BINARY,'target_before_fingerprint'=>ParameterType::BINARY,'proposal_digest'=>ParameterType::BINARY]);
            $id=(int)$this->connection->lastInsertId();
            $this->event($id,$actor,'REQUESTED',null,'REQUESTED',null,$now);
            $this->connection->commit();
        } catch (\Throwable $exception) {
            if ($this->connection->isTransactionActive()) $this->connection->rollBack();
            throw $exception;
        }
        return ['suggestionId'=>$uuid->toString(),'state'=>'REQUESTED','expiresAt'=>$now+self::TRANSCRIPTION_REQUEST_TTL_MS,'providerProfile'=>self::TRANSCRIPTION_PROFILE];
    }

    /**
     * Creates one immediately reviewable, extractive proposal from an exact
     * server-resolved evidence span. This profile performs no remote request
     * and no interpretation: the proposal is byte-for-byte the selected
     * Unicode span after legacy rich-text presentation has been removed.
     *
     * @return array<string,mixed>
     */
    public function requestMetadataValue(
        int $projectId,
        int $actor,
        int $targetId,
        int $targetRecordId,
        string $targetKey,
        string $targetLanguage,
        int $templateId,
        int $setId,
        int $sourceId,
        int $sourceRecordId,
        string $sourceKey,
        string $sourceLanguage,
        int $selectionStart,
        int $selectionEnd,
    ): array {
        $this->readiness->assertReady();
        $this->authorization->assertCanUse($projectId,$actor);
        if ($targetLanguage!==$sourceLanguage || $targetLanguage==='' || strlen($targetLanguage)>35) throw ResearchAssistanceException::invalid('research_assistance_language_mismatch');
        if ($selectionStart<0 || $selectionEnd<=$selectionStart) throw ResearchAssistanceException::invalid('research_assistance_evidence_selection_invalid');
        $facts=$this->metadataValueFacts($projectId,$targetId,$targetRecordId,$targetKey,$targetLanguage,$templateId,$setId,$sourceId,$sourceRecordId,$sourceKey,$sourceLanguage);
        $sourceText=$this->metadataEvidencePlainText($facts['sourceValue'],(bool)$facts['sourceRichText']);
        $sourceLength=mb_strlen($sourceText,'UTF-8');
        if ($selectionEnd>$sourceLength) throw ResearchAssistanceException::invalid('research_assistance_evidence_selection_invalid');
        $proposal=mb_substr($sourceText,$selectionStart,$selectionEnd-$selectionStart,'UTF-8');
        $this->validateMetadataProposal($proposal);
        if (!(bool)$facts['targetRichText'] && str_contains($proposal,"\n")) throw ResearchAssistanceException::invalid('research_assistance_simple_field_multiline');
        $evidence=[
            'kind'=>'extractive','sourceType'=>$facts['sourceType'],'sourceId'=>$facts['sourceId'],'sourceRecordId'=>$facts['sourceRecordId'],
            'sourceKey'=>$facts['sourceKey'],'sourceLanguage'=>$facts['sourceLanguage'],'sourceRichText'=>$facts['sourceRichText'],
            'selectionStart'=>$selectionStart,'selectionEnd'=>$selectionEnd,'targetTemplateId'=>$facts['templateId'],'targetSetId'=>$facts['setId'],
            'targetRichText'=>$facts['targetRichText'],'targetKey'=>$facts['targetKey'],'targetLanguage'=>$facts['targetLanguage'],
        ];
        $evidencePayload=json_encode($evidence,JSON_THROW_ON_ERROR|JSON_UNESCAPED_SLASHES);
        if (strlen($evidencePayload)>32768) throw ResearchAssistanceException::boundExceeded('research_assistance_evidence_too_large');
        $uuid=Uuid::uuid4(); $now=$this->now();
        $generatorDigest=hash('sha256','yenda-local-evidence-extractor-v1',true);

        $this->connection->beginTransaction();
        try {
            $this->assertTaskEnabled($projectId,true,self::METADATA_TASK,self::METADATA_PROFILE);
            $active=(int)$this->connection->fetchOne('SELECT COUNT(*) FROM '.ResearchAssistanceRegistrySchema::SUGGESTION.' WHERE task_code = :task AND project_id = :project AND requested_by_user_id = :actor AND target_record_id = :record AND target_key = :key AND target_language = :language AND lifecycle_state IN (:ready,:adopted)',['task'=>self::METADATA_TASK,'project'=>$projectId,'actor'=>$actor,'record'=>$targetRecordId,'key'=>$targetKey,'language'=>$targetLanguage,'ready'=>'READY','adopted'=>'ADOPTED_TO_DRAFT']);
            if ($active>0) throw ResearchAssistanceException::conflict('research_assistance_target_has_active_suggestion');
            $this->connection->insert(ResearchAssistanceRegistrySchema::SUGGESTION,[
                'schema_version'=>1,'suggestion_uuid'=>$uuid->getBytes(),'project_id'=>$projectId,'requested_by_user_id'=>$actor,'task_code'=>self::METADATA_TASK,
                'provider_class'=>'self-hosted-worker','provider_profile_id'=>self::METADATA_PROFILE,'policy_id'=>self::METADATA_POLICY,
                'generator_name'=>'yenda-evidence-extractor','generator_version'=>'1','generator_digest'=>$generatorDigest,
                'lifecycle_state'=>'READY','source_type'=>$facts['sourceType'],'source_id'=>$sourceId,'source_uuid'=>$facts['sourceUuidBytes'],'source_fingerprint'=>$this->metadataSourceFingerprint($facts,$selectionStart,$selectionEnd),
                'target_type'=>'OBJECT','target_id'=>$targetId,'target_uuid'=>$facts['targetUuidBytes'],'target_record_id'=>$targetRecordId,'target_key'=>$targetKey,'target_language'=>$targetLanguage,'target_before_fingerprint'=>$this->metadataTargetFingerprint($facts),
                'proposal_media_type'=>'text/plain; charset=utf-8','proposal_digest'=>hash('sha256',$proposal,true),'proposal_payload'=>$proposal,'evidence_payload'=>$evidencePayload,
                'requested_at'=>$now,'started_at'=>$now,'ready_at'=>$now,'expires_at'=>$now+self::SUGGESTION_TTL_MS,'decided_at'=>null,'decided_by_user_id'=>null,'corrected'=>0,'final_value_digest'=>null,'adoption_token_digest'=>null,'adoption_expires_at'=>null,'applied_at'=>null,'failure_code'=>null,
            ],['suggestion_uuid'=>ParameterType::BINARY,'generator_digest'=>ParameterType::BINARY,'source_uuid'=>ParameterType::BINARY,'source_fingerprint'=>ParameterType::BINARY,'target_uuid'=>ParameterType::BINARY,'target_before_fingerprint'=>ParameterType::BINARY,'proposal_digest'=>ParameterType::BINARY]);
            $id=(int)$this->connection->lastInsertId();
            $this->event($id,$actor,'REQUESTED',null,'REQUESTED',null,$now);
            $this->event($id,$actor,'READY','REQUESTED','READY',null,$now);
            $this->connection->commit();
        } catch (\Throwable $exception) {
            if ($this->connection->isTransactionActive()) $this->connection->rollBack();
            throw $exception;
        }
        return ['suggestionId'=>$uuid->toString(),'task'=>self::METADATA_TASK,'state'=>'READY','expiresAt'=>$now+self::SUGGESTION_TTL_MS,'providerProfile'=>self::METADATA_PROFILE,'proposal'=>$proposal,'evidence'=>$this->publicMetadataEvidence($evidence)];
    }

    /** @return array<string,mixed>|null Internal, content-bearing worker lease; never exposed over HTTP. */
    public function claimTranscription(): ?array
    {
        $check=$this->readiness->check();
        // Workers are installed unconditionally but remain an inert, healthy
        // process while the additive registry feature gate is disabled.
        if (!$check['enabled'] || !$check['ok']) return null;
        return $this->connection->transactional(function (): ?array {
            $now=$this->now(); $this->expireTranscriptionWork($now);
            $suffix=$this->connection->getDatabasePlatform() instanceof \Doctrine\DBAL\Platforms\SQLitePlatform?'':' FOR UPDATE SKIP LOCKED';
            $row=$this->connection->fetchAssociative('SELECT * FROM '.ResearchAssistanceRegistrySchema::SUGGESTION.' WHERE task_code = :task AND lifecycle_state = :state ORDER BY requested_at,id LIMIT 1'.$suffix,['task'=>self::TRANSCRIPTION_TASK,'state'=>'REQUESTED']);
            if (!is_array($row)) return null;
            try { $this->authorization->assertCanUse((int)$row['project_id'],(int)$row['requested_by_user_id']); }
            catch (ResearchAssistanceException) { $this->transition($row,'CANCELLED',null,'role_revoked'); return null; }
            $evidence=$this->decodeEvidence($row);
            $facts=$this->transcriptionFacts((int)$row['project_id'],(int)$row['source_id'],(int)$row['target_id'],(int)$row['target_record_id'],(string)$row['target_key'],(string)$row['target_language'],(string)$row['target_type']);
            if (!$this->transcriptionFingerprintsMatch($row,$facts,$evidence)) { $this->transition($row,'STALE',null,'source_or_target_changed'); return null; }
            $this->connection->update(ResearchAssistanceRegistrySchema::SUGGESTION,['lifecycle_state'=>'RUNNING','started_at'=>$now],['id'=>(int)$row['id']]);
            $this->event((int)$row['id'],null,'STARTED','REQUESTED','RUNNING',null,$now);
            return ['id'=>(int)$row['id'],'suggestionId'=>Uuid::fromBytes($this->binary($row['suggestion_uuid']))->toString(),'projectId'=>(int)$row['project_id'],'viewId'=>(int)$row['source_id'],'mediaHash'=>$facts['mediaHash'],'region'=>$evidence['region'],'engineLanguage'=>$evidence['engineLanguage'],'preserveLayoutAndStyle'=>$evidence['preserveLayoutAndStyle']??false];
        });
    }

    /** @param array{name:string,version:string,digest:string} $generator */
    public function completeTranscription(int $id,string $proposal,array $generator,array $proposalChunks=[]): bool
    {
        $proposal=$this->normalizeTranscription($proposal);
        $this->validateTranscription($proposal);
        if (($generator['name']??'')!=='tesseract' || !is_string($generator['version']??null) || !preg_match('/\A5(?:\.[0-9]+){0,2}\z/D',$generator['version']) || !is_string($generator['digest']??null) || preg_match('/\A[0-9a-f]{64}\z/D',$generator['digest'])!==1) throw ResearchAssistanceException::invalid('research_assistance_generator_invalid');
        return $this->connection->transactional(function () use ($id,$proposal,$generator,$proposalChunks): bool {
            $row=$this->connection->fetchAssociative('SELECT * FROM '.ResearchAssistanceRegistrySchema::SUGGESTION.' WHERE id = :id'.$this->forUpdate(),['id'=>$id]);
            if (!is_array($row) || $row['task_code']!==self::TRANSCRIPTION_TASK || $row['lifecycle_state']!=='RUNNING') return false;
            $evidence=$this->decodeEvidence($row);
            $facts=$this->transcriptionFacts((int)$row['project_id'],(int)$row['source_id'],(int)$row['target_id'],(int)$row['target_record_id'],(string)$row['target_key'],(string)$row['target_language'],(string)$row['target_type']);
            if (!$this->transcriptionFingerprintsMatch($row,$facts,$evidence)) { $this->transition($row,'STALE',null,'source_or_target_changed'); return false; }
            [$mediaType,$payload]=$this->transcriptionProposalPayload((string)$row['target_type'],$proposal,$proposalChunks);
            $now=$this->now();
            $this->connection->update(ResearchAssistanceRegistrySchema::SUGGESTION,['lifecycle_state'=>'READY','generator_name'=>'tesseract','generator_version'=>$generator['version'],'generator_digest'=>hex2bin($generator['digest']),'proposal_media_type'=>$mediaType,'proposal_digest'=>hash('sha256',$payload,true),'proposal_payload'=>$payload,'ready_at'=>$now,'expires_at'=>$now+self::SUGGESTION_TTL_MS,'failure_code'=>null],['id'=>$id],['generator_digest'=>ParameterType::BINARY,'proposal_digest'=>ParameterType::BINARY]);
            $this->event($id,null,'READY','RUNNING','READY',null,$now);
            return true;
        });
    }

    public function failTranscription(int $id,string $reason): void
    {
        $allowed=['ocr_engine_unavailable','ocr_timeout','ocr_failed','ocr_no_text','ocr_crop_invalid','ocr_output_too_large'];
        $reason=in_array($reason,$allowed,true)?$reason:'ocr_failed';
        $this->connection->transactional(function () use ($id,$reason): void {
            $row=$this->connection->fetchAssociative('SELECT * FROM '.ResearchAssistanceRegistrySchema::SUGGESTION.' WHERE id = :id'.$this->forUpdate(),['id'=>$id]);
            if (is_array($row) && in_array($row['lifecycle_state'],['REQUESTED','RUNNING'],true)) $this->transition($row,'FAILED',null,$reason);
        });
    }

    /** @return array{suggestionId:string,state:string,adoptionToken:string,adoptionExpiresAt:int,corrected:bool} */
    public function adoptPolygon(int $projectId, int $actor, string $suggestionUuid, string $finalValue, ?string $currentToken = null): array
    {
        $this->readiness->assertReady();
        $this->authorization->assertCanUse($projectId, $actor);
        $this->polygons->validateFinalValue($finalValue);
        $uuid = $this->uuid($suggestionUuid);
        $this->connection->beginTransaction();
        $error = null; $response = null;
        try {
            $this->assertTaskEnabled($projectId, true);
            $row = $this->suggestionForUpdate($uuid->getBytes());
            $this->assertOwner($row,$projectId,$actor);
            $now = $this->now();
            if ($row['lifecycle_state'] === 'READY' && (int) $row['expires_at'] < $now) { $this->transition($row,'EXPIRED',$actor,'expired'); $error = ResearchAssistanceException::expired(); }
            elseif ($row['lifecycle_state'] === 'ADOPTED_TO_DRAFT' && ($row['adoption_expires_at'] === null || (int) $row['adoption_expires_at'] < $now)) { $this->transition($row,'EXPIRED',$actor,'adoption_expired'); $error = ResearchAssistanceException::expired(); }
            elseif (!in_array($row['lifecycle_state'], ['READY','ADOPTED_TO_DRAFT'], true)) $error = ResearchAssistanceException::conflict();
            elseif ($row['lifecycle_state'] === 'ADOPTED_TO_DRAFT' && !$this->tokenMatches($currentToken, $row['adoption_token_digest'])) $error = ResearchAssistanceException::conflict('research_assistance_adoption_token_invalid');
            else {
                $evidence = json_decode((string) $row['evidence_payload'], true, 8, JSON_THROW_ON_ERROR);
                $facts = $this->layerFacts($projectId,(int)$row['source_id'],(int)$row['target_id']);
                if (!hash_equals($this->binary($row['source_fingerprint']),$this->sourceFingerprint($facts,(int)$evidence['seedX'],(int)$evidence['seedY'])) || !hash_equals($this->binary($row['target_before_fingerprint']),$this->targetFingerprint($facts))) {
                    $this->transition($row,'STALE',$actor,'source_or_target_changed');
                    $error = ResearchAssistanceException::stale();
                } else {
                    if ($row['lifecycle_state'] === 'READY') $this->polygons->validateInitialAdoption($facts['polygons'], $finalValue);
                    else $this->polygons->validateAdoptedFinal($finalValue);
                    $token = $this->token();
                    $corrected = !hash_equals((string)$row['proposal_payload'], $this->lastPolygonChunk($finalValue));
                    $this->connection->update(ResearchAssistanceRegistrySchema::SUGGESTION, ['lifecycle_state'=>'ADOPTED_TO_DRAFT','decided_at'=>$now,'decided_by_user_id'=>$actor,'corrected'=>$corrected?1:0,'final_value_digest'=>$this->fingerprints->value($finalValue),'adoption_token_digest'=>hash('sha256',$token,true),'adoption_expires_at'=>$now+self::ADOPTION_TTL_MS], ['id'=>(int)$row['id']], ['final_value_digest'=>ParameterType::BINARY,'adoption_token_digest'=>ParameterType::BINARY]);
                    $this->event((int)$row['id'],$actor,$row['lifecycle_state']==='READY'?'ADOPTED':'ADOPTION_REFRESHED',(string)$row['lifecycle_state'],'ADOPTED_TO_DRAFT',$corrected?'corrected':null,$now);
                    $response = ['suggestionId'=>$uuid->toString(),'state'=>'ADOPTED_TO_DRAFT','adoptionToken'=>$token,'adoptionExpiresAt'=>$now+self::ADOPTION_TTL_MS,'corrected'=>$corrected];
                }
            }
            $this->connection->commit();
        } catch (\Throwable $exception) {
            if ($this->connection->isTransactionActive()) $this->connection->rollBack();
            throw $exception;
        }
        if ($error instanceof ResearchAssistanceException) throw $error;
        if (!is_array($response)) throw ResearchAssistanceException::unavailable();
        return $response;
    }

    /** @return array{suggestionId:string,state:string,adoptionToken:string,adoptionExpiresAt:int,corrected:bool} */
    public function adoptTranscription(int $projectId,int $actor,string $suggestionUuid,string $reviewedText,string $finalValue,string $mode,?string $currentToken=null): array
    {
        $this->readiness->assertReady(); $this->authorization->assertCanUse($projectId,$actor);
        $reviewedText=$this->normalizeTranscription($reviewedText); $this->validateTranscription($reviewedText);
        if (!in_array($mode,['insert','append','replace'],true)) throw ResearchAssistanceException::invalid('research_assistance_adoption_mode_invalid');
        $this->validateLegacyRichText($finalValue);
        $uuid=$this->uuid($suggestionUuid); $response=null; $error=null;
        $this->connection->beginTransaction();
        try {
            $this->assertTaskEnabled($projectId,true,self::TRANSCRIPTION_TASK,self::TRANSCRIPTION_PROFILE);
            $row=$this->suggestionForUpdate($uuid->getBytes()); $this->assertOwner($row,$projectId,$actor);
            if ($row['task_code']!==self::TRANSCRIPTION_TASK) $error=ResearchAssistanceException::conflict();
            else {
                $now=$this->now();
                if ($row['lifecycle_state']==='READY' && (int)$row['expires_at']<$now) { $this->transition($row,'EXPIRED',$actor,'expired'); $error=ResearchAssistanceException::expired(); }
                elseif ($row['lifecycle_state']==='ADOPTED_TO_DRAFT' && ($row['adoption_expires_at']===null || (int)$row['adoption_expires_at']<$now)) { $this->transition($row,'EXPIRED',$actor,'adoption_expired'); $error=ResearchAssistanceException::expired(); }
                elseif (!in_array($row['lifecycle_state'],['READY','ADOPTED_TO_DRAFT'],true)) $error=ResearchAssistanceException::conflict();
                elseif ($row['lifecycle_state']==='ADOPTED_TO_DRAFT' && !$this->tokenMatches($currentToken,$row['adoption_token_digest'])) $error=ResearchAssistanceException::conflict('research_assistance_adoption_token_invalid');
                else {
                    $evidence=$this->decodeEvidence($row);
                    $facts=$this->transcriptionFacts($projectId,(int)$row['source_id'],(int)$row['target_id'],(int)$row['target_record_id'],(string)$row['target_key'],(string)$row['target_language'],(string)$row['target_type']);
                    if (!$this->transcriptionFingerprintsMatch($row,$facts,$evidence)) { $this->transition($row,'STALE',$actor,'source_or_target_changed'); $error=ResearchAssistanceException::stale(); }
                    else {
                        $evidence['adoptionMode']=$mode;
                        $token=$this->token(); $corrected=!hash_equals($this->transcriptionProposalText($row),$reviewedText);
                        $this->connection->update(ResearchAssistanceRegistrySchema::SUGGESTION,['lifecycle_state'=>'ADOPTED_TO_DRAFT','decided_at'=>$now,'decided_by_user_id'=>$actor,'corrected'=>$corrected?1:0,'final_value_digest'=>$this->fingerprints->value($finalValue),'adoption_token_digest'=>hash('sha256',$token,true),'adoption_expires_at'=>$now+self::ADOPTION_TTL_MS,'evidence_payload'=>json_encode($evidence,JSON_THROW_ON_ERROR|JSON_UNESCAPED_SLASHES)],['id'=>(int)$row['id']],['final_value_digest'=>ParameterType::BINARY,'adoption_token_digest'=>ParameterType::BINARY]);
                        $this->event((int)$row['id'],$actor,$row['lifecycle_state']==='READY'?'ADOPTED':'ADOPTION_REFRESHED',(string)$row['lifecycle_state'],'ADOPTED_TO_DRAFT',$corrected?'corrected':null,$now);
                        $response=['suggestionId'=>$suggestionUuid,'state'=>'ADOPTED_TO_DRAFT','adoptionToken'=>$token,'adoptionExpiresAt'=>$now+self::ADOPTION_TTL_MS,'corrected'=>$corrected];
                    }
                }
            }
            $this->connection->commit();
        } catch (\Throwable $exception) { if ($this->connection->isTransactionActive()) $this->connection->rollBack(); throw $exception; }
        if ($error instanceof ResearchAssistanceException) throw $error;
        if (!is_array($response)) throw ResearchAssistanceException::unavailable();
        return $response;
    }

    /** @return array{suggestionId:string,state:string,adoptionToken:string,adoptionExpiresAt:int,corrected:bool} */
    public function adoptMetadataValue(int $projectId,int $actor,string $suggestionUuid,string $reviewedValue,string $finalValue,string $mode,?string $currentToken=null): array
    {
        $this->readiness->assertReady(); $this->authorization->assertCanUse($projectId,$actor);
        $this->validateMetadataProposal($reviewedValue);
        if (!in_array($mode,['insert','append','replace'],true)) throw ResearchAssistanceException::invalid('research_assistance_adoption_mode_invalid');
        $uuid=$this->uuid($suggestionUuid); $response=null; $error=null;
        $this->connection->beginTransaction();
        try {
            $this->assertTaskEnabled($projectId,true,self::METADATA_TASK,self::METADATA_PROFILE);
            $row=$this->suggestionForUpdate($uuid->getBytes()); $this->assertOwner($row,$projectId,$actor);
            if ($row['task_code']!==self::METADATA_TASK) $error=ResearchAssistanceException::conflict();
            else {
                $now=$this->now();
                if ($row['lifecycle_state']==='READY' && (int)$row['expires_at']<$now) { $this->transition($row,'EXPIRED',$actor,'expired'); $error=ResearchAssistanceException::expired(); }
                elseif ($row['lifecycle_state']==='ADOPTED_TO_DRAFT' && ($row['adoption_expires_at']===null || (int)$row['adoption_expires_at']<$now)) { $this->transition($row,'EXPIRED',$actor,'adoption_expired'); $error=ResearchAssistanceException::expired(); }
                elseif (!in_array($row['lifecycle_state'],['READY','ADOPTED_TO_DRAFT'],true)) $error=ResearchAssistanceException::conflict();
                elseif ($row['lifecycle_state']==='ADOPTED_TO_DRAFT' && !$this->tokenMatches($currentToken,$row['adoption_token_digest'])) $error=ResearchAssistanceException::conflict('research_assistance_adoption_token_invalid');
                else {
                    $evidence=$this->decodeEvidence($row);
                    $facts=$this->metadataValueFactsFromRow($projectId,$row,$evidence);
                    if (!$this->metadataValueFingerprintsMatch($row,$facts,$evidence)) { $this->transition($row,'STALE',$actor,'source_or_target_changed'); $error=ResearchAssistanceException::stale(); }
                    else {
                        $this->validateMetadataFinalValue($finalValue,(bool)$facts['targetRichText']);
                        if ($row['lifecycle_state']==='READY') $this->validateInitialMetadataAdoption($facts['targetValue'],$reviewedValue,$finalValue,$mode,(bool)$facts['targetRichText']);
                        $evidence['adoptionMode']=$mode;
                        $token=$this->token(); $corrected=!hash_equals((string)$row['proposal_payload'],$reviewedValue);
                        $this->connection->update(ResearchAssistanceRegistrySchema::SUGGESTION,['lifecycle_state'=>'ADOPTED_TO_DRAFT','decided_at'=>$now,'decided_by_user_id'=>$actor,'corrected'=>$corrected?1:0,'final_value_digest'=>$this->fingerprints->value($finalValue),'adoption_token_digest'=>hash('sha256',$token,true),'adoption_expires_at'=>$now+self::ADOPTION_TTL_MS,'evidence_payload'=>json_encode($evidence,JSON_THROW_ON_ERROR|JSON_UNESCAPED_SLASHES)],['id'=>(int)$row['id']],['final_value_digest'=>ParameterType::BINARY,'adoption_token_digest'=>ParameterType::BINARY]);
                        $this->event((int)$row['id'],$actor,$row['lifecycle_state']==='READY'?'ADOPTED':'ADOPTION_REFRESHED',(string)$row['lifecycle_state'],'ADOPTED_TO_DRAFT',$corrected?'corrected':null,$now);
                        $response=['suggestionId'=>$suggestionUuid,'state'=>'ADOPTED_TO_DRAFT','adoptionToken'=>$token,'adoptionExpiresAt'=>$now+self::ADOPTION_TTL_MS,'corrected'=>$corrected];
                    }
                }
            }
            $this->connection->commit();
        } catch (\Throwable $exception) { if ($this->connection->isTransactionActive()) $this->connection->rollBack(); throw $exception; }
        if ($error instanceof ResearchAssistanceException) throw $error;
        if (!is_array($response)) throw ResearchAssistanceException::unavailable();
        return $response;
    }

    public function cancelTranscription(int $projectId,int $actor,string $suggestionUuid): string
    {
        $this->readiness->assertReady(); $this->authorization->assertCanUse($projectId,$actor); $uuid=$this->uuid($suggestionUuid);
        return $this->connection->transactional(function () use ($projectId,$actor,$uuid): string {
            $row=$this->suggestionForUpdate($uuid->getBytes()); $this->assertOwner($row,$projectId,$actor);
            if ($row['task_code']!==self::TRANSCRIPTION_TASK) throw ResearchAssistanceException::notFound();
            if (!in_array($row['lifecycle_state'],['REQUESTED','RUNNING','READY','ADOPTED_TO_DRAFT'],true)) return (string)$row['lifecycle_state'];
            $this->transition($row,'CANCELLED',$actor,'user_cancelled'); return 'CANCELLED';
        });
    }

    public function reject(int $projectId, int $actor, string $suggestionUuid, string $reason = 'user_rejected'): string
    {
        $this->readiness->assertReady();
        $this->authorization->assertCanUse($projectId, $actor);
        $uuid = $this->uuid($suggestionUuid);
        return $this->connection->transactional(function () use ($uuid,$projectId,$actor,$reason): string {
            $row = $this->suggestionForUpdate($uuid->getBytes());
            $this->assertOwner($row,$projectId,$actor);
            if (!in_array($row['lifecycle_state'], ['READY','ADOPTED_TO_DRAFT'], true)) return (string) $row['lifecycle_state'];
            $this->transition($row,'REJECTED',$actor,in_array($reason,['user_rejected','draft_reset','component_closed','project_switched','target_switched'],true)?$reason:'user_rejected');
            return 'REJECTED';
        });
    }

    /** @return array<string,mixed> */
    public function status(int $projectId, int $actor, string $suggestionUuid): array
    {
        $this->readiness->assertReady();
        $this->authorization->assertCanUse($projectId, $actor);
        $uuid = $this->uuid($suggestionUuid);
        $row = $this->connection->transactional(function () use ($uuid, $projectId, $actor): array {
            $row = $this->suggestionForUpdate($uuid->getBytes());
            $this->assertOwner($row,$projectId,$actor);
            $now = $this->now();
            if (in_array($row['lifecycle_state'],['REQUESTED','RUNNING'],true) && (int)$row['expires_at'] < $now) {
                $this->transition($row,'FAILED',$actor,'ocr_timeout');
                $row['lifecycle_state'] = 'FAILED';
                $row['failure_code'] = 'ocr_timeout';
            } elseif ($row['lifecycle_state'] === 'READY' && (int)$row['expires_at'] < $now) {
                $this->transition($row,'EXPIRED',$actor,'expired');
                $row['lifecycle_state'] = 'EXPIRED';
            } elseif ($row['lifecycle_state'] === 'ADOPTED_TO_DRAFT' && ($row['adoption_expires_at'] === null || (int)$row['adoption_expires_at'] < $now)) {
                $this->transition($row,'EXPIRED',$actor,'adoption_expired');
                $row['lifecycle_state'] = 'EXPIRED';
            }
            return $row;
        });
        $response=['suggestionId'=>$suggestionUuid,'task'=>(string)$row['task_code'],'state'=>(string)$row['lifecycle_state'],'corrected'=>(bool)$row['corrected'],'expiresAt'=>(int)$row['expires_at'],'appliedAt'=>$row['applied_at']===null?null:(int)$row['applied_at']];
        if ($row['task_code']===self::TRANSCRIPTION_TASK) {
            $response['providerProfile']=(string)$row['provider_profile_id'];
            if (in_array($row['lifecycle_state'],['READY','ADOPTED_TO_DRAFT','APPLIED'],true)) {
                $response['proposal']=$this->transcriptionProposalText($row);
                $chunks=$this->transcriptionProposalChunks($row);
                if ($chunks!==[]) $response['proposalChunks']=$chunks;
                $response['evidence']=$this->publicTranscriptionEvidence($this->decodeEvidence($row));
            }
            if (in_array($row['lifecycle_state'],['FAILED','STALE','CANCELLED','EXPIRED'],true)) $response['failureCode']=(string)($row['failure_code']?:strtolower((string)$row['lifecycle_state']));
        } elseif ($row['task_code']===self::METADATA_TASK) {
            $response['providerProfile']=(string)$row['provider_profile_id'];
            if (in_array($row['lifecycle_state'],['READY','ADOPTED_TO_DRAFT','APPLIED'],true)) {
                $response['proposal']=(string)$row['proposal_payload'];
                $response['evidence']=$this->publicMetadataEvidence($this->decodeEvidence($row));
            }
            if (in_array($row['lifecycle_state'],['FAILED','STALE','CANCELLED','EXPIRED'],true)) $response['failureCode']=(string)($row['failure_code']?:strtolower((string)$row['lifecycle_state']));
        }
        return $response;
    }

    /** Called only inside the authoritative Legacy transaction, before the Layer mutation. */
    public function finalizePolygonWrite(string $token, int $projectId, int $actor, int $layerId, string $submittedValue): string
    {
        $this->readiness->assertReady();
        $this->authorization->assertCanUse($projectId,$actor);
        $this->assertTaskEnabled($projectId, true);
        $this->polygons->validateAdoptedFinal($submittedValue);
        if (preg_match('/\A[A-Za-z0-9_-]{43}\z/D',$token)!==1) throw ResearchAssistanceException::conflict('research_assistance_adoption_token_invalid');
        $row = $this->connection->fetchAssociative('SELECT * FROM '.ResearchAssistanceRegistrySchema::SUGGESTION.' WHERE adoption_token_digest = :digest'.$this->forUpdate(), ['digest'=>hash('sha256',$token,true)], ['digest'=>ParameterType::BINARY]);
        if (!is_array($row)) throw ResearchAssistanceException::conflict('research_assistance_adoption_token_invalid');
        $this->assertOwner($row,$projectId,$actor);
        if ($row['lifecycle_state'] !== 'ADOPTED_TO_DRAFT' || (int)$row['target_id'] !== $layerId) throw ResearchAssistanceException::conflict();
        $now = $this->now();
        if ((int)$row['adoption_expires_at'] < $now) { $this->transition($row,'EXPIRED',$actor,'adoption_expired'); throw ResearchAssistanceException::expired(); }
        $evidence = json_decode((string)$row['evidence_payload'],true,8,JSON_THROW_ON_ERROR);
        $facts = $this->layerFacts($projectId,(int)$row['source_id'],$layerId);
        if (!hash_equals($this->binary($row['source_fingerprint']),$this->sourceFingerprint($facts,(int)$evidence['seedX'],(int)$evidence['seedY'])) || !hash_equals($this->binary($row['target_before_fingerprint']),$this->targetFingerprint($facts)) || !hash_equals($this->binary($row['final_value_digest']),$this->fingerprints->value($submittedValue))) {
            $this->transition($row,'STALE',$actor,'source_target_or_value_changed');
            throw ResearchAssistanceException::stale();
        }
        $this->connection->update(ResearchAssistanceRegistrySchema::SUGGESTION, ['lifecycle_state'=>'APPLIED','applied_at'=>$now,'decided_at'=>$now,'decided_by_user_id'=>$actor,'adoption_token_digest'=>null,'adoption_expires_at'=>null], ['id'=>(int)$row['id']]);
        $this->event((int)$row['id'],$actor,'APPLIED','ADOPTED_TO_DRAFT','APPLIED',null,$now);
        return Uuid::fromBytes($this->binary($row['suggestion_uuid']))->toString();
    }

    /** Called inside the authoritative Legacy metadata transaction before any record mutation. */
    public function finalizeTranscriptionWrite(string $token,int $projectId,int $actor,int $recordId,string $targetKey,string $submittedValue): string
    {
        $this->readiness->assertReady(); $this->authorization->assertCanUse($projectId,$actor);
        $this->assertTaskEnabled($projectId,true,self::TRANSCRIPTION_TASK,self::TRANSCRIPTION_PROFILE);
        $this->validateLegacyRichText($submittedValue);
        if (preg_match('/\A[A-Za-z0-9_-]{43}\z/D',$token)!==1) throw ResearchAssistanceException::conflict('research_assistance_adoption_token_invalid');
        $row=$this->connection->fetchAssociative('SELECT * FROM '.ResearchAssistanceRegistrySchema::SUGGESTION.' WHERE adoption_token_digest = :digest'.$this->forUpdate(),['digest'=>hash('sha256',$token,true)],['digest'=>ParameterType::BINARY]);
        if (!is_array($row)) throw ResearchAssistanceException::conflict('research_assistance_adoption_token_invalid');
        $this->assertOwner($row,$projectId,$actor);
        if ($row['task_code']!==self::TRANSCRIPTION_TASK || $row['lifecycle_state']!=='ADOPTED_TO_DRAFT' || (int)$row['target_record_id']!==$recordId || (string)$row['target_key']!==$targetKey) throw ResearchAssistanceException::conflict();
        $now=$this->now(); if ((int)$row['adoption_expires_at']<$now) { $this->transition($row,'EXPIRED',$actor,'adoption_expired'); throw ResearchAssistanceException::expired(); }
        $evidence=$this->decodeEvidence($row);
        $facts=$this->transcriptionFacts($projectId,(int)$row['source_id'],(int)$row['target_id'],$recordId,$targetKey,(string)$row['target_language'],(string)$row['target_type']);
        if (!$this->transcriptionFingerprintsMatch($row,$facts,$evidence) || !hash_equals($this->binary($row['final_value_digest']),$this->fingerprints->value($submittedValue))) { $this->transition($row,'STALE',$actor,'source_target_or_value_changed'); throw ResearchAssistanceException::stale(); }
        $this->connection->update(ResearchAssistanceRegistrySchema::SUGGESTION,['lifecycle_state'=>'APPLIED','applied_at'=>$now,'decided_at'=>$now,'decided_by_user_id'=>$actor,'adoption_token_digest'=>null,'adoption_expires_at'=>null],['id'=>(int)$row['id']]);
        $this->event((int)$row['id'],$actor,'APPLIED','ADOPTED_TO_DRAFT','APPLIED',null,$now);
        return Uuid::fromBytes($this->binary($row['suggestion_uuid']))->toString();
    }

    /** Called inside the authoritative Legacy metadata transaction. */
    public function finalizeMetadataValueWrite(string $token,int $projectId,int $actor,int $recordId,string $targetKey,string $submittedValue): string
    {
        $this->readiness->assertReady(); $this->authorization->assertCanUse($projectId,$actor);
        $this->assertTaskEnabled($projectId,true,self::METADATA_TASK,self::METADATA_PROFILE);
        if (preg_match('/\A[A-Za-z0-9_-]{43}\z/D',$token)!==1) throw ResearchAssistanceException::conflict('research_assistance_adoption_token_invalid');
        $row=$this->connection->fetchAssociative('SELECT * FROM '.ResearchAssistanceRegistrySchema::SUGGESTION.' WHERE adoption_token_digest = :digest'.$this->forUpdate(),['digest'=>hash('sha256',$token,true)],['digest'=>ParameterType::BINARY]);
        if (!is_array($row)) throw ResearchAssistanceException::conflict('research_assistance_adoption_token_invalid');
        $this->assertOwner($row,$projectId,$actor);
        if ($row['task_code']!==self::METADATA_TASK || $row['lifecycle_state']!=='ADOPTED_TO_DRAFT' || (int)$row['target_record_id']!==$recordId || (string)$row['target_key']!==$targetKey) throw ResearchAssistanceException::conflict();
        $now=$this->now();
        if ((int)$row['adoption_expires_at']<$now) { $this->transition($row,'EXPIRED',$actor,'adoption_expired'); throw ResearchAssistanceException::expired(); }
        $evidence=$this->decodeEvidence($row);
        $facts=$this->metadataValueFactsFromRow($projectId,$row,$evidence);
        $this->validateMetadataFinalValue($submittedValue,(bool)$facts['targetRichText']);
        if (!$this->metadataValueFingerprintsMatch($row,$facts,$evidence) || !hash_equals($this->binary($row['final_value_digest']),$this->fingerprints->value($submittedValue))) {
            $this->transition($row,'STALE',$actor,'source_target_or_value_changed');
            throw ResearchAssistanceException::stale();
        }
        $this->connection->update(ResearchAssistanceRegistrySchema::SUGGESTION,['lifecycle_state'=>'APPLIED','applied_at'=>$now,'decided_at'=>$now,'decided_by_user_id'=>$actor,'adoption_token_digest'=>null,'adoption_expires_at'=>null],['id'=>(int)$row['id']]);
        $this->event((int)$row['id'],$actor,'APPLIED','ADOPTED_TO_DRAFT','APPLIED',null,$now);
        return Uuid::fromBytes($this->binary($row['suggestion_uuid']))->toString();
    }

    /** @param array<int,array{projectId:int,values:array<string,string>}> $records */
    public function finalizeMetadataAssistanceBatch(string $token,int $actor,array $records): string
    {
        if (preg_match('/\A[A-Za-z0-9_-]{43}\z/D',$token)!==1) throw ResearchAssistanceException::conflict('research_assistance_adoption_token_invalid');
        $row=$this->connection->fetchAssociative('SELECT task_code,target_record_id,target_key FROM '.ResearchAssistanceRegistrySchema::SUGGESTION.' WHERE adoption_token_digest = :digest'.$this->forUpdate(),['digest'=>hash('sha256',$token,true)],['digest'=>ParameterType::BINARY]);
        if (!is_array($row)) throw ResearchAssistanceException::conflict('research_assistance_adoption_token_invalid');
        $recordId=(int)$row['target_record_id']; $key=(string)$row['target_key'];
        $submitted=$records[$recordId]??null;
        if (!is_array($submitted) || !is_int($submitted['projectId']??null) || !is_array($submitted['values']??null) || !array_key_exists($key,$submitted['values']) || !is_string($submitted['values'][$key])) throw ResearchAssistanceException::conflict('research_assistance_adopted_value_missing');
        if ($row['task_code']===self::TRANSCRIPTION_TASK) return $this->finalizeTranscriptionWrite($token,$submitted['projectId'],$actor,$recordId,$key,$submitted['values'][$key]);
        if ($row['task_code']===self::METADATA_TASK) return $this->finalizeMetadataValueWrite($token,$submitted['projectId'],$actor,$recordId,$key,$submitted['values'][$key]);
        throw ResearchAssistanceException::conflict();
    }

    /** @param array<int,array{projectId:int,values:array<string,string>}> $records */
    public function finalizeTranscriptionBatch(string $token,int $actor,array $records): string
    {
        return $this->finalizeMetadataAssistanceBatch($token,$actor,$records);
    }

    /** Project deletion hook; caller owns the authoritative transaction. */
    public function purgeProject(int $projectId): void
    {
        $status = $this->readiness->schemaStatus();
        if (!$status['installed']) return;
        if (!$status['compatible']) throw ResearchAssistanceException::unavailable();
        $this->connection->delete(ResearchAssistanceRegistrySchema::SUGGESTION,['project_id'=>$projectId]);
        $this->connection->delete(ResearchAssistanceRegistrySchema::PROJECT_TASK,['project_id'=>$projectId]);
    }

    /** Expire abandoned per-target work before enforcing the active-row bound. */
    private function expireActiveForTarget(int $projectId, int $actor, int $layerId, int $now): void
    {
        $rows = $this->connection->fetchAllAssociative(
            'SELECT * FROM '.ResearchAssistanceRegistrySchema::SUGGESTION.' WHERE project_id = :project AND requested_by_user_id = :actor AND target_type = :type AND target_id = :target AND lifecycle_state IN (:ready, :adopted)'.$this->forUpdate(),
            ['project'=>$projectId,'actor'=>$actor,'type'=>'LAYER','target'=>$layerId,'ready'=>'READY','adopted'=>'ADOPTED_TO_DRAFT'],
        );
        foreach ($rows as $row) {
            $readyExpired = $row['lifecycle_state'] === 'READY' && (int)$row['expires_at'] < $now;
            $adoptionExpired = $row['lifecycle_state'] === 'ADOPTED_TO_DRAFT'
                && ($row['adoption_expires_at'] === null || (int)$row['adoption_expires_at'] < $now);
            if ($readyExpired || $adoptionExpired) {
                $this->transition($row, 'EXPIRED', $actor, $readyExpired ? 'expired' : 'adoption_expired');
            }
        }
    }

    private function assertTaskEnabled(int $projectId,bool $lock=false,string $task=self::TASK,string $profile=self::PROFILE): void
    {
        $suffix = $lock ? $this->forUpdate() : '';
        if ((int)$this->connection->fetchOne('SELECT COUNT(*) FROM '.ResearchAssistanceRegistrySchema::PROJECT_TASK.' WHERE project_id = :project AND task_code = :task AND provider_profile_id = :profile'.$suffix, ['project'=>$projectId,'task'=>$task,'profile'=>$profile]) !== 1) throw ResearchAssistanceException::disabled();
    }

    /** @return array{projectId:int,viewId:int,viewUuid:string,viewUuidBytes:string,mediaHash:string,width:int,height:int,layerId:int,layerUuid:string,layerUuidBytes:string,polygons:string} */
    private function layerFacts(int $projectId, int $viewId, int $layerId): array
    {
        $row = $this->connection->fetchAssociative('SELECT lb.project_id, lb.id AS layer_id, lb.uuid AS layer_uuid, l.polygons, vb.id AS view_id, vb.uuid AS view_uuid, v.hash AS media_hash, v.width, v.height FROM yllayer l INNER JOIN ylbase lb ON lb.id = l.id INNER JOIN ylview v ON v.id = l.VIEW_id INNER JOIN ylbase vb ON vb.id = v.id WHERE lb.project_id = :project AND lb.id = :layer AND vb.project_id = :project AND vb.id = :view', ['project'=>$projectId,'layer'=>$layerId,'view'=>$viewId]);
        if (!is_array($row)) throw ResearchAssistanceException::stale();
        try { $viewUuid=Uuid::fromString((string)$row['view_uuid']); $layerUuid=Uuid::fromString((string)$row['layer_uuid']); } catch (\Throwable) { throw ResearchAssistanceException::stale(); }
        $width=(int)$row['width']; $height=(int)$row['height'];
        if ($width<1 || $height<1) throw ResearchAssistanceException::stale();
        return ['projectId'=>$projectId,'viewId'=>(int)$row['view_id'],'viewUuid'=>$viewUuid->toString(),'viewUuidBytes'=>$viewUuid->getBytes(),'mediaHash'=>(string)$row['media_hash'],'width'=>$width,'height'=>$height,'layerId'=>(int)$row['layer_id'],'layerUuid'=>$layerUuid->toString(),'layerUuidBytes'=>$layerUuid->getBytes(),'polygons'=>(string)$row['polygons']];
    }

    /** @return array<string,mixed> */
    private function metadataValueFacts(
        int $projectId,int $targetId,int $targetRecordId,string $targetKey,string $targetLanguage,int $templateId,int $setId,
        int $sourceId,int $sourceRecordId,string $sourceKey,string $sourceLanguage,
    ): array {
        [$targetPrefix,$targetTag]=$this->metadataKeyParts($targetKey);
        [$sourcePrefix,$sourceTag]=$this->metadataKeyParts($sourceKey);
        $target=$this->connection->fetchAssociative(
            'SELECT tb.id AS target_id,tb.uuid AS target_uuid,tb.project_id,tr.id AS target_record_id,tr.language AS target_language,tkv.value AS target_value,tm.id AS template_id,ts.id AS set_id,ts.richtext AS target_rich_text '
            .'FROM ylflexmetadatarecord tr INNER JOIN ylbase tb ON tb.id = tr.OWNER_id INNER JOIN ylobject tob ON tob.id = tb.id '
            .'INNER JOIN keyvaluepair tkv ON tkv.PARENT_id = tr.id AND tkv.keyname = :targetKey '
            .'INNER JOIN ylflexmetadatatemplate tm ON tm.id = :template AND tm.PROJECT_id = :project AND tm.namespaceprefix = :prefix '
            .'INNER JOIN ylflexmetadataset ts ON ts.id = :set AND ts.TEMPLATE_id = tm.id AND ts.tagname = :tag '
            .'WHERE tb.project_id = :project AND tb.id = :target AND tr.id = :record AND tr.language = :language',
            ['targetKey'=>$targetKey,'template'=>$templateId,'project'=>$projectId,'prefix'=>$targetPrefix,'set'=>$setId,'tag'=>$targetTag,'target'=>$targetId,'record'=>$targetRecordId,'language'=>$targetLanguage],
        );
        if (!is_array($target)) throw ResearchAssistanceException::stale();
        $source=$this->connection->fetchAssociative(
            'SELECT sb.id AS source_id,sb.uuid AS source_uuid,sb.base AS source_type,sb.project_id,sr.id AS source_record_id,sr.language AS source_language,skv.value AS source_value '
            .'FROM ylflexmetadatarecord sr INNER JOIN ylbase sb ON sb.id = sr.OWNER_id '
            .'LEFT JOIN ylobjectcontent soc ON soc.id = sb.id '
            .'INNER JOIN keyvaluepair skv ON skv.PARENT_id = sr.id AND skv.keyname = :sourceKey '
            .'WHERE sb.project_id = :project AND sb.id = :source AND sr.id = :record AND sr.language = :language AND (sb.id = :target OR soc.OBJECT_id = :target)',
            ['sourceKey'=>$sourceKey,'project'=>$projectId,'source'=>$sourceId,'record'=>$sourceRecordId,'language'=>$sourceLanguage,'target'=>$targetId],
        );
        if (!is_array($source)) throw ResearchAssistanceException::stale();
        $sourceSet=$this->connection->fetchAssociative(
            'SELECT s.richtext FROM ylflexmetadatatemplate t INNER JOIN ylflexmetadataset s ON s.TEMPLATE_id = t.id WHERE t.PROJECT_id = :project AND t.namespaceprefix = :prefix AND s.tagname = :tag',
            ['project'=>$projectId,'prefix'=>$sourcePrefix,'tag'=>$sourceTag],
        );
        if (!is_array($sourceSet)) throw ResearchAssistanceException::invalid('research_assistance_evidence_source_unsupported');
        try { $targetUuid=Uuid::fromString((string)$target['target_uuid']); $sourceUuid=Uuid::fromString((string)$source['source_uuid']); }
        catch (\Throwable) { throw ResearchAssistanceException::stale(); }
        return [
            'projectId'=>$projectId,'targetType'=>'OBJECT','targetId'=>(int)$target['target_id'],'targetUuid'=>$targetUuid->toString(),'targetUuidBytes'=>$targetUuid->getBytes(),
            'recordId'=>(int)$target['target_record_id'],'targetKey'=>$targetKey,'targetLanguage'=>(string)$target['target_language'],'targetValue'=>(string)($target['target_value']??''),
            'templateId'=>(int)$target['template_id'],'setId'=>(int)$target['set_id'],'targetRichText'=>(bool)$target['target_rich_text'],
            'sourceId'=>(int)$source['source_id'],'sourceUuid'=>$sourceUuid->toString(),'sourceUuidBytes'=>$sourceUuid->getBytes(),'sourceType'=>(string)$source['source_type'],
            'sourceRecordId'=>(int)$source['source_record_id'],'sourceKey'=>$sourceKey,'sourceLanguage'=>(string)$source['source_language'],'sourceValue'=>(string)($source['source_value']??''),'sourceRichText'=>(bool)$sourceSet['richtext'],
        ];
    }

    /** @param array<string,mixed> $row @param array<string,mixed> $evidence @return array<string,mixed> */
    private function metadataValueFactsFromRow(int $projectId,array $row,array $evidence): array
    {
        foreach (['targetTemplateId','targetSetId','sourceRecordId','sourceKey','sourceLanguage'] as $key) if (!isset($evidence[$key])) throw ResearchAssistanceException::stale();
        return $this->metadataValueFacts($projectId,(int)$row['target_id'],(int)$row['target_record_id'],(string)$row['target_key'],(string)$row['target_language'],(int)$evidence['targetTemplateId'],(int)$evidence['targetSetId'],(int)$row['source_id'],(int)$evidence['sourceRecordId'],(string)$evidence['sourceKey'],(string)$evidence['sourceLanguage']);
    }

    /** @return array{0:string,1:string} */
    private function metadataKeyParts(string $key): array
    {
        $parts=explode('.',$key,2);
        if (count($parts)!==2 || $parts[0]==='' || $parts[1]==='' || strlen($key)>255) throw ResearchAssistanceException::invalid('research_assistance_metadata_key_invalid');
        return [$parts[0],$parts[1]];
    }

    private function metadataEvidencePlainText(string $value,bool $richText): string
    {
        $value=str_replace(["\r\n","\r","\f"],["\n","\n",''],$value);
        if (!$richText || !str_starts_with($value,'{#}')) return $value;
        $tokens=explode('{#}',$value); array_shift($tokens); $plain='';
        for ($index=0;$index+1<count($tokens);$index+=2) $plain.=str_replace('{\\#}','{#}',$tokens[$index+1]);
        return $plain;
    }

    /** @param array<string,mixed> $facts */
    private function metadataSourceFingerprint(array $facts,int $start,int $end): string
    {
        return $this->fingerprints->source(['projectId'=>$facts['projectId'],'sourceId'=>$facts['sourceId'],'sourceUuid'=>$facts['sourceUuid'],'sourceRecordId'=>$facts['sourceRecordId'],'sourceKey'=>$facts['sourceKey'],'sourceLanguage'=>$facts['sourceLanguage'],'sourceValue'=>$facts['sourceValue'],'sourceRichText'=>$facts['sourceRichText'],'selectionStart'=>$start,'selectionEnd'=>$end,'profile'=>self::METADATA_PROFILE]);
    }

    /** @param array<string,mixed> $row @param array<string,mixed> $facts @param array<string,mixed> $evidence */
    private function metadataValueFingerprintsMatch(array $row,array $facts,array $evidence): bool
    {
        return is_int($evidence['selectionStart']??null) && is_int($evidence['selectionEnd']??null)
            && hash_equals($this->binary($row['source_fingerprint']),$this->metadataSourceFingerprint($facts,$evidence['selectionStart'],$evidence['selectionEnd']))
            && hash_equals($this->binary($row['target_before_fingerprint']),$this->metadataTargetFingerprint($facts));
    }

    /** @param array<string,mixed> $evidence @return array<string,mixed> */
    private function publicMetadataEvidence(array $evidence): array
    {
        return ['kind'=>'extractive','sourceType'=>$evidence['sourceType']??null,'sourceId'=>$evidence['sourceId']??null,'sourceRecordId'=>$evidence['sourceRecordId']??null,'sourceKey'=>$evidence['sourceKey']??null,'sourceLanguage'=>$evidence['sourceLanguage']??null,'selectionStart'=>$evidence['selectionStart']??null,'selectionEnd'=>$evidence['selectionEnd']??null,'targetKey'=>$evidence['targetKey']??null,'targetLanguage'=>$evidence['targetLanguage']??null,'targetRichText'=>$evidence['targetRichText']??false];
    }

    /** @return array<string,mixed> */
    private function transcriptionFacts(int $projectId,int $viewId,int $targetId,int $recordId,string $targetKey,string $targetLanguage,string $targetType='LAYER'): array
    {
        if ($targetType==='LAYER') {
            $row=$this->connection->fetchAssociative('SELECT lb.project_id,lb.id AS target_id,lb.uuid AS target_uuid,vb.id AS view_id,vb.uuid AS view_uuid,v.hash AS media_hash,v.width,v.height,r.id AS record_id,r.language,kv.value AS target_value FROM yllayer l INNER JOIN ylbase lb ON lb.id = l.id INNER JOIN ylview v ON v.id = l.VIEW_id INNER JOIN ylbase vb ON vb.id = v.id INNER JOIN ylflexmetadatarecord r ON r.OWNER_id = lb.id INNER JOIN keyvaluepair kv ON kv.PARENT_id = r.id AND kv.keyname = :targetKey WHERE lb.project_id = :project AND lb.id = :target AND vb.project_id = :project AND vb.id = :view AND r.id = :record AND r.language = :language',['targetKey'=>$targetKey,'project'=>$projectId,'target'=>$targetId,'view'=>$viewId,'record'=>$recordId,'language'=>$targetLanguage]);
        } elseif ($targetType==='INSCRIPTION') {
            // An inscription has no media of its own. Its OCR source must be a
            // View belonging to the exact same Object; a View from another
            // Object or Project therefore fails closed before any job exists.
            $row=$this->connection->fetchAssociative('SELECT ib.project_id,ib.id AS target_id,ib.uuid AS target_uuid,vb.id AS view_id,vb.uuid AS view_uuid,v.hash AS media_hash,v.width,v.height,r.id AS record_id,r.language,kv.value AS target_value FROM ylinscription i INNER JOIN ylbase ib ON ib.id = i.id INNER JOIN ylobjectcontent ic ON ic.id = i.id INNER JOIN ylview v ON v.id = :view INNER JOIN ylobjectcontent vc ON vc.id = v.id AND vc.OBJECT_id = ic.OBJECT_id INNER JOIN ylbase vb ON vb.id = v.id INNER JOIN ylflexmetadatarecord r ON r.OWNER_id = ib.id INNER JOIN keyvaluepair kv ON kv.PARENT_id = r.id AND kv.keyname = :targetKey WHERE ib.project_id = :project AND ib.id = :target AND vb.project_id = :project AND r.id = :record AND r.language = :language',['targetKey'=>$targetKey,'project'=>$projectId,'target'=>$targetId,'view'=>$viewId,'record'=>$recordId,'language'=>$targetLanguage]);
        } else {
            throw ResearchAssistanceException::invalid('research_assistance_target_unsupported');
        }
        if (!is_array($row)) throw ResearchAssistanceException::stale();
        try { $viewUuid=Uuid::fromString((string)$row['view_uuid']); $targetUuid=Uuid::fromString((string)$row['target_uuid']); } catch (\Throwable) { throw ResearchAssistanceException::stale(); }
        $width=(int)$row['width']; $height=(int)$row['height']; if ($width<1 || $height<1) throw ResearchAssistanceException::stale();
        return ['projectId'=>$projectId,'viewId'=>(int)$row['view_id'],'viewUuid'=>$viewUuid->toString(),'viewUuidBytes'=>$viewUuid->getBytes(),'mediaHash'=>(string)$row['media_hash'],'width'=>$width,'height'=>$height,'targetType'=>$targetType,'targetId'=>(int)$row['target_id'],'targetUuid'=>$targetUuid->toString(),'targetUuidBytes'=>$targetUuid->getBytes(),'recordId'=>(int)$row['record_id'],'targetKey'=>$targetKey,'targetLanguage'=>(string)$row['language'],'targetValue'=>(string)($row['target_value']??'')];
    }

    /** @param array<string,mixed> $region @return array{x:int,y:int,width:int,height:int,rotation:int} */
    private function validatedRegion(array $region,int $imageWidth,int $imageHeight): array
    {
        $keys=array_keys($region); sort($keys);
        if ($keys!==['height','rotation','width','x','y']) throw ResearchAssistanceException::malformed();
        foreach (['x','y','width','height','rotation'] as $key) if (!is_int($region[$key])) throw ResearchAssistanceException::malformed();
        if (!in_array($region['rotation'],[0,90,180,270],true) || $region['x']<0 || $region['y']<0 || $region['width']<8 || $region['height']<8 || $region['x']+$region['width']>$imageWidth || $region['y']+$region['height']>$imageHeight) throw ResearchAssistanceException::invalid('research_assistance_crop_invalid');
        return $region;
    }

    /** @param array<string,mixed> $facts @param array<string,mixed> $region */
    private function transcriptionSourceFingerprint(array $facts,array $region,string $ocrLanguage): string
    {
        return $this->fingerprints->source(['projectId'=>$facts['projectId'],'viewId'=>$facts['viewId'],'viewUuid'=>$facts['viewUuid'],'mediaHash'=>$facts['mediaHash'],'width'=>$facts['width'],'height'=>$facts['height'],'region'=>$region,'ocrLanguage'=>$ocrLanguage,'profile'=>self::TRANSCRIPTION_PROFILE]);
    }

    /** @param array<string,mixed> $facts */
    private function metadataTargetFingerprint(array $facts): string
    {
        return $this->fingerprints->targetBefore(['projectId'=>$facts['projectId'],'targetType'=>$facts['targetType'],'targetId'=>$facts['targetId'],'targetUuid'=>$facts['targetUuid'],'recordId'=>$facts['recordId'],'targetKey'=>$facts['targetKey'],'targetLanguage'=>$facts['targetLanguage'],'templateId'=>$facts['templateId']??null,'setId'=>$facts['setId']??null,'richText'=>$facts['targetRichText']??true,'value'=>$facts['targetValue']]);
    }

    /** @param array<string,mixed> $row @param array<string,mixed> $facts @param array<string,mixed> $evidence */
    private function transcriptionFingerprintsMatch(array $row,array $facts,array $evidence): bool
    {
        return isset($evidence['region'],$evidence['ocrLanguage']) && is_array($evidence['region']) && is_string($evidence['ocrLanguage'])
            && hash_equals($this->binary($row['source_fingerprint']),$this->transcriptionSourceFingerprint($facts,$evidence['region'],$evidence['ocrLanguage']))
            && hash_equals($this->binary($row['target_before_fingerprint']),$this->metadataTargetFingerprint($facts));
    }

    private function expireTranscriptionWork(int $now): void
    {
        $rows=$this->connection->fetchAllAssociative('SELECT * FROM '.ResearchAssistanceRegistrySchema::SUGGESTION.' WHERE task_code = :task AND lifecycle_state IN (:requested,:running) AND expires_at < :now'.$this->forUpdate(),['task'=>self::TRANSCRIPTION_TASK,'requested'=>'REQUESTED','running'=>'RUNNING','now'=>$now]);
        foreach ($rows as $row) $this->transition($row,'FAILED',null,'ocr_timeout');
    }

    /** @param array<string,mixed> $row @return array<string,mixed> */
    private function decodeEvidence(array $row): array
    {
        try { $value=json_decode((string)$row['evidence_payload'],true,12,JSON_THROW_ON_ERROR); }
        catch (\Throwable) { throw ResearchAssistanceException::unavailable(); }
        if (!is_array($value) || array_is_list($value)) throw ResearchAssistanceException::unavailable();
        return $value;
    }

    /** @param array<string,mixed> $evidence @return array<string,mixed> */
    private function publicTranscriptionEvidence(array $evidence): array
    {
        return ['region'=>$evidence['region']??null,'ocrLanguage'=>$evidence['ocrLanguage']??null,'targetType'=>$evidence['targetType']??'LAYER','targetKey'=>$evidence['targetKey']??null,'targetLanguage'=>$evidence['targetLanguage']??null,'preserveLayoutAndStyle'=>$evidence['preserveLayoutAndStyle']??false];
    }

    /** @param list<array{mode:mixed,text:mixed}> $chunks @return array{0:string,1:string} */
    private function transcriptionProposalPayload(string $targetType,string $text,array $chunks): array
    {
        if ($targetType!=='INSCRIPTION') return ['text/plain; charset=utf-8',$text];
        $normalized=[]; $combined='';
        foreach ($chunks as $chunk) {
            if (!is_array($chunk) || !in_array($chunk['mode']??null,['regular','bold','italic','underline','subscript','superscript'],true) || !is_string($chunk['text']??null)) throw ResearchAssistanceException::invalid('research_assistance_ocr_output_invalid');
            $chunkText=str_replace(["\r\n","\r","\f"],["\n","\n",''],$chunk['text']);
            if ($chunkText==='') continue;
            $combined.=$chunkText;
            $last=count($normalized)-1;
            if ($last>=0 && $normalized[$last]['mode']===$chunk['mode']) $normalized[$last]['text'].=$chunkText;
            else $normalized[]=['mode'=>$chunk['mode'],'text'=>$chunkText];
        }
        if ($normalized===[]) $normalized=[['mode'=>'regular','text'=>$text]];
        elseif ($this->normalizeTranscription($combined)!==$text) throw ResearchAssistanceException::invalid('research_assistance_ocr_output_invalid');
        $payload=json_encode(['profile'=>'yenda-ocr-rich-proposal-v1','text'=>$text,'chunks'=>$normalized],JSON_THROW_ON_ERROR|JSON_UNESCAPED_SLASHES|JSON_UNESCAPED_UNICODE);
        if (strlen($payload)>self::TRANSCRIPTION_MAX_BYTES) throw ResearchAssistanceException::boundExceeded('research_assistance_ocr_output_too_large');
        return ['application/vnd.yenda.ocr-rich-proposal+json; profile="v1"',$payload];
    }

    /** @param array<string,mixed> $row */
    private function transcriptionProposalText(array $row): string
    {
        if (!str_starts_with((string)($row['proposal_media_type']??''),'application/vnd.yenda.ocr-rich-proposal+json')) return (string)$row['proposal_payload'];
        $payload=$this->decodeTranscriptionProposal($row);
        return (string)$payload['text'];
    }

    /** @param array<string,mixed> $row @return list<array{mode:string,text:string}> */
    private function transcriptionProposalChunks(array $row): array
    {
        if (!str_starts_with((string)($row['proposal_media_type']??''),'application/vnd.yenda.ocr-rich-proposal+json')) return [];
        return $this->decodeTranscriptionProposal($row)['chunks'];
    }

    /** @param array<string,mixed> $row @return array{text:string,chunks:list<array{mode:string,text:string}>} */
    private function decodeTranscriptionProposal(array $row): array
    {
        try { $payload=json_decode((string)$row['proposal_payload'],true,8,JSON_THROW_ON_ERROR); }
        catch (\Throwable) { throw ResearchAssistanceException::unavailable(); }
        if (!is_array($payload) || array_is_list($payload) || ($payload['profile']??null)!=='yenda-ocr-rich-proposal-v1' || !is_string($payload['text']??null) || !is_array($payload['chunks']??null)) throw ResearchAssistanceException::unavailable();
        $this->validateTranscription($payload['text']);
        $chunks=[]; $combined='';
        foreach ($payload['chunks'] as $chunk) {
            if (!is_array($chunk) || !in_array($chunk['mode']??null,['regular','bold','italic','underline','subscript','superscript'],true) || !is_string($chunk['text']??null)) throw ResearchAssistanceException::unavailable();
            $chunks[]=['mode'=>$chunk['mode'],'text'=>$chunk['text']]; $combined.=$chunk['text'];
        }
        if ($chunks===[] || $this->normalizeTranscription($combined)!==$payload['text']) throw ResearchAssistanceException::unavailable();
        return ['text'=>$payload['text'],'chunks'=>$chunks];
    }

    private function normalizeTranscription(string $value): string
    {
        return trim(str_replace(["\r\n","\r","\f"],["\n","\n",''],$value));
    }

    private function validateTranscription(string $value): void
    {
        if ($value==='' || strlen($value)>self::TRANSCRIPTION_MAX_BYTES || mb_strlen($value,'UTF-8')>self::TRANSCRIPTION_MAX_SCALARS || !mb_check_encoding($value,'UTF-8') || preg_match('/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/',$value)===1) throw ResearchAssistanceException::invalid($value===''?'research_assistance_ocr_no_text':'research_assistance_ocr_output_invalid');
    }

    private function validateLegacyRichText(string $value): void
    {
        if ($value==='' || strlen($value)>self::LEGACY_RICH_TEXT_MAX_BYTES || !mb_check_encoding($value,'UTF-8') || !str_starts_with($value,'{#}')) throw ResearchAssistanceException::invalid('research_assistance_legacy_rich_text_invalid');
        $tokens=explode('{#}',$value); array_shift($tokens);
        if (count($tokens)%2!==0) throw ResearchAssistanceException::invalid('research_assistance_legacy_rich_text_invalid');
        for ($index=0;$index<count($tokens);$index+=2) if (!in_array($tokens[$index],['regular','bold','italic','underline','subscript','superscript','literal'],true) && !str_starts_with($tokens[$index],'link:')) throw ResearchAssistanceException::invalid('research_assistance_legacy_rich_text_invalid');
    }

    private function validateMetadataProposal(string $value): void
    {
        if (trim($value)==='' || strlen($value)>self::METADATA_MAX_BYTES || mb_strlen($value,'UTF-8')>self::METADATA_MAX_SCALARS || !mb_check_encoding($value,'UTF-8') || preg_match('/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/',$value)===1) throw ResearchAssistanceException::invalid(trim($value)===''?'research_assistance_evidence_selection_empty':'research_assistance_metadata_output_invalid');
    }

    private function validateMetadataFinalValue(string $value,bool $richText): void
    {
        if ($richText) { $this->validateLegacyRichText($value); return; }
        if ($value==='' || strlen($value)>self::LEGACY_RICH_TEXT_MAX_BYTES || !mb_check_encoding($value,'UTF-8') || preg_match('/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/',$value)===1) throw ResearchAssistanceException::invalid('research_assistance_metadata_value_invalid');
    }

    private function validateInitialMetadataAdoption(string $before,string $reviewed,string $final,string $mode,bool $richText): void
    {
        if ($mode==='insert' && $before!=='') throw ResearchAssistanceException::conflict('research_assistance_insert_requires_empty_target');
        $inserted=$richText ? '{#}regular{#}'.str_replace('{#}','{\\#}',$reviewed) : $reviewed;
        $separator=$richText ? '{#}regular{#}' . "\n" : ' ';
        $expected=$mode==='replace' ? $inserted : ($mode==='append' ? $before.($before!==''?$separator:'').$inserted : $inserted);
        if (!hash_equals($expected,$final)) throw ResearchAssistanceException::conflict('research_assistance_adopted_value_mismatch');
    }

    /** @param array<string,mixed> $facts */
    private function sourceFingerprint(array $facts,int $seedX,int $seedY): string { return $this->fingerprints->source(['projectId'=>$facts['projectId'],'viewId'=>$facts['viewId'],'viewUuid'=>$facts['viewUuid'],'mediaHash'=>$facts['mediaHash'],'width'=>$facts['width'],'height'=>$facts['height'],'seedX'=>$seedX,'seedY'=>$seedY]); }
    /** @param array<string,mixed> $facts */
    private function targetFingerprint(array $facts): string { return $this->fingerprints->targetBefore(['projectId'=>$facts['projectId'],'layerId'=>$facts['layerId'],'layerUuid'=>$facts['layerUuid'],'property'=>'polygons','value'=>$facts['polygons']]); }

    /** @return array<string,mixed> */
    private function suggestionForUpdate(string $uuid): array
    {
        $row=$this->connection->fetchAssociative('SELECT * FROM '.ResearchAssistanceRegistrySchema::SUGGESTION.' WHERE suggestion_uuid = :uuid'.$this->forUpdate(),['uuid'=>$uuid],['uuid'=>ParameterType::BINARY]);
        if (!is_array($row)) throw ResearchAssistanceException::notFound();
        return $row;
    }
    /** @param array<string,mixed>|false $row */
    private function assertOwner(array|false $row,int $projectId,int $actor): void { if (!is_array($row) || (int)$row['project_id']!==$projectId || (int)$row['requested_by_user_id']!==$actor) throw ResearchAssistanceException::notFound(); }
    /** @param array<string,mixed> $row */
    private function transition(array $row,string $state,?int $actor,string $reason): void { $now=$this->now(); $this->connection->update(ResearchAssistanceRegistrySchema::SUGGESTION,['lifecycle_state'=>$state,'decided_at'=>$now,'decided_by_user_id'=>$actor,'adoption_token_digest'=>null,'adoption_expires_at'=>null,'failure_code'=>$reason],['id'=>(int)$row['id']]); $this->event((int)$row['id'],$actor,$state,(string)$row['lifecycle_state'],$state,$reason,$now); }
    private function event(int $suggestionId,?int $actor,string $code,?string $before,string $after,?string $reason,int $now): void { $this->connection->insert(ResearchAssistanceRegistrySchema::EVENT,['schema_version'=>1,'suggestion_id'=>$suggestionId,'occurred_at'=>$now,'actor_user_id'=>$actor,'event_code'=>$code,'state_before'=>$before,'state_after'=>$after,'reason_code'=>$reason]); }
    private function uuid(string $uuid): \Ramsey\Uuid\UuidInterface { try { return Uuid::fromString($uuid); } catch (\Throwable) { throw ResearchAssistanceException::notFound(); } }
    private function token(): string { return rtrim(strtr(base64_encode(random_bytes(32)),'+/','-_'),'='); }
    private function tokenMatches(?string $token,mixed $digest): bool { return is_string($token) && preg_match('/\A[A-Za-z0-9_-]{43}\z/D',$token)===1 && hash_equals($this->binary($digest),hash('sha256',$token,true)); }
    private function binary(mixed $value): string { if (is_resource($value)) $value=stream_get_contents($value); return is_string($value)?$value:''; }
    private function lastPolygonChunk(string $value): string { $parts=explode('|',$value); return (string)end($parts); }
    private function forUpdate(): string { return $this->connection->getDatabasePlatform() instanceof \Doctrine\DBAL\Platforms\SQLitePlatform ? '' : ' FOR UPDATE'; }
    private function now(): int { return (int)floor(microtime(true)*1000); }
}
