<?php

declare(strict_types=1);

namespace App\Service;

use App\Model\legacy\publication\PublicationData;
use App\Model\legacy\publication\PublicationExportRequest;
use App\Model\legacy\publication\YLPubObject;
use App\Model\legacy\publication\YLPubView;

/** Export-only reachability; never edits managed entities or follows remote URLs. */
final class LegacyPublicationSelection
{
    public static function apply(PublicationData $data, PublicationExportRequest $request, array $trashedIds = []): PublicationData
    {
        $nodes = $owners = $aliases = [];
        $register = static function (array|object $value, int $owner) use (&$nodes, &$owners, &$aliases): void {
            $node = (array) $value;
            $id = (int) $node['id'];
            $nodes[$id] = $node;
            $owners[$id] = $owner;
            $aliases[(string) $id] = $id;
            $aliases[strtolower((string) $node['uuid'])] = $id;
        };
        foreach ($data->items as $item) {
            $node = (array) $item;
            $id = (int) $node['id'];
            $register($item, $id);
            if ($item instanceof YLPubObject) foreach ($item->views as $view) {
                $register($view, $id);
                if ($view instanceof YLPubView) foreach ($view->layers as $layer) $register($layer, $id);
            }
        }
        foreach ($data->groups as $group) $register($group, $group->id);
        // Trash is never a compact-publication dependency, even through an old
        // surviving link. A child requires its active owning Object as well.
        $trashedOwners = [];
        foreach ($trashedIds as $id) if (isset($owners[$id])) $trashedOwners[$owners[$id]] = true;
        foreach ($owners as $id => $owner) if (isset($trashedOwners[$owner])) {
            unset($aliases[(string) $id], $aliases[strtolower((string) $nodes[$id]['uuid'])], $nodes[$id], $owners[$id]);
        }

        $resolve = static function (string $reference) use (&$aliases): ?int {
            $reference = ltrim(trim($reference), '#');
            if ($reference === '') return null;
            if (preg_match('/^[OVILTGUX]([0-9]+)$/D', $reference, $match)) $reference = $match[1];
            return $aliases[strtolower($reference)] ?? null;
        };
        $queue = $selectedGroups = $selectedOptional = [];
        foreach (['groups' => 'YLGroup', 'texts' => 'YLText', 'lightTables' => 'YLLightTable'] as $key => $type) {
            foreach ($request->$key as $uuid) {
                $id = $resolve($uuid);
                if ($id === null || $nodes[$id]['base'] !== $type) {
                    throw new \InvalidArgumentException('Publication selection is unavailable. Refresh the export selection.');
                }
                $queue[] = $id;
                if ($type === 'YLGroup') $selectedGroups[$id] = true;
                else $selectedOptional[$id] = true;
            }
        }
        if ($queue === []) throw new \InvalidArgumentException('A compact publication requires selected content.');
        $included = [];
        for ($cursor = 0; $cursor < count($queue); $cursor++) {
            $id = $queue[$cursor];
            if (isset($included[$id])) continue;
            if (!isset($nodes[$id])) continue; // Existing dangling references stay unresolved, as in live preview.
            $included[$id] = true;
            $node = $nodes[$id];
            if ($owners[$id] !== $id) $queue[] = $owners[$id];
            if ($node['base'] === 'YLObject') foreach ($node['views'] as $view) {
                $queue[] = $view->id;
                if ($view instanceof YLPubView) foreach ($view->layers as $layer) $queue[] = $layer->id;
            }
            if ($node['base'] === 'YLGroup') foreach ($node['contents'] as $contentId) {
                $contentId = (int) $contentId;
                // The separate Text/Light Table checkboxes still control seeds.
                // A real link can bring an unchecked entity back as a dependency.
                if (isset($selectedGroups[$id]) && in_array($nodes[$contentId]['base'] ?? '', ['YLText', 'YLLightTable'], true)
                    && !isset($selectedOptional[$contentId])) continue;
                $queue[] = $contentId;
            }
            if ($node['base'] === 'YLLayer' && ($node['link'] ?? 0) > 0) $queue[] = (int) $node['link'];
            foreach ($node['metadata'] ?? [] as $record) foreach ($record['contents'] ?? [] as $entry) {
                foreach (self::textReferences((string) ($entry['value'] ?? '')) as $reference) {
                    if (($target = $resolve($reference)) !== null) $queue[] = $target;
                }
            }
            if ($node['base'] === 'YLLightTable') {
                foreach (self::tableReferences((string) ($node['xml'] ?? '')) as $reference) {
                    if (($target = $resolve($reference)) !== null) $queue[] = $target;
                }
            }
        }
        $data->items = array_filter($data->items, static fn ($item) => isset($included[((array) $item)['id']]));
        $data->groups = array_values(array_filter($data->groups, static fn ($group) => isset($included[$group->id])));
        foreach ($data->groups as $group) $group->setContents(array_values(array_filter($group->contents, static fn ($id) => isset($included[$id]))));
        // Tags describe included entities; membership must not expand the publication.
        foreach ($data->tags as $uuid => $tag) {
            $tag->setContents(array_values(array_filter($tag->contents, static fn ($id) => isset($included[$id]))));
            if ($tag->contents === []) unset($data->tags[$uuid]);
        }
        if (!isset($included[$data->start ?? 0])) $data->start = $queue[0];

        return $data;
    }

    /** @return list<int> */
    public static function viewIds(PublicationData $data): array
    {
        $ids = [];
        foreach ($data->items as $item) if ($item instanceof YLPubObject) {
            foreach ($item->views as $view) if ($view instanceof YLPubView) $ids[] = $view->id;
        }
        return array_values(array_unique($ids));
    }

    /** @return list<string> */
    private static function textReferences(string $value): array
    {
        preg_match_all('/\{#\}link:([^{}]+)\{#\}/', $value, $matches);
        $references = $matches[1];
        // Literal chunks can contain safe local links/images as well as HTML.
        if (str_contains($value, '<')) {
            $document = new \DOMDocument();
            @$document->loadHTML('<?xml encoding="UTF-8"><div>'.$value.'</div>', LIBXML_NONET | LIBXML_NOERROR | LIBXML_NOWARNING);
            foreach ((new \DOMXPath($document))->query('//a/@href | //img/@src') as $attribute) {
                $reference = trim($attribute->nodeValue);
                if (str_starts_with($reference, '#')) $references[] = $reference;
                elseif (preg_match('~^(?:\./)?img/([0-9a-f-]{36})(?:_prev|_thumb)?\.jpg$~iD', $reference, $match)) $references[] = $match[1];
            }
        }
        return $references;
    }

    /** @return list<string> */
    private static function tableReferences(string $xml): array
    {
        // A newly created legacy Light Table may legitimately have no XML yet.
        if (trim($xml) === '') return [];
        if (preg_match('/<!DOCTYPE|<!ENTITY/i', $xml)) throw new \InvalidArgumentException('Unsafe Light Table XML in publication selection.');
        $document = new \DOMDocument();
        if (!@$document->loadXML($xml, LIBXML_NONET | LIBXML_NOERROR | LIBXML_NOWARNING)) {
            throw new \InvalidArgumentException('Invalid Light Table XML in publication selection.');
        }
        $references = [];
        foreach ((new \DOMXPath($document))->query('//*[local-name()="frameContent" or local-name()="link"]/@ref') as $attribute) $references[] = $attribute->nodeValue;
        // Literal HTML in Light Table annotations uses the same local rules.
        foreach ((new \DOMXPath($document))->query('//*[local-name()="literal"]') as $literal) {
            array_push($references, ...self::textReferences($literal->textContent));
        }
        return $references;
    }
}
