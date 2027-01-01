import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import test from 'node:test';

const repositoryRoot = fileURLToPath(new URL('../../', import.meta.url));

test('template and metadata-set lifecycle is complete, bounded and atomic', () => {
	let command = spawnSync('php', ['tests/php/legacy_template_lifecycle_contract.php'], {
		cwd: repositoryRoot,
		encoding: 'utf8'
	});
	assert.equal(command.status, 0, command.stderr || command.stdout || 'Template lifecycle HTTP contract failed.');

	let audit = JSON.parse(command.stdout);
	let {responses} = audit;
	assert.ok(audit.bulkObjectCount > 500);
	assert.equal(audit.setupResponses.project.status, 200);
	assert.equal(audit.setupResponses.foreignProject.status, 200);
	assert.equal(audit.setupResponses.english.status, 200);

	assert.equal(responses.failedAdd.status, 409);
	assert.equal(responses.failedAdd.body, false);
	assert.deepEqual(audit.rollbackAfterFailure, {
		snapshot: {template: null, sets: [], names: []},
		keys: 0
	});
	assert.equal(responses.recoveredAdd.status, 200);
	assert.equal(responses.recoveredAdd.body, true);
	assert.equal(responses.removeRecoveredTemplate.status, 200);
	assert.equal(responses.removeRecoveredTemplate.body, true);

	assert.equal(responses.editorCannotAdd.status, 403);
	assert.equal(responses.addTemplate.status, 200);
	assert.equal(responses.addTemplate.body, true);
	assert.match(responses.addTemplate.contentType, /^text\/plain/);
	assert.equal(responses.duplicateTemplate.status, 409);
	assert.equal(responses.duplicateTemplate.body, false);

	let added = audit.templateAfterAdd;
	assert.equal(added.template.namespaceprefix, 'Research');
	assert.equal(added.template.namespaceuri, 'urn:yenda:research:v1');
	assert.equal(added.template.namespaceurl, 'research-schema-v1');
	assert.equal(added.sets.length, 2);
	assert.deepEqual(
		added.sets.map(({tagname, richtext}) => ({tagname, richtext: Number(richtext)})),
		[
			{tagname: 'note', richtext: 0},
			{tagname: 'summary', richtext: 1}
		]
	);
	assert.equal(
		added.template.sortorder,
		added.sets.map(({id}) => Number(id)).join(',')
	);
	assert.deepEqual(added.names, [
		{language: 'de', displayname: 'Notiz', tagname: 'note'},
		{language: 'en', displayname: 'Note', tagname: 'note'},
		{language: 'de', displayname: 'Zusammenfassung', tagname: 'summary'},
		{language: 'en', displayname: 'Summary', tagname: 'summary'}
	]);

	assert.equal(audit.fanOutAfterAdd.objectCount, 503);
	assert.equal(audit.fanOutAfterAdd.recordCount, 1008);
	assert.equal(audit.fanOutAfterAdd.noteCount, 1006);
	assert.equal(audit.fanOutAfterAdd.summaryCount, 1006);
	assert.equal(audit.fanOutAfterAdd.sentinelCount, 1007);
	assert.deepEqual(audit.fanOutAfterAdd.earlyDuplicate, [
		{keyname: 'Research.materialExtra', value: 'keep-extra-0'}
	]);
	assert.deepEqual(audit.fanOutAfterAdd.lastDuplicate, [
		{keyname: 'Research.note', value: ''},
		{keyname: 'Research.summary', value: ''}
	]);
	assert.deepEqual(audit.fanOutAfterAdd.staleLanguage, []);
	assert.deepEqual(audit.fanOutAfterAdd.createdEnglish, [
		{keyname: 'Research.note', value: ''},
		{keyname: 'Research.summary', value: ''}
	]);
	assert.equal(audit.fanOutAfterAdd.foreignNote, 'foreign-note');

	assert.equal(responses.legacyUpdate.status, 200);
	assert.equal(responses.legacyUpdate.body, true);
	assert.equal(audit.templateAfterLegacyUpdate.template.namespaceuri, 'urn-research-v2');
	assert.equal(audit.templateAfterLegacyUpdate.template.namespaceurl, 'research-schema-v2');
	assert.equal(responses.patchUpdate.status, 200);
	assert.equal(responses.patchUpdate.body, true);
	assert.equal(responses.malformedSortFields.status, 406);
	assert.equal(
		audit.templateAfterMalformedSort.template.sortorder,
		added.template.sortorder,
		'malformed object JSON must not be persisted as the sort-order string'
	);
	assert.equal(responses.sortFields.status, 200);
	assert.equal(responses.sortFields.body, true);

	assert.equal(responses.upsertDisplayName.status, 200);
	assert.equal(responses.upsertDisplayName.body.language, 'de');
	assert.equal(responses.upsertDisplayName.body.displayName, 'Zusammenfassung neu');
	assert.equal(responses.createDisplayName.status, 200);
	assert.equal(responses.createDisplayName.body.language, 'fr');
	assert.equal(responses.updateDisplayName.status, 200);
	assert.equal(responses.updateDisplayName.body.displayName, 'Résumé final');
	assert.equal(responses.missingDisplayName.status, 404);

	assert.equal(responses.addSet.status, 200);
	assert.equal(responses.addSet.body.tagname, 'material');
	assert.equal(Number(responses.addSet.body.richText), 0);
	let setsAfterAdd = audit.templateAfterSet.sets;
	let setID = (name) => Number(setsAfterAdd.find(({tagname}) => tagname === name).id);
	assert.equal(
		audit.templateAfterSet.template.sortorder,
		[setID('summary'), setID('note'), setID('material')].join(',')
	);
	assert.deepEqual(audit.templateAfterSet.names, [
		{language: 'de', displayname: 'Notiz', tagname: 'note'},
		{language: 'en', displayname: 'Note', tagname: 'note'},
		{language: 'de', displayname: 'Zusammenfassung neu', tagname: 'summary'},
		{language: 'en', displayname: 'Summary', tagname: 'summary'},
		{language: 'fr', displayname: 'Résumé final', tagname: 'summary'}
	]);
	assert.equal(audit.fanOutAfterSet.recordCount, 1009);
	assert.equal(audit.fanOutAfterSet.materialCount, 1007);
	assert.deepEqual(audit.fanOutAfterSet.earlyDuplicateMaterial, [
		{keyname: 'Research.materialExtra', value: 'keep-extra-0'}
	]);
	assert.deepEqual(audit.fanOutAfterSet.lastDuplicateMaterial, [
		{keyname: 'Research.material', value: ''}
	]);
	assert.deepEqual(audit.fanOutAfterSet.staleLanguageMaterial, []);
	assert.deepEqual(audit.fanOutAfterSet.lateDeMaterial, [
		{keyname: 'Research.material', value: ''},
		{keyname: 'Research.materialExtra', value: 'late-extra'}
	]);
	assert.equal(audit.fanOutAfterSet.lateEnglishRecords, 0);
	assert.equal(audit.fanOutAfterSet.foreignMaterial, 'foreign-material');

	assert.equal(responses.failedRemoveSet.status, 409);
	assert.equal(responses.failedRemoveSet.body, false);
	assert.deepEqual(audit.setAfterFailedRemove.snapshot, audit.templateAfterSet);
	assert.equal(audit.setAfterFailedRemove.materialCount, 1007);
	assert.equal(responses.removeSet.status, 200);
	assert.equal(responses.removeSet.body, true);
	assert.equal(audit.setAfterRemove.materialCount, 0);
	assert.equal(audit.setAfterRemove.materialExtraCount, 504);
	assert.equal(audit.setAfterRemove.snapshot.sets.some(({tagname}) => tagname === 'material'), false);
	assert.equal(
		audit.setAfterRemove.snapshot.template.sortorder,
		[setID('summary'), setID('note')].join(',')
	);

	assert.equal(responses.failedRemoveTemplate.status, 500);
	assert.equal(responses.failedRemoveTemplate.body, false);
	assert.deepEqual(audit.templateAfterFailedRemove.snapshot, audit.templateBeforeFailedRemove);
	assert.equal(audit.templateAfterFailedRemove.prefixCount, audit.prefixCountBeforeFailedRemove);
	assert.equal(responses.removeTemplate.status, 200);
	assert.equal(responses.removeTemplate.body, true);
	assert.deepEqual(audit.finalState.snapshot, {template: null, sets: [], names: []});
	assert.equal(audit.finalState.prefixCount, 0);
	assert.equal(audit.finalState.sentinelCount, 1008);
	assert.equal(audit.finalState.foreignNote, 'foreign-note');
	assert.equal(audit.finalState.foreignMaterial, 'foreign-material');

	assert.equal(responses.addUnicodeTemplate.status, 200);
	assert.equal(audit.unicodeFieldCount, 1008);
	assert.equal(responses.removeUnicodeTemplate.status, 200);
	assert.deepEqual(audit.unicodeAfterRemove.snapshot, {template: null, sets: [], names: []});
	assert.equal(audit.unicodeAfterRemove.fieldCount, 0);
	assert.equal(audit.unicodeAfterRemove.similarPrefix, 'unicode-similar-prefix');
	assert.equal(audit.unicodeAfterRemove.wildcardLookalike, 'unicode-wildcard-lookalike');

	let messages = audit.notifications.map(({message}) => message);
	assert.equal(messages.length, 14, 'denied and rolled-back requests must not notify');
	assert.equal(messages.filter(message => message === 'add-template').length, 3);
	assert.equal(messages.filter(message => message === 'remove-template').length, 3);
	assert.equal(messages.filter(message => message === 'update-template').length, 8);
	assert.ok(audit.notifications.every(({projectID}) => Number(projectID) > 0));
	assert.equal(
		audit.notifications.filter(({message, data}) => message === 'update-template' && data === 'summary').length,
		2,
		'display-name POST notifications retain the Java tag-name payload'
	);

	for (let response of [...Object.values(audit.setupResponses), ...Object.values(responses)]) {
		assert.match(response.cacheControl, /no-store/);
	}
});

