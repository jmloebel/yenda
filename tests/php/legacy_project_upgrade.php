<?php

declare(strict_types=1);

use App\Entity\legacy\YLPreference;
use App\Entity\legacy\YLProject;
use App\Service\LegacyProjectUpgrade;
use App\util\MetadataHelper;

require dirname(__DIR__, 2).'/vendor/autoload.php';

$upgrade = new LegacyProjectUpgrade();
$project = new YLProject();
$project->setId(17);

$firstPass = $upgrade->createMissingPreferences($project);
$token = MetadataHelper::findPreferenceValue($project, LegacyProjectUpgrade::PUBLICATION_TOKEN_KEY);
$version = MetadataHelper::findPreferenceValue($project, LegacyProjectUpgrade::PROJECT_VERSION_KEY);
$secondPass = $upgrade->createMissingPreferences($project);

$existingProject = new YLProject();
$existingProject->setId(18);
new YLPreference(LegacyProjectUpgrade::PROJECT_VERSION_KEY, '9.9', $existingProject);
new YLPreference(LegacyProjectUpgrade::PUBLICATION_TOKEN_KEY, 'existing-token', $existingProject);
$existingPass = $upgrade->createMissingPreferences($existingProject);

$results = [
    'new project receives exactly two preferences' => count($firstPass) === 2,
    'new project receives Java project version' => $version === '1.1',
    'new project token keeps 32-character lowercase hex contract' => is_string($token)
        && preg_match('/^[0-9a-f]{32}$/', $token) === 1,
    'preferences are attached to serialized project collection' => $project->getPreferences()->count() === 2,
    'upgrade is idempotent' => $secondPass === [] && $project->getPreferences()->count() === 2,
    'existing compatibility preferences remain untouched' => $existingPass === []
        && MetadataHelper::findPreferenceValue($existingProject, LegacyProjectUpgrade::PROJECT_VERSION_KEY) === '9.9'
        && MetadataHelper::findPreferenceValue($existingProject, LegacyProjectUpgrade::PUBLICATION_TOKEN_KEY) === 'existing-token',
];

echo json_encode($results, JSON_PRETTY_PRINT | JSON_THROW_ON_ERROR | JSON_UNESCAPED_UNICODE).PHP_EOL;
