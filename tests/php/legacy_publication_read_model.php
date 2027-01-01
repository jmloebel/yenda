<?php

require dirname(__DIR__, 2).'/vendor/autoload.php';

use App\Service\LegacyPublicationReadModel;
use Doctrine\DBAL\DriverManager;

$connection = DriverManager::getConnection([
    'driver' => 'pdo_sqlite',
    'memory' => true,
]);

$connection->executeStatement('CREATE TABLE ylproject (id INTEGER PRIMARY KEY, DEFAULTLANGUAGE_id INTEGER NULL, STARTOBJECT_id INTEGER NULL)');
$connection->executeStatement('CREATE TABLE yllanguage (id INTEGER PRIMARY KEY, languageid TEXT NOT NULL, project_id INTEGER NOT NULL)');
$connection->executeStatement('CREATE TABLE ylprojectmetadata (id INTEGER PRIMARY KEY, PROJECT_id INTEGER NOT NULL, languageid TEXT NOT NULL, title TEXT NOT NULL)');
$connection->executeStatement('CREATE TABLE ylpreference (id INTEGER PRIMARY KEY, PROJECT_id INTEGER NOT NULL, keyname TEXT NOT NULL, value TEXT NOT NULL)');
$connection->executeStatement('CREATE TABLE ylgroup_ylbase (YLGroup_id INTEGER NOT NULL, contents_id INTEGER NOT NULL)');
$connection->executeStatement('CREATE TABLE ylbase (id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL)');
$connection->executeStatement('CREATE TABLE ylflexmetadatarecord (id INTEGER PRIMARY KEY, OWNER_id INTEGER NOT NULL, language TEXT NOT NULL)');
$connection->executeStatement('CREATE TABLE keyvaluepair (id INTEGER PRIMARY KEY, PARENT_id INTEGER NOT NULL, keyname TEXT NOT NULL, value TEXT NOT NULL)');

$connection->insert('ylproject', ['id' => 7, 'DEFAULTLANGUAGE_id' => 12, 'STARTOBJECT_id' => 9001]);
$connection->insert('ylproject', ['id' => 8, 'DEFAULTLANGUAGE_id' => null, 'STARTOBJECT_id' => null]);
$connection->insert('yllanguage', ['id' => 11, 'languageid' => 'en', 'project_id' => 7]);
$connection->insert('yllanguage', ['id' => 12, 'languageid' => 'de', 'project_id' => 7]);
$connection->insert('ylprojectmetadata', ['id' => 21, 'PROJECT_id' => 7, 'languageid' => 'en', 'title' => 'Project']);
$connection->insert('ylprojectmetadata', ['id' => 22, 'PROJECT_id' => 7, 'languageid' => 'de', 'title' => 'Projekt']);
$connection->insert('ylpreference', ['id' => 31, 'PROJECT_id' => 7, 'keyname' => 'system.project.version', 'value' => '4.2']);
$connection->insert('ylpreference', ['id' => 32, 'PROJECT_id' => 7, 'keyname' => 'admin.publication.token', 'value' => 'publication-token']);
$connection->insert('ylpreference', ['id' => 33, 'PROJECT_id' => 7, 'keyname' => 'groupSortOrder', 'value' => '42,41']);
$connection->insert('ylpreference', ['id' => 34, 'PROJECT_id' => 7, 'keyname' => 'templateSortOrder', 'value' => '52,51']);
$connection->insert('ylpreference', ['id' => 35, 'PROJECT_id' => 7, 'keyname' => 'admin.preview.objectTitleField', 'value' => 'HIBase.title']);
$connection->insert('ylpreference', ['id' => 36, 'PROJECT_id' => 7, 'keyname' => 'groupSortOrder', 'value' => 'duplicate-must-not-win']);
$connection->insert('ylgroup_ylbase', ['YLGroup_id' => 41, 'contents_id' => 101]);
$connection->insert('ylgroup_ylbase', ['YLGroup_id' => 41, 'contents_id' => 102]);
$connection->insert('ylgroup_ylbase', ['YLGroup_id' => 42, 'contents_id' => 103]);
$connection->insert('ylgroup_ylbase', ['YLGroup_id' => 99, 'contents_id' => 999]);
$connection->insert('ylbase', ['id' => 101, 'project_id' => 7]);
$connection->insert('ylbase', ['id' => 999, 'project_id' => 8]);
$connection->insert('ylflexmetadatarecord', ['id' => 61, 'OWNER_id' => 101, 'language' => 'en']);
$connection->insert('ylflexmetadatarecord', ['id' => 62, 'OWNER_id' => 101, 'language' => 'de']);
$connection->insert('ylflexmetadatarecord', ['id' => 63, 'OWNER_id' => 999, 'language' => 'en']);
$connection->insert('keyvaluepair', ['id' => 71, 'PARENT_id' => 61, 'keyname' => 'HIBase.title', 'value' => 'Title']);
$connection->insert('keyvaluepair', ['id' => 72, 'PARENT_id' => 61, 'keyname' => 'HIBase.notes', 'value' => 'Notes']);
$connection->insert('keyvaluepair', ['id' => 73, 'PARENT_id' => 63, 'keyname' => 'HIBase.title', 'value' => 'Other project']);

$readModel = new LegacyPublicationReadModel($connection);
$context = $readModel->findProjectContext(7);

echo json_encode([
    'missingProject' => $readModel->findPreference(404, 'system.project.version'),
    'missingPreference' => $readModel->findPreference(8, 'system.project.version'),
    'versionPreference' => $readModel->findPreference(7, 'system.project.version'),
    'context' => $context,
    'groupContents' => $readModel->findGroupContentIds([41, 42]),
    'emptyGroupContents' => $readModel->findGroupContentIds([]),
    'metadata' => $readModel->findMetadataByOwner(7),
], JSON_THROW_ON_ERROR);
