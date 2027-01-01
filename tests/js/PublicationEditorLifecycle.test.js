import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {JSDOM} from 'jsdom';
import Panel from '../../public/js/gui/settings/YLPublicationSettingsPanel.js';
import Settings from '../../public/js/gui/perspective/YLSettingsPerspective.js';
import ExportPanel from '../../public/js/gui/settings/YLExportSettingsPanel.js';
import {setUILocale, t} from '../../public/js/util/Localization.js';

const clone = value => structuredClone(value);
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return {promise, resolve, reject}; };
const settle = () => new Promise(resolve => setImmediate(resolve));
const publication = uuid => ({publicationUuid: uuid, draftVersion: 4, project: {languages: ['de', 'en'], defaultLanguage: 'de'}, text: {labels: {de: 'Saved DE', en: 'Saved EN'}, summaries: {de: 'Saved summary'}}});
const rights = () => ({policy: {allowedUris: []}, scopes: [{scopeType: 'PUBLICATION', configuration: {inheritanceMode: 'OVERRIDE'}}], review: {views: [
	{objectUuid: 'object-a', objectLabel: 'Vessel A', viewUuid: 'view-a', viewLabel: 'Front', confirmed: false},
	{objectUuid: 'object-b', objectLabel: 'Vessel B', viewUuid: 'view-b', viewLabel: 'Back', confirmed: false}
]}});

function harness(testContext) {
	const dom = new JSDOM('<!doctype html><body></body>', {url: 'https://yenda.example.test/', runScripts: 'outside-only'});
	dom.window.eval(readFileSync(new URL('../../public/libs/jquery.min.js', import.meta.url), 'utf8'));
	const oldWindow = globalThis.window, oldDollar = globalThis.$;
	globalThis.window = dom.window;
	globalThis.$ = dom.window.$;
	testContext.after(() => { dom.window.close(); globalThis.window = oldWindow; globalThis.$ = oldDollar; setUILocale('de', {persist: false}); });
	const panel = new Panel();
	dom.window.document.body.append(panel.element[0]);
	const requests = [];
	let source = publication('pub-a');
	const manager = {
		getCurrentUser: () => ({id: 7}), canAdministrateProject: () => true,
		listPublicationDrafts: async project => ({items: [{...publication('pub-' + project.id), lifecycleState: 'ACTIVE'}]}),
		getPublicationDraft: async (project, uuid) => ({...clone(source), publicationUuid: uuid}),
		getPublicationAuthorityMappings: async () => ({version: 'v1', mappings: [], availableMetadataKeys: ['dc.authority']}),
		updatePublicationAuthorityMappings: async (project, version, mappings) => ({version: 'v2', mappings}),
		publicationEditorRequest: async (project, path, options) => {
			requests.push({project: project.id, path, options: clone(options)});
			if (path.endsWith('/selection')) return {objects: {items: [], page: 1}, groups: [], orderedObjects: []};
			if (path.endsWith('/dependencies/analyze') || path.endsWith('/dependencies')) return {dependencies: [], draftVersion: source.draftVersion};
			if (path.endsWith('/rights')) return rights();
			if (path.endsWith('/review')) return {readyForCandidate: true};
			if (path.endsWith('/revisions')) return {items: []};
			if (path.endsWith('/preview-job')) return {job: null};
			if (path.endsWith('/preview')) return {job: {id: 'new-job', status: 'queued'}};
			if (path.endsWith('/details')) {
				source.text = {labels: options.payload.labels, summaries: options.payload.summaries};
				return {draftVersion: ++source.draftVersion, result: clone(source.text)};
			}
			if (path.includes('/rights/')) return {draftVersion: ++source.draftVersion};
			throw new Error('Unexpected test route: ' + path);
		}
	};
	const gui = {displayUserChoiceDialog: async () => -1, displayUserYesNoDialog: async () => false, hasUnsavedWork: () => false};
	panel._getEditorRuntime = () => ({manager, gui, system: {publicationEnabled: true}});
	panel._project = {id: 1};
	panel._publication = clone(source);
	panel._schedulePreviewPoll = () => {};
	panel._render();
	const type = (selector, value) => {
		const node = panel.element[0].querySelector(selector);
		assert.ok(node, selector);
		node.value = value;
		node.dispatchEvent(new dom.window.Event('input', {bubbles: true}));
		node.dispatchEvent(new dom.window.Event('change', {bubbles: true}));
	};
	return {panel, manager, gui, requests, dom, type, setSource: value => { source = value; }};
}

