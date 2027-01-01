<?php

declare(strict_types=1);

namespace App\Controller;

use App\Service\ResearchAssistanceException;
use App\Service\ResearchAssistanceOcrEngine;
use App\Service\ResearchAssistanceRegistry;
use Psr\Log\LoggerInterface;
use Symfony\Bundle\FrameworkBundle\Controller\AbstractController;
use Symfony\Component\HttpFoundation\JsonResponse;
use Symfony\Component\HttpFoundation\Request;
use Symfony\Component\HttpFoundation\Response;
use Symfony\Component\Routing\Attribute\Route;

/** Session/CSRF-only HTTP adapter for bounded, human-reviewed assistance. */
#[Route('/api/editor/assistance/projects/{projectId<\d+>}', name: 'research_assistance_')]
final class ResearchAssistanceController extends AbstractController
{
    private const MAX_BODY_BYTES = 65536;

    public function __construct(private readonly ResearchAssistanceRegistry $registry,private readonly ResearchAssistanceOcrEngine $ocr,private readonly LoggerInterface $logger) {}

    #[Route('/configuration', name: 'configuration', methods: ['GET'])]
    public function configuration(int $projectId, Request $request): JsonResponse
    {
        return $this->execute(fn (): array => $this->registry->configuration($projectId,$this->actor($request)));
    }

    #[Route('/configuration', name: 'configure', methods: ['PATCH'])]
    public function configure(int $projectId, Request $request): JsonResponse
    {
        return $this->execute(function () use ($projectId,$request): array {
            $body=$this->body($request,['enabled']);
            if (!is_bool($body['enabled']??null)) throw ResearchAssistanceException::malformed();
            return $this->registry->configure($projectId,$this->actor($request),$body['enabled']);
        });
    }

    #[Route('/transcription-configuration',name:'transcription_configuration',methods:['GET'])]
    public function transcriptionConfiguration(int $projectId,Request $request): JsonResponse
    {
        return $this->execute(function () use ($projectId,$request): array {
            $configuration=$this->registry->transcriptionConfiguration($projectId,$this->actor($request));
            $configuration['engineAvailable']=$this->ocr->isAvailable();
            $configuration['available']=$configuration['available'] && $configuration['engineAvailable'];
            if (!$configuration['available']) $configuration['enabled']=false;
            return $configuration;
        });
    }

    #[Route('/transcription-configuration',name:'transcription_configure',methods:['PATCH'])]
    public function configureTranscription(int $projectId,Request $request): JsonResponse
    {
        return $this->execute(function () use ($projectId,$request): array {
            $body=$this->body($request,['enabled']);
            if (!is_bool($body['enabled']??null)) throw ResearchAssistanceException::malformed();
            if ($body['enabled']&&!$this->ocr->isAvailable()) throw ResearchAssistanceException::invalid('research_assistance_ocr_engine_unavailable');
            $configuration=$this->registry->configureTranscription($projectId,$this->actor($request),$body['enabled']);
            $configuration['engineAvailable']=$this->ocr->isAvailable();
            return $configuration;
        });
    }

    #[Route('/metadata-configuration',name:'metadata_configuration',methods:['GET'])]
    public function metadataConfiguration(int $projectId,Request $request): JsonResponse
    {
        return $this->execute(fn(): array=>$this->registry->metadataConfiguration($projectId,$this->actor($request)));
    }

    #[Route('/metadata-configuration',name:'metadata_configure',methods:['PATCH'])]
    public function configureMetadata(int $projectId,Request $request): JsonResponse
    {
        return $this->execute(function () use ($projectId,$request): array {
            $body=$this->body($request,['enabled']);
            if (!is_bool($body['enabled']??null)) throw ResearchAssistanceException::malformed();
            return $this->registry->configureMetadata($projectId,$this->actor($request),$body['enabled']);
        });
    }

    #[Route('/polygon-suggestions', name: 'polygon_create', methods: ['POST'])]
    public function createPolygon(int $projectId, Request $request): JsonResponse
    {
        return $this->execute(function () use ($projectId,$request): array {
            $body=$this->body($request,['viewId','layerId','seedX','seedY','proposal','generatorProfile']);
            foreach (['viewId','layerId','seedX','seedY'] as $key) if (!is_int($body[$key]??null)) throw ResearchAssistanceException::malformed();
            foreach (['proposal','generatorProfile'] as $key) if (!is_string($body[$key]??null)) throw ResearchAssistanceException::malformed();
            return $this->registry->registerPolygon($projectId,$this->actor($request),$body['viewId'],$body['layerId'],$body['seedX'],$body['seedY'],$body['proposal'],$body['generatorProfile']);
        },Response::HTTP_CREATED);
    }

