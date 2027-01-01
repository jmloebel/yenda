import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import test from 'node:test';

const root = fileURLToPath(new URL('../../', import.meta.url));

function phpContract(script) {
	let result = spawnSync('php', [script], {cwd: root, encoding: 'utf8'});
	assert.equal(result.status, 0, result.stderr || result.stdout || `${script} failed`);
	return JSON.parse(result.stdout);
}

test('portable Project registry enforces identity, schema, restore and collision contracts', () => {
	let results = phpContract('tests/php/project_identity_registry_contract.php');
	for ( let [name, passed] of Object.entries(results) ) assert.equal(passed, true, name);
});

test('portable Project registry accepts MariaDB NULL metadata without weakening profile checks', () => {
	let results = phpContract('tests/php/project_identity_registry_mariadb_schema_contract.php');
	for ( let [name, passed] of Object.entries(results) ) assert.equal(passed, true, name);
});

test('enabled legacy Project creation couples Project and identity in one transaction', () => {
	let results = phpContract('tests/php/project_identity_project_creation_contract.php');
	for ( let [name, passed] of Object.entries(results) ) assert.equal(passed, true, name);
});

test('registry remains internal, additive and outside Publication/Revision scope', () => {
	let controller = readFileSync(join(root, 'src/Controller/LegacyController.php'), 'utf8');
	let routes = JSON.parse(readFileSync(join(root, 'tests/fixtures/legacy-rest-routes.json'), 'utf8'));
	let schema = readFileSync(join(root, 'docs/sql/install-project-identity-registry.mysql.sql'), 'utf8');
	let importer = readFileSync(join(root, 'public/js/util/PeTALImportExecutor.js'), 'utf8');
	let exporter = readFileSync(join(root, 'public/js/util/PeTALExportBuilder.js'), 'utf8');
	let generator = readFileSync(join(root, 'src/Service/ProjectUuidGenerator.php'), 'utf8');
	let dockerSetup = readFileSync(join(root, 'src/Service/DockerFirstRunProvisioner.php'), 'utf8');
	let compose = readFileSync(join(root, 'compose.yaml'), 'utf8');
	let creationAudit = spawnSync('grep', ['-rlF', 'new YLProject(', 'src'], {cwd: root, encoding: 'utf8'});
	assert.equal(routes.routes.length, 99);
	assert.equal(creationAudit.status, 0, creationAudit.stderr);
	assert.deepEqual(new Set(creationAudit.stdout.trim().split(/\r?\n/)), new Set([
		'src/Controller/LegacyController.php',
		'src/Service/InitialProjectSeed.php'
	]));
	assert.match(controller, /createForNewProject\(\$project->getId\(\), \$this->getAuthenticatedUserId\(\)\)/);
	assert.doesNotMatch(dockerSetup, /ProjectIdentityRegistry|createForNewProject/);
	assert.match(compose, /YENDA_PUBLICATION_ENABLED: "0"/);
	assert.doesNotMatch(controller, /#\[Route\(['"]\/(?:id\/project|id\/publication|iiif\/3\/publication)/);
	assert.doesNotMatch(controller, /#\[Route\([^\n]*project-identity/i);
	assert.match(generator, /Uuid::uuid4\(\)/);
	assert.doesNotMatch(generator, /projectId|YLProject/);
	assert.match(schema, /^CREATE TABLE `yenda_project_identity`/m);
	assert.doesNotMatch(schema, /\b(?:ALTER|UPDATE|DELETE|DROP|TRUNCATE)\b/i);
	assert.doesNotMatch(schema, /publication_uuid|revision_uuid/i);
	assert.doesNotMatch(importer + exporter, /project_uuid|yenda-transfer\.json/i);
});