test('interrupted and unavailable preview workers have bounded localized recovery guidance', context => {
	const {panel} = harness(context);
	for (const locale of ['de', 'en']) {
		setUILocale(locale, {persist: false});
		for (const [reason, key] of [['publication_preview_worker_unavailable', 'workerUnavailable'], ['publication_preview_worker_interrupted', 'workerInterrupted'], ['<private-worker-path>', 'buildFailed']]) {
			panel._previewJob = {status: 'failed', failureReason: reason, progress: 1, cancellable: false};
			const card = panel._renderPreviewJob();
			assert.equal(card.find('.publication-editor-build-error').text(), t('publication.publish.' + key));
			assert.equal(card.find('button').length, 0);
			assert.ok(!card.text().includes(reason));
		}
	}
});

test('preview startup failure explains the worker problem without losing editing context', async context => {
	const {panel, manager} = harness(context);
	manager.publicationEditorRequest = async () => { throw {reason: 'publication_preview_worker_unavailable', status: 503}; };
	await panel._createPreview();
	assert.ok(panel._ui.alert.text().includes(t('publication.publish.workerUnavailable')));
	assert.equal(panel._busy, false);
	assert.equal(panel._publication.publicationUuid, 'pub-a');
	assert.equal(panel._previewJob, null);
});

test('withdrawal explains copy limits in DE/EN and remains deliberate and failure tolerant', async context => {
	const {panel, gui, manager, requests} = harness(context);
	const revision = {revisionUuid: 'reviewed-revision', revisionDigest: 'a'.repeat(64)};
	panel._stageData.revisionSummary = revision;
	for (const locale of ['de', 'en']) {
		setUILocale(locale, {persist: false});
		let prompts = [];
		gui.displayUserYesNoDialog = async (title, message) => { prompts.push({title, message}); return false; };
		await panel._withdrawRevision(revision);
		assert.equal(prompts[0].message, t('publication.publish.withdrawConfirm'));
		assert.match(prompts[0].message, locale === 'de' ? /Kopien.*nicht zurückgerufen/ : /Copies.*cannot be recalled/);
		assert.ok(!prompts[0].message.includes('410'));
		assert.equal(requests.length, 0, 'No withdrawal without deliberate confirmation');
	}
	gui.displayUserYesNoDialog = async () => true;
	let submitted;
	manager.publicationEditorRequest = async (project, path, options) => {
		submitted = {project, path, options};
		throw {status: 503, reason: 'publication_revision_registry_unavailable'};
	};
	await panel._withdrawRevision(revision);
	assert.equal(submitted.path, '/pub-a/revisions/reviewed-revision/withdraw');
	assert.equal(submitted.options.payload.expectedRevisionDigest, revision.revisionDigest);
	assert.equal(panel._stageData.revisionSummary, revision, 'Failure must not hide the still-published revision');
	assert.equal(panel._busy, false);
	assert.ok(panel._ui.alert.text().includes(t('publication.publish.errorWithdraw')));
	assert.ok(panel._ui.alert.text().includes('publication_revision_registry_unavailable'));
});

