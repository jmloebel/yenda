<?php

declare(strict_types=1);

namespace App\Service;

use App\Repository\YendaStorageManager;

/** Closed, self-hosted Tesseract 5 adapter. It never performs network I/O. */
final class ResearchAssistanceOcrEngine
{
    private const MAX_CROP_EDGE = 4096;
    private const MAX_CROP_BYTES = 33554432;
    private const MAX_OUTPUT_BYTES = 131072;
    private const MAX_HOCR_OUTPUT_BYTES = 1048576;
    private const TIMEOUT_SECONDS = 120;

    public function __construct(
        private readonly YendaStorageManager $storage,
        private readonly string $command = '/usr/bin/tesseract',
        private readonly string $tessdataDirectory = '/usr/share/tesseract-ocr/5/tessdata',
    ) {}

    public function isAvailable(): bool
    {
        return is_file($this->command) && is_executable($this->command)
            && is_file($this->tessdataDirectory.'/deu.traineddata') && is_readable($this->tessdataDirectory.'/deu.traineddata')
            && is_file($this->tessdataDirectory.'/eng.traineddata') && is_readable($this->tessdataDirectory.'/eng.traineddata')
            && class_exists(\Imagick::class);
    }

    /** @param array<string,mixed> $work @return array{text:string,chunks?:list<array{mode:string,text:string}>,generator:array{name:string,version:string,digest:string}} */
    public function transcribe(array $work): array
    {
        if (!$this->isAvailable()) throw new \RuntimeException('ocr_engine_unavailable');
        $language=(string)($work['engineLanguage']??'');
        if (!in_array($language,['deu','eng'],true)) throw new \RuntimeException('ocr_engine_unavailable');
        $source=$this->storage->resolveExistingFullDerivative((int)($work['projectId']??0),(int)($work['viewId']??0),(string)($work['mediaHash']??''));
        if (!is_string($source)) throw new \RuntimeException('ocr_crop_invalid');
        $region=$work['region']??null;
        if (!is_array($region)) throw new \RuntimeException('ocr_crop_invalid');
        $crop=tempnam(sys_get_temp_dir(),'yenda-ocr-');
        if (!is_string($crop)) throw new \RuntimeException('ocr_crop_invalid');
        @chmod($crop,0600);
        try {
            $this->createCrop($source,$crop,$region);
            if (($work['preserveLayoutAndStyle']??false)===true) {
                $proposal=$this->executeRich($crop,$language);
                return $proposal+['generator'=>$this->identity($language)];
            }
            $text=$this->execute($crop,$language);
            return ['text'=>$text,'generator'=>$this->identity($language)];
        } finally {
            if (is_file($crop)) @unlink($crop);
        }
    }

    /** @param array<string,mixed> $region */
    private function createCrop(string $source,string $destination,array $region): void
    {
        $image=null;
        try {
            \Imagick::setResourceLimit(\Imagick::RESOURCETYPE_MEMORY,134217728);
            \Imagick::setResourceLimit(\Imagick::RESOURCETYPE_MAP,134217728);
            $image=new \Imagick($source);
            $width=(int)($region['width']??0); $height=(int)($region['height']??0); $x=(int)($region['x']??-1); $y=(int)($region['y']??-1);
            if ($width<8 || $height<8 || $x<0 || $y<0 || $x+$width>$image->getImageWidth() || $y+$height>$image->getImageHeight() || !$image->cropImage($width,$height,$x,$y)) throw new \RuntimeException('ocr_crop_invalid');
            $rotation=(int)($region['rotation']??0);
            if (!in_array($rotation,[0,90,180,270],true)) throw new \RuntimeException('ocr_crop_invalid');
            if ($rotation!==0) $image->rotateImage(new \ImagickPixel('white'),$rotation);
            $image->setImagePage(0,0,0,0);
            $image->setImageColorspace(\Imagick::COLORSPACE_GRAY);
            $image->setImageDepth(8);
            if ($image->getImageWidth()>self::MAX_CROP_EDGE || $image->getImageHeight()>self::MAX_CROP_EDGE) $image->thumbnailImage(self::MAX_CROP_EDGE,self::MAX_CROP_EDGE,true,true);
            $image->stripImage(); $image->setImageFormat('png'); $image->setImageCompressionQuality(90);
            if (!$image->writeImage($destination)) throw new \RuntimeException('ocr_crop_invalid');
            clearstatcache(true,$destination); $size=filesize($destination);
            if (!is_int($size) || $size<1 || $size>self::MAX_CROP_BYTES || !is_readable($destination)) throw new \RuntimeException('ocr_crop_invalid');
        } catch (\RuntimeException $exception) { throw $exception; }
        catch (\Throwable) { throw new \RuntimeException('ocr_crop_invalid'); }
        finally { if ($image instanceof \Imagick) { $image->clear(); $image->destroy(); } }
    }

