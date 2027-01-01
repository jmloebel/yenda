import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import test from 'node:test';
import YLPublicationSettingsPanel from '../../public/js/gui/settings/YLPublicationSettingsPanel.js';
import YLServiceManager from '../../public/js/YLServiceManager.js';
import {
	PUBLICATION_EDITOR_STAGES,
	publicationConflict,
	rightsConfigurationFromForm
} from '../../public/js/util/PublicationEditorWorkflow.js';

const root = fileURLToPath(new URL('../../', import.meta.url));

test('private Publication editor HTTP boundary enforces session, CSRF, roles, scope and versions', () => {
	let result = spawnSync('php', ['tests/php/publication_editor_http_contract.php'], {cwd: root, encoding: 'utf8'});
	assert.equal(result.status, 0, result.stderr || result.stdout);
	let contract = JSON.parse(result.stdout);
	for ( let [name, passed] of Object.entries(contract) ) assert.equal(passed, true, name);
});

test('Publication editor transport is browser-session-only and never emits Basic credentials', async () => {
	let manager = Object.create(YLServiceManager.prototype);
	manager._browserSessionActive = true;
	manager._browserSessionCSRFToken = 'csrf-token';
	manager._publicationEditorURL = '/api/editor/projects/';
	let requests = [];
	manager._ajaxResult = async options => { requests.push(options); return {ok: true, data: {draftVersion: 4}}; };
	await manager.publicationEditorRequest(7, '/draft/details', {method: 'PATCH', payload: {expectedDraftVersion: 3}});
	assert.equal(requests[0].url, '/api/editor/projects/7/publications/draft/details');
	assert.deepEqual(requests[0].headers, {'X-Yenda-CSRF-Token': 'csrf-token'});
	assert.doesNotMatch(JSON.stringify(requests[0]), /Authorization|Basic/i);
	manager._browserSessionActive = false;
	await assert.rejects(() => manager.publicationEditorRequest(7), /browser_session_required/);
});

test('three-step workflow, rights form and deliberate conflict state are deterministic', () => {
	assert.deepEqual(PUBLICATION_EDITOR_STAGES.map(stage => stage.id), ['content', 'rights', 'publish']);
	let conflict = publicationConflict({reason: 'publication_draft_version_conflict', submittedDraftVersion: 8, currentDraftVersion: 9});
	assert.deepEqual(conflict, {reason: 'publication_draft_version_conflict', submittedDraftVersion: 8, currentDraftVersion: 9});
	let configuration = rightsConfigurationFromForm({
		inheritanceMode: 'OVERRIDE', rightsReviewState: 'REVIEWED_WITH_RIGHTS', rightsUri: 'http://creativecommons.org/licenses/by/4.0/',
		statementState: 'REVIEWED_PRESENT', statementLabel: 'Attribution', statementValue: 'Institute',
		providerState: 'REVIEWED_PRESENT', providerId: 'https://example.test/institute', providerLabel: 'Institute', providerHomepage: '',
		homepageState: 'REVIEWED_ABSENT', homepageUrl: '', homepageLabel: ''
	}, 'en');
	assert.equal(configuration.rightsUri, 'http://creativecommons.org/licenses/by/4.0/');
	assert.deepEqual(configuration.requiredStatement.label, {en: 'Attribution'});
	assert.equal(configuration.homepages.items.length, 0);
});