test('real publication forms retain multilingual details and rights across steps, re-render and locale', async context => {
	const {panel, type, requests} = harness(context);
	type('[name="label:de"]', 'Local scholarly title');
	type('[name="summary:en"]', 'New English summary\nwith paragraphs');
	await panel.showStage('rights');
	assert.equal(panel._ui.status.text(), '', 'completed loading must not keep announcing progress');
	type('[name="statementValue"]', 'Local attribution');
	await panel.showStage('publish');
	setUILocale('en', {persist: false}); panel.updateLanguage();
	panel.setProject({id: 1});
	assert.equal(panel.element.find('[name="label:de"]').val(), 'Local scholarly title');
	assert.equal(panel.element.find('[name="summary:en"]').val(), 'New English summary\nwith paragraphs');
	await panel.showStage('rights');
	assert.equal(panel.element.find('[name="statementValue"]').val(), 'Local attribution');
	assert.equal(panel._drafts.dirty.length, 2);
	assert.equal(panel.element.find('.publication-editor-drafts').prop('hidden'), false);
	assert.equal(await panel.saveChanges(), true);
	assert.equal(panel.hasChanges(), false);
	const save = requests.find(request => request.path.endsWith('/details'));
	assert.deepEqual(save.options.payload.labels, {de: 'Local scholarly title', en: 'Saved EN'});
	assert.equal(save.options.payload.summaries.en, 'New English summary\nwith paragraphs');
	assert.equal(panel.element.find('[name="inheritanceMode"]').first().prop('disabled'), true, 'intrinsically disabled controls remain disabled after a save');
});

test('exception and authority inputs survive switching to another exception and save independently', async context => {
	const {panel, type} = harness(context);
	await panel.showStage('rights');
	panel.element.find('.publication-editor-rights-object header button').first().trigger('click');
	type('.publication-editor-rights-exception [name="inheritanceMode"]', 'OVERRIDE');
	type('.publication-editor-rights-exception [name="statementValue"]', 'First exception');
	panel.element.find('.publication-editor-rights-object header button').last().trigger('click');
	type('.publication-editor-rights-exception [name="inheritanceMode"]', 'OVERRIDE');
	type('.publication-editor-rights-exception [name="statementValue"]', 'Second exception');
	type('[name="metadataKey"]', 'dc.authority');
	type('[name="relation"]', 'closeMatch');
	await panel.showStage('publish');
	await panel.showStage('rights');
	assert.equal(panel.element.find('[name="metadataKey"]').val(), 'dc.authority');
	assert.equal(panel.element.find('.publication-editor-rights-exception [name="statementValue"]').val(), 'Second exception');
	panel.element.find('.publication-editor-rights-object header button').first().trigger('click');
	assert.equal(panel.element.find('.publication-editor-rights-exception [name="statementValue"]').val(), 'First exception');
	assert.equal(panel.element.find('.publication-editor-rights-exception').length, 1);
	assert.equal(panel.element.find('.publication-editor-rights-object').first().find('.publication-editor-rights-exception').length, 1, 'the restored exception stays with its object');
	assert.equal(panel._drafts.dirty.length, 3);
	assert.equal(await panel.saveChanges(), true);
	assert.equal(panel.hasChanges(), false);
	assert.equal(panel.element.find('[name="metadataKey"]').val(), '');
});

test('IIIF drafts join settings leave, project switch and logout guards; failed writes stay retryable', async context => {
	const {panel, gui, manager, type} = harness(context);
	const settings = Object.create(Settings.prototype);
	settings._project = {id: 1}; settings._publicationSettingsPanel = panel;
	settings._getEditorRuntime = () => ({gui});
	type('[name="label:de"]', 'Keep my work');
	assert.equal(settings.hasUnsavedChanges(), true);
	assert.equal(await settings.requestClose(), false);
	assert.equal(await settings.prepareProjectSwitch({id: 2}), false);
	assert.equal(await panel._backToIndex(), false);
	const original = manager.publicationEditorRequest;
	manager.publicationEditorRequest = async () => { throw new Error('offline'); };
	gui.displayUserChoiceDialog = async () => 1;
	assert.equal(await settings.requestClose(), false);
	assert.equal(panel.element.find('[name="label:de"]').val(), 'Keep my work');
	manager.publicationEditorRequest = original;
	assert.equal(await settings.requestClose(), true);
	assert.equal(settings.hasUnsavedChanges(), false);
	type('[name="label:de"]', 'Discard only this local value');
	gui.displayUserChoiceDialog = async () => 0;
	assert.equal(await settings.requestClose(), true);
	assert.equal(panel.element.find('[name="label:de"]').val(), 'Keep my work');
});

