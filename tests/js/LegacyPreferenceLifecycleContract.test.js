import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import test from 'node:test';

const repositoryRoot = fileURLToPath(new URL('../../', import.meta.url));

test('project preferences preserve Java payloads, side effects and rollback boundaries', () => {
	let command = spawnSync('php', ['tests/php/legacy_preference_lifecycle_contract.php'], {
		cwd: repositoryRoot,
		encoding: 'utf8'
	});
	assert.equal(command.status, 0, command.stderr || command.stdout || 'Preference lifecycle contract failed.');

	let audit = JSON.parse(command.stdout);
	let {responses} = audit;
	for ( let name of [
		'guestCannotCreate',
		'foreignAdminCannotCreate',
		'guestCannotUpdate',
		'crossProjectUpdate',
		'guestCannotDelete'
	] ) {
		assert.equal(responses[name].status, 403, `${name} must be project-scoped.`);
	}
	assert.equal(responses.malformedCreate.status, 406);
	assert.equal(responses.missingValue.status, 406);

	assert.equal(responses.duplicateCreate.status, 200);
	assert.equal(responses.duplicateCreate.body.key, 'colors');
	assert.equal(responses.duplicateCreate.body.value, '255,0,0');
	assert.equal(responses.caseSensitiveCreate.status, 200);
	assert.equal(responses.caseSensitiveCreate.body.key, 'Colors');
	assert.equal(responses.caseSensitiveCreate.body.value, '0,255,0');
	assert.equal(responses.create.status, 200);
	assert.equal(responses.create.body.key, 'polygons');
	assert.equal(responses.create.body.value, 'M 0 0 L 2 2');

	assert.equal(responses.update.status, 200);
	assert.equal(responses.update.rawBody, 'true');
	assert.match(responses.update.contentType, /^text\/plain/);
	assert.equal(responses.otherAdminUpdate.status, 200);
	assert.equal(responses.otherAdminUpdate.rawBody, 'true');
	assert.equal(responses.missingUpdate.status, 404);

	assert.equal(responses.protectedDelete.status, 403);
	assert.equal(responses.delete.status, 200);
	assert.equal(responses.delete.rawBody, 'true');
	assert.match(responses.delete.contentType, /^text\/plain/);
	assert.equal(responses.missingDelete.status, 404);
	assert.equal(responses.failedCreate.status, 500);
	assert.deepEqual(audit.snapshotAfterFailure, audit.snapshotBeforeFailure);

	let projectPreferences = new Map(audit.snapshotAfterFailure.map(({keyname, value}) => [keyname, value]));
	assert.equal(projectPreferences.get('groupSortOrder'), '12,11');
	assert.equal(projectPreferences.get('colors'), '255,0,0');
	assert.equal(projectPreferences.get('polygons'), audit.updatedValue);
	assert.equal(projectPreferences.has('Colors'), false);
	assert.equal(projectPreferences.has('failure-probe'), false);
	assert.equal(audit.snapshotAfterFailure.filter(({keyname}) => keyname === 'colors').length, 1);
	assert.deepEqual(
		audit.otherProjectSnapshot.map(({keyname, value}) => ({keyname, value})),
		[{keyname: 'polygons', value: 'project-two-value'}]
	);

	assert.deepEqual(audit.notifications, [
		{message: 'create-project-preference', projectID: audit.projectId},
		{message: 'create-project-preference', projectID: audit.projectId},
		{message: 'create-project-preference', projectID: audit.projectId},
		{message: 'update-project-preference', projectID: audit.projectId},
		{message: 'update-project-preference', projectID: audit.otherProjectId},
		{message: 'delete-project-preference', projectID: audit.projectId}
	]);

	for ( let response of Object.values(responses) ) {
		assert.match(response.cacheControl, /no-store/);
	}
});
