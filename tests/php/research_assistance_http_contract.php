<?php

declare(strict_types=1);

$testRoot = sys_get_temp_dir().'/yenda-assistance-http-'.bin2hex(random_bytes(6));
mkdir($testRoot.'/bin',0700,true);
mkdir($testRoot.'/tessdata',0700,true);
file_put_contents($testRoot.'/bin/tesseract',"#!/bin/sh\nexit 0\n");
chmod($testRoot.'/bin/tesseract',0700);
file_put_contents($testRoot.'/tessdata/deu.traineddata','fixture');
file_put_contents($testRoot.'/tessdata/eng.traineddata','fixture');
foreach ([
    'APP_ENV' => 'test',
    'APP_DEBUG' => '1',
    'APP_SECRET' => 'research-assistance-http-contract',
    'DATABASE_URL' => 'sqlite:///:memory:',
    'LOCK_DSN' => 'flock',
    'YENDA_STORAGE_DIR' => $testRoot.'/storage',
    'YENDA_RESEARCH_ASSISTANCE_ENABLED' => '1',
    'YENDA_OCR_COMMAND' => $testRoot.'/bin/tesseract',
    'YENDA_OCR_TESSDATA_DIR' => $testRoot.'/tessdata',
] as $name => $value) {
    $_SERVER[$name] = $_ENV[$name] = $value;
    putenv($name.'='.$value);
}

require dirname(__DIR__, 2).'/vendor/autoload.php';

use App\Entity\legacy\YLLanguage;
use App\Entity\legacy\YLLayer;
use App\Entity\legacy\YLInscription;
use App\Entity\legacy\YLObject;
use App\Entity\legacy\YLProject;
use App\Entity\legacy\YLRole;
use App\Entity\legacy\YLUser;
use App\Entity\legacy\YLView;
use App\Entity\legacy\YLFlexMetadataRecord;
use App\Entity\legacy\YLFlexMetadataTemplate;
use App\Entity\legacy\YLFlexMetadataSet;
use App\Entity\legacy\YLKeyValue;
use App\Entity\legacy\YL_Roles;
use App\Kernel;
use App\Service\ResearchAssistanceRegistrySchema;
use App\Service\ResearchAssistanceRegistry;
use Doctrine\Common\Collections\ArrayCollection;
use Doctrine\ORM\EntityManagerInterface;
use Doctrine\ORM\Tools\SchemaTool;
use Symfony\Component\HttpFoundation\Request;

$removeDirectory = static function (string $directory) use (&$removeDirectory): void {
    if (!is_dir($directory)) return;
    foreach (scandir($directory) ?: [] as $entry) {
        if ($entry === '.' || $entry === '..') continue;
        $path = $directory.'/'.$entry;
        is_dir($path) ? $removeDirectory($path) : @unlink($path);
    }
    @rmdir($directory);
};