test('delayed project list success and failure cannot overwrite a new project or release its busy state', async context => {
	const {panel, manager} = harness(context);
	const a = deferred(), b = deferred();
	manager.listPublicationDrafts = project => project.id === 2 ? a.promise : b.promise;
	panel.setProject({id: 2}); panel.setProject({id: 3});
	a.resolve({items: [publication('wrong-project')]}); await settle();
	assert.equal(panel._busy, true);
	assert.deepEqual(panel._items, []);
	b.resolve({items: [publication('correct-project')]}); await panel.waitForPendingChanges();
	assert.equal(panel._items[0].publicationUuid, 'correct-project');
	assert.equal(panel._busy, false);
	const late = deferred();
	manager.listPublicationDrafts = project => project.id === 4 ? late.promise : Promise.resolve({items: []});
	panel.setProject({id: 4}); panel.setProject({id: 5});
	await panel.waitForPendingChanges(); late.reject(new Error('old server failure')); await settle();
	assert.equal(panel._ui.alert.prop('hidden'), true);
});

test('late rights reads, writes and confirmation callbacks never change a replacement publication', async context => {
	const {panel, manager, type, gui} = harness(context);
	const rightsLoad = deferred();
	const original = manager.publicationEditorRequest;
	manager.publicationEditorRequest = (project, path, options) => path.endsWith('/rights') ? rightsLoad.promise : original(project, path, options);
	const loading = panel.showStage('rights');
	panel.setProject({id: 2}); await panel.waitForPendingChanges();
	rightsLoad.resolve(rights()); await loading;
	assert.equal(panel._stageData.rights, undefined);
	await panel.openPublication('pub-b');
	type('[name="label:de"]', 'Publication B local');
	const saving = deferred();
	manager.publicationEditorRequest = () => saving.promise;
	const save = panel.saveChanges();
	assert.equal(panel.hasPendingChanges(), true);
	panel.setProject({id: 3}); await panel.waitForPendingChanges();
	saving.resolve({draftVersion: 99, result: {labels: {de: 'Wrong'}}}); await save;
	assert.equal(panel._publication, null);
	manager.publicationEditorRequest = original;
	await panel.openPublication('pub-c');
	const choice = deferred(); gui.displayUserYesNoDialog = () => choice.promise;
	let writes = 0; manager.publicationEditorRequest = async () => { writes++; return {}; };
	const publishing = panel._publishRevision({revisionUuid: 'revision-c'});
	panel.setProject({id: 4}); await panel.waitForPendingChanges();
	choice.resolve(true); await publishing;
	assert.equal(writes, 0);
});

test('preview jobs reset per publication and stale polling cannot hide current job discovery', async context => {
	const {panel, manager} = harness(context);
	const poll = deferred(); const paths = [];
	const original = manager.publicationEditorRequest;
	manager.publicationEditorRequest = (project, path, options) => {
		paths.push(path);
		if (path.includes('/preview-jobs/old-job')) return poll.promise;
		if (path.endsWith('/preview-job')) return Promise.resolve({job: {id: 'new-job', status: 'queued'}});
		if (path.includes('/preview-jobs/new-job')) return Promise.resolve({job: {id: 'new-job', status: 'queued'}});
		return original(project, path, options);
	};
	panel._previewJob = {id: 'old-job', status: 'queued'};
	const polling = panel._refreshPreviewJob();
	await panel._backToIndex();
	await panel.openPublication('pub-b');
	await panel.showStage('publish');
	poll.resolve({job: {id: 'old-job', status: 'ready', revisionUuid: 'old-revision'}}); await polling;
	assert.equal(panel._previewJob.id, 'new-job');
	assert.ok(paths.includes('/pub-b/preview-job'));
	assert.equal(paths.some(path => path.includes('old-revision')), false);
	assert.equal(panel._ui.alert.prop('hidden'), true);
});

