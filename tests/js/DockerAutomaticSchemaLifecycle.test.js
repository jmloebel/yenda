import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {readFile} from 'node:fs/promises';
import test from 'node:test';

const read = path => readFile(new URL(`../../${path}`, import.meta.url), 'utf8');
const [compose, entrypoint, dockerfile, provisioner, installer, runner, artifactSchema, schemaCommand, messages, localization, releaseContract] = await Promise.all([read('compose.yaml'),
read('docker/bin/yenda-entrypoint'),
read('Dockerfile'),
read('src/Service/DockerFirstRunProvisioner.php'),
read('src/Service/DockerSchemaExtensionInstaller.php'),
read('src/Service/DockerDoctrineMigrationRunner.php'),
read('src/Service/PublicationArtifactRegistrySchema.php'),
read('src/Command/DockerSchemaExtensionsCommand.php'),
read('public/js/util/PublicationEditorMessages.js'),
read('public/js/util/Localization.js'),
read('resources/docker/release-contract-v1.json').then(JSON.parse)]);

test('project settings distinguish immutable IIIF Publications in both UI catalogs', () => {
	assert.match(messages, /'settings\.section\.publications': 'IIIF Publikationen'/);
	assert.match(messages, /'settings\.section\.publications': 'IIIF Publications'/);
	assert.match(messages, /'publication\.title': 'IIIF Publikationen'/);
	assert.match(messages, /'publication\.title': 'IIIF Publications'/);
	assert.match(localization, /'settings\.section\.publications': 'IIIF Publikationen'/);
	assert.match(localization, /'settings\.section\.publications': 'IIIF Publications'/);
});

test('first-run setup installs all additive profiles and the committed Doctrine baseline before READY', () => {
	assert.match(provisioner, /schemaExtensions->installAll\(\)[\s\S]*migrations->migrate\(\)[\s\S]*DockerInstallationStateStore::READY/);
	for (const dependency of [
		'projectIdentity', 'publicationDrafts', 'publicationRevisions', 'publicationArtifacts', 'researchAssistance'
	]) assert.match(installer, new RegExp(`\\$this->${dependency}`));
	assert.match(installer, /Automatic schema-extension installation is available only in Docker mode/);
	assert.doesNotMatch(installer, /RESEARCH_ASSISTANCE_ENABLED|PUBLICATION_ENABLED/);
	assert.match(dockerfile, /COPY migrations \.\/migrations/);
	assert.match(runner, /addMigrationsDirectory\('DoctrineMigrations'/);
	assert.match(runner, /setAllOrNothing\(true\)/);
	assert.match(runner, /getExecutedUnavailableMigrations/);
	assert.deepEqual(releaseContract.automaticSchema, {
		profile: 'yenda-docker-schema-extensions-v1',
		doctrineLatest: 'DoctrineMigrations\\Version20260831000000',
		changesPersistentStructures: true,
		backwardReadable: true
	});
});

test('one-shot maintenance gate blocks every runtime role and keeps DDL credentials isolated', () => {
	assert.match(compose, /migrations:[\s\S]*DockerSchemaExtensionsCommand\.php[\s\S]*yenda-entrypoint migrations[\s\S]*restart: "no"[\s\S]*\/run\/yenda-operations-secrets:ro/);
	assert.match(compose, /schema gate is not present in this rollback image/);
	assert.match(compose, /x-app-runtime:[\s\S]*depends_on:[\s\S]*migrations:[\s\S]*service_completed_successfully/);
	assert.match(compose, /assistance:[\s\S]*depends_on:[\s\S]*migrations:[\s\S]*service_completed_successfully/);
	for (const service of ['web', 'notifications', 'jobs', 'assistance']) {
		const start = compose.indexOf(`\n  ${service}:`);
		const next = compose.indexOf('\n  ', start + 3);
		assert.doesNotMatch(compose.slice(start, next < 0 ? undefined : next), /yenda-operations-secrets/);
	}
	assert.match(entrypoint, /role" = migrations[\s\S]*installation_state[\s\S]*first-run setup[\s\S]*schema-upgrade\.lock/);
});

test('automatic reconciliation is executable, idempotent and outside the live-server deploy path', () => {
	const result = spawnSync('php', ['tests/php/docker_automatic_schema_contract.php'], {
		cwd: new URL('../../', import.meta.url),
		encoding: 'utf8'
	});
	assert.equal(result.status, 0, result.stderr || result.stdout);
	for (const [name, passed] of Object.entries(JSON.parse(result.stdout))) assert.equal(passed, true, name);
	const artifactResult = spawnSync('php', ['tests/php/publication_artifact_schema_contract.php'], {
		cwd: new URL('../../', import.meta.url),
		encoding: 'utf8'
	});
	assert.equal(artifactResult.status, 0, artifactResult.stderr || artifactResult.stdout);
	const artifactContract = JSON.parse(artifactResult.stdout);
	assert.equal(artifactContract.mariaDbIntegerDisplayWidthsMatchArtifactProfile, true);
	assert.equal(artifactContract.mariaDbSignednessMismatchStillFailsClosed, true);
	assert.match(artifactSchema, /normalizeMysqlType[\s\S]*bigint\|int\|smallint/);
	assert.match(schemaCommand, /Diagnostics[\s\S]*extension\['errors'\]/);
	
});
