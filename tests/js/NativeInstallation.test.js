import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import test from 'node:test';
const read = file => readFileSync(new URL('../../' + file, import.meta.url), 'utf8');
test('native initialization is explicit, secret-safe and never part of startup/deploy', () => {
    const command = read('src/Command/InitializeNativeInstallationCommand.php');
    const service = read('src/Service/NativeInstallationInitializer.php');
    assert.match(command, /app:installation:initialize/);
    assert.match(command, /setHiddenFallback\(false\)/);
    assert.match(command, /password-stdin/);
    assert.doesNotMatch(command, /addOption\('password',/);
    assert.match(service, /SensitiveParameter/);
    assert.match(service, /information_schema\./);
    assert.match(service, /SHOW GRANTS/);
    assert.match(service, /GET_LOCK/);
    assert.doesNotMatch(service, /cleanupEmptyAttempt|DROP TABLE|TRUNCATE|DELETE FROM|doctrine:schema/);
    assert.match(read('src/Service/DockerFirstRunProvisioner.php'), /new InitialProjectSeed/);
    
    const help = spawnSync('php', ['bin/console', 'app:installation:initialize', '--help', '--env=dev'], {encoding: 'utf8', env: {...process.env, APP_DEBUG: '1'}});
    assert.equal(help.status, 0, help.stderr);
    assert.match(help.stdout, /--password-stdin/);
});
