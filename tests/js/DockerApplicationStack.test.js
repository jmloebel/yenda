import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {readFile} from 'node:fs/promises';
import test from 'node:test';

const read = path => readFile(new URL(`../../${path}`, import.meta.url), 'utf8');
const contract = JSON.parse(await read('tests/fixtures/docker/application-stack-contract-v1.json'));
const dockerfile = await read('Dockerfile');
const databaseDockerfile = await read('docker/mariadb/Dockerfile');
const compose = await read('compose.yaml');
const apache = await read('docker/apache/yenda.conf');
const bootstrap = await read('docker/bin/yenda-bootstrap');
const entrypoint = await read('docker/bin/yenda-entrypoint');
const health = await read('docker/bin/yenda-health');
const containerEnvironment = await read('docker/php/container.env');
const databaseInit = await read('docker/mariadb/10-yenda-users.sh');
const databaseHealth = await read('docker/mariadb/yenda-db-health');
const services = await read('config/services.yaml');
const exportManager = await read('src/Service/LegacyExportJobManager.php');
const previewManager = await read('src/Service/PublicationPreviewJobManager.php');
const worker = await read('src/Command/BackgroundJobWorkerCommand.php');
const lifecycle = await read('tests/docker/lifecycle.sh');

function phpContract(path) {
	const result = spawnSync('php', [path], {cwd: new URL('../../', import.meta.url), encoding: 'utf8'});
	assert.equal(result.status, 0, result.stderr || result.stdout);
	return JSON.parse(result.stdout);
}

