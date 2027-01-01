import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import test from 'node:test';

const repositoryRoot = fileURLToPath(new URL('../../', import.meta.url));

test('search remains available to assigned Guests while cross-project requests are rejected before execution', () => {
	let command = spawnSync('php', ['tests/php/legacy_search_authorization.php'], {
		cwd: repositoryRoot,
		encoding: 'utf8'
	});
	assert.equal(command.status, 0, command.stderr || command.stdout || 'Search authorization HTTP contract failed.');

	let audit = JSON.parse(command.stdout);
	let {responses, ids} = audit;
	assert.deepEqual(audit.policies, {
		simpleSearch: 'GUEST',
		fieldSearch: 'GUEST',
		researchSearch: 'GUEST',
		rebuildSearchIndex: 'USER'
	});

	for ( let response of [
		responses.guestSimple,
		responses.guestFieldPost,
		responses.guestFieldJavaAlias,
		responses.editorSimple,
		responses.adminField
	] ) {
		assert.equal(response.status, 200);
		assert.deepEqual(response.body.map((entry) => entry.baseID), [ids.projectOneUrlId]);
	}
	assert.equal(responses.guestNoCrossProjectLeak.status, 200);
	assert.deepEqual(responses.guestNoCrossProjectLeak.body, []);
	assert.equal(responses.sysopCrossProject.status, 200);
	assert.deepEqual(responses.sysopCrossProject.body.map((entry) => entry.baseID), [ids.projectTwoUrlId]);
	assert.equal(responses.guestResearch.status, 200);
	assert.deepEqual(responses.guestResearch.body.results.map((entry) => entry.baseID), [ids.projectOneUrlId]);

	for ( let response of [responses.guestCrossProject, responses.outsiderCrossProject, responses.guestResearchCrossProject] ) {
		assert.equal(response.status, 403);
		assert.equal(response.body, null);
	}
	assert.equal(responses.missingCredentials.status, 401);
	assert.equal(responses.missingCredentials.authentication, 'required');

	assert.equal(responses.guestRebuild.status, 403);
	assert.equal(responses.outsiderRebuild.status, 403);
	for ( let response of [responses.editorRebuild, responses.adminRebuild, responses.sysopRebuild] ) {
		assert.equal(response.status, 200);
		assert.equal(response.body, null);
	}

	for ( let response of Object.values(responses) ) assert.match(response.cacheControl, /no-store/);
});
