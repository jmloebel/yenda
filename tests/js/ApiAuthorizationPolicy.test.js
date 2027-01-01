import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import test from 'node:test';

const repositoryRoot = fileURLToPath(new URL('../../', import.meta.url));

test('every legacy API route has an enforced and reviewed authentication policy', () => {
	let command = spawnSync('php', ['tests/php/legacy_endpoint_authorization.php'], {
		cwd: repositoryRoot,
		encoding: 'utf8'
	});
	assert.equal(command.status, 0, command.stderr || command.stdout || 'API authorization audit failed.');

	let audit = JSON.parse(command.stdout);
	assert.deepEqual(audit.errors, []);
	assert.deepEqual(audit.policies.public, [
		'/api/legacy/getClientVersionID',
		'/api/legacy/getVersionID',
		'/api/legacy/publication/{id}/yendapub.settings.json'
	]);
	assert.deepEqual(audit.policies['publication-token'], [
		'/api/legacy/publication/{id}/img/{uuid}.jpg',
		'/api/legacy/publication/{id}/img/{uuid}_{size}.jpg',
		'/api/legacy/publication/{id}/projectdata.json'
	]);
	assert.ok(audit.policies.basic.length > 100);
	assert.ok(audit.policies.basic.includes('/api/legacy/authenticate'));
	assert.ok(audit.policies.basic.includes('/api/legacy/publication/{id}/export'));
	assert.deepEqual(audit.requestStatuses, audit.expectedStatuses);
	assert.equal(audit.runtimeBasicRouteCount, audit.policies.basic.length);
	assert.equal(audit.publicContracts.serviceVersion.body, '0.6.0');
	assert.match(audit.publicContracts.serviceVersion.contentType, /^text\/plain(?:;|$)/);
	assert.equal(audit.publicContracts.minimumClientVersion.body, '3.1.9');
	assert.match(audit.publicContracts.minimumClientVersion.contentType, /^text\/plain(?:;|$)/);
});

test('publication data routes fail closed when their project token cannot be validated', () => {
	let command = spawnSync('php', ['tests/php/legacy_publication_token_authorization.php'], {
		cwd: repositoryRoot,
		encoding: 'utf8'
	});
	assert.equal(command.status, 0, command.stderr || command.stdout || 'Publication-token audit failed.');

	let audit = JSON.parse(command.stdout);
	assert.deepEqual(audit.valid, {status: null, cacheControl: null});
	for ( let result of [audit.missingToken, audit.wrongToken, audit.missingPreference, audit.emptyPreference] ) {
		assert.equal(result.status, 403);
		assert.match(result.cacheControl, /no-store/);
	}
	assert.deepEqual(audit.missingProject, {status: 404, cacheControl: 'no-store, private'});
	assert.deepEqual(audit.storageUnavailable, {status: 503, cacheControl: 'no-store, private'});
});
