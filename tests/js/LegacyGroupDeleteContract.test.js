import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import test from 'node:test';

const repositoryRoot = fileURLToPath(new URL('../../', import.meta.url));

test('group deletion is legacy-schema compatible, reference-complete and atomic', () => {
	let command = spawnSync('php', ['tests/php/legacy_group_delete_contract.php'], {
		cwd: repositoryRoot,
		encoding: 'utf8'
	});
	assert.equal(command.status, 0, command.stderr || command.stdout || 'Group-delete HTTP contract failed.');

	let audit = JSON.parse(command.stdout);
	let {ids, responses, successfulState, rollbackState} = audit;
	assert.equal(responses.guestDenied.status, 403);
	assert.equal(responses.protectedImport.status, 409);
	assert.equal(responses.groupDeleted.status, 200);
	assert.equal(responses.groupDeleted.body, true);
	assert.match(responses.groupDeleted.contentType, /^text\/plain/);
	assert.equal(responses.groupRepeated.status, 404);
	assert.equal(responses.tagDeleted.status, 200);
	assert.equal(responses.tagDeleted.body, true);
	assert.equal(responses.rolledBack.status, 500);

	assert.equal(successfulState.targetBase, 0);
	assert.equal(successfulState.targetSubtype, 0);
	assert.equal(successfulState.targetMetadata, 0);
	assert.equal(successfulState.targetKeyValues, 0);
	assert.equal(successfulState.targetMemberships, 0);
	assert.equal(successfulState.orphanImported, 1);
	assert.equal(successfulState.sharedImported, 0);
	assert.equal(successfulState.viewImported, 0);
	assert.equal(successfulState.childImported, 0);
	assert.equal(successfulState.sharedMembership, 1);
	assert.equal(successfulState.survivingContents, 4);
	assert.equal(successfulState.importSortOrder, `${ids.preexistingImport},${ids.orphan}`);
	assert.equal(successfulState.parentSortOrder, `${ids.preexistingImport},${ids.rollback}`);
	assert.equal(successfulState.tagParentSortOrder, '');
	assert.equal(successfulState.targetLink, null);
	assert.equal(successfulState.preference, `${ids.parent},${ids.rollback}`);

	assert.equal(successfulState.tagBase, 0);
	assert.equal(successfulState.tagMetadata, 0);
	assert.equal(successfulState.tagMemberships, 0);
	assert.equal(successfulState.tagContentPreserved, 1);
	assert.equal(successfulState.tagLink, null);

	assert.deepEqual(rollbackState, {
		base: 1,
		subtype: 1,
		metadata: 1,
		membership: 1,
		orphanImported: 0,
		parentSortOrder: `${ids.preexistingImport},${ids.rollback}`,
		preference: `${ids.parent},${ids.rollback}`,
		link: ids.rollback
	});
	assert.deepEqual(audit.notifications.sort(), ['delete-element', 'delete-element']);
	for (let data of audit.notificationData) {
		assert.equal(data._type, 'legacy-entity');
		assert.equal(data.schemaVersion, 1);
		assert.equal(data.projectID, ids.project);
		assert.equal(typeof data.label, 'string');
		assert.ok(data.label.length > 0);
	}
});
