import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import test from 'node:test';

import YLFlexMetadataRecord from '../../public/js/model/YLFlexMetadataRecord.js';
import YLServiceManager from '../../public/js/YLServiceManager.js';

const repositoryRoot = fileURLToPath(new URL('../../', import.meta.url));

test('flex metadata preserves Java creation, update and atomic rollback semantics', () => {
	let command = spawnSync('php', ['tests/php/legacy_flex_metadata_lifecycle_contract.php'], {
		cwd: repositoryRoot,
		encoding: 'utf8'
	});
	assert.equal(command.status, 0, command.stderr || command.stdout || 'Flex metadata lifecycle contract failed.');

	let audit = JSON.parse(command.stdout);
	let {responses} = audit;
	for ( let name of ['guestCannotCreate', 'foreignAdminCannotCreate', 'foreignAdminCannotRead', 'guestCannotUpdate'] ) {
		assert.equal(responses[name].status, 403, `${name} must remain project-scoped.`);
	}
	assert.equal(responses.unknownLanguage.status, 404);
	assert.equal(responses.missingRead.status, 404);
	assert.equal(responses.missingRecord.status, 404);
	assert.equal(responses.malformedBatch.status, 400);

	assert.equal(responses.guestCanRead.status, 200);
	assert.equal(responses.guestCanRead.body.length, 1);
	assert.equal(responses.guestCanRead.body[0].language, 'de');
	assert.equal(responses.idempotentCreate.status, 200);
	assert.equal(responses.idempotentCreate.body.id, audit.germanRecordId);
	assert.equal(responses.createEnglish.status, 200);
	assert.equal(responses.createEnglish.body.language, 'en');
	assert.deepEqual(
		responses.createEnglish.body.contents.map(({key, value}) => ({key, value})),
		[
			{key: 'HIBase.title', value: ''},
			{key: 'HIBase.comment', value: ''}
		]
	);
	assert.equal(responses.unsupportedURLCreate.status, 200);
	assert.equal(responses.unsupportedURLCreate.body, null);

	assert.equal(responses.singleUpdate.status, 200);
	assert.equal(responses.singleUpdate.body, true);
	assert.deepEqual(audit.afterSingleUpdate, [
		{id: audit.germanRecordId, language: 'de', keyname: 'HIBase.comment', value: 'Ägypten & Nubien\n<span class="bold">Fundnotiz</span>'},
		{id: audit.germanRecordId, language: 'de', keyname: 'HIBase.title', value: ''},
		{id: responses.createEnglish.body.id, language: 'en', keyname: 'HIBase.comment', value: ''},
		{id: responses.createEnglish.body.id, language: 'en', keyname: 'HIBase.title', value: ''}
	]);
	assert.ok(audit.afterSingleUpdate.every(entry => entry.keyname !== 'Injected.unknown'));

	assert.equal(responses.batchUpdate.status, 200);
	assert.equal(responses.batchUpdate.rawBody, 'true');
	assert.match(responses.batchUpdate.contentType, /^text\/plain/);
	assert.deepEqual(audit.afterBatchUpdate.map(({language, keyname, value}) => ({language, keyname, value})), [
		{language: 'de', keyname: 'HIBase.comment', value: '<span class="underline">Kommentar DE</span>'},
		{language: 'de', keyname: 'HIBase.title', value: 'Deutscher Titel'},
		{language: 'en', keyname: 'HIBase.comment', value: '<span class="literal">Field code</span>'},
		{language: 'en', keyname: 'HIBase.title', value: 'English title'}
	]);

	assert.equal(responses.failedBatch.status, 409);
	assert.equal(responses.failedBatch.rawBody, 'false');
	assert.deepEqual(audit.afterFailedBatch, audit.beforeFailedBatch, 'Every language must roll back when one record fails.');
	assert.equal(responses.failedSingle.status, 409);
	assert.equal(responses.failedSingle.body, false);
	assert.deepEqual(audit.afterFailedSingle, audit.beforeFailedBatch, 'A failed singular write must also leave the record unchanged.');
	assert.deepEqual(audit.notifications, Array.from({length: 5}, () => ({
		message: 'update-element',
		projectID: audit.projectId
	})));
	for ( let response of Object.values(responses) ) assert.match(response.cacheControl, /no-store/);
});

test('the browser manager exposes the complete flex metadata bridge with typed results', async (context) => {
	let previousJQuery = globalThis.jQuery;
	context.after(() => {
		if ( previousJQuery === undefined ) delete globalThis.jQuery;
		else globalThis.jQuery = previousJQuery;
	});

	let scenarios = [];
	let requests = [];
	globalThis.jQuery = {
		ajax(options) {
			requests.push(options);
			let scenario = scenarios.shift();
			let doneCallback = null;
			let failCallback = null;
			let request = {
				done(callback) {
					doneCallback = callback;
					return request;
				},
				fail(callback) {
					failCallback = callback;
					queueMicrotask(() => {
						if ( scenario && scenario.error ) failCallback(scenario.error);
						else doneCallback(scenario ? scenario.data : null);
					});
					return request;
				}
			};
			return request;
		}
	};

	let manager = Object.create(YLServiceManager.prototype);
	manager._state = 2;
	manager._serverURL = '/api/legacy/';
	manager._username = 'editor';
	manager._password = 'editor-secret';
	let recordModel = {
		id: 41,
		language: 'de',
		contents: [{id: 81, key: 'HIBase.title', value: 'Titel'}]
	};

	scenarios.push({data: [recordModel]});
	let records = await manager.getFlexMetadataRecords(7);
	assert.equal(records.length, 1);
	assert.ok(records[0] instanceof YLFlexMetadataRecord);
	assert.equal(records[0].contents[0].value, 'Titel');
	assert.equal(requests.at(-1).type, 'GET');
	assert.equal(requests.at(-1).url, '/api/legacy/getFlexMetadataRecords/7');

	scenarios.push({data: recordModel});
	let created = await manager.createFlexMetadataRecord(7, ' de ');
	assert.ok(created instanceof YLFlexMetadataRecord);
	assert.equal(created.id, 41);
	assert.equal(requests.at(-1).type, 'POST');
	assert.equal(requests.at(-1).url, '/api/legacy/createFlexMetadataRecord/7/language/de');

	scenarios.push({data: 'true'});
	assert.equal(await manager.updateFlexMetadataRecords(records), true);
	assert.equal(requests.at(-1).type, 'PATCH');
	assert.equal(requests.at(-1).dataType, 'text');
	assert.deepEqual(JSON.parse(requests.at(-1).data), [recordModel]);

	scenarios.push({data: true});
	assert.equal(await manager.updateFlexMetadataRecord(records[0]), true);
	assert.equal(requests.at(-1).url, '/api/legacy/updateFlexMetadataRecord');
	assert.equal(requests.at(-1).dataType, 'json');

	scenarios.push({error: {status: 409}});
	assert.equal(await manager.updateFlexMetadataRecords(records), false);
	assert.deepEqual(await manager.getFlexMetadataRecords(0), []);
	assert.equal(await manager.createFlexMetadataRecord(7, ''), null);
	assert.equal(await manager.updateFlexMetadataRecords([]), false);
	assert.equal(await manager.updateFlexMetadataRecord(null), false);
	assert.equal(requests.length, 5, 'Invalid local inputs must not reach the API.');
	assert.ok(requests.every(request => request.headers.Authorization === `Basic ${btoa('editor:editor-secret')}`));
});
