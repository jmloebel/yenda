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

test('immutable Revision projection, CAS, JCS and tamper contracts are executable', () => {
	for ( let [name, passed] of Object.entries(contract('tests/php/publication_revision_materialization_unit_contract.php')) ) assert.equal(passed, true, name);
});

test('materialization lifecycle, drift and crash recovery contracts are executable', () => {
	for ( let [name, passed] of Object.entries(contract('tests/php/publication_revision_materializer_integration_contract.php')) ) assert.equal(passed, true, name);
});

test('artifact capability schema and operator rollout are exact and additive', () => {
	for ( let [name, passed] of Object.entries(contract('tests/php/publication_artifact_schema_contract.php')) ) assert.equal(passed, true, name);
});

test('immutable Revision HTTP content negotiation is executable', () => {
	for ( let [name, passed] of Object.entries(contract('tests/php/publication_revision_http_unit_contract.php')) ) assert.equal(passed, true, name);
});

test('F3-T5 remains additive, default-off and outside normal deployment mutation', () => {
	let controllerSources = readdirSync(join(root, 'src/Controller')).map(name => readFileSync(join(root, 'src/Controller', name), 'utf8')).join('\n');
	let revisionController = readFileSync(join(root, 'src/Controller/PublicationRevisionController.php'), 'utf8');
	let revisionEditor = readFileSync(join(root, 'src/Controller/PublicationRevisionEditorController.php'), 'utf8');
	let revisionAuth = readFileSync(join(root, 'src/EventListener/PublicationRevisionAuthenticationListener.php'), 'utf8');
	
	
	let schema = readFileSync(join(root, 'docs/sql/install-publication-artifact-registry.mysql.sql'), 'utf8');
	let services = readFileSync(join(root, 'config/services.yaml'), 'utf8');
	let environment = readFileSync(join(root, '.env'), 'utf8');
	
	
	let routes = JSON.parse(readFileSync(join(root, 'tests/fixtures/legacy-rest-routes.json'), 'utf8'));

	assert.equal(routes.routes.length, 99);
	assert.equal((revisionController.match(/#\[Route\('/g) || []).length, 12, 'one prefix plus eleven closed immutable routes');
	for (let suffix of ['/collection', '/object/{objectUuid}/manifest', '/view/{viewUuid}/canvas', '/view/{viewUuid}/annotation-page/painting', '/view/{viewUuid}/annotation-page/painting/annotation', '/view/{viewUuid}/annotation-page/layers', '/layer/{layerUuid}/annotation', '/layer/{layerUuid}/annotation/link', '/layer/{layerUuid}/annotation/tag/{tagUuid}', '/view/{viewUuid}/image/full.jpg', '/graph']) assert.ok(revisionController.includes(suffix), suffix);
	assert.match(revisionEditor, /\/revisions\/\{revisionUuid\}[\s\S]*#\[Route\('\/seal'/);
	assert.match(revisionEditor, /expectedRevisionDigest/);
	assert.match(revisionAuth, /browser session/i);
	assert.doesNotMatch(revisionAuth, /WWW-Authenticate.*set/);
	assert.doesNotMatch(controllerSources, /\/iiif\/3\/preview|previewToken|\/latest\//i);
	assert.match(revisionEditor, /\/publish/);
	assert.match(revisionEditor, /\/withdraw/);
	assert.doesNotMatch(schema, /(?:^|;)\s*(?:ALTER\b|UPDATE\b|DELETE\s+FROM\b|DROP\b|TRUNCATE\b)/im);
	
	
	assert.match(services, /env\(YENDA_PUBLICATION_ENABLED\):\s*'0'/);
	assert.match(services, /env\(YENDA_PUBLIC_IIIF_ENABLED\):\s*'0'/);
	assert.match(environment, /YENDA_PUBLICATION_ENABLED=0/);
	assert.match(environment, /YENDA_PUBLIC_IIIF_ENABLED=0/);
	
	
	
	
	
});

test('server and browser versions stay aligned for the immutable publication slice', () => {
	let browser = readFileSync(join(root, 'public/js/util/ClientVersion.js'), 'utf8');
	let server = readFileSync(join(root, 'src/Service/YendaReleaseVersion.php'), 'utf8');
	let browserVersion = browser.match(/CLIENT_VERSION\s*=\s*['"]([^'"]+)/)?.[1];
	let browserBuild = browser.match(/CLIENT_BUILD\s*=\s*(\d+)/)?.[1];
	let serverVersion = server.match(/VERSION\s*=\s*['"]([^'"]+)/)?.[1];
	let serverBuild = server.match(/BUILD\s*=\s*(\d+)/)?.[1];
	assert.equal(serverVersion, browserVersion);
	assert.equal(serverBuild, browserBuild);
});
