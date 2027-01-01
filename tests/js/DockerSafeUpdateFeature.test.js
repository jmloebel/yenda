import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {readFile} from 'node:fs/promises';
import test from 'node:test';

const read = path => readFile(new URL(`../../${path}`, import.meta.url), 'utf8');
const [coordinator, operations, entrypoint, compose, command, preflight, lifecycle, contract] = await Promise.all([read('bin/yenda-docker'),
read('docker/ops/yenda-ops.php'),
read('docker/bin/yenda-entrypoint'),
read('compose.yaml'),
read('src/Command/DockerUpdateCommand.php'),
read('src/Service/DockerUpdatePreflight.php'),
read('src/Service/DockerUpdateLifecycle.php'),
read('resources/docker/release-contract-v1.json').then(JSON.parse)]);

function phpContract(path) {
	let result = spawnSync('php', [path], {cwd: new URL('../../', import.meta.url), encoding: 'utf8'});
	assert.equal(result.status, 0, result.stderr || result.stdout);
	return JSON.parse(result.stdout);
}

test('release contract is exact, schema-explicit and rollback bounded', () => {
	assert.equal(contract.profile, 'yenda-docker-release-contract-v1');
	assert.deepEqual({version: contract.version, build: contract.build}, {version: '3.87.43', build: 390});
	assert.equal(contract.installationProfile, 'yenda-docker-installation-state-v1');
	assert.match(contract.legacySchema.fingerprint, /^[0-9a-f]{64}$/);
	assert.equal(contract.persistentUpgrade, null);
	assert.deepEqual(contract.automaticSchema, {
		profile: 'yenda-docker-schema-extensions-v1',
		doctrineLatest: 'DoctrineMigrations\\Version20260831000000',
		changesPersistentStructures: true,
		backwardReadable: true
	});
	assert.deepEqual(contract.rollbackFloor, {version: '3.80.0', build: 338});
	assert.ok(contract.readableInstalledReleases.some(release => release.version === '3.80.0' && release.minimumBuild === 338));
});

test('host coordinator gates activation with preflight backup health and exact-image fallback', () => {
	assert.match(coordinator, /preflight\)[\s\S]*resolve_release_context[\s\S]*run_preflight/);
	assert.match(coordinator, /update\)[\s\S]*ACTIVATE YENDA[\s\S]*capture_backup pre-update-safety[\s\S]*--phase=prepare/);
	assert.match(coordinator, /restart_app_image_id=\$original_app_image_id[\s\S]*capture_backup pre-update-safety 1/);
	assert.match(coordinator, /compose up -d --wait[\s\S]*assert_candidate_running[\s\S]*run_preflight "\$update_id"[\s\S]*--phase=commit/);
	assert.match(coordinator, /write_image_override[\s\S]*sha256:/);
	assert.match(coordinator, /rollback\)[\s\S]*capture_backup pre-rollback-safety 1[\s\S]*rollback-prepare[\s\S]*compose_override up[\s\S]*rollback-commit/);
	assert.match(coordinator, /docker image tag "sha256:\$rollback_app_image_id" "\$app_reference"/);
	assert.match(coordinator, /YENDA_DOCKER_ENV_FILE/);
	assert.match(coordinator, /YENDA_DOCKER_PROJECT_NAME/);
	assert.match(coordinator, /Mixed application images detected/);
	assert.match(coordinator, /service_image_id migrations[\s\S]*target_app_image_id/);
	assert.match(coordinator, /recover-update/);
	assert.doesNotMatch(coordinator, /docker compose down|(?:^|\s)-v(?:\s|$)|volume prune|system prune/m);
});

test('candidate preflight is read-only and covers the human operational contract', () => {
	for (const concept of [
		'Candidate release contract', 'Installation state', 'Active release identity', 'Forward compatibility',
		'Installed schema manifest', 'Database/schema inspection', 'Administrator continuity', 'Automatic schema plan', 'Canonical URL',
		'Debug mode', 'Public IIIF setting', 'Media store', 'Publication store', 'Update journal',
		'Exact candidate images', 'Persistent upgrade boundary'
	]) assert.ok(preflight.includes(concept), concept);
	assert.match(preflight, /SELECT COUNT\(\*\) FROM yluser/);
	assert.match(preflight, /SELECT COUNT\(\*\) FROM ylrole/);
	assert.doesNotMatch(preflight, /INSERT|UPDATE\s+yl|DELETE\s+FROM|DROP|ALTER|CREATE\s+TABLE/i);
	assert.match(operations, /preflightCommand[\s\S]*disk_free_space[\s\S]*512 MiB/);
	assert.match(operations, /required secret class is unavailable/);
	for (const [name, passed] of Object.entries(phpContract('tests/php/docker_update_custody_preflight_contract.php'))) {
		assert.equal(passed, true, name);
	}
});

test('persistent release state is recoverable without touching research data', () => {
	for (const [name, passed] of Object.entries(phpContract('tests/php/docker_update_lifecycle_contract.php'))) {
		assert.equal(passed, true, name);
	}
	assert.match(lifecycle, /update-operation\.json/);
	assert.match(lifecycle, /STATE_WRITTEN/);
	assert.match(lifecycle, /INTERRUPTED_BEFORE_ACTIVATION/);
	assert.match(lifecycle, /persistentStructuresChanged' => \$automaticSchema\['changesPersistentStructures'\]/);
	assert.match(lifecycle, /automaticSchema[\s\S]*backwardReadable/);
	assert.doesNotMatch(lifecycle, /executeStatement|executeQuery|INSERT|UPDATE\s+yl|DELETE\s+FROM|DROP|ALTER|CREATE\s+TABLE/i);
});

test('runtime roles cannot migrate while the isolated one-shot gate is rollback-safe', () => {
	assert.doesNotMatch(entrypoint, /app:docker:update|preflightCommand|schema:update|schema:create/i);
	assert.match(entrypoint, /role" = migrations[\s\S]*YENDA_MAINTENANCE_DATABASE_PASSWORD[\s\S]*schema-upgrade\.lock[\s\S]*app:docker:schema-extensions --install/);
	assert.match(command, /upgrade-plan/);
	assert.match(command, /No destructive or rollback-incompatible persistent upgrade/);
	assert.match(coordinator, /migrations:[\s\S]*entrypoint: \["\/bin\/true"\][\s\S]*command: \[\]/);
	assert.match(compose, /DockerSchemaExtensionsCommand\.php[\s\S]*schema gate is not present in this rollback image/);
	assert.match(compose, /operations:[\s\S]*profiles: \[operations\]/);
	assert.match(compose, /\/backups:\/srv\/yenda\/backups:ro/);
	assert.doesNotMatch(compose.match(/\n  web:[\s\S]*?\n  notifications:/)?.[0] ?? '', /\/srv\/yenda\/backups/);
});