test('pinned multi-stage image validates locked PHP and browser assets outside runtime', () => {
	assert.equal(contract.profile, 'yenda-docker-application-stack-v1');
	assert.match(dockerfile, /AS browser-assets[\s\S]*npm ci --ignore-scripts/);
	assert.match(dockerfile, /AS php-dependencies[\s\S]*composer install[\s\S]*--no-dev/);
	assert.match(dockerfile, /AS php-dependencies[\s\S]*COPY src \.\/src[\s\S]*--classmap-authoritative/);
	assert.match(dockerfile, /FROM php-base AS runtime/);
	assert.doesNotMatch(dockerfile.split('FROM php-base AS runtime')[1], /COPY --from=composer-bin \/usr\/bin\/composer/);
	for (const image of Object.values(contract.baseImages)) {
		assert.match(image, /@sha256:[0-9a-f]{64}$/);
		assert.ok(dockerfile.includes(image) || databaseDockerfile.includes(image), image);
	}
	assert.match(dockerfile, /snapshot\.debian\.org\/archive\/debian\/20261107T000000Z/);
	assert.match(dockerfile, /snapshot\.debian\.org\/archive\/debian-security\/20261107T000000Z/);
	assert.match(dockerfile, /^# syntax=docker\/dockerfile:1@sha256:[a-f0-9]{64}$/m);
	assert.match(dockerfile, /pecl install imagick-3\.8\.1/);
	assert.doesNotMatch(dockerfile, /docker-php-ext-install[^\n]*\bopcache\b/);
	assert.match(dockerfile, /extension_loaded\("Zend OPcache"\)/);
	assert.match(dockerfile, /apt-mark manual[\s\S]*libicu72[\s\S]*libzip4/);
	assert.match(dockerfile, /COPY docker\/php\/container\.env \.\/\.env/);
	assert.match(containerEnvironment, /^APP_ENV=prod$/m);
	assert.doesNotMatch(containerEnvironment, /APP_SECRET|DATABASE_URL|PASSWORD|KEY=/);
});

test('Compose topology and hardened mounts satisfy the executable contract', () => {
	for (const [name, passed] of Object.entries(phpContract('tests/php/docker_compose_contract.php'))) assert.equal(passed, true, name);
	assert.deepEqual(contract.services, ['bootstrap', 'database', 'setup', 'migrations', 'web', 'notifications', 'jobs', 'assistance']);
	assert.match(compose, /bootstrap:[\s\S]*build: \*app-build/);
	assert.match(compose, /\$\{YENDA_HTTP_BIND:-127\.0\.0\.1}:\$\{YENDA_HTTP_PORT:-8080}:8080/);
	assert.doesNotMatch(compose, /3306:3306|8081:8081|\/var\/run\/docker\.sock/);
});

test('Docker Apache resolves static client indexes while preserving PHP priority and disabled listings', () => {
	assert.match(apache, /^\s*DirectoryIndex index\.php index\.html\s*$/m);
	assert.match(apache, /Options -Indexes -Includes -ExecCGI/);
	assert.match(apache, /FallbackResource \/index\.php/);
});

test('secret bootstrap is locked, idempotent and refuses broad permission repair', () => {
	assert.match(bootstrap, /flock -x 9/);
	assert.match(bootstrap, /random_bytes\(32\)/);
	assert.match(bootstrap, /cmp -s "\$app_db" "\$db_runtime"/);
	assert.doesNotMatch(bootstrap, /chown\s+-R|chmod\s+-R|rm\s+-rf|777/);
	assert.doesNotMatch(bootstrap, /doctrine:|migrations:|schema:(?:create|update)|CREATE\s+TABLE|INSERT\s+INTO/i);
	assert.match(bootstrap, /"state":"UNPROVISIONED"/);
	assert.match(databaseInit, /GRANT SELECT, INSERT, UPDATE, DELETE/);
	assert.match(databaseDockerfile, /chmod 0444 \/docker-entrypoint-initdb\.d\/10-yenda-users\.sh/);
	assert.doesNotMatch(compose, /MARIADB_USER:|MARIADB_PASSWORD_FILE:/);
	assert.match(databaseHealth, /SHOW GRANTS FOR 'yenda_runtime'@'%'/);
	assert.match(databaseHealth, /ALL PRIVILEGES\|GRANT OPTION\|CREATE\|ALTER\|DROP/);
	assert.doesNotMatch(databaseInit, /CREATE\s+TABLE|INSERT\s+INTO\s+yl|ylproject|yluser/i);
});

test('ordinary runtime and health stay read-only while the one-shot schema gate is explicit', () => {
	const ordinary = `${entrypoint}\n${health}`;
	for (const forbidden of ['doctrine:schema:create', 'doctrine:schema:update']) {
		assert.doesNotMatch(ordinary, new RegExp(forbidden.replaceAll(':', '\\:'), 'i'));
	}
	assert.doesNotMatch(ordinary, /fixture|CREATE\s+TABLE|INSERT\s+INTO|public.*iiif.*(?:=|enable).*1/i);
	assert.match(entrypoint, /role" = migrations[\s\S]*YENDA_MAINTENANCE_DATABASE_PASSWORD[\s\S]*flock -x 9[\s\S]*app:docker:schema-extensions --install/);
	assert.equal(contract.automaticSchemaGate.featureFlagsDoNotControlSchema, true);
	assert.match(health, /\/health\/ready/);
	assert.match(entrypoint, /exec apache2-foreground/);
	assert.match(entrypoint, /serverVersion=mariadb-11\.8\.0/);
});

test('container mode queues work while native deployments preserve detached compatibility', () => {
	assert.match(services, /env\(YENDA_BACKGROUND_WORKER_MODE\): 'detached'/);
	assert.match(exportManager, /backgroundWorkerMode === 'queue'/);
	assert.match(previewManager, /backgroundWorkerMode === 'queue'/);
	assert.match(worker, /LOCK_EX \| LOCK_NB/);
	assert.match(worker, /materializer->reconcile/);
	for (const [name, passed] of Object.entries(phpContract('tests/php/docker_background_jobs_contract.php'))) assert.equal(passed, true, name);
});

test('unclaimed and incompatible runtime states are explicit and read-only', () => {
	for (const [name, passed] of Object.entries(phpContract('tests/php/docker_runtime_contract.php'))) assert.equal(passed, true, name);
});

test('clean-host lifecycle acceptance fingerprints state without destructive volume operations', () => {
	assert.match(lifecycle, /compose restart database web notifications jobs assistance/);
	assert.match(lifecycle, /compose down --remove-orphans/);
	assert.match(lifecycle, /--force-recreate/);
	assert.match(lifecycle, /sha256sum/);
	assert.match(lifecycle, /CREATE TABLE forbidden_startup_probe/);
	assert.match(lifecycle, /required_modules=/);
	assert.match(lifecycle, /stream_socket_server\("tcp:\/\/127\.0\.0\.1:0"/);
	assert.doesNotMatch(lifecycle, /down\s+-v|system prune|volume prune/);
});