    private function execute(string $crop,string $language): string
    {
        $stdout=$this->executeCommand([$this->command,$crop,'stdout','--tessdata-dir',$this->tessdataDirectory,'-l',$language,'--oem','1','--psm','6','quiet'],self::MAX_OUTPUT_BYTES);
        $stdout=trim(str_replace(["\r\n","\r","\f"],["\n","\n",''],$stdout));
        if ($stdout==='') throw new \RuntimeException('ocr_no_text');
        return $stdout;
    }

    /** @return array{text:string,chunks:list<array{mode:string,text:string}>} */
    private function executeRich(string $crop,string $language): array
    {
        $hocr=$this->executeCommand([$this->command,$crop,'stdout','--tessdata-dir',$this->tessdataDirectory,'-l',$language,'--oem','1','--psm','3','-c','hocr_font_info=1','hocr','quiet'],self::MAX_HOCR_OUTPUT_BYTES);
        return $this->parseHocr($hocr);
    }

    /** @param list<string> $arguments */
    private function executeCommand(array $arguments,int $maxOutputBytes): string
    {
        $pipes=[];
        $process=@proc_open($arguments,[['pipe','r'],['pipe','w'],['pipe','w']],$pipes,null,['OMP_THREAD_LIMIT'=>'1']);
        if (!is_resource($process)) throw new \RuntimeException('ocr_engine_unavailable');
        fclose($pipes[0]); stream_set_blocking($pipes[1],false); stream_set_blocking($pipes[2],false);
        $stdout=''; $stderr=''; $started=microtime(true); $timedOut=false;
        try {
            while (true) {
                $stdout.=(string)stream_get_contents($pipes[1]);
                $stderr.=(string)stream_get_contents($pipes[2],8192-max(0,strlen($stderr)));
                if (strlen($stdout)>$maxOutputBytes) { proc_terminate($process,9); throw new \RuntimeException('ocr_output_too_large'); }
                $status=proc_get_status($process);
                if (!$status['running']) { $observedExit=(int)$status['exitcode']; break; }
                if (microtime(true)-$started>self::TIMEOUT_SECONDS) { $timedOut=true; proc_terminate($process,9); break; }
                usleep(20000);
            }
            $stdout.=(string)stream_get_contents($pipes[1]);
        } finally {
            foreach ([1,2] as $index) if (isset($pipes[$index])&&is_resource($pipes[$index])) fclose($pipes[$index]);
            $closedExit=proc_close($process);
        }
		$exit=isset($observedExit) && $observedExit>=0 ? $observedExit : $closedExit;
        if ($timedOut) throw new \RuntimeException('ocr_timeout');
        if ($exit!==0) throw new \RuntimeException('ocr_failed');
        if (strlen($stdout)>$maxOutputBytes) throw new \RuntimeException('ocr_output_too_large');
        return $stdout;
    }

    /** @return array{text:string,chunks:list<array{mode:string,text:string}>} */
    private function parseHocr(string $hocr): array
    {
        if ($hocr==='' || !class_exists(\DOMDocument::class)) throw new \RuntimeException('ocr_failed');
        $previous=libxml_use_internal_errors(true);
        try {
            $document=new \DOMDocument();
            if (!$document->loadHTML($hocr,LIBXML_NONET|LIBXML_NOERROR|LIBXML_NOWARNING|LIBXML_COMPACT)) throw new \RuntimeException('ocr_failed');
        } finally {
            libxml_clear_errors(); libxml_use_internal_errors($previous);
        }
        $xpath=new \DOMXPath($document);
        $lines=$xpath->query("//*[contains(concat(' ', normalize-space(@class), ' '), ' ocr_line ')]");
        if (!$lines instanceof \DOMNodeList) throw new \RuntimeException('ocr_failed');
        $chunks=[]; $previousParagraph=null;
        foreach ($lines as $line) {
            if (!$line instanceof \DOMElement) continue;
            $words=$xpath->query(".//*[contains(concat(' ', normalize-space(@class), ' '), ' ocrx_word ')]",$line);
            if (!$words instanceof \DOMNodeList || $words->length===0) continue;
            $paragraph=$this->nearestClassAncestor($line,'ocr_par');
            if ($chunks!==[]) $this->appendChunk($chunks,'regular',$paragraph!==null && $previousParagraph!==null && $paragraph!==$previousParagraph ? "\n\n" : "\n");
            $previousParagraph=$paragraph;
            $previousBox=null; $previousText='';
            foreach ($words as $word) {
                if (!$word instanceof \DOMElement) continue;
                $text=preg_replace('/\s+/u',' ',trim($word->textContent));
                if (!is_string($text) || $text==='') continue;
                $box=$this->hocrBox($word->getAttribute('title'));
                if ($previousText!=='') $this->appendChunk($chunks,'regular',$this->wordSpacing($previousBox,$box,$previousText));
                $this->appendChunk($chunks,$this->explicitWordMode($word,$line),$text);
                $previousBox=$box; $previousText=$text;
            }
        }
        while ($chunks!==[] && trim($chunks[array_key_last($chunks)]['text'])==='') array_pop($chunks);
        $text=trim(implode('',array_column($chunks,'text')));
        if ($text==='') throw new \RuntimeException('ocr_no_text');
        // Keep the exact textual proposal and its style runs cryptographically
        // aligned after trimming outer OCR whitespace.
        $leftTrimmed=strlen(implode('',array_column($chunks,'text')))-strlen(ltrim(implode('',array_column($chunks,'text'))));
        if ($leftTrimmed>0 && $chunks!==[]) $chunks[0]['text']=substr($chunks[0]['text'],$leftTrimmed);
        if ($chunks!==[]) $chunks[array_key_last($chunks)]['text']=rtrim($chunks[array_key_last($chunks)]['text']);
        $chunks=array_values(array_filter($chunks,static fn(array $chunk):bool=>$chunk['text']!==''));
        return ['text'=>$text,'chunks'=>$chunks];
    }

