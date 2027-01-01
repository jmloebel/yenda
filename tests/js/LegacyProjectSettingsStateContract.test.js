import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import test from 'node:test';
import YLProject from '../../public/js/model/YLProject.js';
import YLServiceManager from '../../public/js/YLServiceManager.js';

const repositoryRoot = fileURLToPath(new URL('../../', import.meta.url));

test('project titles and default language preserve the Java settings contract', () => {
	let command = spawnSync('php', ['tests/php/legacy_project_settings_state_contract.php'], {
		cwd: repositoryRoot,
		encoding: 'utf8'
	});
	assert.equal(command.status, 0, command.stderr || command.stdout || 'Project settings state contract failed.');

	let audit = JSON.parse(command.stdout);
	let {responses} = audit;
	for ( let name of [
		'guestCannotUpdateMetadata',
		'foreignAdminCannotUpdateMetadata',
		'guestCannotChangeDefault',
		'foreignAdminCannotChangeDefault'
	] ) assert.equal(responses[name].status, 403, `${name} must remain project-scoped.`);
	assert.equal(responses.malformedMetadata.status, 406);
	assert.equal(responses.missingMetadataLanguage.status, 406);

	for ( let name of ['createExactLowercaseMetadata', 'updateExistingMetadata', 'webAliasMetadata'] ) {
		assert.equal(responses[name].status, 200);
		assert.equal(responses[name].rawBody, 'true');
		assert.match(responses[name].contentType, /^text\/plain/);
	}
	assert.equal(responses.unknownDefaultLanguage.status, 409);
	assert.equal(responses.unknownDefaultLanguage.rawBody, 'false');
	for ( let name of ['caseInsensitiveDefaultLanguage', 'idempotentDefaultLanguage', 'restoreGermanDefault'] ) {
		assert.equal(responses[name].status, 200);
		assert.equal(responses[name].rawBody, 'true');
		assert.match(responses[name].contentType, /^text\/plain/);
	}
	assert.equal(audit.defaultAfterEnglish, 'en');
	assert.equal(audit.defaultAfterGerman, 'de');

	assert.equal(responses.failedMetadataCreate.status, 409);
	assert.equal(responses.failedMetadataCreate.rawBody, 'false');
	assert.deepEqual(audit.metadataAfterFailure, audit.metadataBeforeFailure);
	assert.deepEqual(audit.metadataAfterFailure, [
		{languageid: 'DE', title: 'Historischer Titel'},
		{languageid: 'en', title: audit.englishTitle},
		{languageid: 'de', title: 'Neuer deutscher Titel'},
		{languageid: 'fr', title: 'Titre sans langue de projet'}
	]);

	assert.deepEqual(audit.notifications, [
		{message: 'update-project', projectID: audit.projectId},
		{message: 'update-project', projectID: audit.projectId},
		{message: 'update-project', projectID: audit.projectId},
		{message: 'update-project-language', projectID: audit.projectId},
		{message: 'update-project-language', projectID: audit.projectId}
	]);
	for ( let response of Object.values(responses) ) assert.match(response.cacheControl, /no-store/);
});

test('case-insensitive default-language success reuses the canonical browser model', () => {
	let project = new YLProject({
		id: 7,
		quota: 0,
		used: 0,
		views: 0,
		lastChanged: 0,
		defLang: {id: 1, languageId: 'de'},
		languages: [
			{id: 1, languageId: 'de'},
			{id: 2, languageId: 'en'}
		],
		metadata: [],
		preferences: [],
		templates: [],
		startObjectInfo: null
	});
	let manager = Object.create(YLServiceManager.prototype);

	manager._updateProjectDefaultLanguageCache(project, 'EN');

	assert.equal(project.defLang, project.languages[1]);
	assert.equal(project.defLang.languageId, 'en');
	assert.equal(project.model.defLang, project.languages[1].model);
	assert.equal(project.languages.length, 2);
});
