import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import test from 'node:test';

const repositoryRoot = fileURLToPath(new URL('../../', import.meta.url));

function jsonBody(response) {
	assert.match(response.contentType, /^application\/json(?:;|$)/);
	return JSON.parse(response.body);
}

test('login and project selection preserve payload, visibility and role contracts over real HTTP requests', () => {
	let command = spawnSync('php', ['tests/php/legacy_login_project_contract.php'], {
		cwd: repositoryRoot,
		encoding: 'utf8'
	});
	assert.equal(command.status, 0, command.stderr || command.stdout || 'Login/project HTTP contract failed.');

	let contract = JSON.parse(command.stdout);
	let {responses, ids} = contract;
	let authentication = jsonBody(responses.aliceAuthentication);
	assert.equal(responses.aliceAuthentication.status, 200);
	assert.deepEqual(authentication, {
		user: {
			id: ids.alice,
			firstName: 'Alice',
			lastName: 'Archaeologist',
			userName: 'alice',
			passwordHash: '#',
			email: 'alice@example.test'
		},
		projects: 2
	});
	assert.equal(JSON.stringify(authentication).includes('alice-secret'), false);
	assert.equal(Object.hasOwn(authentication.user, 'salt'), false);

	let aliceProjects = jsonBody(responses.aliceProjects);
	assert.equal(responses.aliceProjects.status, 200);
	assert.deepEqual(aliceProjects.map((project) => project.id).sort((a, b) => a - b), [ids.projectOne, ids.projectTwo]);
	assert.equal(JSON.stringify(aliceProjects).includes('Unassigned Project'), false);

	let bobAuthentication = jsonBody(responses.bobAuthentication);
	assert.equal(bobAuthentication.projects, 1);
	assert.deepEqual(jsonBody(responses.bobProjects).map((project) => project.id), [ids.projectTwo]);
	assert.deepEqual(
		jsonBody(responses.sysopProjects).map((project) => project.id).sort((a, b) => a - b),
		[ids.projectOne, ids.projectTwo, ids.projectThree]
	);

	assert.equal(jsonBody(responses.aliceUserRole), 'USER');
	assert.equal(jsonBody(responses.aliceGuestRole), 'GUEST');
	assert.equal(responses.aliceUnassignedRole.status, 404);

	for ( let rejection of [responses.wrongPassword, responses.missingCredentials] ) {
		assert.equal(rejection.status, 401);
		assert.equal(rejection.authentication, 'required');
		assert.match(rejection.cacheControl, /no-store/);
		assert.equal(rejection.body, '');
	}
});

test('role persistence permits many users per project and many projects per user', () => {
	let command = spawnSync('php', ['tests/php/legacy_login_project_contract.php'], {
		cwd: repositoryRoot,
		encoding: 'utf8'
	});
	assert.equal(command.status, 0, command.stderr || command.stdout || 'Role schema contract failed.');

	let {roleIndexes} = JSON.parse(command.stdout);
	let relationIndexes = roleIndexes.filter((index) => index.columns.includes('user_id') || index.columns.includes('project_id'));
	assert.ok(relationIndexes.length >= 2);
	assert.equal(relationIndexes.some((index) => index.unique && !index.primary), false);
});