    #[Route('/transcription-jobs',name:'transcription_create',methods:['POST'])]
    public function createTranscription(int $projectId,Request $request): JsonResponse
    {
        return $this->execute(function () use ($projectId,$request): array {
            if (!$this->ocr->isAvailable()) throw ResearchAssistanceException::invalid('research_assistance_ocr_engine_unavailable');
            $body=$this->body($request,['viewId','layerId','targetType','targetId','recordId','targetKey','targetLanguage','ocrLanguage','region']);
            foreach (['viewId','recordId'] as $key) if (!is_int($body[$key]??null)) throw ResearchAssistanceException::malformed();
            foreach (['targetKey','targetLanguage','ocrLanguage'] as $key) if (!is_string($body[$key]??null)) throw ResearchAssistanceException::malformed();
            if (!is_array($body['region']??null)||array_is_list($body['region'])) throw ResearchAssistanceException::malformed();
            $targetType=$body['targetType']??'LAYER';
            if (!is_string($targetType) || !in_array($targetType,['LAYER','INSCRIPTION'],true)) throw ResearchAssistanceException::malformed();
            $targetId=$targetType==='LAYER' ? ($body['layerId']??null) : ($body['targetId']??null);
            if (!is_int($targetId)) throw ResearchAssistanceException::malformed();
            if ($targetType==='LAYER' && isset($body['targetId'])) throw ResearchAssistanceException::malformed();
            if ($targetType==='INSCRIPTION' && isset($body['layerId'])) throw ResearchAssistanceException::malformed();
            return $this->registry->requestTranscription($projectId,$this->actor($request),$body['viewId'],$targetId,$body['recordId'],$body['targetKey'],$body['targetLanguage'],$body['ocrLanguage'],$body['region'],$targetType);
        },Response::HTTP_ACCEPTED);
    }

    #[Route('/metadata-value-suggestions',name:'metadata_value_create',methods:['POST'])]
    public function createMetadataValue(int $projectId,Request $request): JsonResponse
    {
        return $this->execute(function () use ($projectId,$request): array {
            $body=$this->body($request,['targetId','targetRecordId','targetKey','targetLanguage','templateId','setId','sourceId','sourceRecordId','sourceKey','sourceLanguage','selectionStart','selectionEnd']);
            foreach (['targetId','targetRecordId','templateId','setId','sourceId','sourceRecordId','selectionStart','selectionEnd'] as $key) if (!is_int($body[$key]??null)) throw ResearchAssistanceException::malformed();
            foreach (['targetKey','targetLanguage','sourceKey','sourceLanguage'] as $key) if (!is_string($body[$key]??null)) throw ResearchAssistanceException::malformed();
            return $this->registry->requestMetadataValue($projectId,$this->actor($request),$body['targetId'],$body['targetRecordId'],$body['targetKey'],$body['targetLanguage'],$body['templateId'],$body['setId'],$body['sourceId'],$body['sourceRecordId'],$body['sourceKey'],$body['sourceLanguage'],$body['selectionStart'],$body['selectionEnd']);
        },Response::HTTP_CREATED);
    }

    #[Route('/suggestions/{suggestionUuid}', name: 'suggestion_status', methods: ['GET'], requirements: ['suggestionUuid'=>'[0-9a-fA-F-]{36}'])]
    public function status(int $projectId,string $suggestionUuid,Request $request): JsonResponse
    {
        return $this->execute(fn (): array => $this->registry->status($projectId,$this->actor($request),$suggestionUuid));
    }

    #[Route('/suggestions/{suggestionUuid}/adoption', name: 'suggestion_adopt', methods: ['POST'], requirements: ['suggestionUuid'=>'[0-9a-fA-F-]{36}'])]
    public function adopt(int $projectId,string $suggestionUuid,Request $request): JsonResponse
    {
        return $this->execute(function () use ($projectId,$suggestionUuid,$request): array {
            $body=$this->body($request,['finalValue','adoptionToken']);
            if (!is_string($body['finalValue']??null) || (isset($body['adoptionToken'])&&!is_string($body['adoptionToken']))) throw ResearchAssistanceException::malformed();
            return $this->registry->adoptPolygon($projectId,$this->actor($request),$suggestionUuid,$body['finalValue'],$body['adoptionToken']??null);
        });
    }

    #[Route('/suggestions/{suggestionUuid}/transcription-adoption',name:'transcription_adopt',methods:['POST'],requirements:['suggestionUuid'=>'[0-9a-fA-F-]{36}'])]
    public function adoptTranscription(int $projectId,string $suggestionUuid,Request $request): JsonResponse
    {
        return $this->execute(function () use ($projectId,$suggestionUuid,$request): array {
            $body=$this->body($request,['reviewedText','finalValue','mode','adoptionToken']);
            foreach (['reviewedText','finalValue','mode'] as $key) if (!is_string($body[$key]??null)) throw ResearchAssistanceException::malformed();
            if (isset($body['adoptionToken'])&&!is_string($body['adoptionToken'])) throw ResearchAssistanceException::malformed();
            return $this->registry->adoptTranscription($projectId,$this->actor($request),$suggestionUuid,$body['reviewedText'],$body['finalValue'],$body['mode'],$body['adoptionToken']??null);
        });
    }

