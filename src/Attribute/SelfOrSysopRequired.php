<?php

namespace App\Attribute;

#[\Attribute(\Attribute::TARGET_METHOD)]
final class SelfOrSysopRequired
{
    public function __construct(
        public readonly ?string $routeParameter = null,
        public readonly ?string $payloadField = null,
    ) {
        if (($routeParameter === null) === ($payloadField === null)) {
            throw new \InvalidArgumentException('Exactly one user ID source must be configured.');
        }
    }
}
