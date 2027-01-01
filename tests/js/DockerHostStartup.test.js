import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtemp, mkdir, readFile, readdir, writeFile, chmod, copyFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';

const repository = new URL('../../', import.meta.url);

async function fixture(t) {
	const directory = await mkdtemp(join(tmpdir(), 'yenda docker host '));
	t.after(() => rm(directory, {recursive: true, force: true}));
	for (const path of ['bin', 'scripts/lib', 'mock-bin', 'docker-config', 'probe-tmp', 'Desktop bundle/bin']) {
		await mkdir(join(directory, path), {recursive: true});
	}
	for (const file of ['bin/yenda-docker', 'scripts/lib/docker-host.sh', 'Dockerfile']) {
		await copyFile(new URL(file, repository), join(directory, file));
	}
	const config = '{"credsStore":"desktop","auths":{"registry.example":{"auth":"PRIVATE_SENTINEL"}},"currentContext":"desktop-linux"}\n';
	await writeFile(join(directory, 'docker-config/config.json'), config);
	await writeFile(join(directory, 'mock-bin/docker'), `#!/bin/sh
printf '%s\\n' "$*" >> "$YENDA_TEST_COMMAND_LOG"
case "$1 $2" in
  'compose version') [ "\${YENDA_TEST_FAILURE:-}" != compose ] ;;
  'buildx version') [ "\${YENDA_TEST_FAILURE:-}" != buildx ] ;;
  'info ')
    if [ "\${YENDA_TEST_FAILURE:-}" = daemon ]; then echo PRIVATE_SENTINEL >&2; exit 1; fi ;;
  'buildx imagetools')
    case "\${YENDA_TEST_FAILURE:-}" in
      helper)
        command -v docker-credential-desktop >/dev/null 2>&1 && exit 0
        echo 'error getting credentials - exec: "docker-credential-desktop": executable file not found in $PATH PRIVATE_SENTINEL' >&2
        exit 1 ;;
      network) echo 'TLS/network failure PRIVATE_SENTINEL' >&2; exit 1 ;;
      rate) echo '429 Too Many Requests PRIVATE_SENTINEL' >&2; exit 1 ;;
    esac ;;
  'compose -p'|'compose --env-file') exit 0 ;;
  *) echo 'Unexpected Docker operation' >&2; exit 99 ;;
esac
`);
	await chmod(join(directory, 'mock-bin/docker'), 0o755);
	await writeFile(join(directory, 'mock-bin/uname'), '#!/bin/sh\nprintf "%s\\n" Linux\n');
	await chmod(join(directory, 'mock-bin/uname'), 0o755);
	const log = join(directory, 'commands');
	const env = {
		...process.env,
		PATH: `${join(directory, 'mock-bin')}:/usr/bin:/bin`,
		DOCKER_CONFIG: join(directory, 'docker-config'),
		DOCKER_HOST: 'unix:///fixture/docker.sock',
		DOCKER_CONTEXT: 'fixture-context',
		TMPDIR: join(directory, 'probe-tmp'),
		YENDA_DOCKER_ENV_FILE: join(directory, '.env.docker'),
		YENDA_DOCKER_PROJECT_NAME: '',
		YENDA_TEST_COMMAND_LOG: log,
		YENDA_TEST_FAILURE: ''
	};
	return {
		directory, env,
		run(args, overrides = {}) {
			return spawnSync('/bin/sh', [join(directory, 'bin/yenda-docker'), ...args], {
				cwd: directory, env: {...env, ...overrides}, encoding: 'utf8', timeout: 15000
			});
		},
		async commands() { return readFile(log, 'utf8').catch(() => ''); },
		async unchanged() {
			assert.equal(await readFile(join(directory, 'docker-config/config.json'), 'utf8'), config);
			assert.equal(await readFile(join(directory, '.env.docker'), 'utf8').catch(() => null), null);
			assert.equal(await readFile(join(directory, 'yenda-data'), 'utf8').catch(error => error.code), 'ENOENT');
			assert.deepEqual(await readdir(join(directory, 'probe-tmp')), []);
		}
	};
}

test('doctor works before env creation and only reads host/registry metadata', async t => {
	const f = await fixture(t);
	const result = f.run(['doctor']);
	assert.equal(result.status, 0, result.stderr);
	assert.match(result.stdout, /Docker host checks passed/);
	const commands = await f.commands();
	assert.match(commands, /info\n/);
	assert.match(commands, /buildx imagetools inspect php:.*@sha256:[a-f0-9]{64}/);
	assert.doesNotMatch(commands, /compose .*up|pull|login|run|buildx build/);
	assert.doesNotMatch(result.stdout + result.stderr, /PRIVATE_SENTINEL/);
	await f.unchanged();
});

