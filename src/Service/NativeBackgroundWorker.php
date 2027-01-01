<?php

declare(strict_types=1);

namespace App\Service;

use Symfony\Component\DependencyInjection\Attribute\Autowire;

/** Native process boundary only; research data and job state belong to their managers. */
final class NativeBackgroundWorker
{
    private ?string $resolvedBinary = null;

    public function __construct(
        #[Autowire('%kernel.project_dir%')] private readonly string $projectDirectory,
        #[Autowire('%kernel.environment%')] private readonly string $environment,
        #[Autowire('%env(string:YENDA_PHP_CLI_BINARY)%')] private readonly string $configuredBinary = '',
    ) {}

    /** Validate the actual SAPI, not a binary name or the caller's PHP_BINARY. */
    public function cliBinary(): ?string
    {
        if ($this->resolvedBinary !== null) { return $this->resolvedBinary; }
        if (!function_exists('proc_open') || PHP_OS_FAMILY === 'Windows') { return null; }
        $version = PHP_MAJOR_VERSION.'.'.PHP_MINOR_VERSION;
        $candidates = $this->configuredBinary !== '' ? [$this->configuredBinary] : array_unique([
            PHP_SAPI === 'cli' ? PHP_BINARY : '', PHP_BINDIR.'/php'.$version,
            PHP_BINDIR.'/php', dirname(dirname(PHP_BINARY)).'/bin/php'.$version,
            dirname(dirname(PHP_BINARY)).'/bin/php',
        ]);
        foreach ($candidates as $candidate) {
            if (!str_starts_with($candidate, '/') || !is_file($candidate) || !is_executable($candidate)) { continue; }
            $process = @proc_open([$candidate, '-r', 'echo PHP_SAPI, ":", PHP_VERSION_ID;'],
                [0 => ['file', '/dev/null', 'r'], 1 => ['pipe', 'w'], 2 => ['file', '/dev/null', 'a']], $pipes);
            if (!is_resource($process)) { continue; }
            stream_set_blocking($pipes[1], false);
            $output = ''; $deadline = microtime(true) + 2;
            do {
                $output .= stream_get_contents($pipes[1], max(0, 128 - strlen($output))) ?: '';
                $status = proc_get_status($process);
                if (!$status['running'] || strlen($output) >= 128) { break; }
                usleep(10_000);
            } while (microtime(true) < $deadline);
            if ($status['running']) { proc_terminate($process, 9); }
            fclose($pipes[1]);
            $exit = proc_close($process);
            if (!$status['running'] && ($status['exitcode'] === 0 || $exit === 0)
                && preg_match('/\Acli:(\d{5,6})\z/D', $output, $match) === 1
                && (int) $match[1] >= 80400 && (int) $match[1] < 90000) {
                return $this->resolvedBinary = $candidate;
            }
        }
        return null;
    }

    /** A shell exit is not success: require the booted Symfony command's fresh acknowledgement. */
    public function launch(string $command, string $jobId, string $directory): bool
    {
        if (!in_array($command, ['app:publication-preview-worker', 'app:legacy-export-worker'], true)
            || preg_match('/\A[0-9a-f]{32}\z/D', $jobId) !== 1
            || !is_dir($directory) || is_link($directory)) { return false; }
        $binary = $this->cliBinary();
        $console = $this->projectDirectory.'/bin/console';
        if ($binary === null || !is_file($console)) { return false; }
        $log = $directory.'/worker.log';
        if (is_link($log)) { return false; }
        $handle = @fopen($log, 'ab');
        if (!is_resource($handle)) { return false; }
        $private = @chmod($log, 0600); fclose($handle);
        if (!$private) { return false; }
        $token = bin2hex(random_bytes(16));
        $arguments = [$binary, $console, $command, $jobId, '--env='.$this->environment, '--no-debug', '--no-interaction', '--startup-token='.$token];
        // Only trusted configuration and validated job identities reach this POSIX shell.
        $shell = implode(' ', array_map('escapeshellarg', $arguments)).' < /dev/null >> '.escapeshellarg($log).' 2>&1 &';
        $process = @proc_open(['/bin/sh', '-c', $shell],
            [0 => ['file', '/dev/null', 'r'], 1 => ['file', '/dev/null', 'a'], 2 => ['file', '/dev/null', 'a']],
            $pipes, $this->projectDirectory);
        if (!is_resource($process) || proc_close($process) !== 0) { return false; }
        $deadline = microtime(true) + 5;
        do {
            $path = $directory.'/worker-started';
            if (is_file($path) && !is_link($path) && hash_equals($token, (string) @file_get_contents($path, false, null, 0, 33))) { return true; }
            usleep(25_000);
        } while (microtime(true) < $deadline);
        return false;
    }

    /** Hold across the complete worker lifetime. The OS releases this lock even after SIGKILL. */
    public function run(string $directory, callable $work, ?string $startupToken = null): mixed
    {
        if ($startupToken !== null && preg_match('/\A[0-9a-f]{32}\z/D', $startupToken) !== 1) { return null; }
        return $this->whileIdle($directory, function () use ($directory, $work, $startupToken): mixed {
            if ($startupToken !== null) {
                $temporary = $directory.'/worker-started.tmp-'.bin2hex(random_bytes(8));
                if (@file_put_contents($temporary, $startupToken, LOCK_EX) === false || !@chmod($temporary, 0600)
                    || !@rename($temporary, $directory.'/worker-started')) {
                    @unlink($temporary);
                    throw new \RuntimeException('Could not acknowledge background worker startup.');
                }
            }
            return $work();
        });
    }

    /** Nonblocking and race-free: never infer worker death solely from an old progress timestamp. */
    public function whileIdle(string $directory, callable $work): mixed
    {
        if (!is_dir($directory) || is_link($directory) || is_link($directory.'/worker.lock')) { return null; }
        $lock = @fopen($directory.'/worker.lock', 'c+');
        if (!is_resource($lock)) { return null; }
        try {
            if (!flock($lock, LOCK_EX | LOCK_NB)) { return null; }
            if (!@chmod($directory.'/worker.lock', 0600)) { return null; }
            return $work();
        } finally { flock($lock, LOCK_UN); fclose($lock); }
    }
}