test('a stale editor mutation is never retried and keeps in-progress local state', async () => {
	let panel = Object.create(YLPublicationSettingsPanel.prototype);
	let localFormState = {title: 'Unsaved scholarly title'};
	let requestCount = 0;
	let conflictRenderCount = 0;
	panel._publication = {draftVersion: 8};
	panel._stageData = {localFormState};
	panel._setBusy = () => {};
	panel._announce = () => {};
	panel._showError = error => assert.fail('409 must use the deliberate conflict state: ' + error);
	panel._renderConflict = () => { conflictRenderCount += 1; };
	panel._request = async () => {
		requestCount += 1;
		let error = new Error('publication_draft_version_conflict');
		error.reason = 'publication_draft_version_conflict';
		error.submittedDraftVersion = 8;
		error.currentDraftVersion = 9;
		throw error;
	};

	let result = await panel._mutation('/details', 'PATCH', {title: localFormState.title});
	assert.equal(result, null);
	assert.equal(requestCount, 1);
	assert.equal(conflictRenderCount, 1);
	assert.strictEqual(panel._stageData.localFormState, localFormState);
	assert.deepEqual(panel._conflict, {
		reason: 'publication_draft_version_conflict',
		submittedDraftVersion: 8,
		currentDraftVersion: 9
	});
});

