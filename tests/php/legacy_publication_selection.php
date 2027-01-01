<?php
declare(strict_types=1);

use App\Model\legacy\publication\PublicationData;
use App\Model\legacy\publication\PublicationExportRequest;
use App\Model\legacy\publication\YLPubGroup;
use App\Model\legacy\publication\YLPubLayer;
use App\Model\legacy\publication\YLPubObject;
use App\Model\legacy\publication\YLPubView;
use App\Service\LegacyPublicationSelection;

require dirname(__DIR__, 2).'/vendor/autoload.php';

function node(string $class, array $values): object {
    $node = (new ReflectionClass($class))->newInstanceWithoutConstructor();
    foreach ($values as $key => $value) $node->$key = $value;
    return $node;
}
function uuid(int $id): string { return sprintf('00000000-0000-4000-8000-%012d', $id); }
function metadata(string $value): array { return [['language' => 'de', 'contents' => [['key' => 'HIBase.content', 'value' => $value]]]]; }
function objectNode(int $id, int $viewId, string $value = ''): YLPubObject {
    return node(YLPubObject::class, ['id' => $id, 'uuid' => uuid($id), 'metadata' => metadata($value), 'views' => [
        node(YLPubView::class, ['id' => $viewId, 'uuid' => uuid($viewId), 'metadata' => [], 'layers' => []])
    ]]);
}
function corpus(): PublicationData {
    $data = new PublicationData(1);
    $a = objectNode(1, 11);
    $a->views[] = node(YLPubView::class, ['id' => 12, 'uuid' => uuid(12), 'metadata' => [], 'layers' => [
        node(YLPubLayer::class, ['id' => 121, 'uuid' => uuid(121), 'metadata' => [], 'link' => 21])
    ]]);
    // Layer -> View -> owning Object; cycles terminate and all sibling Views remain.
    $b = objectNode(2, 21, '{#}link:O1{#}cycle');
    $c = objectNode(3, 31);
    $unused = objectNode(4, 41);
    $trash = objectNode(5, 51);
    $text = ['base' => 'YLText', 'id' => 6, 'uuid' => uuid(6), 'metadata' => metadata('{#}literal{#}<a href="#'.uuid(31).'">View</a><img src="img/'.uuid(11).'_thumb.jpg"><a href="https://example.test/#O4">remote</a>{#}link:O5{#}trash')];
    $table = ['base' => 'YLLightTable', 'id' => 7, 'uuid' => uuid(7), 'metadata' => [], 'xml' => '<p:lita xmlns:p="http://hyperimage.ws/PeTAL/3.0"><p:frame><p:frameContent ref="V31"/></p:frame><p:annotation><p:link ref="T6"/></p:annotation></p:lita>'];
    foreach ([$a, $b, $c, $unused, $trash, $text, $table] as $item) $data->items[((array) $item)['uuid']] = $item;
    $data->groups = [node(YLPubGroup::class, ['id' => 8, 'uuid' => uuid(8), 'metadata' => [], 'type' => 'regular', 'sortOrder' => '1,6,7', 'contents' => [1, 6, 7]])];
    $data->tags = [uuid(9) => node(YLPubGroup::class, ['id' => 9, 'uuid' => uuid(9), 'metadata' => [], 'type' => 'tag', 'sortOrder' => '', 'contents' => [121, 4]])];
    $data->start = 4;
    return $data;
}
function request(array $values): PublicationExportRequest {
    $request = new PublicationExportRequest(); $request->contentScope = 'selection';
    foreach ($values as $key => $value) $request->$key = $value;
    return $request;
}
$checks = [];
$data = corpus();
$before = serialize($data->items[uuid(1)]);
$compact = LegacyPublicationSelection::apply($data, request(['groups' => [uuid(8)]]), [5]);
$checks['group selection follows Layer links and cycles but not unchecked Texts or tables'] = array_keys($compact->items) === [uuid(1), uuid(2)];
$checks['all sibling Views included exactly once'] = LegacyPublicationSelection::viewIds($compact) === [11, 12, 21];
$checks['unselected start falls back to selected group'] = $compact->start === 8;
$checks['tags retain only included memberships without expanding selection'] = $compact->tags[uuid(9)]->contents === [121];
$checks['included object metadata and geometry remain byte-for-byte untouched'] = serialize($compact->items[uuid(1)]) === $before;
$checks['excluded optional entries do not leave dangling group membership'] = $compact->groups[0]->contents === [1];
$compact = LegacyPublicationSelection::apply(corpus(), request(['lightTables' => [uuid(7)]]), [5]);
$checks['Light Table namespaced frames and rich-text/literal links include dependencies transitively'] = count($compact->items) === 5
    && isset($compact->items[uuid(1)], $compact->items[uuid(2)], $compact->items[uuid(3)], $compact->items[uuid(6)], $compact->items[uuid(7)]);
$checks['external links and trashed target do not import unrelated media'] = !isset($compact->items[uuid(4)]) && !isset($compact->items[uuid(5)]);
$data = corpus();
$data->items[uuid(1)]->metadata = metadata('{#}link:G10{#}group');
$data->groups[] = node(YLPubGroup::class, ['id' => 10, 'uuid' => uuid(10), 'metadata' => [], 'type' => 'regular', 'sortOrder' => '', 'contents' => [3, 6]]);
$compact = LegacyPublicationSelection::apply($data, request(['groups' => [uuid(8)]]), [5]);
$checks['linked groups and their content remain navigable'] = count($compact->groups) === 2 && isset($compact->items[uuid(3)], $compact->items[uuid(6)]);
$data = corpus(); $data->items[uuid(6)]['metadata'] = metadata('{#}regular{#}Text-only publication');
$compact = LegacyPublicationSelection::apply($data, request(['texts' => [uuid(6)]]));
$checks['text-only selection creates no image tasks and has a usable start item'] = LegacyPublicationSelection::viewIds($compact) === [] && $compact->start === 6 && count($compact->items) === 1;
$data = corpus(); $data->items[uuid(7)]['xml'] = '';
$compact = LegacyPublicationSelection::apply($data, request(['lightTables' => [uuid(7)]]));
$checks['new empty legacy Light Tables export without requiring XML repair'] = count($compact->items) === 1 && $compact->items[uuid(7)]['xml'] === '';
foreach (['empty' => [], 'missing/foreign' => ['groups' => [uuid(999)]], 'wrong type' => ['groups' => [uuid(1)]]] as $name => $values) {
    try { LegacyPublicationSelection::apply(corpus(), request($values)); $checks[$name.' selection rejected'] = false; }
    catch (InvalidArgumentException) { $checks[$name.' selection rejected'] = true; }
}
foreach (['malformed' => '<bad', 'external entity' => '<!DOCTYPE lita [<!ENTITY x SYSTEM "file:///etc/passwd">]><lita>&x;</lita>'] as $name => $xml) {
    $data = corpus(); $data->items[uuid(7)]['xml'] = $xml;
    try { LegacyPublicationSelection::apply($data, request(['lightTables' => [uuid(7)]])); $checks[$name.' XML rejected'] = false; }
    catch (InvalidArgumentException) { $checks[$name.' XML rejected'] = true; }
}
echo json_encode($checks, JSON_THROW_ON_ERROR)."\n";
