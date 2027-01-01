import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import test from 'node:test';
import YLServiceManager from '../../public/js/YLServiceManager.js';
import {PUBLICATION_EDITOR_MESSAGES} from '../../public/js/util/PublicationEditorMessages.js';

const root = fileURLToPath(new URL('../../', import.meta.url));
const read = path => readFileSync(join(root, path), 'utf8');

function phpContract(path) {
	let result = spawnSync('php', [path], {cwd: root, encoding: 'utf8'});
	assert.equal(result.status, 0, result.stderr || result.stdout || `${path} failed`);
	return JSON.parse(result.stdout);
}

test('reviewed authority mapping service is role-safe, bounded and failure-closed', () => {
	for ( let [name, passed] of Object.entries(phpContract('tests/php/publication_authority_mapping_contract.php')) ) assert.equal(passed, true, name);
});

test('versioned research profile and context are immutable public metadata only', () => {
	for ( let [name, passed] of Object.entries(phpContract('tests/php/publication_research_graph_profile_contract.php')) ) assert.equal(passed, true, name);
});

test('representative graph uses stable Yenda identity, PROV and reviewed SKOS without IIIF extensions', () => {
	let graph = JSON.parse(read('tests/fixtures/iiif/yenda-research-graph-v1.json'));
	assert.equal(graph['@context'], 'https://app.example.org/contexts/yenda-research-graph/1');
	assert.deepEqual(graph['@type'], ['dcmitype:Dataset', 'prov:Entity']);
	assert.equal(graph['dcterms:conformsTo']['@id'], 'https://app.example.org/profiles/yenda-research-graph/1');
	assert.match(graph['@id'], /\/iiif\/3\/publication\/[0-9a-f-]{36}\/revision\/[0-9a-f-]{36}\/graph$/);
	assert.ok(graph['@graph'].every(node => node['@id'].startsWith('https://app.example.org/id/')));
	let tag = graph['@graph'].find(node => node['@type'] === 'skos:Concept');
	assert.equal(tag['skos:exactMatch'][0]['@id'], 'https://vocab.getty.edu/aat/300010797');
	assert.match(JSON.stringify(graph), /F;0\.1#0\.1/);
	for ( let forbidden of ['yenda:manifest', 'yenda:canvas', 'yenda:annotation', 'latest', 'token='] ) assert.doesNotMatch(JSON.stringify(graph), new RegExp(forbidden));
});

test('authority editor transport is session/CSRF-only and localized in both languages', async () => {
	let manager = Object.create(YLServiceManager.prototype);
	manager._browserSessionActive = true;
	manager._browserSessionCSRFToken = 'csrf';
	manager._publicationEditorURL = '/api/editor/projects/';
	let requests = [];
	manager._ajaxResult = async options => { requests.push(options); return {ok: true, data: {version: 'a'.repeat(64), mappings: []}}; };
	await manager.getPublicationAuthorityMappings(7);
	await manager.updatePublicationAuthorityMappings(7, 'b'.repeat(64), [{metadataKey: 'aat.id', relation: 'exactMatch'}]);
	assert.equal(requests[0].url, '/api/editor/projects/7/authority-mappings');
	assert.equal(requests[1].type, 'PUT');
	assert.deepEqual(requests[1].headers, {'X-Yenda-CSRF-Token': 'csrf'});
	assert.doesNotMatch(JSON.stringify(requests), /Authorization|Basic/i);
	let deKeys = Object.keys(PUBLICATION_EDITOR_MESSAGES.de).filter(key => key.startsWith('publication.authority.')).sort();
	let enKeys = Object.keys(PUBLICATION_EDITOR_MESSAGES.en).filter(key => key.startsWith('publication.authority.')).sort();
	assert.deepEqual(deKeys, enKeys);
	let panel = read('public/js/gui/settings/YLPublicationSettingsPanel.js');
	assert.match(panel, /publication-authority-add/);
	assert.match(panel, /<datalist/);
	assert.match(panel, /authority_mapping_version_conflict/);
	assert.match(panel, /researchGraphId/);
});

test('F3-T6 is additive, migration-free, historic-compatible and leaves all legacy routes intact', () => {
	let legacyRoutes = JSON.parse(read('tests/fixtures/legacy-rest-routes.json'));
	let sourceProfile = read('src/Service/PublicationSourceFingerprint.php');
	let authorityStore = read('src/Service/PublicationAuthorityMappingStore.php');
	let graphController = read('src/Controller/PublicationRevisionController.php');
	let profileController = read('src/Controller/PublicationResearchGraphProfileController.php');
	assert.equal(legacyRoutes.routes.length, 99);
	assert.match(sourceProfile, /yenda-publication-source-v2/);
	assert.match(sourceProfile, /LEGACY_PROFILE = 'yenda-publication-source-v1'/);
	assert.match(sourceProfile, /supports/);
	assert.match(authorityStore, /ylpreference/);
	assert.doesNotMatch(authorityStore, /CREATE TABLE|ALTER TABLE|DROP TABLE/i);
	assert.match(graphController, /#\[Route\('\/graph'/);
	assert.match(profileController, /\/contexts\/yenda-research-graph\/1/);
	assert.match(profileController, /\/profiles\/yenda-research-graph\/1/);
	assert.doesNotMatch(graphController + profileController, /\/latest\//i);
});
