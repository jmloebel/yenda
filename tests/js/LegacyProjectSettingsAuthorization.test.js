import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import test from 'node:test';

const repositoryRoot = fileURLToPath(new URL('../../', import.meta.url));
const allowed = {status: null, cacheControl: null};

test('project settings enforce read, edit and administration roles including indirect resources', () => {
	let command = spawnSync('php', ['tests/php/legacy_project_settings_authorization.php'], {
		cwd: repositoryRoot,
		encoding: 'utf8'
	});
	assert.equal(command.status, 0, command.stderr || command.stdout || 'Project-settings authorization audit failed.');

	let audit = JSON.parse(command.stdout);
	assert.deepEqual(audit.attributeErrors, []);
	assert.equal(audit.policyCount, 18);
	assert.deepEqual(audit.read.guest, allowed);
	assert.equal(audit.read.crossProject.status, 403);

	assert.equal(audit.edit.guest.status, 403);
	assert.deepEqual(audit.edit.user, allowed);
	assert.deepEqual(audit.edit.admin, allowed);
	assert.equal(audit.edit.crossProjectAdmin.status, 403);

	assert.equal(audit.admin.user.status, 403);
	assert.deepEqual(audit.admin.admin, allowed);
	assert.equal(audit.admin.crossProjectAdmin.status, 403);

	assert.equal(audit.template.user.status, 403);
	assert.deepEqual(audit.template.admin, allowed);
	assert.equal(audit.template.crossProjectAdmin.status, 403);
	assert.deepEqual(audit.template.ownProjectAdmin, allowed);
	assert.equal(audit.template.missing.status, 404);

	assert.deepEqual(audit.metadataSet.admin, allowed);
	assert.equal(audit.metadataSet.crossProjectAdmin.status, 403);
	assert.equal(audit.preference.guest.status, 403);
	assert.deepEqual(audit.preference.user, allowed);
	assert.equal(audit.preference.crossProjectAdmin.status, 403);
	assert.deepEqual(audit.preference.ownProjectAdmin, allowed);

	assert.equal(audit.failure.missingIdentity.status, 401);
	assert.equal(audit.failure.missingContext.status, 404);
	assert.equal(audit.failure.unavailableStorage.status, 503);
	assert.deepEqual(audit.failure.sysop, allowed);

	for ( let group of [audit.read, audit.edit, audit.admin, audit.template, audit.metadataSet, audit.preference, audit.failure] ) {
		for ( let result of Object.values(group) ) {
			if ( result.status !== null ) assert.match(result.cacheControl, /no-store/);
		}
	}
});
