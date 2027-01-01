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
    'CREATE TABLE ylbase (id INTEGER PRIMARY KEY, uuid TEXT NOT NULL, project_id INTEGER NOT NULL, base TEXT NOT NULL)',
    'CREATE TABLE ylobject (id INTEGER PRIMARY KEY)',
    'CREATE TABLE ylobjectcontent (id INTEGER PRIMARY KEY, OBJECT_id INTEGER NOT NULL)',
    'CREATE TABLE ylflexmetadatarecord (id INTEGER PRIMARY KEY, OWNER_id INTEGER NOT NULL, language TEXT NOT NULL)',
    'CREATE TABLE keyvaluepair (id INTEGER PRIMARY KEY, PARENT_id INTEGER NOT NULL, keyname TEXT NOT NULL, value TEXT NOT NULL)',
    'CREATE TABLE ylflexmetadatatemplate (id INTEGER PRIMARY KEY, PROJECT_id INTEGER NOT NULL, namespaceprefix TEXT NOT NULL)',
    'CREATE TABLE ylflexmetadataset (id INTEGER PRIMARY KEY, TEMPLATE_id INTEGER NOT NULL, tagname TEXT NOT NULL, richtext INTEGER NOT NULL)',
] as $sql) $db->executeStatement($sql);
$db->insert('yluser',['id'=>11,'username'=>'researcher']);
$db->insert('yluser',['id'=>12,'username'=>'admin']);
$db->insert('ylrole',['id'=>1,'project_id'=>7,'user_id'=>11,'type'=>1]);
$db->insert('ylrole',['id'=>2,'project_id'=>7,'user_id'=>12,'type'=>2]);
$db->insert('ylbase',['id'=>50,'uuid'=>'11111111-1111-4111-8111-111111111111','project_id'=>7,'base'=>'YLObject']);
$db->insert('ylobject',['id'=>50]);
$db->insert('ylbase',['id'=>60,'uuid'=>'22222222-2222-4222-8222-222222222222','project_id'=>7,'base'=>'YLInscription']);
$db->insert('ylobjectcontent',['id'=>60,'OBJECT_id'=>50]);
$db->insert('ylflexmetadatatemplate',['id'=>80,'PROJECT_id'=>7,'namespaceprefix'=>'dc']);
$db->insert('ylflexmetadataset',['id'=>81,'TEMPLATE_id'=>80,'tagname'=>'title','richtext'=>0]);
$db->insert('ylflexmetadataset',['id'=>82,'TEMPLATE_id'=>80,'tagname'=>'description','richtext'=>1]);
$db->insert('ylflexmetadatatemplate',['id'=>90,'PROJECT_id'=>7,'namespaceprefix'=>'HIBase']);
$db->insert('ylflexmetadataset',['id'=>91,'TEMPLATE_id'=>90,'tagname'=>'content','richtext'=>1]);
$db->insert('ylflexmetadatarecord',['id'=>70,'OWNER_id'=>50,'language'=>'de']);
$db->insert('keyvaluepair',['id'=>100,'PARENT_id'=>70,'keyname'=>'dc.title','value'=>'']);
$db->insert('keyvaluepair',['id'=>101,'PARENT_id'=>70,'keyname'=>'dc.description','value'=>'{#}regular{#}Vorhanden']);
$db->insert('ylflexmetadatarecord',['id'=>71,'OWNER_id'=>60,'language'=>'de']);
$source='{#}bold{#}Befund{#}regular{#} aus Grab 12 mit {#}link:target-uuid{#}Referenz und Literal {\\#} Zeichen';
$db->insert('keyvaluepair',['id'=>102,'PARENT_id'=>71,'keyname'=>'HIBase.content','value'=>$source]);
$db->insert('ylflexmetadatarecord',['id'=>72,'OWNER_id'=>60,'language'=>'en']);
$db->insert('keyvaluepair',['id'=>103,'PARENT_id'=>72,'keyname'=>'HIBase.content','value'=>'{#}regular{#}English evidence']);

$schema=new ResearchAssistanceRegistrySchema($db); $schema->install();
$registry=new ResearchAssistanceRegistry($db,new ResearchAssistanceRegistryReadiness($schema,$db,true),new ResearchAssistanceAuthorization($db),new ResearchAssistanceFingerprint(new PublicationJcsCanonicalizer()),new ResearchAssistancePolygonValidator());
$reason=static function(callable $operation): ?string { try { $operation(); } catch(ResearchAssistanceException $exception) { return $exception->reasonCode; } return null; };
$checks=[];

