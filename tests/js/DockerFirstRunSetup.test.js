import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {readFile} from 'node:fs/promises';
import test from 'node:test';

const read = path => readFile(new URL(`../../${path}`, import.meta.url), 'utf8');
const compose = await read('compose.yaml');
const bootstrap = await read('docker/bin/yenda-bootstrap');
const entrypoint = await read('docker/bin/yenda-entrypoint');
const databaseInit = await read('docker/mariadb/10-yenda-users.sh');
const databaseHealth = await read('docker/mariadb/yenda-db-health');
const controller = await read('src/Controller/DockerSetupController.php');
const provisioner = await read('src/Service/DockerFirstRunProvisioner.php');
const seed = await read('src/Service/InitialProjectSeed.php');
const schemaInstaller = await read('src/Service/LegacyBaseSchemaInstaller.php');
const schema = await read('resources/schema/yenda-legacy-v1.mysql.sql');
const page = await read('src/Service/DockerSetupPageRenderer.php');
const setupScript = await read('public/app/setup/setup.js');
const setupStyle = await read('public/app/setup/setup.css');
const proofCommand = await read('docker/bin/yenda-setup-proof');
const resetCommand = await read('src/Command/DockerSetupResetCommand.php');

function phpContract(path) {
	const result = spawnSync('php', [path], {cwd: new URL('../../', import.meta.url), encoding: 'utf8'});
	assert.equal(result.status, 0, result.stderr || result.stdout);
	return JSON.parse(result.stdout);
}

test('first-run state, validation and local/remote claim gates fail closed', () => {
	for (const [name, passed] of Object.entries(phpContract('tests/php/docker_first_run_setup_contract.php'))) {
		assert.equal(passed, true, name);
	}
});

test('wizard is a responsive bilingual three-step workflow with in-memory login continuation', () => {
	assert.match(page, /data-step="0"[\s\S]*data-step="1"[\s\S]*data-step="2"/);
	assert.match(page, /src="\/app\/setup\/setup\.js" defer/);
	assert.doesNotMatch(page, /<script(?:\s|>)(?![^>]*src=)/);
	assert.match(setupScript, /const copy = \{[\s\S]*de: \{[\s\S]*en: \{/);
	assert.match(setupScript, /pendingPassword[\s\S]*authenticateAndEnter/);
	assert.match(controller, /BrowserMfaStore[\s\S]*BrowserPasskeyStore[\s\S]*accountSecurity/);
	assert.match(setupScript, /accountSecurity[\s\S]*mfaAvailable[\s\S]*passkeysAvailable/);
	assert.doesNotMatch(setupScript, /localStorage\.setItem\([^,]*(?:password|proof|token)/i);
	assert.match(setupStyle, /@media \(max-width: 38rem\)/);
	assert.match(setupStyle, /prefers-reduced-motion/);
});

test('setup HTTP boundary is CSRF protected, rate limited, bounded and cannot reopen', () => {
	assert.match(controller, /MAX_BODY_BYTES = 16_384/);
	assert.match(controller, /isCsrfTokenValid/);
	assert.match(controller, /->limiter->register/);
	assert.match(controller, /HTTP_CONFLICT/);
	assert.match(controller, /Cache-Control', 'no-store/);
	assert.match(proofCommand, /UNPROVISIONED\|CLAIMABLE/);
	assert.match(proofCommand, /READY\).*no setup proof exists/);
	assert.match(resetCommand, /RESET EMPTY INSTALLATION/);
	assert.match(resetCommand, /RECOVERY_REQUIRED[\s\S]*INCOMPATIBLE/);
	assert.match(resetCommand, /cleanupEmptyAttempt/);
	assert.doesNotMatch(resetCommand, /TRUNCATE|DELETE FROM|DROP DATABASE/i);
});

test('exact legacy schema and initial identity are created only by the setup role', () => {
	assert.equal((schema.match(/^CREATE TABLE /gm) || []).length, 22);
	assert.match(schemaInstaller, /inspect\(\)\['state'\] !== 'empty'/);
	assert.match(schemaInstaller, /cleanupEmptyAttempt/);
	assert.match(provisioner, /new InitialProjectSeed/);
	assert.match(seed, /new YLUser\([\s\S]*'sysop'/);
	assert.match(provisioner, /GroupTypes::HIGROUP_IMPORT/);
	assert.match(provisioner, /GroupTypes::HIGROUP_TRASH/);
	assert.match(provisioner, /YL_Roles::ADMIN/);
	assert.match(provisioner, /DROP USER IF EXISTS 'yenda_setup'/);
	assert.match(provisioner, /databaseSecretDirectory.*setup-password/s);
	assert.match(entrypoint, /if \[ "\$role" = setup \]/);
	assert.match(entrypoint, /installation_state[\s\S]*until setup_connection_ready[\s\S]*attempt.*-ge 60/);
	assert.doesNotMatch(entrypoint.split('if [ "$role" = setup ]')[0], /doctrine:|schema:|migrations:/);
});

test('database authorities are service scoped and managed upgrades remain explicit', () => {
	assert.match(databaseInit, /yenda_runtime[\s\S]*GRANT SELECT, INSERT, UPDATE, DELETE/);
	assert.match(databaseInit, /yenda_setup[\s\S]*GRANT CREATE USER ON \*\.\*/);
	assert.ok(databaseInit.includes("GRANT ALL PRIVILEGES ON \\`yenda\\`.* TO 'yenda_maintenance'@'%';"));
	assert.match(databaseHealth, /seeded[\s\S]*\[ -z "\$setup_grants" \]/);
	assert.match(compose, /operations:[\s\S]*profiles: \[operations\]/);
	assert.match(compose, /operations:[\s\S]*\/run\/yenda-operations-secrets:ro/);
	const webService = compose.match(/\n  web:[\s\S]*?\n  notifications:/)[0];
	assert.doesNotMatch(webService, /yenda-operations-secrets/);
	assert.doesNotMatch(webService, /setup-database/);
	assert.match(bootstrap, /installation_state[\s\S]*create_secret "\$data\/secrets\/setup-web\/remote-proof"/);
});
