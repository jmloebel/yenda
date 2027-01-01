<?php

declare(strict_types=1);

namespace App\Service;

final class ResearchAssistancePolygonValidator
{
    public const MAX_PROPOSAL_BYTES = 262144;
    public const MAX_EVIDENCE_BYTES = 32768;
    public const MAX_VERTICES = 400;

    public function validateProposal(string $model): void
    {
        if (strlen($model) > self::MAX_PROPOSAL_BYTES) throw ResearchAssistanceException::boundExceeded('research_assistance_polygon_too_large');
        if (str_contains($model, '|')) throw ResearchAssistanceException::invalid('research_assistance_polygon_count_invalid');
        $this->validateChunk($model, true);
    }

    public function validateFinalValue(string $model): void
    {
        if (strlen($model) > self::MAX_PROPOSAL_BYTES) throw ResearchAssistanceException::boundExceeded('research_assistance_polygon_too_large');
        if ($model === '') return;
        foreach (explode('|', $model) as $chunk) $this->validateChunk($chunk, false, false);
    }

    public function validateInitialAdoption(string $before, string $finalValue): void
    {
        $this->validateFinalValue($before);
        $this->validateFinalValue($finalValue);
        $prefix = $before === '' ? '' : $before.'|';
        if (!str_starts_with($finalValue, $prefix)) throw ResearchAssistanceException::invalid('research_assistance_existing_polygons_changed');
        $candidate = substr($finalValue, strlen($prefix));
        if ($candidate === '' || str_contains($candidate, '|')) throw ResearchAssistanceException::invalid('research_assistance_polygon_count_invalid');
        $this->validateChunk($candidate, true, true);
    }

    public function validateAdoptedFinal(string $finalValue): void
    {
        $this->validateFinalValue($finalValue);
        if ($finalValue === '') throw ResearchAssistanceException::invalid('research_assistance_polygon_missing');
        $chunks = explode('|', $finalValue);
        $this->validateChunk((string) end($chunks), true, true);
    }

    private function validateChunk(string $model, bool $enforceVertexLimit, bool $assisted = true): void
    {
        $parts = explode(';', $model);
        $type = array_shift($parts);
        $allowed = $assisted ? ['F'] : ['F', 'R', 'C', 'A', 'U'];
        if (!in_array($type, $allowed, true) || count($parts) < 3) throw ResearchAssistanceException::invalid();
        if ($enforceVertexLimit && count($parts) > self::MAX_VERTICES) throw ResearchAssistanceException::boundExceeded('research_assistance_polygon_vertex_limit');
        foreach ($parts as $coordinate) {
            if (preg_match('/\A([+-]?(?:\d+(?:\.\d+)?|\.\d+))#([+-]?(?:\d+(?:\.\d+)?|\.\d+))\z/D', $coordinate, $match) !== 1) throw ResearchAssistanceException::invalid();
            $x = (float) $match[1]; $y = (float) $match[2];
            if (!is_finite($x) || !is_finite($y) || $x < 0 || $x > 1 || $y < 0 || $y > 1) throw ResearchAssistanceException::invalid('research_assistance_polygon_out_of_bounds');
        }
    }
}
