import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import test from 'node:test';

const repositoryRoot = fileURLToPath(new URL('../../', import.meta.url));

test('publication bootstrap reads project context without ORM hydration', () => {
	let command = spawnSync('php', ['tests/php/legacy_publication_read_model.php'], {
		cwd: repositoryRoot,
		encoding: 'utf8'
	});
	assert.equal(command.status, 0, command.stderr || command.stdout || 'Publication read-model test failed.');

	let result = JSON.parse(command.stdout);
	assert.equal(result.missingProject, null);
	assert.deepEqual(result.missingPreference, {projectId: 8, value: null});
	assert.deepEqual(result.versionPreference, {projectId: 7, value: '4.2'});
	assert.deepEqual(result.context, {
		projectId: 7,
		startObjectId: 9001,
		defaultLanguage: 'de',
		languages: ['en', 'de'],
		titles: {en: 'Project', de: 'Projekt'},
		preferences: {
			'admin.preview.objectTitleField': 'HIBase.title',
			'admin.publication.token': 'publication-token',
			groupSortOrder: '42,41',
			templateSortOrder: '52,51'
		}
	});
	assert.deepEqual(result.groupContents, {41: [101, 102], 42: [103]});
	assert.deepEqual(result.emptyGroupContents, []);
	assert.deepEqual(result.metadata, {
		101: [
			{
				id: 61,
				language: 'en',
				contents: [
					{id: 71, key: 'HIBase.title', value: 'Title'},
					{id: 72, key: 'HIBase.notes', value: 'Notes'}
				]
			},
			{id: 62, language: 'de', contents: []}
		]
	});
});

test('publication assembly filters discarded entity types before hydration', () => {
	let controller = readFileSync(repositoryRoot + 'src/Controller/LegacyController.php', 'utf8');
	let listener = readFileSync(repositoryRoot + 'src/EventListener/LegacyPublicationTokenListener.php', 'utf8');
	let readModel = readFileSync(repositoryRoot + 'src/Service/LegacyPublicationReadModel.php', 'utf8');

	let settingsMethod = controller.match(/public function getPublicationSettings[\s\S]*?\n    }/)[0];
	let dataMethod = controller.match(/public function getPublicationData[\s\S]*?\n    }/)[0];
	let builder = controller.match(/private function buildPublicationData[\s\S]*?\n    private function buildPublicationExportData/)[0];

	assert.doesNotMatch(settingsMethod, /find\(YLProject::class/);
	assert.doesNotMatch(dataMethod, /find\(YLProject::class/);
	assert.equal((builder.match(/NOT \(b INSTANCE OF/g) || []).length, 4);
	assert.match(builder, /findGroupContentIds/);
	assert.match(builder, /findMetadataByOwner/);
	assert.doesNotMatch(builder, /->getContents\(\)/);
	assert.doesNotMatch(builder, /->getMetadata\(\)/);
	assert.match(listener, /LegacyPublicationReadModel/);
	assert.doesNotMatch(listener, /ManagerRegistry|MetadataHelper|YLProject/);
	assert.match(readModel, /Doctrine\\DBAL\\Connection/);
	assert.doesNotMatch(readModel, /EntityManager|ManagerRegistry/);
});
