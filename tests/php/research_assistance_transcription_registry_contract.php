<?php

declare(strict_types=1);

require dirname(__DIR__,2).'/vendor/autoload.php';

use App\Service\PublicationJcsCanonicalizer;
use App\Service\ResearchAssistanceAuthorization;
use App\Service\ResearchAssistanceException;
use App\Service\ResearchAssistanceFingerprint;
use App\Service\ResearchAssistancePolygonValidator;
use App\Service\ResearchAssistanceRegistry;
use App\Service\ResearchAssistanceRegistryReadiness;
use App\Service\ResearchAssistanceRegistrySchema;
use Doctrine\DBAL\DriverManager;

$db=DriverManager::getConnection(['driver'=>'pdo_sqlite','memory'=>true]);
foreach ([
    'CREATE TABLE yluser (id INTEGER PRIMARY KEY, username TEXT NOT NULL)',
    'CREATE TABLE ylrole (id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL, user_id INTEGER NOT NULL, type INTEGER NOT NULL)',
    'CREATE TABLE ylbase (id INTEGER PRIMARY KEY, uuid TEXT NOT NULL, project_id INTEGER NOT NULL)',
    'CREATE TABLE ylview (id INTEGER PRIMARY KEY, hash TEXT NOT NULL, width INTEGER NOT NULL, height INTEGER NOT NULL)',
    'CREATE TABLE yllayer (id INTEGER PRIMARY KEY, VIEW_id INTEGER NOT NULL, polygons TEXT NOT NULL)',
    'CREATE TABLE ylflexmetadatarecord (id INTEGER PRIMARY KEY, OWNER_id INTEGER NOT NULL, language TEXT NOT NULL)',
    'CREATE TABLE keyvaluepair (id INTEGER PRIMARY KEY, PARENT_id INTEGER NOT NULL, keyname TEXT NOT NULL, value TEXT NOT NULL)',
] as $sql) $db->executeStatement($sql);
foreach ([[11,'researcher'],[12,'admin'],[13,'guest']] as [$id,$name]) $db->insert('yluser',['id'=>$id,'username'=>$name]);
foreach ([[1,7,11,1],[2,7,12,2],[3,7,13,0]] as [$id,$project,$user,$type]) $db->insert('ylrole',['id'=>$id,'project_id'=>$project,'user_id'=>$user,'type'=>$type]);
$db->insert('ylbase',['id'=>20,'uuid'=>'11111111-1111-4111-8111-111111111111','project_id'=>7]);
$db->insert('ylview',['id'=>20,'hash'=>'f4-t2-source-hash','width'=>2400,'height'=>1600]);
$db->insert('ylbase',['id'=>21,'uuid'=>'22222222-2222-4222-8222-222222222222','project_id'=>7]);
$db->insert('yllayer',['id'=>21,'VIEW_id'=>20,'polygons'=>'F;0.1#0.1;0.3#0.1;0.2#0.3']);
$db->insert('ylflexmetadatarecord',['id'=>30,'OWNER_id'=>21,'language'=>'de']);
$original='{#}regular{#}Bestehende Anmerkung';
$db->insert('keyvaluepair',['id'=>40,'PARENT_id'=>30,'keyname'=>'HIBase.comment','value'=>$original]);

$schema=new ResearchAssistanceRegistrySchema($db); $schema->install();
$registry=new ResearchAssistanceRegistry($db,new ResearchAssistanceRegistryReadiness($schema,$db,true),new ResearchAssistanceAuthorization($db),new ResearchAssistanceFingerprint(new PublicationJcsCanonicalizer()),new ResearchAssistancePolygonValidator());
$reason=static function(callable $operation): ?string { try { $operation(); } catch (ResearchAssistanceException $exception) { return $exception->reasonCode; } return null; };
$checks=[];

$configuration=$registry->configureTranscription(7,12,true);
$checks['closedProfileRequiresExplicitProjectAdminEnablement']=$configuration['enabled']===true && $configuration['languages']===['de','en']
    && $reason(static fn()=>$registry->configureTranscription(7,11,false))==='research_assistance_forbidden';

// Deliberately vary JSON key order: object order is not semantic.
$requested=$registry->requestTranscription(7,11,20,21,30,'HIBase.comment','de','de',['height'=>220,'x'=>100,'rotation'=>0,'width'=>400,'y'=>80]);
$checks['boundedRequestIsPrivateQueuedWork']=$requested['state']==='REQUESTED'
    && preg_match('/\A[0-9a-f-]{36}\z/D',(string)$requested['suggestionId'])===1
    && $reason(static fn()=>$registry->requestTranscription(7,11,20,21,30,'HIBase.comment','de','de',['x'=>100,'y'=>80,'width'=>400,'height'=>220,'rotation'=>0]))==='research_assistance_target_has_active_suggestion';
