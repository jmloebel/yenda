<?php

namespace App\Attribute;

#[\Attribute(\Attribute::TARGET_METHOD)]
final class PublicationTokenRequired
{
    public function __construct(public readonly string $projectIdParameter = 'id')
    {
    }
}