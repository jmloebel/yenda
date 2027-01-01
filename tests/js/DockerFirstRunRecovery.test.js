import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import test from 'node:test';

test('setup recovery rejects invalid arguments and native execution before touching persistent state', () => {
	const result = spawnSync('php', ['tests/php/docker_setup_recovery_guards.php'], {
		cwd: new URL('../../', import.meta.url), encoding: 'utf8', timeout: 20000
	});
	assert.equal(result.status, 0, result.stderr || result.stdout);
	for (const [name, passed] of Object.entries(JSON.parse(result.stdout))) assert.equal(passed, true, name);
});
