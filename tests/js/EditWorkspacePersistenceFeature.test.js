import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import test from 'node:test';
import {JSDOM} from 'jsdom';
import YLEditorGUI from '../../public/js/gui/YLEditorGUI.js';
import YLComponent from '../../public/js/components/YLComponent.js';

import {
	EDIT_WORKSPACE_MAX_WINDOWS,
	createEditWorkspaceSnapshot,
	fitEditWorkspaceFrameToBounds,
	getEditWorkspaceStorageKey,
	normalizeEditWorkspaceSnapshot,
	readEditWorkspaceSnapshot,
	writeEditWorkspaceSnapshot
} from '../../public/js/util/EditWorkspacePersistence.js';

const repositoryRoot = fileURLToPath(new URL('../../', import.meta.url));

class MemoryStorage {
	constructor() {
		this.values = new Map();
	}

	getItem(key) {
		return this.values.has(key) ? this.values.get(key) : null;
	}

	setItem(key, value) {
		this.values.set(key, String(value));
	}
}

test('workspace snapshots are isolated by user and project and round-trip safe state', () => {
	let storage = new MemoryStorage();
	let snapshot = createEditWorkspaceSnapshot([{
		type: 'object-editor',
		state: {baseID: 41, contentID: 52},
		frame: {x: 25, y: 30, width: 800, height: 620, maximized: false, minimized: false, metadataVisible: true}
	}], 0, 123456);

	assert.notEqual(getEditWorkspaceStorageKey(7, 2), getEditWorkspaceStorageKey(8, 2));
	assert.notEqual(getEditWorkspaceStorageKey(7, 2), getEditWorkspaceStorageKey(7, 3));
	assert.equal(writeEditWorkspaceSnapshot(storage, 7, 2, snapshot), true);
	assert.deepEqual(readEditWorkspaceSnapshot(storage, 7, 2), snapshot);
	assert.equal(readEditWorkspaceSnapshot(storage, 8, 2), null);
});

test('search workspace safely retains pagination and faceted navigation without research content drafts', () => {
	let normalized = normalizeEditWorkspaceSnapshot({
		schemaVersion: 1,
		windows: [{
			type: 'search',
			state: {
				simpleQuery: 'scarab', fieldQuery: '', field: 'HIBase.title', language: 'de',
				action: 'simpleSearch', executed: true, page: 3,
				filters: {types: ['HIObject', 'Unknown'], groups: [4, -1], tags: [8, 8]},
				results: [{title: 'must not persist'}]
			},
			frame: {width: 900, height: 600}
		}]
	});
	assert.deepEqual(normalized.windows[0].state, {
		simpleQuery: 'scarab', fieldQuery: '', field: 'HIBase.title', language: 'de',
		action: 'simpleSearch', executed: true, page: 3,
		filters: {types: ['HIObject'], groups: [4], tags: [8]}
	});
	assert.doesNotMatch(JSON.stringify(normalized), /must not persist|results/);
});

test('snapshot normalization allowlists navigation state and excludes edits and unknown windows', () => {
	let normalized = normalizeEditWorkspaceSnapshot({
		schemaVersion: 1,
		savedAt: 20,
		activeWindow: 1,
		windows: [{
			type: 'layer-editor',
			state: {
				viewID: 10,
				layerID: 11,
				metadataDraft: {title: 'must not persist'},
				polygonEdits: [{lat: 1, lng: 2}]
			},
			frame: {x: -5, y: 8, width: 900, height: 700, arbitrary: 'removed'},
			secret: 'removed'
		}, {
			type: 'unknown-editor',
			state: {baseID: 99}
		}]
	});

	assert.deepEqual(normalized.windows, [{
		type: 'layer-editor',
		state: {viewID: 10, layerID: 11},
		frame: {
			x: 0,
			y: 8,
			width: 900,
			height: 700,
			minimized: false,
			maximized: false,
			metadataVisible: true
		}
	}]);
	assert.equal(JSON.stringify(normalized).includes('metadataDraft'), false);
	assert.equal(JSON.stringify(normalized).includes('polygonEdits'), false);
	assert.equal(normalized.activeWindow, 0);
});

test('workspace persistence caps restore work and fails silently when storage is unavailable', () => {
	let windows = Array.from({length: EDIT_WORKSPACE_MAX_WINDOWS + 5}, (value, index) => ({
		type: 'group-browser',
		state: {groupID: index + 1},
		frame: {x: index, y: index, width: 400, height: 300}
	}));
	let normalized = createEditWorkspaceSnapshot(windows, windows.length - 1, 50);
	assert.equal(normalized.windows.length, EDIT_WORKSPACE_MAX_WINDOWS);
	assert.equal(normalized.windows[0].state.groupID, 6);
	assert.equal(createEditWorkspaceSnapshot(windows, 5, 50).activeWindow, 0);

	let brokenStorage = {
		getItem() { throw new Error('blocked'); },
		setItem() { throw new Error('quota'); }
	};
	assert.equal(readEditWorkspaceSnapshot(brokenStorage, 1, 2), null);
	assert.equal(writeEditWorkspaceSnapshot(brokenStorage, 1, 2, normalized), false);
});

