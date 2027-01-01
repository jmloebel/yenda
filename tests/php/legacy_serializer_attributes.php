<?php

declare(strict_types=1);

use App\Entity\legacy\YLLanguage;
use App\Entity\legacy\YLPreference;
use App\Entity\legacy\YLProject;
use App\Entity\legacy\YLProjectMetadata;
use Symfony\Component\Serializer\Encoder\JsonEncoder;
use Symfony\Component\Serializer\Mapping\Factory\ClassMetadataFactory;
use Symfony\Component\Serializer\Mapping\Loader\AttributeLoader;
use Symfony\Component\Serializer\NameConverter\MetadataAwareNameConverter;
use Symfony\Component\Serializer\Normalizer\ObjectNormalizer;
use Symfony\Component\Serializer\Serializer;

require dirname(__DIR__, 2).'/vendor/autoload.php';

$project = new YLProject();
$project->setId(4);
$project->setQuota(1024);
$project->setUsed(512);

$language = new YLLanguage('de');
$language->setId(17);
$project->setDefaultLanguage($language);
$project->getLanguages()->add($language);

$preference = new YLPreference('client.test', 'enabled', $project);
$preference->setId(23);

$metadata = new YLProjectMetadata('de', 'Testprojekt', $project);
$metadata->setId(29);
$project->getMetadata()->add($metadata);

$metadataFactory = new ClassMetadataFactory(new AttributeLoader());
$serializer = new Serializer([
    new ObjectNormalizer($metadataFactory, new MetadataAwareNameConverter($metadataFactory)),
], [new JsonEncoder()]);

$payload = json_decode(
    $serializer->serialize($project, 'json'),
    true,
    flags: JSON_THROW_ON_ERROR,
);

$results = [
    'project serializes without an association cycle' => is_array($payload),
    'legacy default-language field name is preserved' => ($payload['defLang']['languageId'] ?? null) === 'de'
        && !array_key_exists('defaultLanguage', $payload),
    'ignored project association stays out of languages' => !array_key_exists('project', $payload['defLang'] ?? [])
        && !array_key_exists('project', $payload['languages'][0] ?? []),
    'ignored project association stays out of preferences' => ($payload['preferences'][0]['key'] ?? null) === 'client.test'
        && !array_key_exists('project', $payload['preferences'][0] ?? []),
    'project metadata keeps its legacy field contract' => ($payload['metadata'][0] ?? null) === [
        'lang' => 'de',
        'title' => 'Testprojekt',
    ],
    'ignored start object stays out of the project payload' => !array_key_exists('startObject', $payload),
];

echo json_encode($results, JSON_PRETTY_PRINT | JSON_THROW_ON_ERROR | JSON_UNESCAPED_UNICODE).PHP_EOL;
