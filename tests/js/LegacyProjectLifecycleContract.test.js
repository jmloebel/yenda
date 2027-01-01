import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import test from 'node:test';

const repositoryRoot = fileURLToPath(new URL('../../', import.meta.url));

test('sysop project creation and deletion are complete, atomic and data-safe', () => {
	let command = spawnSync('php', ['tests/php/legacy_project_lifecycle_contract.php'], {
		cwd: repositoryRoot,
		encoding: 'utf8'
	});
	assert.equal(command.status, 0, command.stderr || command.stdout || 'Project lifecycle HTTP contract failed.');

	let audit = JSON.parse(command.stdout);
	let {responses} = audit;
	assert.equal(responses.adminCannotCreate.status, 403);
	assert.equal(responses.unknownAdmin.status, 404);
	assert.equal(responses.failedCreate.status, 500);
	assert.deepEqual(audit.atomicCreate.after, audit.atomicCreate.before);

	assert.equal(responses.created.status, 200);
	assert.ok(responses.created.body.id > 0);
	assert.equal(responses.adminCannotDelete.status, 403);
	assert.equal(responses.negativeQuota.status, 200);
	assert.equal(audit.storedQuota, 4096);

	assert.equal(Number(audit.createdGraph.project.quota), 0);
	assert.ok(Number(audit.createdGraph.project.DEFAULTLANGUAGE_id) > 0);
	assert.deepEqual(audit.createdGraph.languages, [{languageid: 'en'}]);
	assert.deepEqual(audit.createdGraph.metadata, [{languageid: 'en', title: ''}]);
	assert.deepEqual(
		audit.createdGraph.groups.map(({type, visible, sortorder}) => ({type: Number(type), visible: Number(visible), sortorder})),
		[
			{type: 1, visible: 0, sortorder: ''},
			{type: 2, visible: 0, sortorder: ''}
		]
	);
	assert.deepEqual(audit.createdGraph.preferences, [{keyname: 'groupSortOrder', value: ''}]);
	assert.deepEqual(
		audit.createdGraph.roles.map(({type, username}) => ({type: Number(type), username})),
		[{type: 2, username: 'curator'}]
	);
	assert.deepEqual(audit.createdGraph.templates, [
		{
			namespaceprefix: 'HIBase',
			namespaceuri: 'http://hyperimage.ws/PeTAL/HIBase/2.0',
			namespaceurl: 'http://hyperimage.ws/dev/schema/HIBase_schema_v2.xsd',
			sortorder: ''
		},
		{
			namespaceprefix: 'HIInternal',
			namespaceuri: 'http://hyperimage.ws/PeTAL/HIInternal/2.0',
			namespaceurl: 'http://hyperimage.ws/dev/schema/hiinternal_schema_v2.xsd',
			sortorder: ''
		}
	]);
	assert.deepEqual(
		audit.createdGraph.sets.map(({namespaceprefix, tagname, richtext}) => ({namespaceprefix, tagname, richtext: Number(richtext)})),
		[
			{namespaceprefix: 'HIBase', tagname: 'comment', richtext: 1},
			{namespaceprefix: 'HIBase', tagname: 'content', richtext: 1},
			{namespaceprefix: 'HIBase', tagname: 'source', richtext: 0},
			{namespaceprefix: 'HIBase', tagname: 'title', richtext: 0},
			{namespaceprefix: 'HIInternal', tagname: 'catchall', richtext: 1},
			{namespaceprefix: 'HIInternal', tagname: 'note', richtext: 1}
		]
	);

	assert.equal(responses.deleted.status, 200);
	assert.equal(responses.deleted.body, true);
	assert.deepEqual(audit.successfulDelete, {
		projectRows: 0,
		baseRows: 0,
		languageRows: 0,
		metadataRows: 0,
		templateRows: 0,
		preferenceRows: 0,
		roleRows: 0,
		externalProjectStart: null,
		externalObjectDefaultView: null,
		externalLayerLink: null,
		externalMemberships: 0,
		externalBases: 3,
		mediaRemaining: 0
	});

	assert.equal(responses.failedDelete.status, 409);
	assert.equal(responses.failedDelete.body, false);
	assert.deepEqual(audit.failedDelete, {projectRows: 1, baseRows: 2, mediaRemaining: 5});
	assert.equal(responses.unknownDelete.status, 404);
	for (let response of Object.values(responses)) assert.match(response.cacheControl, /no-store/);
});
