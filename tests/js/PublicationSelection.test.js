import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {JSDOM} from 'jsdom';
import test from 'node:test';
import YLExportSettingsPanel from '../../public/js/gui/settings/YLExportSettingsPanel.js';
import YLServiceManager from '../../public/js/YLServiceManager.js';
import {initializeLocalization, setUILocale} from '../../public/js/util/Localization.js';

const root = new URL('../../', import.meta.url);
for (const [label, script, args] of [
	['selection resolves only local dependencies and terminates safely on cycles', 'legacy_publication_selection.php', []],
	['real direct/queued ZIPs exclude unrelated images and preserve their legacy fallback', 'legacy_publication_export_contract.php', ['--selection']]
]) {
	test(label, () => {
		const result = spawnSync('php', ['tests/php/' + script, ...args], {cwd: root, encoding: 'utf8', timeout: 60000});
		assert.equal(result.status, 0, result.stderr || result.stdout);
		const output = JSON.parse(result.stdout);
		for (const [name, passed] of Object.entries(output.checks || output)) assert.equal(passed, true, name);
	});
}

test('selection control is localized, opt-in to full content, locked during export and reset on project change', t => {
	const dom = new JSDOM('<!doctype html><body></body>', {url: 'https://example.test/', runScripts: 'outside-only'});
	t.after(() => dom.window.close());
	dom.window.eval(readFileSync(new URL('public/libs/jquery.min.js', root), 'utf8'));
	Object.assign(globalThis, {window: dom.window, document: dom.window.document, $: dom.window.jQuery, File: dom.window.File});
	initializeLocalization({storage: null, navigatorObject: {languages: ['de']}, documentObject: null});
	const panel = new YLExportSettingsPanel();
	document.body.append(panel.element[0]);
	panel._project = {id: 1}; panel._overviewLoaded = true;
	panel._canEdit = () => true; panel._canAdmin = () => false;
	panel._updateButtons();
	const checkbox = panel.element.find('.export-include-unselected');
	assert.equal(checkbox.prop('checked'), false);
	assert.equal(panel._buildExportPayload().contentScope, 'selection');
	assert.match(checkbox.closest('label').text(), /nicht ausgewählte/);
	checkbox.prop('checked', true).trigger('change');
	assert.equal(panel._buildExportPayload().contentScope, 'project');
	setUILocale('en', {persist: false}); panel.updateLanguage();
	assert.match(checkbox.closest('label').text(), /unselected project content/);
	assert.equal(checkbox.prop('checked'), true);
	assert.equal(panel._buildExportPayload().contentScope, 'project');
	panel._busy = true; panel._updateButtons();
	assert.equal(checkbox.prop('disabled'), true);
	panel.reloadOverview = async () => {}; panel.refreshExportJobs = async () => {};
	panel.setProject({id: 2});
	assert.equal(checkbox.prop('checked'), false);
	assert.equal(panel._buildExportPayload().contentScope, 'selection');
});

test('both service-manager download paths transmit the explicit scope while old callers can omit it', async () => {
	const manager = Object.create(YLServiceManager.prototype);
	manager._state = 2; manager.requestHeaders = () => ({});
	manager._buildLegacyUrl = route => '/api/legacy/' + route;
	const received = [];
	globalThis.jQuery = {ajax(options) {
		received.push(JSON.parse(options.data));
		return {done(callback) {callback({}, '', {getResponseHeader: () => null}); return this;}, fail() {return this;}};
	}};
	manager._requestAsyncExportJob = async (url, method, payload) => {received.push(payload); return {};};
	await manager.exportPublicationPackage(1, {contentScope: 'selection'});
	await manager.createAsyncPublicationExportJob(1, {contentScope: 'project'});
	await manager.exportPublicationPackage(1);
	assert.equal(received[0].contentScope, 'selection');
	assert.equal(received[1].contentScope, 'project');
	assert.equal(Object.hasOwn(received[2], 'contentScope'), false);
});