for (const [failure, expected] of [
	['compose', /Compose CLI plugin is unavailable/],
	['buildx', /Buildx CLI plugin is unavailable/],
	['daemon', /Cannot reach the selected Docker daemon/],
	['helper', /configured registry credential helper/],
	['network', /network.*proxy\/certificate/],
	['rate', /registry rate limit/]
]) {
	test(`${failure} failure stops before any build/start and preserves private host state`, async t => {
		const f = await fixture(t);
		const result = f.run(['doctor'], {YENDA_TEST_FAILURE: failure});
		assert.equal(result.status, 69, result.stderr);
		assert.match(result.stderr, expected);
		assert.doesNotMatch(result.stdout + result.stderr, /PRIVATE_SENTINEL/);
		const commands = await f.commands();
		assert.doesNotMatch(commands, /compose .*up|pull|login|run|buildx build/);
		if (['daemon', 'compose', 'buildx'].includes(failure)) assert.doesNotMatch(commands, /imagetools/);
		await f.unchanged();
	});
}

test('macOS helper fallback preserves the selected Docker CLI and works with app paths containing spaces', async t => {
	const f = await fixture(t);
	await writeFile(join(f.directory, 'mock-bin/uname'), '#!/bin/sh\nprintf "%s\\n" Darwin\n');
	const helperBin = join(f.directory, 'Desktop bundle/bin');
	await writeFile(join(helperBin, 'docker-credential-desktop'), '#!/bin/sh\nexit 0\n');
	await chmod(join(helperBin, 'docker-credential-desktop'), 0o755);
	const result = spawnSync('/bin/sh', ['-c', `
set -eu
root=$1
. "$root/scripts/lib/docker-host.sh"
before=$(command -v docker)
yenda_docker_desktop_helpers "$2"
[ "$(command -v docker)" = "$before" ]
[ "$(command -v docker-credential-desktop)" = "$2/docker-credential-desktop" ]
yenda_docker_host_check
`, 'sh', f.directory, helperBin], {
		env: {...f.env, YENDA_TEST_FAILURE: 'helper'}, encoding: 'utf8', timeout: 15000
	});
	assert.equal(result.status, 0, result.stderr);
	assert.match(result.stderr, /Using the installed Docker Desktop credential helper/);
	await f.unchanged();
});

test('existing helper wins over Desktop fallback and is never replaced', async t => {
	const f = await fixture(t);
	await writeFile(join(f.directory, 'mock-bin/uname'), '#!/bin/sh\nprintf "%s\\n" Darwin\n');
	await writeFile(join(f.directory, 'mock-bin/docker-credential-desktop'), '#!/bin/sh\nexit 0\n');
	await chmod(join(f.directory, 'mock-bin/docker-credential-desktop'), 0o755);
	const result = f.run(['doctor'], {YENDA_TEST_FAILURE: 'helper'});
	assert.equal(result.status, 0, result.stderr);
	assert.doesNotMatch(result.stderr, /Using the installed/);
});

test('start requires existing env and refuses registry failures before Compose up', async t => {
	const f = await fixture(t);
	assert.equal(f.run(['start']).status, 64);
	assert.equal(await f.commands(), '');
	const environment = 'YENDA_HTTP_PORT=8181\n';
	await writeFile(join(f.directory, '.env.docker'), environment);
	const failed = f.run(['start'], {YENDA_TEST_FAILURE: 'helper'});
	assert.equal(failed.status, 69, failed.stderr);
	assert.doesNotMatch(await f.commands(), /compose .*up/);
	const success = f.run(['start'], {YENDA_DOCKER_PROJECT_NAME: 'test-yenda'});
	assert.equal(success.status, 0, success.stderr);
	assert.match(await f.commands(), /compose -p test-yenda --env-file .* -f .*compose.yaml up -d --build --wait\n/);
	assert.equal(await readFile(join(f.directory, '.env.docker'), 'utf8'), environment);
});

test('invalid arguments and project names fail before registry access or startup', async t => {
	const f = await fixture(t);
	assert.equal(f.run(['doctor', '--unexpected']).status, 64);
	await writeFile(join(f.directory, '.env.docker'), '');
	assert.equal(f.run(['start'], {YENDA_DOCKER_PROJECT_NAME: 'Invalid Project'}).status, 64);
	assert.equal(await f.commands(), '');
});
