<?php

declare(strict_types=1);

require dirname(__DIR__,2).'/vendor/autoload.php';

use App\Repository\YendaStorageManager;
use App\Service\ResearchAssistanceOcrEngine;

$root=sys_get_temp_dir().'/yenda-ocr-contract-'.bin2hex(random_bytes(6));
$remove=static function(string $path) use (&$remove): void { if (!is_dir($path)) { @unlink($path); return; } foreach (scandir($path)?:[] as $entry) if (!in_array($entry,['.','..'],true)) $remove($path.'/'.$entry); @rmdir($path); };
try {
    mkdir($root.'/media/P7/V20',0700,true); mkdir($root.'/bin',0700,true); mkdir($root.'/tessdata',0700,true);
    $image=new Imagick(); $image->newImage(640,480,new ImagickPixel('white')); $image->setImageFormat('jpeg'); $image->writeImage($root.'/media/P7/V20/source_full.jpg'); $image->clear(); $image->destroy();
    $command=$root.'/bin/tesseract';
    file_put_contents($command,"#!/bin/sh\nif [ \"\$1\" = \"--version\" ]; then echo 'tesseract 5.5.3'; exit 0; fi\ncase \" \$* \" in *\" hocr \"*) printf '%s' '<html><body><div class=\"ocr_page\"><p class=\"ocr_par\"><span class=\"ocr_line\"><span class=\"ocrx_word\" title=\"bbox 10 10 60 30\"><strong>Zeile</strong></span><span class=\"ocrx_word\" title=\"bbox 80 10 120 30\">eins</span></span></p><p class=\"ocr_par\"><span class=\"ocr_line\"><em><span class=\"ocrx_word\" title=\"bbox 10 40 70 60\">Zweite</span></em></span></p></div></body></html>'; exit 0;; esac\nprintf 'Zeile eins – Ägypten\\nZeile zwei\\n'\n"); chmod($command,0700);
    file_put_contents($root.'/tessdata/deu.traineddata','deu-fixture'); file_put_contents($root.'/tessdata/eng.traineddata','eng-fixture');
    $engine=new ResearchAssistanceOcrEngine(new YendaStorageManager($root.'/media'),$command,$root.'/tessdata');
    $before=glob(sys_get_temp_dir().'/yenda-ocr-*')?:[];
    $result=$engine->transcribe(['projectId'=>7,'viewId'=>20,'mediaHash'=>'source','engineLanguage'=>'deu','region'=>['x'=>40,'y'=>30,'width'=>300,'height'=>220,'rotation'=>0]]);
    $rich=$engine->transcribe(['projectId'=>7,'viewId'=>20,'mediaHash'=>'source','engineLanguage'=>'deu','region'=>['x'=>0,'y'=>0,'width'=>640,'height'=>480,'rotation'=>0],'preserveLayoutAndStyle'=>true]);
    $after=glob(sys_get_temp_dir().'/yenda-ocr-*')?:[];
    $invalidReason=null;
    try { $engine->transcribe(['projectId'=>7,'viewId'=>20,'mediaHash'=>'source','engineLanguage'=>'deu','region'=>['x'=>639,'y'=>0,'width'=>20,'height'=>20,'rotation'=>0]]); }
    catch (RuntimeException $exception) { $invalidReason=$exception->getMessage(); }
    $checks=[
        'closedEngineIsAvailableOnlyWithBothPackagedLanguages'=>$engine->isAvailable(),
        'boundedCropReturnsUnicodeTextAndPinnedIdentity'=>$result['text']==="Zeile eins – Ägypten\nZeile zwei" && $result['generator']['name']==='tesseract' && $result['generator']['version']==='5.5.3' && preg_match('/\A[0-9a-f]{64}\z/D',$result['generator']['digest'])===1,
        'richProfilePreservesReportedStylesLineBreaksAndSpacing'=>$rich['text']==="Zeile  eins\n\nZweite" && $rich['chunks']===array_values([
            ['mode'=>'bold','text'=>'Zeile'],['mode'=>'regular','text'=>"  eins\n\n"],['mode'=>'italic','text'=>'Zweite'],
        ]),
        'temporaryCropIsDeletedAfterSuccess'=>array_values(array_diff($after,$before))===[],
        'outOfBoundsCropFailsClosed'=>$invalidReason==='ocr_crop_invalid',
    ];
    @unlink($root.'/tessdata/eng.traineddata');
    $checks['missingLanguagePackDisablesEngine']=$engine->isAvailable()===false;
    $failed=array_keys(array_filter($checks,static fn(bool $ok):bool=>!$ok));
    if ($failed!==[]) { fwrite(STDERR,'Failed OCR engine assertions: '.implode(', ',$failed).PHP_EOL); exit(1); }
    echo json_encode($checks,JSON_THROW_ON_ERROR|JSON_UNESCAPED_SLASHES);
} finally { $remove($root); }