test('template settings keep the complete service and refresh workflow connected', () => {
	let service = readFileSync(repositoryRoot + 'public/js/YLServiceManager.js', 'utf8');
	let panel = readFileSync(repositoryRoot + 'public/js/gui/settings/YLTemplateSettingsPanel.js', 'utf8');

	for (let endpoint of [
		'adminAddTemplateToProject/project/',
		'adminUpdateTemplate/',
		'adminUpdateTemplateSortOrder/',
		'adminRemoveTemplateFromProject/',
		'adminAddSetToTemplate/template/',
		'adminCreateSetDisplayName/set/',
		'adminUpdateSetDisplayName/set/',
		'adminRemoveSetFromTemplate/'
	]) {
		assert.ok(service.includes(endpoint), `Missing template service endpoint: ${endpoint}`);
	}
	assert.match(service, /async addTemplateToProject[\s\S]*?return this\.refreshCurrentProject\(\);/);
	assert.match(service, /async updateTemplate\([\s\S]*?type: 'PATCH'[\s\S]*?return this\.refreshCurrentProject\(\);/);
	assert.match(service, /async addSetToTemplate[\s\S]*?return this\.refreshCurrentProject\(\);/);
	assert.match(service, /async removeSetFromTemplate[\s\S]*?return this\.refreshCurrentProject\(\);/);

	for (let operation of [
		'addTemplateToProject',
		'updateTemplate',
		'removeTemplateFromProject',
		'addSetToTemplate',
		'createSetDisplayName',
		'updateSetDisplayName',
		'removeSetFromTemplate'
	]) {
		assert.match(panel, new RegExp(`editor\\.manager\\.${operation}\\(`));
	}
	assert.match(panel, /_applyTemplateMutationResult[\s\S]*?YLMessageTypes\.TEMPLATE_CHANGED/);
	assert.match(panel, /_applyTemplateMutationResult[\s\S]*?YLMessageTypes\.PREFERENCE_MODIFIED/);
});

test('controller lifecycle extraction remains compatible with compiled containers', () => {
	let command = spawnSync('php', ['tests/php/legacy_controller_constructor_compatibility.php'], {
		cwd: repositoryRoot,
		encoding: 'utf8'
	});
	assert.equal(command.status, 0, command.stderr || command.stdout || 'Constructor compatibility failed.');
	assert.deepEqual(JSON.parse(command.stdout), {layouts: [8, 9, 10], serviceVersion: '0.6.0'});

	let controller = readFileSync(repositoryRoot + 'src/Controller/LegacyController.php', 'utf8');
	let services = readFileSync(repositoryRoot + 'config/services.yaml', 'utf8');
	let constructor = controller.match(/public function __construct\(([\s\S]*?)\)\s*\{/);

	assert.ok(constructor, 'LegacyController constructor was not found.');
	assert.match(
		constructor[1],
		/LegacyProjectUpgrade\|LegacyProjectLanguageLifecycle \$legacyProjectUpgradeOrLanguage/
	);
	assert.match(
		constructor[1],
		/LegacyProjectUpgrade\|LegacyTemplateLifecycle \.\.\.\$legacyProjectUpgradeOrTemplates/
	);
	assert.match(controller, /#\[Required\][\s\S]*?public function setLegacyLifecycleServices\(/);
	assert.match(controller, /\?\?= new LegacyProjectLanguageLifecycle\(\)/);
	assert.match(controller, /\?\?= new LegacyTemplateLifecycle\(\)/);
	assert.match(
		services,
		/App\\Controller\\LegacyController:[\s\S]*?\$legacyProjectUpgradeOrLanguage: '@App\\Service\\LegacyProjectUpgrade'/
	);
});