$kernel = new Kernel('test', true);
try {
    $kernel->boot();
    $container = $kernel->getContainer()->get('test.service_container');
    $entityManager = $container->get('doctrine')->getManager();
    if (!$entityManager instanceof EntityManagerInterface) throw new RuntimeException('Doctrine entity manager unavailable.');
    $entityManager->getConfiguration()->getMetadataCache()?->clear();
    (new SchemaTool($entityManager))->createSchema($entityManager->getMetadataFactory()->getAllMetadata());
    $container->get(ResearchAssistanceRegistrySchema::class)->install();

    $project = new YLProject();
    $project->setQuota(1000000);
    $language = new YLLanguage('de');
    $language->setProject($project);
    $project->getLanguages()->add($language);
    $project->setDefaultLanguage($language);
	$hiTemplate=new YLFlexMetadataTemplate(); $hiTemplate->setNamespacePrefix('HIBase'); $hiTemplate->setNamespaceURI('urn:yenda:hibase'); $hiTemplate->setNamespaceURL(''); $hiTemplate->setProject($project);
	$hiContentSet=new YLFlexMetadataSet('content',$hiTemplate,true); $hiTemplate->setEntries(new ArrayCollection([$hiContentSet])); $project->getTemplates()->add($hiTemplate);
	$dcTemplate=new YLFlexMetadataTemplate(); $dcTemplate->setNamespacePrefix('dc'); $dcTemplate->setNamespaceURI('http://purl.org/dc/elements/1.1/'); $dcTemplate->setNamespaceURL(''); $dcTemplate->setProject($project);
	$dcTitleSet=new YLFlexMetadataSet('title',$dcTemplate,false); $dcTemplate->setEntries(new ArrayCollection([$dcTitleSet])); $project->getTemplates()->add($dcTemplate);
    $foreignProject = new YLProject();
    $foreignProject->setQuota(1000000);
    $foreignLanguage = new YLLanguage('de');
    $foreignLanguage->setProject($foreignProject);
    $foreignProject->getLanguages()->add($foreignLanguage);
    $foreignProject->setDefaultLanguage($foreignLanguage);
    $users = [];
    foreach (['admin', 'researcher', 'guest', 'foreign'] as $username) {
        $users[$username] = new YLUser('Test', 'Researcher', $username.'@example.test', $username, $username.'-secret');
        $entityManager->persist($users[$username]);
    }
    $entityManager->persist($project);
	$entityManager->persist($hiTemplate); $entityManager->persist($hiContentSet); $entityManager->persist($dcTemplate); $entityManager->persist($dcTitleSet);
    $entityManager->persist($foreignProject);
    $entityManager->flush();
    foreach ([
        ['admin', $project, YL_Roles::ADMIN],
        ['researcher', $project, YL_Roles::USER],
        ['guest', $project, YL_Roles::GUEST],
        ['foreign', $foreignProject, YL_Roles::ADMIN],
    ] as [$username, $roleProject, $role]) $entityManager->persist(new YLRole($users[$username], $roleProject, $role));

    $object = new YLObject('33333333-3333-4333-8333-333333333333');
    $object->setProject($project);
    $view = new YLView('source.jpg', 'media-hash-v1', 'http-contract', $object, '44444444-4444-4444-8444-444444444444');
    $view->setProject($project);
    $view->setWidth(1200);
    $view->setHeight(800);
    $view->setLayers(new ArrayCollection());
	$otherObject=new YLObject('77777777-7777-4777-8777-777777777777');
	$otherObject->setProject($project);
	$otherView=new YLView('other.jpg','other-media-hash','other-http-contract',$otherObject,'88888888-8888-4888-8888-888888888888');
	$otherView->setProject($project); $otherView->setWidth(600); $otherView->setHeight(400); $otherView->setLayers(new ArrayCollection());
    $layer = new YLLayer($view, 255, 0, 0, 0.5, '55555555-5555-4555-8555-555555555555', 'R;0.1#0.1;0.3#0.1;0.3#0.3;0.1#0.3');
    $layer->setProject($project);
	$inscription=new YLInscription($object,'66666666-6666-4666-8666-666666666666');
	$inscription->setProject($project);
    foreach ([$object, $view, $layer,$inscription,$otherObject,$otherView] as $entity) $entityManager->persist($entity);
	$metadataRecord = new YLFlexMetadataRecord('de',$layer);
	$metadataValue = new YLKeyValue('HIBase.comment','{#}regular{#}Vorhanden');
	$metadataRecord->addEntry($metadataValue);
	$layer->getMetadata()->add($metadataRecord);
	$entityManager->persist($metadataRecord);
	$inscriptionRecord=new YLFlexMetadataRecord('de',$inscription);
	$inscriptionValue=new YLKeyValue('HIBase.content','{#}regular{#}Alte Inschrift');
	$inscriptionRecord->addEntry($inscriptionValue);
	$inscription->getMetadata()->add($inscriptionRecord);
	$entityManager->persist($inscriptionRecord);
	$objectRecord=new YLFlexMetadataRecord('de',$object);
	$objectTitleValue=new YLKeyValue('dc.title','');
	$objectRecord->addEntry($objectTitleValue); $object->getMetadata()->add($objectRecord); $entityManager->persist($objectRecord);
    $entityManager->flush();
    $object->addView($view);
	$object->addView($inscription);
    $object->setDefaultView($view);
	$otherObject->addView($otherView); $otherObject->setDefaultView($otherView);
    $entityManager->flush();

    $projectId = $project->getId();
    $viewId = $view->getId();
    $layerId = $layer->getId();
    $original = $layer->getPolygons();
    $proposal = 'F;0.2#0.2;0.4#0.2;0.3#0.5';

    $request = static function (string $method, string $path, ?string $cookie = null, ?string $body = null, array $headers = []) use ($kernel): array {
        $server = ['REMOTE_ADDR'=>'2001:db8::77','HTTPS'=>'on','CONTENT_TYPE'=>'application/json'];
        $cookies = [];
        if ($cookie !== null) {
            [$name,$value] = array_pad(explode('=', $cookie, 2), 2, '');
            if ($name !== '') $cookies[$name] = rawurldecode($value);
        }
        foreach ($headers as $name => $value) {
            if (strtolower($name) === 'content-type') $server['CONTENT_TYPE'] = $value;
            else $server['HTTP_'.strtoupper(str_replace('-', '_', $name))] = $value;
        }
        $httpRequest = Request::create('https://app.example.org'.$path, $method, cookies:$cookies, server:$server, content:$body);
        $response = $kernel->handle($httpRequest);
        $content = (string)$response->getContent();
        $json = str_contains((string)$response->headers->get('Content-Type'), 'json') && $content !== ''
            ? json_decode($content, true, 32, JSON_THROW_ON_ERROR) : null;
        $responseCookie = $cookie;
        foreach ($response->headers->getCookies() as $candidate) $responseCookie = $candidate->getName().'='.rawurlencode((string)$candidate->getValue());
        $result = [
            'status'=>$response->getStatusCode(),'json'=>$json,'body'=>$content,'cookie'=>$responseCookie,
            'cache'=>$response->headers->get('Cache-Control'),'cors'=>$response->headers->get('Access-Control-Allow-Origin'),
            'challenge'=>$response->headers->get('WWW-Authenticate'),'csp'=>$response->headers->get('Content-Security-Policy'),
        ];
        $kernel->terminate($httpRequest, $response);
        return $result;
    };
    $login = static function (string $username) use ($request): array {
        $bootstrap = $request('GET', '/api/browser/session');
        $csrf = (string)($bootstrap['json']['csrfToken'] ?? '');
        $authenticated = $request('POST', '/api/browser/session', $bootstrap['cookie'], json_encode(['username'=>$username,'password'=>$username.'-secret'], JSON_THROW_ON_ERROR), ['X-Yenda-CSRF-Token'=>$csrf]);
        return ['cookie'=>$authenticated['cookie'],'csrf'=>(string)($authenticated['json']['csrfToken'] ?? '')];
    };
    $sessions = [];
    foreach (array_keys($users) as $username) $sessions[$username] = $login($username);
    $base = '/api/editor/assistance/projects/'.$projectId;

    $anonymous = $request('GET', $base.'/configuration');
    $basic = $request('GET', $base.'/configuration', null, null, ['Authorization'=>'Basic '.base64_encode('admin:admin-secret')]);
    $guestConfiguration = $request('GET', $base.'/configuration', $sessions['guest']['cookie']);
    $foreignConfiguration = $request('GET', $base.'/configuration', $sessions['foreign']['cookie']);
    $missingCsrf = $request('PATCH', $base.'/configuration', $sessions['admin']['cookie'], '{"enabled":true}');
    $userConfigure = $request('PATCH', $base.'/configuration', $sessions['researcher']['cookie'], '{"enabled":true}', ['X-Yenda-CSRF-Token'=>$sessions['researcher']['csrf']]);
    $enabled = $request('PATCH', $base.'/configuration', $sessions['admin']['cookie'], '{"enabled":true}', ['X-Yenda-CSRF-Token'=>$sessions['admin']['csrf']]);
    $unexpected = $request('POST', $base.'/polygon-suggestions', $sessions['researcher']['cookie'], '{"viewId":'.$viewId.',"layerId":'.$layerId.',"seedX":200,"seedY":200,"proposal":"'.$proposal.'","generatorProfile":"yenda-color-region-v1","providerUrl":"https://example.test"}', ['X-Yenda-CSRF-Token'=>$sessions['researcher']['csrf']]);
    $guestRequest = $request('POST', $base.'/polygon-suggestions', $sessions['guest']['cookie'], json_encode(['viewId'=>$viewId,'layerId'=>$layerId,'seedX'=>200,'seedY'=>200,'proposal'=>$proposal,'generatorProfile'=>'yenda-color-region-v1'], JSON_THROW_ON_ERROR), ['X-Yenda-CSRF-Token'=>$sessions['guest']['csrf']]);
    $created = $request('POST', $base.'/polygon-suggestions', $sessions['researcher']['cookie'], json_encode(['viewId'=>$viewId,'layerId'=>$layerId,'seedX'=>200,'seedY'=>200,'proposal'=>$proposal,'generatorProfile'=>'yenda-color-region-v1'], JSON_THROW_ON_ERROR), ['X-Yenda-CSRF-Token'=>$sessions['researcher']['csrf']]);
    $suggestionId = (string)($created['json']['suggestionId'] ?? '');
    $final = $original.'|'.$proposal;
    $adopted = $request('POST', $base.'/suggestions/'.$suggestionId.'/adoption', $sessions['researcher']['cookie'], json_encode(['finalValue'=>$final], JSON_THROW_ON_ERROR), ['X-Yenda-CSRF-Token'=>$sessions['researcher']['csrf']]);
    $token = (string)($adopted['json']['adoptionToken'] ?? '');
    $beforeSave = (string)$entityManager->getConnection()->fetchOne('SELECT polygons FROM yllayer WHERE id = :id', ['id'=>$layerId]);
    $saved = $request('PATCH', '/api/legacy/updateLayerProperties', $sessions['researcher']['cookie'], json_encode(['id'=>$layerId,'red'=>255,'green'=>0,'blue'=>0,'opacity'=>0.5,'polygons'=>$final], JSON_THROW_ON_ERROR), ['X-Yenda-CSRF-Token'=>$sessions['researcher']['csrf'],'X-Yenda-Assistance-Adoption'=>$token]);
    $afterSave = (string)$entityManager->getConnection()->fetchOne('SELECT polygons FROM yllayer WHERE id = :id', ['id'=>$layerId]);
    $status = $request('GET', $base.'/suggestions/'.$suggestionId, $sessions['researcher']['cookie']);
    $basicClaim = $request('PATCH', '/api/legacy/updateLayerProperties', null, json_encode(['id'=>$layerId,'red'=>255,'green'=>0,'blue'=>0,'opacity'=>0.5,'polygons'=>$original], JSON_THROW_ON_ERROR), ['Authorization'=>'Basic '.base64_encode('researcher:researcher-secret'),'X-Yenda-Assistance-Adoption'=>$token]);
    $afterBasicClaim = (string)$entityManager->getConnection()->fetchOne('SELECT polygons FROM yllayer WHERE id = :id', ['id'=>$layerId]);

    $transcriptionConfiguration = $request('PATCH', $base.'/transcription-configuration', $sessions['admin']['cookie'], '{"enabled":true}', ['X-Yenda-CSRF-Token'=>$sessions['admin']['csrf']]);
	$transcriptionCreated = $request('POST', $base.'/transcription-jobs', $sessions['researcher']['cookie'], json_encode([
		'viewId'=>$viewId,'layerId'=>$layerId,'recordId'=>$metadataRecord->getId(),'targetKey'=>'HIBase.comment','targetLanguage'=>'de','ocrLanguage'=>'de',
		'region'=>['x'=>100,'y'=>100,'width'=>300,'height'=>180,'rotation'=>0],
	],JSON_THROW_ON_ERROR), ['X-Yenda-CSRF-Token'=>$sessions['researcher']['csrf']]);
	$transcriptionId=(string)($transcriptionCreated['json']['suggestionId']??'');
	$registry=$container->get(ResearchAssistanceRegistry::class);
	$work=$registry->claimTranscription();
	$registry->completeTranscription((int)$work['id'],"Erkannte Zeile\nZweite Zeile",['name'=>'tesseract','version'=>'5.5.3','digest'=>str_repeat('b',64)]);
	$transcriptionReady=$request('GET',$base.'/suggestions/'.$transcriptionId,$sessions['researcher']['cookie']);
	$transcriptionFinal='{#}regular{#}Vorhanden{#}regular{#}'."\nErkannte Zeile\nZweite Zeile";
	$transcriptionAdopted=$request('POST',$base.'/suggestions/'.$transcriptionId.'/transcription-adoption',$sessions['researcher']['cookie'],json_encode(['reviewedText'=>"Erkannte Zeile\nZweite Zeile",'finalValue'=>$transcriptionFinal,'mode'=>'append'],JSON_THROW_ON_ERROR),['X-Yenda-CSRF-Token'=>$sessions['researcher']['csrf']]);
	$transcriptionToken=(string)($transcriptionAdopted['json']['adoptionToken']??'');
	$metadataSaved=$request('PATCH','/api/legacy/updateFlexMetadataRecords',$sessions['researcher']['cookie'],json_encode([[
		'id'=>$metadataRecord->getId(),'language'=>'de','contents'=>[['id'=>$metadataValue->getId(),'key'=>'HIBase.comment','value'=>$transcriptionFinal]],
	]],JSON_THROW_ON_ERROR),['X-Yenda-CSRF-Token'=>$sessions['researcher']['csrf'],'X-Yenda-Assistance-Adoption'=>$transcriptionToken]);
	$transcriptionStatus=$request('GET',$base.'/suggestions/'.$transcriptionId,$sessions['researcher']['cookie']);

	$inscriptionCreated=$request('POST',$base.'/transcription-jobs',$sessions['researcher']['cookie'],json_encode([
		'viewId'=>$viewId,'targetType'=>'INSCRIPTION','targetId'=>$inscription->getId(),'recordId'=>$inscriptionRecord->getId(),'targetKey'=>'HIBase.content','targetLanguage'=>'de','ocrLanguage'=>'de',
		'region'=>['x'=>0,'y'=>0,'width'=>1200,'height'=>800,'rotation'=>0],
	],JSON_THROW_ON_ERROR),['X-Yenda-CSRF-Token'=>$sessions['researcher']['csrf']]);
	$crossObjectInscription=$request('POST',$base.'/transcription-jobs',$sessions['researcher']['cookie'],json_encode([
		'viewId'=>$otherView->getId(),'targetType'=>'INSCRIPTION','targetId'=>$inscription->getId(),'recordId'=>$inscriptionRecord->getId(),'targetKey'=>'HIBase.content','targetLanguage'=>'de','ocrLanguage'=>'de',
		'region'=>['x'=>0,'y'=>0,'width'=>600,'height'=>400,'rotation'=>0],
	],JSON_THROW_ON_ERROR),['X-Yenda-CSRF-Token'=>$sessions['researcher']['csrf']]);
	$inscriptionId=(string)($inscriptionCreated['json']['suggestionId']??'');
	$inscriptionWork=$registry->claimTranscription();
	$inscriptionChunks=[['mode'=>'bold','text'=>'Inschrift'],['mode'=>'regular','text'=>"\n"],['mode'=>'italic','text'=>'Zeile']];
	$registry->completeTranscription((int)$inscriptionWork['id'],"Inschrift\nZeile",['name'=>'tesseract','version'=>'5.5.3','digest'=>str_repeat('c',64)],$inscriptionChunks);
	$inscriptionReady=$request('GET',$base.'/suggestions/'.$inscriptionId,$sessions['researcher']['cookie']);
	$inscriptionFinal='{#}bold{#}Inschrift{#}regular{#}' . "\n" . '{#}italic{#}Zeile';
	$inscriptionAdopted=$request('POST',$base.'/suggestions/'.$inscriptionId.'/transcription-adoption',$sessions['researcher']['cookie'],json_encode(['reviewedText'=>"Inschrift\nZeile",'finalValue'=>$inscriptionFinal,'mode'=>'replace'],JSON_THROW_ON_ERROR),['X-Yenda-CSRF-Token'=>$sessions['researcher']['csrf']]);
	$inscriptionToken=(string)($inscriptionAdopted['json']['adoptionToken']??'');
	$inscriptionSaved=$request('PATCH','/api/legacy/updateFlexMetadataRecords',$sessions['researcher']['cookie'],json_encode([[
		'id'=>$inscriptionRecord->getId(),'language'=>'de','contents'=>[['id'=>$inscriptionValue->getId(),'key'=>'HIBase.content','value'=>$inscriptionFinal]],
	]],JSON_THROW_ON_ERROR),['X-Yenda-CSRF-Token'=>$sessions['researcher']['csrf'],'X-Yenda-Assistance-Adoption'=>$inscriptionToken]);
	$inscriptionStatus=$request('GET',$base.'/suggestions/'.$inscriptionId,$sessions['researcher']['cookie']);

	$metadataConfiguration=$request('PATCH',$base.'/metadata-configuration',$sessions['admin']['cookie'],'{"enabled":true}',['X-Yenda-CSRF-Token'=>$sessions['admin']['csrf']]);
	$metadataCreated=$request('POST',$base.'/metadata-value-suggestions',$sessions['researcher']['cookie'],json_encode([
		'targetId'=>$object->getId(),'targetRecordId'=>$objectRecord->getId(),'targetKey'=>'dc.title','targetLanguage'=>'de','templateId'=>$dcTemplate->getId(),'setId'=>$dcTitleSet->getId(),
		'sourceId'=>$inscription->getId(),'sourceRecordId'=>$inscriptionRecord->getId(),'sourceKey'=>'HIBase.content','sourceLanguage'=>'de','selectionStart'=>0,'selectionEnd'=>4,
	],JSON_THROW_ON_ERROR),['X-Yenda-CSRF-Token'=>$sessions['researcher']['csrf']]);
	$metadataId=(string)($metadataCreated['json']['suggestionId']??'');
	$metadataAdopted=$request('POST',$base.'/suggestions/'.$metadataId.'/metadata-adoption',$sessions['researcher']['cookie'],json_encode(['reviewedValue'=>'Insc','finalValue'=>'Insc','mode'=>'insert'],JSON_THROW_ON_ERROR),['X-Yenda-CSRF-Token'=>$sessions['researcher']['csrf']]);
	$metadataToken=(string)($metadataAdopted['json']['adoptionToken']??'');
	$metadataSavedValue=$request('PATCH','/api/legacy/updateFlexMetadataRecords',$sessions['researcher']['cookie'],json_encode([[
		'id'=>$objectRecord->getId(),'language'=>'de','contents'=>[['id'=>$objectTitleValue->getId(),'key'=>'dc.title','value'=>'Insc']],
	]],JSON_THROW_ON_ERROR),['X-Yenda-CSRF-Token'=>$sessions['researcher']['csrf'],'X-Yenda-Assistance-Adoption'=>$metadataToken]);
	$metadataStatus=$request('GET',$base.'/suggestions/'.$metadataId,$sessions['researcher']['cookie']);

    $checks = [
        'editorNamespaceRejectsAnonymousAndBasicWithoutChallenge' => $anonymous['status'] === 401 && $basic['status'] === 401 && $anonymous['challenge'] === null && $basic['challenge'] === null,
        'privateResponsesAreNoStoreSameOriginOnly' => str_contains((string)$anonymous['cache'], 'no-store') && $anonymous['cors'] === null && str_contains((string)$anonymous['csp'], "connect-src 'self'"),
        'projectScopeAndRolesFailClosed' => $guestConfiguration['status'] === 200 && $guestConfiguration['json']['canConfigure'] === false && $foreignConfiguration['status'] === 403 && $userConfigure['status'] === 403 && $guestRequest['status'] === 403,
        'mutationRequiresSessionBoundCsrfAndAdminEnablement' => $missingCsrf['status'] === 403 && $enabled['status'] === 200 && $enabled['json']['enabled'] === true,
        'requestShapeRejectsArbitraryRemoteProviderFields' => $unexpected['status'] === 400,
        'proposalAndAdoptionRemainDraftUntilLegacySave' => $created['status'] === 201 && $adopted['status'] === 200 && $beforeSave === $original && preg_match('/\A[A-Za-z0-9_-]{43}\z/D', $token) === 1,
        'assistedLegacyWriteAndAppliedProvenanceCommitAtomically' => $saved['status'] === 200 && $afterSave === $final && $status['status'] === 200 && $status['json']['state'] === 'APPLIED',
        'legacyBasicCallerCannotClaimAssistanceOrMutateWithToken' => $basicClaim['status'] === 409 && $afterBasicClaim === $final,
		'transcriptionUsesPrivateQueueReviewAndOrdinaryLegacySave' => $transcriptionConfiguration['status']===200 && $transcriptionConfiguration['json']['enabled']===true
			&& $transcriptionCreated['status']===202 && $transcriptionReady['json']['state']==='READY' && $transcriptionReady['json']['proposal']==="Erkannte Zeile\nZweite Zeile"
			&& $transcriptionAdopted['status']===200 && $metadataSaved['status']===200 && $transcriptionStatus['json']['state']==='APPLIED'
			&& $entityManager->getConnection()->fetchOne('SELECT value FROM keyvaluepair WHERE id=:id',['id'=>$metadataValue->getId()])===$transcriptionFinal,
		'inscriptionUsesSiblingWholeViewRichReviewAndAtomicLegacySave'=>$inscriptionCreated['status']===202 && $inscriptionWork['preserveLayoutAndStyle']===true
			&& $inscriptionReady['status']===200 && $inscriptionReady['json']['proposal']==="Inschrift\nZeile" && $inscriptionReady['json']['proposalChunks']===$inscriptionChunks
			&& $inscriptionAdopted['status']===200 && $inscriptionSaved['status']===200 && $inscriptionStatus['json']['state']==='APPLIED'
			&& $entityManager->getConnection()->fetchOne('SELECT value FROM keyvaluepair WHERE id=:id',['id'=>$inscriptionValue->getId()])===$inscriptionFinal,
		'inscriptionSourceCannotCrossItsOwningObject'=>$crossObjectInscription['status']===409,
		'metadataExtractionUsesExplicitEvidenceAndAtomicLegacySave'=>$metadataConfiguration['status']===200 && $metadataConfiguration['json']['enabled']===true
			&& $metadataCreated['status']===201 && $metadataCreated['json']['proposal']==='Insc' && $metadataCreated['json']['evidence']['kind']==='extractive'
			&& $metadataAdopted['status']===200 && $metadataSavedValue['status']===200 && $metadataStatus['json']['state']==='APPLIED'
			&& $entityManager->getConnection()->fetchOne('SELECT value FROM keyvaluepair WHERE id=:id',['id'=>$objectTitleValue->getId()])==='Insc',
    ];
    $failed = array_keys(array_filter($checks, static fn (bool $passed): bool => !$passed));
    if ($failed !== []) throw new RuntimeException('Failed Research assistance HTTP assertions: '.implode(', ', $failed));
    echo json_encode($checks, JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES);
} finally {
    $kernel->shutdown();
    $removeDirectory($testRoot);
}