    #[Route('/suggestions/{suggestionUuid}/metadata-adoption',name:'metadata_value_adopt',methods:['POST'],requirements:['suggestionUuid'=>'[0-9a-fA-F-]{36}'])]
    public function adoptMetadataValue(int $projectId,string $suggestionUuid,Request $request): JsonResponse
    {
        return $this->execute(function () use ($projectId,$suggestionUuid,$request): array {
            $body=$this->body($request,['reviewedValue','finalValue','mode','adoptionToken']);
            foreach (['reviewedValue','finalValue','mode'] as $key) if (!is_string($body[$key]??null)) throw ResearchAssistanceException::malformed();
            if (isset($body['adoptionToken'])&&!is_string($body['adoptionToken'])) throw ResearchAssistanceException::malformed();
            return $this->registry->adoptMetadataValue($projectId,$this->actor($request),$suggestionUuid,$body['reviewedValue'],$body['finalValue'],$body['mode'],$body['adoptionToken']??null);
        });
    }

    #[Route('/suggestions/{suggestionUuid}/cancellation',name:'transcription_cancel',methods:['POST'],requirements:['suggestionUuid'=>'[0-9a-fA-F-]{36}'])]
    public function cancelTranscription(int $projectId,string $suggestionUuid,Request $request): JsonResponse
    {
        return $this->execute(fn(): array=>['suggestionId'=>$suggestionUuid,'state'=>$this->registry->cancelTranscription($projectId,$this->actor($request),$suggestionUuid)]);
    }

    #[Route('/suggestions/{suggestionUuid}/rejection', name: 'suggestion_reject', methods: ['POST'], requirements: ['suggestionUuid'=>'[0-9a-fA-F-]{36}'])]
    public function reject(int $projectId,string $suggestionUuid,Request $request): JsonResponse
    {
        return $this->execute(function () use ($projectId,$suggestionUuid,$request): array {
            $body=$this->body($request,['reason']);
            if (isset($body['reason'])&&!is_string($body['reason'])) throw ResearchAssistanceException::malformed();
            $state = $this->registry->reject($projectId,$this->actor($request),$suggestionUuid,$body['reason']??'user_rejected');
            return ['suggestionId'=>$suggestionUuid,'state'=>$state];
        });
    }

    /** @param callable():array<string,mixed> $operation */
    private function execute(callable $operation,int $status=Response::HTTP_OK): JsonResponse
    {
        try { return $this->privateJson($operation(),$status); }
        catch (ResearchAssistanceException $exception) { return $this->privateJson(['error'=>$exception->reasonCode],$exception->statusCode); }
        catch (\JsonException) { return $this->privateJson(['error'=>'research_assistance_json_invalid'],Response::HTTP_BAD_REQUEST); }
        catch (\Throwable) { $this->logger->error('Private Research assistance operation failed.',['reason'=>'unexpected_assistance_failure']); return $this->privateJson(['error'=>'research_assistance_unavailable'],Response::HTTP_SERVICE_UNAVAILABLE); }
    }

    /** @param list<string> $allowed @return array<string,mixed> */
    private function body(Request $request,array $allowed): array
    {
        if (!str_starts_with(strtolower((string)$request->headers->get('Content-Type')),'application/json')) throw ResearchAssistanceException::malformed('research_assistance_json_required');
        if (is_numeric($request->headers->get('Content-Length')) && (int)$request->headers->get('Content-Length')>self::MAX_BODY_BYTES) throw ResearchAssistanceException::boundExceeded('research_assistance_payload_too_large');
        $content=$request->getContent();
        if (strlen($content)>self::MAX_BODY_BYTES) throw ResearchAssistanceException::boundExceeded('research_assistance_payload_too_large');
        $decoded=$content===''?[]:json_decode($content,true,16,JSON_THROW_ON_ERROR);
        if (!is_array($decoded)||array_is_list($decoded)) throw ResearchAssistanceException::malformed();
        foreach (array_keys($decoded) as $key) if (!is_string($key)||!in_array($key,$allowed,true)) throw ResearchAssistanceException::malformed();
        return $decoded;
    }

    private function actor(Request $request): int
    {
        $actor=$request->attributes->get('yenda.userID');
        if (!is_numeric($actor)||(int)$actor<1) throw ResearchAssistanceException::forbidden();
        return (int)$actor;
    }

    /** @param array<string,mixed> $payload */
    private function privateJson(array $payload,int $status): JsonResponse
    {
        $response=$this->json($payload,$status);
        $response->headers->set('Cache-Control','no-store, private');
        $response->headers->set('Pragma','no-cache');
        $response->headers->set('X-Content-Type-Options','nosniff');
        return $response;
    }
}