test('UI keeps legacy-safe draft editing and adds deliberate immutable publication controls', () => {
	let panel = readFileSync(join(root, 'public/js/gui/settings/YLPublicationSettingsPanel.js'), 'utf8');
	let controller = readFileSync(join(root, 'src/Controller/PublicationEditorController.php'), 'utf8');
	let legacyRoutes = JSON.parse(readFileSync(join(root, 'tests/fixtures/legacy-rest-routes.json'), 'utf8'));
	assert.equal(legacyRoutes.routes.length, 99);
	assert.match(panel, /PUBLICATION_EDITOR_STAGES/);
	assert.match(panel, /selection\/reseed\/preview/);
	assert.match(panel, /preview-add/);
	assert.match(panel, /rights\/views\/bulk-review/);
	assert.match(panel, /appendField\('publication\.rights\.providerId'/);
	assert.match(panel, /publication\.page\.previous/);
	assert.doesNotMatch(panel, /aria-label="(?:Publication stages|Pagination)"|>Publication label<\/label>/);
	assert.doesNotMatch(controller, /api\/legacy|api\/iiif|Revision|artifact|public resolver/i);
	assert.match(panel, /_createPreview\(\)/);
	assert.match(panel, /_publishRevision\(summary\)/);
	assert.match(panel, /_withdrawRevision\(revision\)/);
	assert.match(panel, /app\/iiif-viewer\/index\.html/);
	assert.match(panel, /publication-editor-object-thumbnail/);
	assert.match(panel, /loading="lazy"/);
	assert.match(panel, /\/objects\/.*\/thumbnail/);
	assert.match(panel, /\.on\('error'.*attr\('hidden', true\)/);
});

test('closed editor route inventory is complete, method-specific and Project-scoped', () => {
	let result = spawnSync('php', ['bin/console', 'debug:router', '--env=test', '--format=json'], {
		cwd: root,
		encoding: 'utf8',
		env: {...process.env, APP_ENV: 'test', APP_DEBUG: '1'}
	});
	assert.equal(result.status, 0, result.stderr || result.stdout);
	let routes = Object.fromEntries(Object.entries(JSON.parse(result.stdout)).filter(([name]) => name.startsWith('publication_editor_')));
	let expected = [
		['GET', '/api/editor/projects/{projectId}/publications'],
		['POST', '/api/editor/projects/{projectId}/publications'],
		['GET', '/api/editor/projects/{projectId}/publications/{publicationUuid}'],
		['PATCH', '/api/editor/projects/{projectId}/publications/{publicationUuid}/details'],
		['GET', '/api/editor/projects/{projectId}/publications/{publicationUuid}/selection'],
		['GET', '/api/editor/projects/{projectId}/publications/{publicationUuid}/objects/{objectUuid}/thumbnail'],
		['POST', '/api/editor/projects/{projectId}/publications/{publicationUuid}/selection/seed/objects'],
		['POST', '/api/editor/projects/{projectId}/publications/{publicationUuid}/selection/seed/group'],
		['POST', '/api/editor/projects/{projectId}/publications/{publicationUuid}/selection/seed/project'],
		['POST', '/api/editor/projects/{projectId}/publications/{publicationUuid}/selection/reseed/preview'],
		['POST', '/api/editor/projects/{projectId}/publications/{publicationUuid}/selection/reseed/apply'],
		['PATCH', '/api/editor/projects/{projectId}/publications/{publicationUuid}/selection/object/{entityUuid}'],
		['PATCH', '/api/editor/projects/{projectId}/publications/{publicationUuid}/selection/view/{entityUuid}'],
		['PATCH', '/api/editor/projects/{projectId}/publications/{publicationUuid}/selection/layer/{entityUuid}'],
		['POST', '/api/editor/projects/{projectId}/publications/{publicationUuid}/selection/reorder'],
		['GET', '/api/editor/projects/{projectId}/publications/{publicationUuid}/dependencies'],
		['POST', '/api/editor/projects/{projectId}/publications/{publicationUuid}/dependencies/analyze'],
		['POST', '/api/editor/projects/{projectId}/publications/{publicationUuid}/dependencies/{decisionKey}/preview-add'],
		['POST', '/api/editor/projects/{projectId}/publications/{publicationUuid}/dependencies/{decisionKey}/resolve'],
		['POST', '/api/editor/projects/{projectId}/publications/{publicationUuid}/tags/bulk-review'],
		['GET', '/api/editor/projects/{projectId}/publications/{publicationUuid}/rights'],
		['PATCH', '/api/editor/projects/{projectId}/publications/{publicationUuid}/rights/publication'],
		['PATCH', '/api/editor/projects/{projectId}/publications/{publicationUuid}/rights/object/{entityUuid}'],
		['PATCH', '/api/editor/projects/{projectId}/publications/{publicationUuid}/rights/view/{entityUuid}'],
		['POST', '/api/editor/projects/{projectId}/publications/{publicationUuid}/rights/views/bulk-review'],
		['POST', '/api/editor/projects/{projectId}/publications/{publicationUuid}/validate'],
		['GET', '/api/editor/projects/{projectId}/publications/{publicationUuid}/review'],
		['POST', '/api/editor/projects/{projectId}/publications/{publicationUuid}/discard']
	];
	let actual = Object.values(routes).map(route => [route.method, route.path]);
	assert.equal(actual.length, expected.length);
	for ( let route of expected ) assert.ok(actual.some(candidate => candidate[0] === route[0] && candidate[1] === route[1]), route.join(' '));
});

test('preview jobs and deliberate lifecycle routes are method-specific and Project-scoped', () => {
	let result = spawnSync('php', ['bin/console', 'debug:router', '--env=test', '--format=json'], {
		cwd: root, encoding: 'utf8', env: {...process.env, APP_ENV: 'test', APP_DEBUG: '1'}
	});
	assert.equal(result.status, 0, result.stderr || result.stdout);
	let routes = JSON.parse(result.stdout);
	let expected = [
		['POST', '/api/editor/projects/{projectId}/publications/{publicationUuid}/preview'],
		['GET', '/api/editor/projects/{projectId}/publications/{publicationUuid}/preview-job'],
		['GET', '/api/editor/projects/{projectId}/publications/{publicationUuid}/preview-jobs/{jobId}'],
		['DELETE', '/api/editor/projects/{projectId}/publications/{publicationUuid}/preview-jobs/{jobId}'],
		['GET', '/api/editor/projects/{projectId}/publications/{publicationUuid}/revisions'],
		['POST', '/api/editor/projects/{projectId}/publications/{publicationUuid}/revisions/{revisionUuid}/publish'],
		['POST', '/api/editor/projects/{projectId}/publications/{publicationUuid}/revisions/{revisionUuid}/withdraw']
	];
	let actual = Object.entries(routes)
		.filter(([name]) => name.startsWith('publication_workflow_') || name.startsWith('publication_revision_editor_'))
		.map(([, route]) => [route.method, route.path]);
	for ( let route of expected ) assert.ok(actual.some(candidate => candidate[0] === route[0] && candidate[1] === route[1]), route.join(' '));
});


