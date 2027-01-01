<?php

declare(strict_types=1);

namespace App\Service;

final class ResearchAssistanceFingerprint
{
    public function __construct(private readonly PublicationJcsCanonicalizer $jcs) {}

    /** @param array<string,mixed> $material */
    public function source(array $material): string { return $this->digest("YENDA-ASSISTANCE-SOURCE\0", $material); }
    /** @param array<string,mixed> $material */
    public function targetBefore(array $material): string { return $this->digest("YENDA-ASSISTANCE-TARGET-BEFORE\0", $material); }
    public function value(string $value): string { return $this->digest("YENDA-ASSISTANCE-VALUE\0", ['value'=>$value]); }

    /** @param array<string,mixed> $material */
    private function digest(string $domain, array $material): string { return hash('sha256', $domain.$this->jcs->encode($material), true); }
}
