import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';

test('notification authorization enforces fresh project/account/session access and safe revocation', () => {
    const result = spawnSync('php', ['tests/php/notification_access_contract.php'], {encoding: 'utf8', timeout: 60000});
    assert.equal(result.status, 0, result.stderr || result.stdout);
    const results = JSON.parse(result.stdout);
    assert.ok(Object.keys(results).length >= 15);
    for (const [name, passed] of Object.entries(results)) assert.equal(passed, true, name);
});

test('live notification qualification rejects installation arguments before allocating a fixture', () => {
    const result = spawnSync(process.execPath, ['scripts/test-notification-live.mjs', '--host=app.example.org'], {encoding: 'utf8', timeout: 5000});
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /No installation arguments/);
});
