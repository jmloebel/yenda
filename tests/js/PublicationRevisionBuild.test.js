import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {readFileSync, readdirSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import test from 'node:test';

const root = fileURLToPath(new URL('../../', import.meta.url));

function contract(script) {
	let result = spawnSync('php', [script], {cwd: root, encoding: 'utf8'});
	assert.equal(result.status, 0, result.stderr || result.stdout || `${script} failed`);
	return JSON.parse(result.stdout);
}

test('private Revision registry passes exact schema, gate and operator acceptance', () => {
	for ( let [name, passed] of Object.entries(contract('tests/php/publication_revision_schema_contract.php')) ) assert.equal(passed, true, name);
});

test('Revision source, media, authorization, lease and crash contracts are executable', () => {
	for ( let [name, passed] of Object.entries(contract('tests/php/publication_revision_build_contract.php')) ) assert.equal(passed, true, name);
});

test('F3-T4d1 source capture remains private, additive and migration-free through T4e1 serving', () => {
	let controllers = readdirSync(join(root, 'src/Controller'));
	let unrelatedControllerSources = controllers
		.filter(name => !['PublicationRevisionController.php', 'PublicationRevisionEditorController.php', 'PublicationWorkflowController.php'].includes(name))
		.map(name => readFileSync(join(root, 'src/Controller', name), 'utf8')).join('\n');
	let revisionController = readFileSync(join(root, 'src/Controller/PublicationRevisionController.php'), 'utf8');
	let revisionEditor = readFileSync(join(root, 'src/Controller/PublicationRevisionEditorController.php'), 'utf8');
	
	let schema = readFileSync(join(root, 'docs/sql/install-publication-revision-registry.mysql.sql'), 'utf8');
	let builder = readFileSync(join(root, 'src/Service/PublicationRevisionBuildService.php'), 'utf8');
	
	let routes = JSON.parse(readFileSync(join(root, 'tests/fixtures/legacy-rest-routes.json'), 'utf8'));

	assert.equal(routes.routes.length, 99);
	assert.doesNotMatch(unrelatedControllerSources, /#\[Route\([^\n]*(?:publication-revision|iiif\/3\/publication|id\/publication)/i);
	assert.equal((revisionController.match(/#\[Route\('/g) || []).length, 12);
	assert.match(revisionController, /methods:\s*\['GET'\]/);
	assert.match(revisionEditor, /methods:\s*\['GET'\][\s\S]*methods:\s*\['POST'\]/);
	assert.doesNotMatch(revisionController + revisionEditor, /\/id\/publication|\/latest/i);
	assert.match(revisionEditor, /\/publish/);
	assert.match(revisionEditor, /\/withdraw/);
	assert.doesNotMatch(schema, /\b(?:ALTER|UPDATE|DROP|TRUNCATE)\b|\bDELETE\s+FROM\b/i);
	
	assert.doesNotMatch(builder, /mkdir|rename|copy\(|file_put_contents/);
	assert.doesNotMatch(builder, /'lifecycle_state'\s*=>\s*self::STATE_(?:SEALED|PUBLISHED|WITHDRAWN)/);
	assert.match(builder, /STATE_BUILDING = 'BUILDING'/);
	assert.match(builder, /STATE_FAILED = 'FAILED'/);
	assert.match(builder, /CANDIDATE_VALIDATED/);
	assert.match(builder, /SOURCE_CHANGED_DURING_BUILD/);
	assert.match(builder, /MEDIA_CHANGED_DURING_BUILD/);
	
	
	
});
