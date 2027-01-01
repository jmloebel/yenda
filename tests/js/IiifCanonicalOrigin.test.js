import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import test from 'node:test';

const repositoryRoot = fileURLToPath(new URL('../../', import.meta.url));

test('canonical live IIIF origin is configured, normalized and fail-closed', () => {
	let command = spawnSync('php', ['tests/php/iiif_canonical_origin_contract.php'], {
		cwd: repositoryRoot,
		encoding: 'utf8'
	});
	assert.equal(command.status, 0, command.stderr || command.stdout);
	assert.deepEqual(JSON.parse(command.stdout), {
		productionHttps: 'https://app.example.org',
		productionMissing: 'rejected',
		productionHttp: 'rejected',
		productionPath: 'rejected',
		credentialed: 'rejected',
		query: 'rejected',
		developmentLocalhost: 'http://localhost:8000',
		testLoopback: 'http://127.0.0.1:8099',
		developmentLanHttp: 'rejected'
	});
});

test('a malformed configured origin disables the authenticated HTTP projection without Host fallback', () => {
	let command = spawnSync('php', ['tests/php/iiif_live_invalid_origin_contract.php'], {
		cwd: repositoryRoot,
		encoding: 'utf8'
	});
	assert.equal(command.status, 0, command.stderr || command.stdout);
	assert.deepEqual(JSON.parse(command.stdout), {
		status: 503,
		body: {error: 'representation_unavailable'},
		cacheControl: 'no-store, private'
	});
});