$configuration=$registry->configureMetadata(7,12,true);
$checks['profileIsClosedProjectScopedAndRequiresNoModel']=$configuration['enabled']===true && $configuration['kind']==='extractive'
    && $reason(static fn()=>$registry->configureMetadata(7,11,false))==='research_assistance_forbidden';

$simple=$registry->requestMetadataValue(7,11,50,70,'dc.title','de',80,81,60,71,'HIBase.content','de',0,6);
$simpleStatus=$registry->status(7,11,$simple['suggestionId']);
$checks['simpleFieldProposalIsExactSelectedEvidence']=$simple['state']==='READY' && $simple['proposal']==='Befund'
    && $simpleStatus['proposal']==='Befund' && $simpleStatus['evidence']['kind']==='extractive'
    && $db->fetchOne('SELECT value FROM keyvaluepair WHERE id=100')==='';
$simpleAdoption=$registry->adoptMetadataValue(7,11,$simple['suggestionId'],'Befund','Befund','insert');
$records=[70=>['projectId'=>7,'values'=>['dc.title'=>'Befund','dc.description'=>'{#}regular{#}Vorhanden']]];
$db->beginTransaction(); $registry->finalizeMetadataAssistanceBatch($simpleAdoption['adoptionToken'],11,$records); $db->update('keyvaluepair',['value'=>'Befund'],['id'=>100]); $db->rollBack();
$checks['failedSaveRollsBackValueAndProvenance']=$db->fetchOne('SELECT value FROM keyvaluepair WHERE id=100')==='' && $registry->status(7,11,$simple['suggestionId'])['state']==='ADOPTED_TO_DRAFT';
$db->beginTransaction(); $registry->finalizeMetadataAssistanceBatch($simpleAdoption['adoptionToken'],11,$records); $db->update('keyvaluepair',['value'=>'Befund'],['id'=>100]); $db->commit();
$checks['ordinaryLegacySaveCommitsValueAndProvenance']=$db->fetchOne('SELECT value FROM keyvaluepair WHERE id=100')==='Befund' && $registry->status(7,11,$simple['suggestionId'])['state']==='APPLIED';

$plain='Befund aus Grab 12 mit Referenz und Literal {#} Zeichen';
$literalStart=mb_strpos($plain,'{#}',0,'UTF-8');
$rich=$registry->requestMetadataValue(7,11,50,70,'dc.description','de',80,82,60,71,'HIBase.content','de',$literalStart,$literalStart+3);
$richFinal='{#}regular{#}Vorhanden{#}regular{#}' . "\n" . '{#}regular{#}{\\#}';
$richAdoption=$registry->adoptMetadataValue(7,11,$rich['suggestionId'],'{#}',$richFinal,'append');
$checks['richTargetEscapesLegacyDelimiterWithoutInventingStylesOrLinks']=$rich['proposal']==='{#}' && $richAdoption['corrected']===false;

$mismatch=$reason(static fn()=>$registry->requestMetadataValue(7,11,50,70,'dc.title','de',80,81,60,72,'HIBase.content','en',0,7));
$badTemplate=$reason(static fn()=>$registry->requestMetadataValue(7,11,50,70,'dc.title','de',80,82,60,71,'HIBase.content','de',0,6));
$tooLarge=$reason(static fn()=>$registry->requestMetadataValue(7,11,50,70,'dc.title','de',80,81,60,71,'HIBase.content','de',0,9000));
$checks['languageTemplateAndBoundsFailClosed']=$mismatch==='research_assistance_language_mismatch' && $badTemplate==='research_assistance_suggestion_stale' && $tooLarge==='research_assistance_evidence_selection_invalid';

$registry->reject(7,11,$rich['suggestionId'],'draft_reset');
$stale=$registry->requestMetadataValue(7,11,50,70,'dc.description','de',80,82,60,71,'HIBase.content','de',0,6);
$db->update('keyvaluepair',['value'=>$source.' extern'],['id'=>102]);
$checks['concurrentSourceEditMakesProposalStaleWithoutOverwrite']=$reason(static fn()=>$registry->adoptMetadataValue(7,11,$stale['suggestionId'],'Befund','{#}regular{#}Befund','replace'))==='research_assistance_suggestion_stale'
    && $db->fetchOne('SELECT value FROM keyvaluepair WHERE id=101')==='{#}regular{#}Vorhanden';

$failed=array_keys(array_filter($checks,static fn(bool $passed):bool=>!$passed));
if ($failed!==[]) { fwrite(STDERR,'Failed F4-T3 registry assertions: '.implode(', ',$failed).PHP_EOL); exit(1); }
echo json_encode($checks,JSON_THROW_ON_ERROR|JSON_UNESCAPED_SLASHES);
