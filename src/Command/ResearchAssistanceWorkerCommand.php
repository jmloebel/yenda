<?php

declare(strict_types=1);

namespace App\Command;

use App\Service\ResearchAssistanceOcrEngine;
use App\Service\ResearchAssistanceRegistry;
use Psr\Log\LoggerInterface;
use Symfony\Component\Console\Attribute\AsCommand;
use Symfony\Component\Console\Command\Command;
use Symfony\Component\Console\Input\InputInterface;
use Symfony\Component\Console\Input\InputOption;
use Symfony\Component\Console\Output\OutputInterface;

#[AsCommand(name:'app:research-assistance-worker',description:'Runs the bounded self-hosted OCR assistance queue.')]
final class ResearchAssistanceWorkerCommand extends Command
{
    private bool $stop=false;
    public function __construct(private readonly ResearchAssistanceRegistry $registry,private readonly ResearchAssistanceOcrEngine $engine,private readonly LoggerInterface $logger) { parent::__construct(); }
    protected function configure(): void { $this->addOption('once',null,InputOption::VALUE_NONE)->addOption('poll-interval',null,InputOption::VALUE_REQUIRED,'Idle seconds (1-30).','2'); }
    protected function execute(InputInterface $input,OutputInterface $output): int
    {
        $interval=filter_var($input->getOption('poll-interval'),FILTER_VALIDATE_INT);
        if (!is_int($interval)||$interval<1||$interval>30) return Command::INVALID;
        if (function_exists('pcntl_async_signals')) { pcntl_async_signals(true); pcntl_signal(SIGTERM,fn()=> $this->stop=true); pcntl_signal(SIGINT,fn()=> $this->stop=true); }
        do {
            $work=$this->registry->claimTranscription();
            if ($work===null) { if ((bool)$input->getOption('once')) break; usleep($interval*1000000); continue; }
            try { $result=$this->engine->transcribe($work); $this->registry->completeTranscription((int)$work['id'],$result['text'],$result['generator'],$result['chunks']??[]); }
            catch (\Throwable $exception) {
                $reason=in_array($exception->getMessage(),['ocr_engine_unavailable','ocr_timeout','ocr_failed','ocr_no_text','ocr_crop_invalid','ocr_output_too_large'],true)?$exception->getMessage():'ocr_failed';
                $this->registry->failTranscription((int)$work['id'],$reason);
                $this->logger->warning('A private OCR assistance job failed.',['component'=>'research-assistance','reason'=>$reason]);
            }
            if ((bool)$input->getOption('once')) break;
        } while (!$this->stop);
        return Command::SUCCESS;
    }
}
