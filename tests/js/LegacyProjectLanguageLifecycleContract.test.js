import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import test from 'node:test';

const repositoryRoot = fileURLToPath(new URL('../../', import.meta.url));

test('project languages update every compatible metadata family atomically', () => {
	let command = spawnSync('php', ['tests/php/legacy_project_language_lifecycle_contract.php'], {
		cwd: repositoryRoot,
		encoding: 'utf8'
	});
	assert.equal(command.status, 0, command.stderr || command.stdout || 'Project language lifecycle contract failed.');

	let audit = JSON.parse(command.stdout);
	let {responses} = audit;
	assert.equal(responses.createProject.status, 200);
	assert.equal(responses.editorCannotAdd.status, 403);
	assert.equal(responses.addEnglish.status, 200);
	assert.equal(responses.addEnglish.body, true);
	assert.match(responses.addEnglish.contentType, /^text\/plain/);
	assert.equal(responses.duplicateEnglish.status, 409);
	assert.equal(responses.duplicateEnglish.body, false);
	assert.equal(responses.cannotRemoveDefault.status, 409);

	assert.deepEqual(audit.englishSnapshot.languages, [{languageid: 'en'}]);
	assert.deepEqual(audit.englishSnapshot.projectMetadata, [{languageid: 'en', title: ''}]);
	assert.ok(audit.bulkTextCount > 500);
	assert.equal(audit.englishSnapshot.records.length, 8 + audit.bulkTextCount);
	assert.equal(audit.englishSnapshot.contents.length, 19 + (audit.bulkTextCount * 2));
	assert.deepEqual(audit.englishFields, {
		importGroup: ['HIBase.comment', 'HIBase.title'],
		inscription: ['HIBase.content', 'HIBase.title'],
		layer: ['HIBase.comment', 'HIBase.title'],
		object: ['HIInternal.catchall', 'HIInternal.note', 'Research.material', 'Research.summary'],
		regularGroup: ['HIBase.comment', 'HIBase.title'],
		text: ['HIBase.content', 'HIBase.title'],
		trashGroup: ['HIBase.comment', 'HIBase.title'],
		view: ['HIBase.comment', 'HIBase.source', 'HIBase.title']
	});
	assert.equal(Object.hasOwn(audit.englishFields, 'url'), false);
	assert.equal(Object.hasOwn(audit.englishFields, 'lightTable'), false);

	assert.equal(responses.failedRemove.status, 500);
	assert.equal(responses.failedRemove.body, false);
	assert.deepEqual(audit.englishAfterFailedRemove, audit.englishSnapshot);
	assert.equal(responses.removeEnglish.status, 200);
	assert.equal(responses.removeEnglish.body, true);
	assert.deepEqual(audit.englishAfterRemove, {
		languages: [],
		projectMetadata: [],
		records: [],
		contents: []
	});
	assert.equal(responses.removeMissingEnglish.status, 409);

	assert.equal(responses.failedAdd.status, 500);
	assert.equal(responses.failedAdd.body, false);
	assert.deepEqual(audit.frenchAfterFailedAdd, {
		languages: [],
		projectMetadata: [],
		records: [],
		contents: []
	});
	assert.equal(responses.addFrenchAfterFailure.status, 200);
	assert.equal(audit.frenchAfterRecovery.languages.length, 1);
	assert.equal(audit.frenchAfterRecovery.projectMetadata.length, 1);
	assert.equal(audit.frenchAfterRecovery.records.length, 8 + audit.bulkTextCount);
	assert.equal(audit.frenchAfterRecovery.contents.length, 19 + (audit.bulkTextCount * 2));

	assert.deepEqual(audit.notifications, ['add-language', 'remove-language', 'add-language']);
	for (let response of Object.values(responses)) assert.match(response.cacheControl, /no-store/);
});
