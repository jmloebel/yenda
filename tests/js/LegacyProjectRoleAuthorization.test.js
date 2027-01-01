import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import test from 'node:test';

const repositoryRoot = fileURLToPath(new URL('../../', import.meta.url));

test('project user administration enforces the Guest/User/Admin/Sysop matrix before controllers run', () => {
	let command = spawnSync('php', ['tests/php/legacy_project_role_authorization.php'], {
		cwd: repositoryRoot,
		encoding: 'utf8'
	});
	assert.equal(command.status, 0, command.stderr || command.stdout || 'Project-role authorization audit failed.');

	let audit = JSON.parse(command.stdout);
	assert.deepEqual(audit.attributeErrors, []);

	for ( let denied of [audit.project.guest, audit.project.user, audit.project.crossProjectAdmin, audit.project.unknownRole] ) {
		assert.equal(denied.status, 403);
		assert.match(denied.cacheControl, /no-store/);
	}
	assert.deepEqual(audit.project.admin, {status: null, cacheControl: null});
	assert.deepEqual(audit.project.sysop, {status: null, cacheControl: null});
	assert.equal(audit.project.missingIdentity.status, 401);
	assert.equal(audit.project.missingProjectContext.status, 404);
	assert.equal(audit.project.storageUnavailable.status, 503);

	for ( let denied of [audit.anyProject.guest, audit.anyProject.user, audit.anyProject.unknownRole] ) {
		assert.equal(denied.status, 403);
		assert.match(denied.cacheControl, /no-store/);
	}
	for ( let allowed of [audit.anyProject.admin, audit.anyProject.adminInOtherProject, audit.anyProject.mixedRolesWithAdmin, audit.anyProject.sysop] ) {
		assert.deepEqual(allowed, {status: null, cacheControl: null});
	}
});
