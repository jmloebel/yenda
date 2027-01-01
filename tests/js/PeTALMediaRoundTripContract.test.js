import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import test from 'node:test';

const repositoryRoot = fileURLToPath(new URL('../../', import.meta.url));

test('PeTAL media survives a real export-import-export cycle with server hashes', () => {
	let command = spawnSync('php', ['tests/php/legacy_petal_media_roundtrip_contract.php'], {
		cwd: repositoryRoot,
		encoding: 'utf8'
	});
	assert.equal(command.status, 0, command.stderr || command.stdout || 'PeTAL media round-trip contract failed.');

	let results = JSON.parse(command.stdout);
	assert.deepEqual(Object.entries(results).filter(([, passed]) => passed !== true), []);
});
