import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {readFileSync, statSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import test from 'node:test';
import YLServiceManager from '../../public/js/YLServiceManager.js';
import LayerPolygonEditorView from '../../public/js/gui/views/LayerPolygonEditorView.js';
import {assistanceFingerprintHex, canonicalizeAssistanceValue} from '../../public/js/util/ResearchAssistanceFingerprint.js';

const root = fileURLToPath(new URL('../../', import.meta.url));
const read = path => readFileSync(join(root, path), 'utf8');
const json = path => JSON.parse(read(path));
const fileSha = path => createHash('sha256').update(readFileSync(join(root, path))).digest('hex');

test('F4-T1 executable schema, registry and HTTP contracts pass', () => {
	for (let script of [
		'tests/php/research_assistance_schema_contract.php',
		'tests/php/research_assistance_registry_contract.php',
		'tests/php/research_assistance_http_contract.php'
	]) {
		let output = execFileSync('php', [join(root, script)], {encoding: 'utf8', timeout: 30_000, stdio: ['ignore', 'pipe', 'pipe']});
		for (let passed of Object.values(JSON.parse(output))) assert.equal(passed, true, script);
	}
});

test('the browser polygon provider is fully bundled, pinned and same-origin only', () => {
	let manifest = json('resources/research-assistance/browser-polygon-artifacts-v1.json');
	assert.equal(manifest.profile, 'yenda-browser-polygon-provider-v1');
	assert.equal(manifest.runtimeNetworkPolicy, 'same-origin-only');
	assert.deepEqual(manifest.runtimeRemoteRequests, []);
	assert.equal(manifest.package.license, 'Apache-2.0');
	assert.equal(manifest.package.packageLockSha256, fileSha('package-lock.json'));
	for (let artifact of [manifest.model, ...manifest.runtimeArtifacts]) {
		assert.equal(statSync(join(root, artifact.path)).size, artifact.bytes, artifact.path);
		assert.equal(fileSha(artifact.path), artifact.sha256, artifact.path);
	}
	let provider = read('public/js/gui/LayerSmartSelectionTool.js');
	assert.doesNotMatch(provider, /https?:\/\//i);
	assert.match(provider, /url\.origin !== window\.location\.origin/);
	assert.match(provider, /credentials:\s*'same-origin'/);
	assert.match(provider, /redirect:\s*'error'/);
	assert.match(provider, /modelAssetBuffer/);
	assert.match(provider, /module\?\.InteractiveSegmenterLegacy \?\? module\?\.InteractiveSegmenter/);
	assert.doesNotMatch(provider, /modelAssetPath/);
	assert.match(read('src/EventListener/SecurityResponseHeadersListener.php'), /connect-src 'self'/);
	assert.match(read('public/third-party/mediapipe/LICENSE-2.0.txt'), /Apache License/);
	assert.match(read('public/third-party/mediapipe/NOTICE.txt'), /MagicTouch/);
});

test('browser and server use the same content-exact fingerprint profile', async () => {
	let fixture = json('tests/fixtures/research-assistance/fingerprint-v1.json');
	assert.equal(canonicalizeAssistanceValue({z: null, a: ['ä', 7, true]}), '{"a":["ä",7,true],"z":null}');
	for (let [kind, entry] of Object.entries(fixture).filter(([kind]) => kind !== 'profile')) {
		assert.equal(await assistanceFingerprintHex(kind, entry.material), entry.sha256, kind);
	}
	await assert.rejects(() => assistanceFingerprintHex('source', {unsafe: 1.5}), /safe integers/);
});

test('assistance transport requires the browser session and never falls back to Basic Auth', async () => {
	let manager = Object.create(YLServiceManager.prototype);
	manager._researchAssistanceURL = 'https://app.example.org/api/editor/assistance/projects/';
	manager._browserSessionActive = true;
	manager._browserSessionCSRFToken = 'csrf-session-token';
	manager._username = 'remembered-user';
	manager._password = 'remembered-password';
	manager._researchAssistanceConfigurations = new Map();
	let observed = null;
	manager._ajaxResult = async options => { observed = options; return {ok: true, data: {enabled: true}}; };
	await manager.researchAssistanceRequest(4, 'polygon-suggestions', {method:'POST', payload:{proposal:'F;0#0;1#0;0#1'}});
	assert.equal(observed.url, 'https://app.example.org/api/editor/assistance/projects/4/polygon-suggestions');
	assert.equal(observed.headers['X-Yenda-CSRF-Token'], 'csrf-session-token');
	assert.ok(!Object.hasOwn(observed.headers, 'Authorization'));
	assert.equal(observed.contentType, 'application/json; charset=utf-8');
	manager._browserSessionActive = false;
	await assert.rejects(() => manager.researchAssistanceRequest(4), /browser_session_required/);
});

test('the Layer workflow exposes an explicit accessible review and preserves manual fallback', () => {
	let view = read('public/js/gui/views/LayerPolygonEditorView.js');
	let layerEditor = read('public/js/components/YLLayerEditor.js');
	let settings = read('public/js/gui/settings/YLResearchAssistanceSettingsPanel.js');
	assert.match(view, /yl-smart-review/);
	assert.match(view, /aria-live="polite"/);
	assert.match(view, /yl-smart-review-pane/);
	assert.match(view, /smartReviewLayer/);
	assert.match(view, /smartReviewHalo/);
	assert.match(view, /_renderSmartReviewOverlay\(\)/);
	assert.match(view, /this\._smartReview = \{layer,[\s\S]*this\._clearSmartPreview\(\);[\s\S]*this\._renderSmartReview\(\)/);
	assert.match(view, /this\._smartReview = null;[\s\S]*this\._renderSmartReview\(\)/);
	assert.match(view, /adopt-smart-suggestion/);
	assert.match(view, /reject-smart-suggestion/);
	assert.match(view, /typeof layer\.polygons === 'string'/);
	assert.match(view, /save_existing_changes_first/);
	assert.match(layerEditor, /prepareAssistanceAdoption/);
	assert.match(layerEditor, /updateLayerProperties\([^;]+\{adoptionToken\}/s);
	assert.match(settings, /role="switch"/);
	assert.match(settings, /canConfigure/);
	assert.match(settings, /_saveFailed/);
	assert.match(settings, /assistance\.settings\.saveFailed/);
	assert.match(read('public/js/util/Localization.js'), /polygons\.assistance\.reviewTitle/);
	assert.match(read('public/js/util/Localization.js'), /assistance\.settings\.privacy/);
});

test('a registered polygon suggestion keeps a dedicated visible overlay after the transient preview is cleared', () => {
	let previousLeaflet = globalThis.L;
	let rendered = [];
	try {
		globalThis.L = {
			polygon(latlngs, style) {
				let polygon = {
					latlngs,
					style,
					frontCount: 0,
					setLatLngs(next) { this.latlngs = next; },
					setStyle(next) { this.style = next; },
					bringToFront() { this.frontCount++; }
				};
				rendered.push(polygon);
				return polygon;
			}
		};
		let reviewMembers = new Set();
		let view = Object.create(LayerPolygonEditorView.prototype);
		view._ui = {
			smartReviewLayer: {
				addLayer(layer) { reviewMembers.add(layer); },
				removeLayer(layer) { reviewMembers.delete(layer); },
				hasLayer(layer) { return reviewMembers.has(layer); }
			}
		};
		view._smartReview = {
			layer: {red: 247, green: 241, blue: 68},
			latlngs: [{lat: 1, lng: 1}, {lat: 1, lng: 4}, {lat: 3, lng: 2}]
		};
		view._renderSmartReviewOverlay();
		assert.equal(rendered.length, 2);
		assert.equal(reviewMembers.size, 2);
		assert.equal(view._ui.smartReviewHalo.style.color, '#172033');
		assert.equal(view._ui.smartReviewPolygon.style.fillOpacity, 0.3);
		assert.equal(view._ui.smartReviewPolygon.style.pane, 'yl-smart-review-pane');

		// This is the transition that used to remove the only visible proposal.
		view._smartPreviewRevision = 0;
		view._clearSmartPreviewTimer = () => {};
		view._removeSmartPreviewOverlay = () => {};
		view._clearSmartPreview();
		assert.equal(reviewMembers.size, 2);

		view._smartReview = null;
		view._renderSmartReviewOverlay();
		assert.equal(reviewMembers.size, 0);
		assert.equal(view._ui.smartReviewHalo, null);
		assert.equal(view._ui.smartReviewPolygon, null);
	} finally {
		if (typeof previousLeaflet === 'undefined') delete globalThis.L;
		else globalThis.L = previousLeaflet;
	}
});

test('F4-T1 keeps legacy REST and PeTAL contracts outside the additive boundary', () => {
	assert.equal(json('tests/fixtures/legacy-rest-routes.json').routes.length, 99);
	let schema = read('src/Service/ResearchAssistanceRegistrySchema.php');
	assert.doesNotMatch(schema, /ALTER\s+TABLE/i);
	assert.doesNotMatch(schema, /(?:UPDATE|DELETE)\s+(?:ylbase|yllayer|ylview|ylproject)\b/i);
	let legacyController = read('src/Controller/LegacyController.php');
	assert.match(legacyController, /X-Yenda-Assistance-Adoption|ADOPTION_HEADER/);
	assert.match(legacyController, /Requests without the\s+header never consult the registry|adoptionToken !== ''/s);
	assert.doesNotMatch(read('src/Controller/ResearchAssistanceController.php'), /\/api\/legacy/);
});

test('production readiness and project disablement fail closed', () => {
	let readiness = read('src/Service/ProductionReadinessChecker.php');
	let registry = read('src/Service/ResearchAssistanceRegistry.php');
	assert.match(readiness, /Research assistance registry/);
	assert.match(readiness, /researchAssistanceReadiness->check\(\)/);
	assert.match(registry, /lifecycle_state IN \(:ready, :adopted\)/);
	assert.match(registry, /'CANCELLED'.*'project_disabled'/s);
	assert.match(registry, /assertTaskEnabled\(\$projectId, true\)/);
});
