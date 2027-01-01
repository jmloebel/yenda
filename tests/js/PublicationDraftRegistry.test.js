import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {readFileSync, readdirSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import test from 'node:test';

const root = fileURLToPath(new URL('../../', import.meta.url));

function phpContract(script) {
	let result = spawnSync('php', [script], {cwd: root, encoding: 'utf8'});
	assert.equal(result.status, 0, result.stderr || result.stdout || `${script} failed`);
	return JSON.parse(result.stdout);
}

test('private publication draft registry passes schema, gate and operator acceptance', () => {
	let results = phpContract('tests/php/publication_draft_schema_contract.php');
	for ( let [name, passed] of Object.entries(results) ) assert.equal(passed, true, name);
});

test('private publication draft services enforce selection, dependencies, rights, roles and concurrency', () => {
	let results = phpContract('tests/php/publication_draft_registry_contract.php');
	for ( let [name, passed] of Object.entries(results) ) assert.equal(passed, true, name);
});

test('T4c1 remains additive, private, migration-free and outside Revision scope', () => {
	let routes = JSON.parse(readFileSync(join(root, 'tests/fixtures/legacy-rest-routes.json'), 'utf8'));
	let controller = readFileSync(join(root, 'src/Controller/LegacyController.php'), 'utf8');
	
	let schema = readFileSync(join(root, 'docs/sql/install-publication-draft-registry.mysql.sql'), 'utf8');
	let services = readdirSync(join(root, 'src/Service')).filter(name => /^Publication/.test(name)).map(name => readFileSync(join(root, 'src/Service', name), 'utf8')).join('\n');
	let registry = readFileSync(join(root, 'src/Service/PublicationDraftRegistry.php'), 'utf8');
	assert.equal(routes.routes.length, 99);
	assert.doesNotMatch(controller, /#\[Route\([^\n]*(?:publication-draft|iiif\/3\/publication|id\/publication)/i);
	assert.doesNotMatch(schema, /\b(?:ALTER|UPDATE|DROP|TRUNCATE)\b|\bDELETE\s+FROM\b/i);
	
	assert.doesNotMatch(services, /(?:curl_|file_get_contents\(['"]https?:|HttpClient|BrowserKit)/i);
	assert.doesNotMatch(schema, /revision_uuid|publication_revision|artifact|cas_/i);
	assert.match(schema, /^CREATE TABLE `yenda_publication`/m);
	assert.match(controller, /assertProjectDeletionAllowed\(\$projectID\)/);
	assert.equal((controller.match(/assertProjectDeletionAllowed\(\$projectID\)/g) || []).length, 2);
	assert.match(registry, /ProjectIdentityRegistrySchema::TABLE[\s\S]*FOR UPDATE/);
});

test('checked-in rights policy is exact and cannot accept an arbitrary URI', () => {
	let policy = readFileSync(join(root, 'src/Service/PublicationRightsPolicy.php'), 'utf8');
	assert.match(policy, /http:\/\/creativecommons\.org\/licenses\/by\/4\.0\//);
	assert.match(policy, /http:\/\/rightsstatements\.org\/vocab\/InC\/1\.0\//);
	assert.match(policy, /!in_array\(\$uri, self::ALLOWED, true\)/);
	assert.doesNotMatch(policy, /filter_var\(\$uri|HttpClient|file_get_contents/);
});
