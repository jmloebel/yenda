import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import test from 'node:test';

const repositoryRoot = fileURLToPath(new URL('../../', import.meta.url));

test('Symfony search covers direct URL and light-table fields alongside Flex metadata', () => {
	let command = spawnSync('php', ['tests/php/legacy_search_semantics.php'], {
		cwd: repositoryRoot,
		encoding: 'utf8'
	});
	assert.equal(command.status, 0, command.stderr || command.stdout || 'Search semantics check failed.');

	let results = JSON.parse(command.stdout);
	assert.ok(Object.keys(results).length >= 17);
	assert.deepEqual(
		Object.entries(results).filter(([, passed]) => passed !== true),
		[]
	);
});
