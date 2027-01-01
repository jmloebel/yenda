import assert from 'node:assert/strict';
import test from 'node:test';
import {createProjectOperationScope, ProjectContextChangedError} from '../../public/js/util/ProjectOperationScope.js';
import {executePeTALImport} from '../../public/js/util/PeTALImportExecutor.js';
import {buildPeTALProjectXMLExport} from '../../public/js/util/PeTALExportBuilder.js';
import YLExportSettingsPanel from '../../public/js/gui/settings/YLExportSettingsPanel.js';
import YLEditorGUI from '../../public/js/gui/YLEditorGUI.js';
import YLServiceManager from '../../public/js/YLServiceManager.js';
import InMemoryPeTALManager from './helpers/InMemoryPeTALManager.js';
import {installBrowserDOMGlobals} from './helpers/browserDOM.js';
import {publicationDOM} from './helpers/publication-dom.js';
import {XML_IMPORT_FORMATS} from '../../public/js/util/XMLImportInspector.js';
import {setUILocale, t} from '../../public/js/util/Localization.js';

installBrowserDOMGlobals();
const inspection = {isValid: true, detectedFormat: XML_IMPORT_FORMATS.PETAL_3_0_XML};
const xmlText = '<PeTAL><group id="G1" type="regular"/><group id="G2" type="regular"/></PeTAL>';
function deferred() {
	let resolve;
	const promise = new Promise(done => { resolve = done; });
	return {promise, resolve};
}

test('import never creates a second group in another project after a mid-request switch', async () => {
	const manager = new InMemoryPeTALManager({projectID: 1});
	const project = manager.getProject();
	const destinations = [];
	const create = manager.createGroup.bind(manager);
	manager.createGroup = async uuid => {
		destinations.push(manager.getProject().id);
		const group = await create(uuid);
		manager._project = {...manager._project, id: 2};
		return group;
	};
	await assert.rejects(executePeTALImport({manager, project, xmlText, inspection}), ProjectContextChangedError);
	assert.deepEqual(destinations, [1]);
	assert.equal(manager.getProject().id, 2);
});

test('scope rejects initial mismatch, late responses, changed user and stale generations', async () => {
	let project = {id: 1}, user = {id: 7}, generation = 1;
	let calls = 0;
	const response = deferred();
	const manager = {getProject: () => project, getCurrentUser: () => user, createGroup: () => { calls++; return response.promise; }};
	assert.throws(() => createProjectOperationScope(manager, {id: 2}), ProjectContextChangedError);
	const scope = createProjectOperationScope(manager, project, {isCurrent: () => generation === 1});
	const pending = scope.manager.createGroup();
	project = {id: 2}; response.resolve({id: 12});
	await assert.rejects(pending, ProjectContextChangedError);
	assert.throws(() => scope.manager.createGroup(), ProjectContextChangedError);
	assert.equal(calls, 1);
	project = {id: 1}; user = {id: 8};
	assert.throws(scope.assertCurrent, ProjectContextChangedError);
	user = {id: 7}; generation++;
	assert.throws(scope.assertCurrent, ProjectContextChangedError);
});

test('late service project refresh cannot reactivate the previous project', async () => {
	const source = new InMemoryPeTALManager({projectID: 1}).getProject();
	const response = deferred();
	const manager = Object.create(YLServiceManager.prototype);
	let activations = 0;
	Object.assign(manager, {_project: source, getProjects: () => response.promise, setProject: async () => activations++});
	const pending = manager.refreshCurrentProject();
	manager._project = {...source, id: 2};
	response.resolve([source]);
	assert.equal(await pending, null);
	assert.equal(activations, 0);
	assert.equal(manager._project.id, 2);
});

function panelFixture() {
	const manager = new InMemoryPeTALManager({projectID: 1});
	const panel = Object.create(YLExportSettingsPanel.prototype);
	const calls = {released: 0, errors: 0, messages: [], writes: 0};
	const originalCreate = manager.createGroup.bind(manager);
	manager.createGroup = async uuid => { calls.writes++; return originalCreate(uuid); };
	const gui = {
		saveAllOpenWork: async () => true,
		beginProjectOperation: () => ({release: () => calls.released++}),
		displayInfoDialog: (_title, message) => calls.messages.push(message)
	};
	Object.assign(panel, {
		_project: manager.getProject(), _importXMLFile: new File([xmlText], 'original.xml'),
		_importCompanionFiles: [], _importInspection: inspection, _projectGeneration: 0,
		_getEditorRuntime: () => ({manager, gui}), _canAdmin: () => true,
		_setImportBusy(value) { this._importBusy = value; }, _renderImportState() {},
		_updateButtons() {},
		_readSelectedXMLFile: async file => file.text(),
		_inspectProjectImportState: async () => ({available: true}), reloadOverview: async () => {},
		_buildImportExecutionDialogMessage: () => 'complete', _handleError: () => calls.errors++
	});
	return {panel, manager, gui, calls};
}

