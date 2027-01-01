import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtemp, mkdir, readFile, readlink, rm, lstat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {apacheQualificationSite, managedBlock, createNativeHttpRelease, writeNativeHttpFpm, nativeQualificationSetup} from '../../scripts/lib/native-http-fixture.mjs';

const repository = fileURLToPath(new URL('../../', import.meta.url));
const setup = await nativeQualificationSetup(repository);

test('native HTTP descriptor is private, loopback-only and never inherits an installation DSN', () => {
    const result = spawnSync('php', ['tests/php/native_http_isolation_contract.php'], {cwd: repository, encoding: 'utf8', timeout: 10000});
    assert.equal(result.status, 0, result.stderr || result.stdout);
    for (const [name, passed] of Object.entries(JSON.parse(result.stdout))) assert.equal(passed, true, name);
});

test('Apache adapter retains actual managed routing, CSRF-independent header forwarding and hardening', () => {
    const site = apacheQualificationSite(setup, '/tmp/owned-native-fixture', 18443);
    for (const expected of ['<VirtualHost 127.0.0.1:18443>', 'SetEnvIf Authorization "(.*)" HTTP_AUTHORIZATION=$1', 'FallbackResource /index.php',
        'RewriteRule ^sysop$ /sysop/ [R=308,L]', 'Header always set Cache-Control "no-cache"', 'X-Content-Type-Options', 'SSLCertificateFile']) assert.ok(site.includes(expected), expected);
    assert.ok(!/\/var\/www\/|\/srv\//.test(site), 'No installed path may remain.');
    assert.ok(!site.includes('ws://') && !site.includes('ProxyPass '), 'Must not contact the installed notification service.');
    assert.match(site, /SetHandler "proxy:unix:\/tmp\/owned-native-fixture\/fpm.sock\|fcgi:\/\/localhost\/"/);
    assert.throws(() => apacheQualificationSite(setup, '/tmp/test\nListen 0.0.0.0:443', 18443));
    assert.throws(() => apacheQualificationSite(setup, '/tmp/test', 443));
    assert.throws(() => managedBlock('', 'APACHE_CONFIGURATION'), /missing/);
});

test('two test releases reuse only deployment-shared state and keep independent production caches', async () => {
    const root = await mkdtemp(join(tmpdir(), 'yenda-native-http-layout-'));
    try {
        await mkdir(join(root, 'releases'));
        for (const name of ['a', 'b']) {
            const release = await createNativeHttpRelease(repository, root, name);
            for (const store of ['browser-notification-tokens', 'browser-session-revocations', 'security-rate-limits', 'log']) {
                assert.equal(await readlink(join(release, 'var', store)), join(root, 'shared/var', store));
            }
            assert.equal((await lstat(join(release, 'var'))).isSymbolicLink(), false);
            assert.equal(await readlink(join(release, 'src')), join(repository, 'src'));
            assert.match(await readFile(join(release, 'public/index.php'), 'utf8'), /nativeHttpQualification/);
            await assert.rejects(createNativeHttpRelease(repository, root, name), {code: 'EEXIST'});
        }
        const config = await readFile(await writeNativeHttpFpm(setup, root), 'utf8');
        for (const directive of managedBlock(setup, 'PHP_CONFIGURATION').split('\n')) {
            const [key, value] = directive.split(/\s*=\s*/); assert.ok(config.includes(`php_admin_value[${key}] = ${value}`));
        }
        assert.ok(config.includes(`php_admin_value[session.save_path] = ${root}/shared/sessions`));
        assert.ok(config.includes('clear_env = yes'));
    } finally { await rm(root, {recursive: true, force: true}); }
});

test('native HTTP runner refuses external hosts and installation paths before starting services', () => {
    for (const argument of ['--host=app.example.org', '--root=/var/www/app.example.org', '--database-url=mysql://example']) {
        const result = spawnSync(process.execPath, ['scripts/test-native-session-http.mjs', argument], {cwd: repository, encoding: 'utf8', timeout: 10000});
        assert.notEqual(result.status, 0);
        assert.match(result.stderr, /No host, database, installation path or credentials are accepted/);
    }
});