    private function nearestClassAncestor(\DOMElement $element,string $class): ?\DOMElement
    {
        $node=$element;
        while ($node instanceof \DOMElement) {
            if (in_array($class,preg_split('/\s+/',trim($node->getAttribute('class')))?:[],true)) return $node;
            $node=$node->parentNode;
        }
        return null;
    }

    private function explicitWordMode(\DOMElement $word,\DOMElement $line): string
    {
        $found=[]; $node=$word;
        foreach (['strong'=>'bold','b'=>'bold','em'=>'italic','i'=>'italic','u'=>'underline','sup'=>'superscript','sub'=>'subscript'] as $tag=>$mode) {
            if ($word->getElementsByTagName($tag)->length>0) $found[$mode]=true;
        }
        while ($node instanceof \DOMElement) {
            $tag=strtolower($node->tagName);
            if (in_array($tag,['strong','b'],true)) $found['bold']=true;
            elseif (in_array($tag,['em','i'],true)) $found['italic']=true;
            elseif ($tag==='u') $found['underline']=true;
            elseif ($tag==='sup') $found['superscript']=true;
            elseif ($tag==='sub') $found['subscript']=true;
            if ($node===$line) break;
            $node=$node->parentNode;
        }
        foreach (['superscript','subscript','underline','bold','italic'] as $mode) if (isset($found[$mode])) return $mode;
        return 'regular';
    }

    /** @return array{x1:int,y1:int,x2:int,y2:int}|null */
    private function hocrBox(string $title): ?array
    {
        if (preg_match('/(?:^|;)\s*bbox\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)(?:;|$)/',$title,$match)!==1) return null;
        return ['x1'=>(int)$match[1],'y1'=>(int)$match[2],'x2'=>(int)$match[3],'y2'=>(int)$match[4]];
    }

    /** @param array{x1:int,y1:int,x2:int,y2:int}|null $previous @param array{x1:int,y1:int,x2:int,y2:int}|null $current */
    private function wordSpacing(?array $previous,?array $current,string $previousText): string
    {
        if ($previous===null || $current===null) return ' ';
        $gap=max(0,$current['x1']-$previous['x2']);
        $characters=max(1,mb_strlen($previousText,'UTF-8'));
        $average=max(1,($previous['x2']-$previous['x1'])/$characters);
        return str_repeat(' ',max(1,min(12,(int)round($gap/$average))));
    }

    /** @param list<array{mode:string,text:string}> $chunks */
    private function appendChunk(array &$chunks,string $mode,string $text): void
    {
        if ($text==='') return;
        $last=count($chunks)-1;
        if ($last>=0 && $chunks[$last]['mode']===$mode) $chunks[$last]['text'].=$text;
        else $chunks[]=['mode'=>$mode,'text'=>$text];
    }

    /** @return array{name:string,version:string,digest:string} */
    private function identity(string $language): array
    {
        $version='5'; $pipes=[];
        $process=@proc_open([$this->command,'--version'],[['pipe','r'],['pipe','w'],['pipe','w']],$pipes,null,['OMP_THREAD_LIMIT'=>'1']);
        if (is_resource($process)) {
            fclose($pipes[0]); $output=(string)stream_get_contents($pipes[1],4096); fclose($pipes[1]); fclose($pipes[2]); $code=proc_close($process);
            if ($code===0 && preg_match('/tesseract\s+(5(?:\.[0-9]+){0,2})/i',$output,$match)===1) $version=$match[1];
        }
        $engineHash=hash_file('sha256',$this->command); $dataHash=hash_file('sha256',$this->tessdataDirectory.'/'.$language.'.traineddata');
        if (!is_string($engineHash)||!is_string($dataHash)) throw new \RuntimeException('ocr_engine_unavailable');
        return ['name'=>'tesseract','version'=>$version,'digest'=>hash('sha256',self::class."\0".$engineHash."\0".$language."\0".$dataHash)];
    }
}