test('a delayed XML file read cannot retarget the import to the newly selected project', async () => {
	const {panel, manager, calls} = panelFixture();
	const read = deferred(), started = deferred();
	panel._readSelectedXMLFile = () => { started.resolve(); return read.promise; };
	const pending = panel.executeImportSelection();
	await started.promise;
	panel._project = manager._project = {...manager._project, id: 2};
	panel._projectGeneration++;
	panel._importXMLFile = new File(['<PeTAL/>'], 'other.xml');
	read.resolve(xmlText);
	assert.equal(await pending, false);
	assert.equal(calls.writes, 0);
	assert.equal(calls.released, 1);
	assert.equal(calls.messages.length, 1);
	assert.equal(panel._importExecution, undefined);
});

test('a successful import stays in its captured project and releases the operation guard', async () => {
	const {panel, calls} = panelFixture();
	assert.equal(await panel.executeImportSelection(), true);
	assert.equal(calls.writes, 2);
	assert.equal(panel._importExecution.xmlFileName, 'original.xml');
	assert.equal(calls.released, 1);
	assert.equal(panel._importBusy, false);
	assert.equal(panel._importRun, null);
});

test('only a change after the last check asks for a new one, not the import itself', async context => {
	const dom = publicationDOM(), previous = globalThis.$;
	globalThis.$ = dom.window.jQuery;
	context.after(() => { globalThis.$ = previous; dom.window.close(); setUILocale('de', {persist: false}); });
	setUILocale('en', {persist: false});
	const {panel} = panelFixture();
	// Use the panel's own drawing code.
	delete panel._renderImportState;
	delete panel._setImportBusy;
	panel._renderSummary = () => {};
	panel._ui = Object.fromEntries(['importFormat', 'importPermissionPill', 'importSelection', 'importResults', 'importStatus']
		.map(name => [name, $('<div></div>')]));
	const asksForCheck = () => panel._ui.importResults.text().includes(t('export.import.issue.projectChanged'));

	panel.markStale();
	assert.equal(asksForCheck(), true, 'project changed between check and import');

	panel._importInspectionStale = false;
	assert.equal(await panel.executeImportSelection(), true);
	assert.equal(panel._ui.importStatus.text(), t('export.import.status.completed'));
	assert.equal(asksForCheck(), false, 'import finished');
	assert.equal(panel._canExecuteImport(), false, 'a second import still needs a new check');

	await panel.analyzeImportSelection();
	assert.equal(asksForCheck(), false, 'checked again');
	panel.markStale();
	assert.equal(asksForCheck(), true, 'project changed after the new check');
});

test('a changed file during the save decision stops safely without leaving the panel busy', async () => {
	const {panel, gui, calls} = panelFixture();
	const decision = deferred(), started = deferred();
	gui.saveAllOpenWork = () => { started.resolve(); return decision.promise; };
	const pending = panel.executeImportSelection();
	await started.promise;
	panel._importXMLFile = new File(['<PeTAL/>'], 'replacement.xml');
	decision.resolve(true);
	assert.equal(await pending, false);
	assert.equal(calls.writes, 0);
	assert.equal(panel._importBusy, false);
	assert.equal(calls.released, 1);
});

test('cancelled save and failed file reads release the guard without writes', async () => {
	for (const mode of ['cancel', 'read-error']) {
		const {panel, gui, calls} = panelFixture();
		if (mode === 'cancel') gui.saveAllOpenWork = async () => false;
		else panel._readSelectedXMLFile = async () => { throw new Error('unreadable'); };
		assert.equal(await panel.executeImportSelection(), false);
		assert.equal(calls.writes, 0);
		assert.equal(calls.released, 1);
		assert.equal(panel._importBusy, false);
	}
});

test('operation guard blocks project activation/logout and warns on unload, but releases cleanly', async () => {
	const gui = Object.create(YLEditorGUI.prototype);
	let messages = 0;
	Object.assign(gui, {_projectActivationQueue: Promise.resolve(), displayInfoDialog: () => messages++, reportError: error => { throw error; }});
	const lease = gui.beginProjectOperation();
	assert.ok(lease);
	assert.equal(gui.hasUnsavedWork(), true);
	assert.equal(await gui.activateProject({id: 2}), false);
	assert.equal(await gui.tryLogoutAndExit(), false);
	assert.equal(gui.beginProjectOperation(), null);
	assert.equal(messages, 3);
	lease.release(); lease.release();
	assert.equal(gui.hasUnsavedWork(), false);
	gui._projectActivationInProgress = true;
	assert.equal(gui.beginProjectOperation(), null);
});

test('PeTAL export refuses mismatched source projects and context feedback is localized', async () => {
	const manager = new InMemoryPeTALManager({projectID: 1});
	await assert.rejects(buildPeTALProjectXMLExport({manager, project: {...manager.getProject(), id: 2}}), ProjectContextChangedError);
	for (const locale of ['en', 'de']) {
		setUILocale(locale, {persist: false});
		for (const key of ['title', 'busy', 'contextChanged']) assert.notEqual(t('export.operation.' + key), 'export.operation.' + key);
	}
	setUILocale('de', {persist: false});
});