test('a 409 preserves form input across steps and needs deliberate refresh before explicit resubmission', async context => {
	const {panel, manager, gui, type, setSource} = harness(context);
	type('[name="label:de"]', 'My local title');
	const original = manager.publicationEditorRequest; let writes = 0;
	manager.publicationEditorRequest = async (project, path, options) => {
		if (path.endsWith('/details')) { writes++; throw {reason: 'publication_draft_version_conflict', submittedDraftVersion: 4, currentDraftVersion: 5}; }
		return original(project, path, options);
	};
	assert.equal(await panel.saveChanges(), false);
	await panel.showStage('publish'); panel.updateLanguage();
	assert.equal(panel._conflict.currentDraftVersion, 5);
	assert.equal(panel.element.find('[name="label:de"]').val(), 'My local title');
	assert.equal(await panel.saveChanges(), false);
	assert.equal(writes, 1);
	gui.displayUserYesNoDialog = async () => false;
	await panel._refreshPublication(); assert.equal(panel._publication.draftVersion, 4);
	gui.displayUserYesNoDialog = async () => true;
	setSource({...publication('pub-a'), draftVersion: 5, text: {labels: {de: 'Other admin title'}}});
	await panel._refreshPublication();
	assert.equal(panel._publication.draftVersion, 5);
	assert.equal(panel.element.find('[name="label:de"]').val(), 'My local title');
	assert.equal(writes, 1, 'refresh never retries the stale write');
	manager.publicationEditorRequest = original;
	assert.equal(await panel.saveChanges(), true);
});

test('exact preview explicitly uses saved source, preserves unsaved editors and honours cancellation/context changes', async context => {
	const {panel, gui, requests, type} = harness(context);
	await panel.showStage('publish');
	type('[name="label:de"]', 'Not yet saved');
	gui.hasUnsavedWork = () => true;
	await panel._createPreview();
	assert.equal(requests.some(request => request.path.endsWith('/preview')), false);
	gui.displayUserYesNoDialog = async () => true;
	await panel._createPreview();
	assert.equal(requests.filter(request => request.path.endsWith('/preview')).length, 1);
	assert.equal(panel.hasChanges(), true);
	assert.equal(panel.element.find('[name="label:de"]').val(), 'Not yet saved');
	assert.equal(requests.some(request => request.path.endsWith('/details')), false);
	const prompt = deferred(); gui.displayUserYesNoDialog = () => prompt.promise;
	const pending = panel._createPreview();
	panel.setProject({id: 2}); await panel.waitForPendingChanges();
	prompt.resolve(true); await pending;
	assert.equal(requests.filter(request => request.path.endsWith('/preview')).length, 1);
	for (const locale of ['de', 'en']) {
		setUILocale(locale, {persist: false});
		for (const key of ['publication.unsaved.question', 'publication.unsaved.reload', 'publication.publish.savedSourceQuestion']) assert.notEqual(t(key), key);
	}
});

test('export overview and jobs ignore stale project responses and do not poll into the replacement project', async () => {
	const panel = Object.create(ExportPanel.prototype);
	panel._project = {id: 1}; panel._projectGeneration = 1;
	const overview = deferred(), jobs = deferred(), advance = deferred();
	let lists = 0;
	panel._getEditorRuntime = () => ({manager: {
		getPublicationExportOverview: () => overview.promise,
		getAsyncExportJobs: () => { lists++; return jobs.promise; },
		advanceAsyncExportJob: () => advance.promise
	}});
	panel._setLoading = value => { panel._loading = value; };
	panel._applyOverview = () => assert.fail('stale overview');
	panel._render = panel._renderExportJobs = panel._scheduleExportJobPoll = panel._clearExportJobPoll = () => {};
	panel._handleError = panel._setExportJobNotice = () => assert.fail('stale error');
	const load = panel.reloadOverview(); const list = panel.refreshExportJobs();
	panel._project = {id: 2}; panel._projectGeneration++;
	panel._loading = panel._exportJobsLoading = false;
	panel._exportJobs = [{id: 'project-b-job', canCancel: true}];
	const polling = panel._pollExportJobs();
	overview.resolve({groups: ['old']}); jobs.resolve([{id: 'old'}]);
	await load; await list;
	assert.equal(panel._exportJobsLoading, true, 'old finally does not release current poll');
	assert.equal(panel._exportJobs[0].id, 'project-b-job');
	panel._project = {id: 3}; panel._projectGeneration++;
	advance.resolve({id: 'project-b-job'}); await polling;
	assert.equal(lists, 1, 'old poll never issues a list for the new project');
});
