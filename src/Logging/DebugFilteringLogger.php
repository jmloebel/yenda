<?php

namespace App\Logging;

use Psr\Log\AbstractLogger;
use Psr\Log\LoggerInterface;
use Psr\Log\LogLevel;

final class DebugFilteringLogger extends AbstractLogger
{
    private const SUPPRESSED_INFO_PREFIXES = [
        'Deprecated:',
        'User Deprecated:',
        'Matched route ',
    ];

    public function __construct(private readonly LoggerInterface $inner)
    {
    }

    public function log($level, $message, array $context = []): void
    {
        if ($level === LogLevel::DEBUG) {
            return;
        }

        if ($level === LogLevel::INFO && $this->shouldSuppressInfoMessage($message)) {
            return;
        }

        $this->inner->log($level, $message, $context);
    }

    private function shouldSuppressInfoMessage(mixed $message): bool
    {
        if (!is_string($message) && !$message instanceof \Stringable) {
            return false;
        }

        $text = (string) $message;
        foreach (self::SUPPRESSED_INFO_PREFIXES as $prefix) {
            if (str_starts_with($text, $prefix)) {
                return true;
            }
        }

        return false;
    }
}