test('restored geometry remains usable after the browser viewport changes', () => {
	assert.deepEqual(fitEditWorkspaceFrameToBounds({
		x: 900,
		y: 700,
		width: 1000,
		height: 800,
		minimized: true,
		maximized: false,
		metadataVisible: false
	}, {width: 720, height: 500}), {
		x: 0,
		y: 0,
		width: 720,
		height: 500,
		minimized: true,
		maximized: false,
		metadataVisible: false
	});
});

test('edit-window lifecycle persists on navigation, project transitions and browser loss', () => {
	let guiSource = readFileSync(repositoryRoot + 'public/js/gui/YLEditorGUI.js', 'utf8');
	let componentSource = readFileSync(repositoryRoot + 'public/js/components/YLComponent.js', 'utf8');
	let groupSource = readFileSync(repositoryRoot + 'public/js/components/YLGroupBrowser.js', 'utf8');
	let objectSource = readFileSync(repositoryRoot + 'public/js/components/YLObjectEditor.js', 'utf8');
	let layerSource = readFileSync(repositoryRoot + 'public/js/components/YLLayerEditor.js', 'utf8');

	assert.match(guiSource, /addEventListener\('pagehide'/);
	assert.match(guiSource, /visibilitychange/);
	assert.match(guiSource, /persistEditWorkspaceNow\(\);\s*this\._workspacePersistencePaused = true/);
	assert.match(guiSource, /await this\.restoreEditWorkspace\(\)/);
	assert.match(guiSource, /Workspace restoration is deliberately best effort and never user-visible/);
	assert.match(guiSource, /dragstop\.ylworkspace resizestop\.ylworkspace/);
	assert.match(guiSource, /addEventListener\('resize', \(\) => this\.scheduleEditWorkspaceBoundsFit\(\)\)/);
	assert.match(guiSource, /perspectivename === 'edit' \) this\.fitEditWorkspaceToBounds\(\)/);
	assert.match(componentSource, /applyWorkspaceFrameState/);
	assert.match(componentSource, /fitWorkspaceFrameToBounds\(bounds=\{\}\)/);
	assert.match(groupSource, /return 'group-browser'/);
	assert.match(objectSource, /contentID:/);
	assert.match(layerSource, /layerID:/);
	assert.doesNotMatch(componentSource, /metadataDraft|polygonEdits/);
});

test('new oversized editor windows fit the workspace without replacing valid restored layouts', async () => {
	const dom = new JSDOM('<!doctype html><body></body>', {runScripts: 'outside-only'});
	dom.window.eval(readFileSync(repositoryRoot + 'public/libs/jquery.min.js', 'utf8'));
	const previous = {dollar: globalThis.$, editor: globalThis.YLEditor};
	globalThis.$ = dom.window.$;
	// Native interaction plugins are primitive boundaries; actual registration,
	// frame fitting, CSS dimensions, focus and restored state execute below.
	$.fn.draggable = $.fn.resizable = function() {return this;};
	const gui = Object.create(YLEditorGUI.prototype);
	gui._components = [];
	gui._ui = {editpane: $('<div style="width:800px;height:500px;padding-bottom:44px"></div>').appendTo(dom.window.document.body), taskbar: $('<ol></ol>')};
	gui.scheduleEditWorkspaceSave = () => true;
	gui.scrollTaskItemIntoView = () => {};
	globalThis.YLEditor = {gui};
	const component = (width, height) => {
		const value = new YLComponent('Test editor', 'Test editor');
		value._views = [{ui: $('<div></div>'), preferredDimensions: {width, height}, updateLanguage() {}}];
		value.initViews(); return value;
	};
	try {
		const large = component(1228, 760);
		assert.equal(gui.registerComponent(large), true);
		assert.deepEqual(large.getWorkspaceFrameState(), {x: 0, y: 0, width: 800, height: 500,
			minimized: false, maximized: false, metadataVisible: false});
		const small = component(300, 200);
		assert.equal(gui.registerComponent(small), true);
		assert.deepEqual(small.getSize(), {width: 300, height: 200});
		const frame = small.getWorkspaceFrameState();
		assert.ok(frame.x >= 0 && frame.y >= 0 && frame.x + frame.width <= 800 && frame.y + frame.height <= 500);
		const restored = component(1000, 760);
		const saved = {x: 45, y: 30, width: 350, height: 260, minimized: true, maximized: false, metadataVisible: false};
		assert.equal(gui.registerComponent(restored, {workspaceFrame: saved}), true);
		assert.deepEqual(restored.getWorkspaceFrameState(), saved);
		const count = gui._components.length;
		gui.registerComponent(large); assert.equal(gui._components.length, count);
		assert.equal(gui.registerComponent({}), false);
	} finally {
		await new Promise(resolve => setTimeout(resolve, 10));
		globalThis.$ = previous.dollar; globalThis.YLEditor = previous.editor; dom.window.close();
	}
});
