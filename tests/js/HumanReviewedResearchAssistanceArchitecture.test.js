import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {readFileSync, readdirSync, statSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import test from 'node:test';

const root = fileURLToPath(new URL('../../', import.meta.url));
const read = path => readFileSync(join(root, path), 'utf8');
const json = path => JSON.parse(read(path));
const sha256 = value => createHash('sha256').update(value).digest('hex');

const contract = json('tests/fixtures/research-assistance/contract-v1.json');
const proposalFixture = json('tests/fixtures/research-assistance/proposals-v1.json');
const applied = json('tests/fixtures/research-assistance/applied-provenance-v1.json');
const noMutation = json('tests/fixtures/research-assistance/no-mutation-v1.json');

function collectFiles(path) {
	let absolute = join(root, path);
	if (!statSync(absolute).isDirectory()) return [path];
	return readdirSync(absolute).flatMap(entry => collectFiles(join(path, entry)));
}

test('F4-T0 closes the exact lifecycle and only APPLIED permits an authoritative mutation', () => {
	assert.deepEqual(contract.states, [
		'REQUESTED', 'RUNNING', 'READY', 'ADOPTED_TO_DRAFT', 'APPLIED',
		'REJECTED', 'FAILED', 'CANCELLED', 'EXPIRED', 'STALE'
	]);
	assert.deepEqual(contract.terminalStates, ['APPLIED', 'REJECTED', 'FAILED', 'CANCELLED', 'EXPIRED', 'STALE']);
	for (let state of contract.terminalStates) assert.deepEqual(contract.transitions[state], [], state);
	assert.deepEqual(contract.writeTasks, ['polygon', 'transcription', 'metadata-value', 'term']);
	assert.ok(contract.tasks.includes('similarity'));
	assert.ok(!contract.writeTasks.includes('similarity'));
	assert.equal(contract.adoption.authoritativeMutationAllowedOnlyAt, 'APPLIED');
	assert.equal(contract.adoption.atomicWithLegacyWrite, true);
	
});

test('representative proposals are project-scoped, bounded and cryptographically self-consistent', () => {
	assert.deepEqual(proposalFixture.proposals.map(({task}) => task), contract.writeTasks);
	let uuidV4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
	let digest = /^[0-9a-f]{64}$/;
	for (let suggestion of proposalFixture.proposals) {
		assert.match(suggestion.suggestionId, uuidV4);
		assert.equal(suggestion.profile, 'yenda-assistance-suggestion-v1');
		assert.equal(suggestion.state, 'READY');
		assert.equal(suggestion.scope.projectId, 4);
		assert.equal(suggestion.scope.requestedByUserId, 17);
		assert.match(suggestion.source.fingerprint, digest);
		assert.match(suggestion.target.beforeFingerprint, digest);
		assert.equal(suggestion.proposal.sha256, sha256(Buffer.from(suggestion.proposal.value, 'utf8')));
		assert.ok(Buffer.byteLength(JSON.stringify(suggestion.proposal)) <= contract.limits.proposalBytes);
	}
	assert.ok(proposalFixture.proposals.find(({task}) => task === 'polygon').proposal.value.split(';').length - 1 <= contract.limits.polygonMaxVertices);
	assert.ok([...proposalFixture.proposals.find(({task}) => task === 'transcription').proposal.value].length <= contract.limits.transcriptionMaxScalars);
	assert.ok([...proposalFixture.proposals.find(({task}) => task === 'metadata-value').proposal.value].length <= contract.limits.metadataValueMaxScalars);
});

test('failure and rejection fixtures cannot mutate the authoritative research record', () => {
	assert.deepEqual(noMutation.cases.map(({outcome}) => outcome), ['REJECTED', 'FAILED', 'STALE']);
	for (let fixture of noMutation.cases) {
		assert.ok(contract.terminalStates.includes(fixture.outcome));
		assert.notEqual(fixture.outcome, 'APPLIED');
		assert.deepEqual(fixture.authoritativeAfter, fixture.authoritativeBefore, fixture.outcome);
	}
});

test('minimal applied provenance is content-free and points to the exact reviewed value', () => {
	let polygon = proposalFixture.proposals.find(({task}) => task === 'polygon');
	assert.equal(applied.profile, 'yenda-assistance-applied-provenance-v1');
	assert.equal(applied.suggestionId, polygon.suggestionId);
	assert.equal(applied.target.appliedValueFingerprint, polygon.proposal.sha256);
	assert.equal(applied.legacyWrite.routeId, 'legacy.update_layer_properties');
	assert.equal(applied.legacyWrite.atomicFinalizationProfile, 'yenda-assistance-atomic-adoption-v1');
	let serialized = JSON.stringify(applied);
	for (let forbidden of ['proposal_payload', 'evidence_payload', 'adoption_token', 'prompt', 'hidden_reasoning']) {
		assert.ok(!serialized.toLowerCase().includes(forbidden), forbidden);
	}
	assert.ok(!Object.hasOwn(applied, 'proposal'));
	assert.ok(!Object.hasOwn(applied, 'evidence'));
});

test('roles, providers, egress and retention fail closed', () => {
	assert.deepEqual(contract.roles.guest, {request: false, adopt: false, configureProject: false, configureProvider: false});
	assert.equal(contract.roles.user.request, true);
	assert.equal(contract.roles.user.configureProject, false);
	assert.equal(contract.roles['project-admin'].configureProject, true);
	assert.equal(contract.roles['project-admin'].configureProvider, false);
	assert.equal(contract.roles.sysop.configureProvider, true);
	assert.equal(contract.providerProfiles['browser-local'].researchDataEgress, false);
	assert.equal(contract.providerProfiles['self-hosted-worker'].outboundNetwork, false);
	assert.equal(contract.providerProfiles['operator-approved-remote'].availableInV1, false);
	for (let provider of Object.values(contract.providerProfiles)) assert.equal(provider.userEndpointConfiguration, false);
	assert.equal(contract.retentionHours.workerCrop, 1);
	assert.equal(contract.retentionHours.readyResult, 168);
	assert.equal(contract.retentionHours.appliedRawPayload, 24);
	assert.equal(contract.storage.databaseBackupIncludesRegistry, true);
	assert.equal(contract.storage.workerCropsBackedUp, false);
	assert.equal(contract.storage.normalStartupInstallsSchema, false);
	assert.equal(contract.storage.normalDeploymentInstallsSchema, false);
});

test('the contract is grounded in existing editor, compatibility and supply-chain behavior', () => {
	let smartTool = read('public/js/gui/LayerSmartSelectionTool.js');
	let polygonEditor = read('public/js/gui/views/LayerPolygonEditorView.js');
	let richText = read('public/js/gui/YLRichTextFieldControl.js');
	let layerEditor = read('public/js/components/YLLayerEditor.js');
	let service = read('public/js/YLServiceManager.js');
	let controller = read('src/Controller/LegacyController.php');
	let routes = json('tests/fixtures/legacy-rest-routes.json');
	let packageLock = json('package-lock.json');
	assert.match(smartTool, /interactive_segmenter\.tflite/);
	assert.match(smartTool, /let maxDim = 600/);
	assert.match(polygonEditor, /_addSmartSelectPolygon/);
	assert.match(polygonEditor, /Only explicit editing paths may replace the original legacy polygon model/);
	assert.match(polygonEditor, /getPolygonModelForSave\(layer\)/);
	assert.match(richText, /LegacyRichTextCodec/);
	assert.match(layerEditor, /savePropertyChanges/);
	assert.match(service, /updateFlexMetadataRecords/);
	assert.match(controller, /ProjectPayloadAccessRequired\(YL_Roles::USER, LegacyProjectResource::BASE\)/);
	assert.match(controller, /Route\('\/updateLayerProperties', methods:\['PATCH'\]\)/);
	assert.match(controller, /Route\('\/updateFlexMetadataRecords', methods:\['PATCH'\]\)/);
	assert.equal(routes.routes.length, 99);
	assert.equal(packageLock.packages['node_modules/@mediapipe/tasks-vision'].version, '1.2.2');
	assert.equal(sha256(readFileSync(join(root, 'public/models/mediapipe/interactive_segmenter.tflite'))), 'e24338a717c1b7ad8d159666677ef400babb7f33b8ad60c4d96db4ecf694cd25');
});

test('F4-T1 is additive and leaves the legacy route inventory and tables untouched', () => {
	let productionText = collectFiles('src').concat(collectFiles('config'))
		.filter(path => !path.endsWith('.DS_Store'))
		.map(read)
		.join('\n');
	assert.match(productionText, /\/api\/editor\/assistance\/projects/);
	assert.match(productionText, /yenda_assistance_(project_task|suggestion|event)/);
	assert.match(productionText, /class\s+\w*ResearchAssistance/);
	assert.doesNotMatch(read('src/Service/ResearchAssistanceRegistrySchema.php'), /ALTER\s+TABLE/i);
	assert.equal(json('tests/fixtures/legacy-rest-routes.json').routes.length, 99);
	
});

test('the synthetic boundary benchmark uses contract limits and completes deterministically', () => {
	let output = execFileSync(process.execPath, [join(root, 'scripts/research-assistance-architecture-benchmark.mjs')], {encoding: 'utf8', timeout: 10_000});
	let result = JSON.parse(output);
	let samples = Object.fromEntries(result.samples.map(sample => [sample.name, sample]));
	assert.equal(result.profile, 'yenda-assistance-synthetic-boundary-benchmark-v1');
	assert.equal(samples['local-polygon-rgba'].bytes, contract.limits.localPolygonRasterMaxEdge ** 2 * 4);
	assert.equal(samples['ocr-upper-grayscale'].bytes, contract.limits.ocrMaxPixels);
	assert.ok(samples['maximum-transcription-utf8'].bytes <= contract.limits.transcriptionMaxScalars * 4);
	assert.match(samples['maximum-polygon-json'].sha256, /^[0-9a-f]{64}$/);
});


