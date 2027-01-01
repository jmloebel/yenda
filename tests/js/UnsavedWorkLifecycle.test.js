import assert from 'node:assert/strict';
import test from 'node:test';
import YLEditorGUI from '../../public/js/gui/YLEditorGUI.js';
import YLComponent from '../../public/js/components/YLComponent.js';
import YLLayerEditor from '../../public/js/components/YLLayerEditor.js';

function fixture(t, components = [], perspectives = []) {
	const previous = globalThis.YLEditor;
	t.after(() => { globalThis.YLEditor = previous; });
	const events = [];
	const gui = Object.create(YLEditorGUI.prototype);
	Object.assign(gui, {
		_ui: {perspectives: new Map(perspectives.map((value, index) => [index, value]))}, _components: components,
		_projectActivationQueue: Promise.resolve(),
		persistEditWorkspaceNow: () => events.push('snapshot'),
		_advanceProjectContext: () => events.push('advance'),
		closeAllComponents: async force => { assert.equal(force, true); events.push('dispose'); },
		promptLogin: () => events.push('login'), reportError: () => events.push('error')
	});
	globalThis.YLEditor = {manager: {logout: async () => events.push('logout')}};
	return {gui, events};
}

test('logout asks hidden and minimized components before changing any session or window state', async t => {
	let asked = 0;
	const {gui, events} = fixture(t, [{requestClose: async () => { asked++; return false; }}]);
	assert.equal(await gui.tryLogoutAndExit(), false);
	assert.equal(asked, 1);
	assert.deepEqual(events, []);
	assert.equal(gui._components.length, 1);
});

test('a later refusal or failed save leaves all windows open, including earlier consenting windows', async t => {
	const {gui, events} = fixture(t, [
		{requestClose: async () => { events.push('saved first'); return true; }},
		{requestClose: async () => false}
	]);
	assert.equal(await gui.tryLogoutAndExit(), false);
	assert.deepEqual(events, ['saved first']);
	gui._components[1].requestClose = async () => { throw new Error('save failed'); };
	assert.equal(await gui.tryLogoutAndExit(), false);
	assert.deepEqual(events, ['saved first', 'saved first', 'error']);
	assert.equal(gui._logoutPromise, null);
});

test('hidden settings/profile owners can cancel logout and successful consent precedes teardown', async t => {
	const {gui, events} = fixture(t, [{requestClose: async () => { events.push('component consent'); return true; }}], [
		{requestClose: async () => false}
	]);
	assert.equal(await gui.tryLogoutAndExit(), false);
	assert.deepEqual(events, []);
	gui._ui.perspectives.clear();
	assert.equal(await gui.tryLogoutAndExit(), true);
	assert.deepEqual(events, ['component consent', 'snapshot', 'advance', 'dispose', 'logout', 'login']);
});

test('repeated logout shares one decision and project activation cannot race it', async t => {
	let resolve;
	const {gui, events} = fixture(t, [{requestClose: () => new Promise(done => { resolve = done; })}]);
	const first = gui.tryLogoutAndExit();
	assert.equal(gui.tryLogoutAndExit(), first);
	assert.equal(await gui.activateProject({id: 2}), false);
	await Promise.resolve();
	resolve(true);
	assert.equal(await first, true);
	assert.equal(events.filter(value => value === 'logout').length, 1);
});

test('unload warning covers view drafts, pending saves, polygon-only edits and profile drafts', t => {
	const component = Object.create(YLComponent.prototype);
	component._views = [{hasChanges: () => false}, {hasChanges: () => true}];
	const {gui} = fixture(t, [component]);
	assert.equal(gui.hasUnsavedWork(), true);
	component._views = [];
	assert.equal(gui.hasUnsavedWork(), false);
	component._savePromise = Promise.resolve();
	assert.equal(gui.hasUnsavedWork(), true);
	component._savePromise = null;
	const layer = Object.create(YLLayerEditor.prototype);
	layer._views = [];
	layer._getCurrentLayerChangeState = () => ({hasPolygonChanges: true});
	gui._components = [layer];
	assert.equal(gui.hasUnsavedWork(), true);
	gui._components = [];
	gui._ui.perspectives.set('profile', {hasUnsavedChanges: () => true});
	assert.equal(gui.hasUnsavedWork(), true);
	gui._ui.perspectives.set('profile', {hasChanges: () => { throw new Error('detached'); }});
	assert.equal(gui.hasUnsavedWork(), true);
});

test('beforeunload requests a native warning only for dirty work and stores navigation only', t => {
	const previousWindow = globalThis.window;
	const previousDocument = globalThis.document;
	t.after(() => { globalThis.window = previousWindow; globalThis.document = previousDocument; });
	const listeners = new Map();
	globalThis.window = {addEventListener: (name, fn) => listeners.set(name, fn)};
	globalThis.document = {addEventListener() {}};
	const {gui, events} = fixture(t);
	gui._bindWorkspacePersistenceLifecycle();
	let warned = false;
	const event = {preventDefault() { warned = true; }};
	listeners.get('beforeunload')(event);
	assert.equal(warned, false);
	gui._components = [{hasUnsavedChanges: () => true}];
	listeners.get('beforeunload')(event);
	assert.equal(warned, true);
	assert.equal(event.returnValue, '');
	assert.deepEqual(events, ['snapshot', 'snapshot']);
});
