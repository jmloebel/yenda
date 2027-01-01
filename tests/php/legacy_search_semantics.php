<?php

declare(strict_types=1);

use App\Controller\LegacyController;
use App\Entity\legacy\YLFlexMetadataRecord;
use App\Entity\legacy\YLKeyValue;
use App\Entity\legacy\YLLightTable;
use App\Entity\legacy\YLText;
use App\Entity\legacy\YLURL;

require dirname(__DIR__, 2).'/vendor/autoload.php';

$controller = (new ReflectionClass(LegacyController::class))->newInstanceWithoutConstructor();
$fieldMatcher = new ReflectionMethod(LegacyController::class, 'matchesFieldSearchCriterion');
$simpleMatcher = new ReflectionMethod(LegacyController::class, 'matchesSimpleSearch');

$url = new YLURL(
    'https://example.org/catalogue/item-42',
    'BitGilde URL-Titel',
    '{#}regular{#}Zuletzt geprüft'
);
$url->setId(42);

$lightTable = new YLLightTable(
    'Planungstisch Sommer',
    '<lita><annotation>Konzeptphase</annotation></lita>'
);
$lightTable->setId(43);

$text = new YLText();
$text->setId(44);
$record = new YLFlexMetadataRecord('de', $text);
$record->addEntry(new YLKeyValue('HIBase.title', 'Metadaten-Titel'));
$text->setMetadata([$record]);

$fieldCases = [
    'url HIBase title' => [$url, 'HIBase.title', 'url-titel', 'en'],
    'url YLBase title alias' => [$url, 'YLBase.title', 'bitgilde', 'de'],
    'url direct title alias' => [$url, 'title', 'bitgilde', 'de'],
    'url href' => [$url, 'url', 'catalogue/item-42', 'de'],
    'url last access' => [$url, 'lastAccess', 'zuletzt geprüft', 'de'],
    'light table HIBase title' => [$lightTable, 'HIBase.title', 'planungstisch', 'en'],
    'light table direct title alias' => [$lightTable, 'title', 'sommer', 'de'],
    'light table Java XML alias' => [$lightTable, 'lastAccess', 'konzeptphase', 'de'],
    'light table XML alias' => [$lightTable, 'xml', 'konzeptphase', 'de'],
    'regular Flex metadata title' => [$text, 'HIBase.title', 'metadaten-titel', 'de'],
];

$simpleCases = [
    'simple URL title' => [$url, 'url-titel', 'en'],
    'simple URL href' => [$url, 'item-42', 'de'],
    'simple URL last access' => [$url, 'zuletzt geprüft', 'de'],
    'simple light-table title' => [$lightTable, 'planungstisch', 'de'],
    'simple light-table XML' => [$lightTable, 'konzeptphase', 'de'],
];

$results = [];
foreach ($fieldCases as $label => [$base, $field, $content, $language]) {
    $results[$label] = $fieldMatcher->invoke($controller, $base, $field, $content, $language);
}
foreach ($simpleCases as $label => [$base, $content, $language]) {
    $results[$label] = $simpleMatcher->invoke($controller, $base, $content, $language);
}

$results['URL title negative control'] = !$fieldMatcher->invoke(
    $controller,
    $url,
    'HIBase.title',
    'nicht vorhanden',
    'de'
);
$results['language still filters Flex metadata'] = !$fieldMatcher->invoke(
    $controller,
    $text,
    'HIBase.title',
    'metadaten-titel',
    'en'
);

echo json_encode($results, JSON_PRETTY_PRINT | JSON_THROW_ON_ERROR | JSON_UNESCAPED_UNICODE).PHP_EOL;
