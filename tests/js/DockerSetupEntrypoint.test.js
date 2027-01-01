import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtemp, mkdir, readFile, writeFile, chmod, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';

const source = await readFile(new URL('../../docker/bin/yenda-entrypoint', import.meta.url), 'utf8');



async function fixture(t, {state = 'RECOVERY_REQUIRED', setupPassword = true} = {}) {
	const root = await mkdtemp(join(tmpdir(), 'yenda-setup-exec-'));
	t.after(() => rm(root, {recursive: true, force: true}));
	for (const path of ['bin', 'app/var/installation', 'run/yenda-secrets', 'run/yenda-setup-worker']) await mkdir(join(root, path), {recursive: true});
	const appSecret = 'application-test-secret-'.padEnd(64, 'a');
	const password = 'database-test-secret-'.padEnd(64, 'b');
	await writeFile(join(root, 'run/yenda-secrets/app-secret'), appSecret, {mode: 0o400});
	await writeFile(join(root, 'run/yenda-secrets/database-password'), password, {mode: 0o400});
	if (setupPassword) await writeFile(join(root, 'run/yenda-setup-worker/database-password'), password, {mode: 0o400});
	await writeFile(join(root, 'app/var/installation/state.json'), JSON.stringify({state}));
	// Execute the real shell bootstrap. Only absolute mount locations are mapped
	// into an owned host fixture; php is a protocol probe, not a real database.
	const script = source.replace(/\/app(?=\/)/g, root + '/app').replaceAll('/run/yenda-', root + '/run/yenda-').replaceAll('/tmp/apache2', root + '/tmp/apache2');
	await writeFile(join(root, 'entrypoint'), script);
	await writeFile(join(root, 'bin/php'), `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
const env = process.env;
const state = JSON.parse(fs.readFileSync(env.YENDA_TEST_ROOT + '/app/var/installation/state.json')).state;
if (args[0] === '-r') {
  if (args[1].includes('new PDO')) process.exit(env.YENDA_SETUP_DATABASE_PASSWORD ? 0 : 1);
  process.stdout.write(state); process.exit(0);
}
if (!env.APP_SECRET || !env.DATABASE_URL) throw new Error('Entrypoint did not prepare console environment');
if (args[1] === 'cache:warmup') process.exit(0);
if (args[1] !== 'app:docker-setup-recover') throw new Error('Unexpected console command');
const result = {
  args,
  appSecretLoaded: env.APP_SECRET === ${JSON.stringify(appSecret)},
  setupDatabaseLoaded: env.DATABASE_URL === 'mysql://yenda_setup:' + ${JSON.stringify(password)} + '@database:3306/yenda?serverVersion=mariadb-11.8.0&charset=utf8mb4',
  runtimeDatabaseLoaded: env.DATABASE_URL.includes('mysql://yenda_runtime:'),
  recoveryMode: env.YENDA_SETUP_RECOVERY_MODE,
  temporaryPasswordUnset: !env.YENDA_SETUP_DATABASE_PASSWORD && !env.YENDA_DATABASE_PASSWORD
};
fs.writeFileSync(env.YENDA_TEST_ROOT + '/result.json', JSON.stringify(result));
`);
	await chmod(join(root, 'bin/php'), 0o755);
	return {
		root, appSecret, password,
		run(args) {
			// Reproduce docker exec: container-level settings exist, but secrets
			// exported inside the original entrypoint are absent in this process.
			const env = {...process.env, PATH: join(root, 'bin') + ':' + process.env.PATH, YENDA_TEST_ROOT: root};
			for (const key of ['DATABASE_URL', 'APP_SECRET', 'YENDA_SETUP_DATABASE_PASSWORD', 'YENDA_DATABASE_PASSWORD']) delete env[key];
			return spawnSync('/bin/sh', [join(root, 'entrypoint'), ...args], {env, encoding: 'utf8', timeout: 10000});
		},
		async result() {return JSON.parse(await readFile(join(root, 'result.json'), 'utf8'));}
	};
}

for (const confirmation of [false, true]) test(`setup recovery ${confirmation ? 'completion' : 'inspection'} loads its own secret-backed environment under exec`, async t => {
	const f = await fixture(t);
	const reference = '57cb1eabf378cb125b0f9119efe9ea15';
	const args = ['setup-console', 'app:docker-setup-recover', '--reference=' + reference, '--no-interaction'];
	if (confirmation) args.push('--confirm=FINISH VERIFIED SETUP ' + reference);
	const result = f.run(args);
	assert.equal(result.status, 0, result.stderr);
	const invoked = await f.result();
	assert.equal(invoked.appSecretLoaded, true);
	assert.equal(invoked.setupDatabaseLoaded, true);
	assert.equal(invoked.recoveryMode, '0');
	assert.equal(invoked.temporaryPasswordUnset, true);
	assert.deepEqual(invoked.args.slice(1), [...args.slice(1), '--env=prod', '--no-debug']);
	assert.doesNotMatch(result.stdout + result.stderr, new RegExp(f.password + '|' + f.appSecret));
});

test('setup-console refuses unrelated commands before reading secrets', async t => {
	const f = await fixture(t);
	await rm(join(f.root, 'run/yenda-secrets/app-secret'));
	for (const command of ['doctrine:schema:create', 'app:docker-setup-reset', '--help', '']) {
		const result = f.run(['setup-console', command]);
		assert.equal(result.status, 64, result.stderr);
		assert.match(result.stderr, /permits only app:docker-setup-recover/);
	}
});

test('missing application secret fails before any recovery command is invoked', async t => {
	const f = await fixture(t);
	await rm(join(f.root, 'run/yenda-secrets/app-secret'));
	const result = f.run(['setup-console', 'app:docker-setup-recover']);
	assert.equal(result.status, 78, result.stderr);
	await assert.rejects(f.result(), {code: 'ENOENT'});
});

test('READY state after secret revocation keeps the runtime fallback explicitly read-only', async t => {
	const f = await fixture(t, {state: 'READY', setupPassword: false});
	const result = f.run(['setup-console', 'app:docker-setup-recover']);
	assert.equal(result.status, 0, result.stderr);
	const invoked = await f.result();
	assert.equal(invoked.runtimeDatabaseLoaded, true);
	assert.equal(invoked.setupDatabaseLoaded, false);
	assert.equal(invoked.recoveryMode, '1');
});
