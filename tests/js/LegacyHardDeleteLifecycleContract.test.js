import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import test from 'node:test';

const repositoryRoot = fileURLToPath(new URL('../../', import.meta.url));

test('permanent trash deletion is reference-complete, commit-safe and recoverable', () => {
	let command = spawnSync('php', ['tests/php/legacy_hard_delete_lifecycle_contract.php'], {
		cwd: repositoryRoot,
		encoding: 'utf8'
	});
	assert.equal(command.status, 0, command.stderr || command.stdout || 'Hard-delete lifecycle HTTP contract failed.');

	let audit = JSON.parse(command.stdout);
	let {responses, successfulState, rollbackState, recoveryState, ids} = audit;
	assert.equal(responses.guestDenied.status, 403);
	assert.equal(responses.notInTrash.status, 409);
	assert.equal(responses.notInTrash.body, false);
	assert.equal(responses.damagedProject.status, 409);
	assert.equal(responses.damagedProject.body, false);
	assert.equal(responses.objectDeleted.status, 200);
	assert.equal(responses.objectDeleted.body, true);
	assert.match(responses.objectDeleted.contentType, /^text\/plain/);
	assert.equal(responses.objectRepeated.status, 404);
	assert.equal(responses.directViewDeleted.status, 200);
	assert.equal(responses.directViewDeleted.body, true);
	assert.equal(responses.emptyObjectDeleted.status, 200);
	assert.equal(responses.emptyObjectDeleted.body, true);
	assert.equal(responses.rolledBack.status, 409);
	assert.equal(responses.rolledBack.body, false);
	assert.equal(responses.retrySucceeded.status, 200);
	assert.equal(responses.retrySucceeded.body, true);
	for (let response of Object.values(responses)) assert.match(response.cacheControl, /no-store/);

	assert.equal(successfulState.remainingGraph, 0);
	assert.equal(successfulState.remainingMemberships, 0);
	assert.deepEqual(Object.values(successfulState.groupSortOrders).sort(), ['', '', String(ids.notInTrash)].sort());
	assert.equal(successfulState.projectStart, null);
	assert.equal(successfulState.externalDefault, null);
	assert.deepEqual(successfulState.incomingLinks, [null, null, null]);
	assert.equal(successfulState.mediaRemaining, 0);
	assert.equal(successfulState.mediaDirectoryExists, false);
	assert.equal(successfulState.notInTrashPreserved, 1);
	assert.equal(successfulState.directGraph, 0);
	assert.deepEqual(successfulState.directOwner, {DEFAULTVIEW_id: null, sortorder: ''});
	assert.equal(successfulState.directMediaRemaining, 0);
	assert.equal(successfulState.directMediaDirectoryExists, false);
	assert.equal(successfulState.emptyObjectGraph, 0);

	assert.equal(rollbackState.remainingGraph, 3);
	assert.equal(rollbackState.remainingMemberships, 7);
	assert.deepEqual(
		Object.values(rollbackState.groupSortOrders).sort(),
		[
			String(ids.rollbackRoot),
			[ids.rollbackRoot, ids.rollbackView, ids.rollbackLayer].join(','),
			[ids.rollbackRoot, ids.rollbackView, ids.rollbackLayer].join(',')
		].sort()
	);
	assert.equal(rollbackState.projectStart, ids.rollbackView);
	assert.equal(rollbackState.externalDefault, ids.rollbackView);
	assert.deepEqual(
		rollbackState.incomingLinks.sort((left, right) => left - right),
		[ids.rollbackRoot, ids.rollbackView, ids.rollbackLayer].sort((left, right) => left - right)
	);
	assert.equal(rollbackState.mediaRemaining, 5);
	assert.equal(rollbackState.mediaDirectoryExists, true);
	assert.equal(new Set(rollbackState.mediaHashes).size, 5);

	assert.deepEqual(recoveryState, {remainingGraph: 0, mediaRemaining: 0, mediaDirectoryExists: false});
	assert.deepEqual(audit.notifications, ['delete-element', 'delete-element', 'delete-element', 'delete-element']);
	for (let data of audit.notificationData) {
		assert.equal(data._type, 'legacy-entity');
		assert.equal(data.schemaVersion, 1);
		assert.equal(data.projectID > 0, true);
		assert.equal(typeof data.label, 'string');
		assert.equal(data.label.length > 0, true);
	}
});