$checks['languageTargetAndCropProfilesFailClosed']=$reason(static fn()=>$registry->requestTranscription(7,12,20,21,30,'HIBase.comment','de','fr',['x'=>0,'y'=>0,'width'=>10,'height'=>10,'rotation'=>0]))==='research_assistance_ocr_language_unsupported'
    && $reason(static fn()=>$registry->requestTranscription(7,12,20,21,30,'HIBase.title','de','de',['x'=>0,'y'=>0,'width'=>10,'height'=>10,'rotation'=>0]))==='research_assistance_target_unsupported'
    && $reason(static fn()=>$registry->requestTranscription(7,12,20,21,30,'HIBase.comment','de','de',['x'=>2399,'y'=>0,'width'=>10,'height'=>10,'rotation'=>0]))==='research_assistance_crop_invalid';

$work=$registry->claimTranscription();
$proposal="Zeile eins – Ägypten\nZeile zwei";
$completed=is_array($work) && $work['engineLanguage']==='deu' && $work['region']['x']===100
    && $registry->completeTranscription((int)$work['id'],$proposal,['name'=>'tesseract','version'=>'5.5.3','digest'=>str_repeat('a',64)]);
$ready=$registry->status(7,11,(string)$requested['suggestionId']);
$checks['workerProducesReviewOnlyWithRegionEvidence']=$completed && $ready['state']==='READY' && $ready['proposal']===$proposal
    && $ready['evidence']['region']===['height'=>220,'x'=>100,'rotation'=>0,'width'=>400,'y'=>80]
    && $db->fetchOne('SELECT value FROM keyvaluepair WHERE id=40')===$original;

$reviewed=$proposal."\nKorrektur";
$final=$original.'{#}regular{#}'."\n".$reviewed;
$adoption=$registry->adoptTranscription(7,11,(string)$requested['suggestionId'],$reviewed,$final,'append');
$checks['reviewAndAdoptionStillDoNotMutateResearchData']=$adoption['state']==='ADOPTED_TO_DRAFT' && $adoption['corrected']===true
    && $db->fetchOne('SELECT value FROM keyvaluepair WHERE id=40')===$original;

$records=[30=>['projectId'=>7,'values'=>['HIBase.comment'=>$final]]];
$db->beginTransaction(); $registry->finalizeTranscriptionBatch($adoption['adoptionToken'],11,$records); $db->update('keyvaluepair',['value'=>$final],['id'=>40]); $db->rollBack();
$checks['failedLegacySaveRollsBackValueAndProvenance']=$db->fetchOne('SELECT value FROM keyvaluepair WHERE id=40')===$original
    && $registry->status(7,11,(string)$requested['suggestionId'])['state']==='ADOPTED_TO_DRAFT';
$db->beginTransaction(); $registry->finalizeTranscriptionBatch($adoption['adoptionToken'],11,$records); $db->update('keyvaluepair',['value'=>$final],['id'=>40]); $db->commit();
$checks['ordinaryLegacySaveCommitsValueAndProvenanceAtomically']=$db->fetchOne('SELECT value FROM keyvaluepair WHERE id=40')===$final
    && $registry->status(7,11,(string)$requested['suggestionId'])['state']==='APPLIED';

$cancelled=$registry->requestTranscription(7,11,20,21,30,'HIBase.comment','de','de',['x'=>0,'y'=>0,'width'=>2400,'height'=>1600,'rotation'=>0]);
$checks['cancellationIsTerminalAndByteExact']=$registry->cancelTranscription(7,11,(string)$cancelled['suggestionId'])==='CANCELLED'
    && $db->fetchOne('SELECT value FROM keyvaluepair WHERE id=40')===$final;

$stale=$registry->requestTranscription(7,11,20,21,30,'HIBase.comment','de','de',['x'=>0,'y'=>0,'width'=>2400,'height'=>1600,'rotation'=>0]);
$db->update('keyvaluepair',['value'=>$final.'{#}regular{#}extern'],['id'=>40]);
$checks['concurrentTargetEditMakesQueuedWorkStaleWithoutOverwrite']=$registry->claimTranscription()===null
    && $registry->status(7,11,(string)$stale['suggestionId'])['state']==='STALE'
    && str_ends_with((string)$db->fetchOne('SELECT value FROM keyvaluepair WHERE id=40'),'extern');

$failed=array_keys(array_filter($checks,static fn(bool $ok):bool=>!$ok));
if ($failed!==[]) { fwrite(STDERR,'Failed F4-T2 registry assertions: '.implode(', ',$failed).PHP_EOL); exit(1); }
echo json_encode($checks,JSON_THROW_ON_ERROR|JSON_UNESCAPED_SLASHES);
