import assert from 'node:assert/strict';
import test from 'node:test';

import YLServiceManager from '../../public/js/YLServiceManager.js';
import YLComponent from '../../public/js/components/YLComponent.js';
import YLMessageTypes from '../../public/js/events/YLMessageTypes.js';
import YLEditorGUI from '../../public/js/gui/YLEditorGUI.js';
import YLSettingsPerspective from '../../public/js/gui/perspective/YLSettingsPerspective.js';
import YLProject from '../../public/js/model/YLProject.js';
import {
	createEditWorkspaceSnapshot,
	writeEditWorkspaceSnapshot
} from '../../public/js/util/EditWorkspacePersistence.js';
import {
	initializeLocalization,
	setUILocale,
	subscribeUILocale
} from '../../public/js/util/Localization.js';

const originalEditorRuntime = globalThis.YLEditor;

test.afterEach(() => {
	if ( originalEditorRuntime === undefined ) delete globalThis.YLEditor;
	else globalThis.YLEditor = originalEditorRuntime;
	initializeLocalization({storage: null, navigatorObject: {languages: ['de']}, documentObject: null});
});

function deferred() {
	let resolve;
	let reject;
	let promise = new Promise((resolvePromise, rejectPromise) => {
		resolve = resolvePromise;
		reject = rejectPromise;
	});
	return {promise, resolve, reject};
}

function createProject(id) {
	return new YLProject({
		id,
		defLang: {languageId: 'de'},
		languages: [{languageId: 'de'}],
		metadata: [],
		preferences: [],
		startObjectInfo: null,
		templates: [],
		quota: 0,
		used: 0,
		views: 0,
		lastChanged: 0
	});
}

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

test('UI locale listeners and GUI participants fail independently during an on-the-fly switch', () => {
	initializeLocalization({storage: null, navigatorObject: {languages: ['de']}, documentObject: null});
	let notifications = [];
	let originalConsoleError = console.error;
	console.error = () => {};
	let unsubscribeBroken = subscribeUILocale(() => { throw new Error('detached view'); });
	let unsubscribeHealthy = subscribeUILocale((locale) => notifications.push(locale));
	try {
		assert.equal(setUILocale('en', {persist: false}), true);
		assert.deepEqual(notifications, ['en']);

		let gui = Object.create(YLEditorGUI.prototype);
		let updated = 0;
		assert.equal(gui._updateLocalizedParticipant({updateLanguage() { throw new Error('closed component'); }}), false);
		assert.equal(gui._updateLocalizedParticipant({updateLanguage() { updated++; }}), true);
		assert.equal(updated, 1);
	} finally {
		unsubscribeBroken();
		unsubscribeHealthy();
		console.error = originalConsoleError;
	}
});

test('a workspace restore cannot register a window after its user/project generation changed', async () => {
	let storage = new MemoryStorage();
	writeEditWorkspaceSnapshot(storage, 7, 4, createEditWorkspaceSnapshot([{
		type: 'search',
		state: {},
		frame: {x: 20, y: 20, width: 500, height: 360}
	}], 0));

	let componentLoad = deferred();
	let context = {userID: 7, projectID: 4};
	let registrations = 0;
	let gui = {
		_workspaceStorage: storage,
		_workspaceRestoring: false,
		_workspaceRestoreRun: null,
		_projectContextGeneration: 3,
		_components: [],
		_getEditWorkspaceContext: () => ({...context}),
		_captureProjectContextToken: YLEditorGUI.prototype._captureProjectContextToken,
		_isProjectContextTokenCurrent: YLEditorGUI.prototype._isProjectContextTokenCurrent,
		_createComponentFromWorkspaceWindow: () => componentLoad.promise,
		registerComponent() { registrations++; },
		async deregisterComponent() { return true; },
		focusComponent() {},
		scheduleEditWorkspaceSave() { throw new Error('stale restore scheduled a write'); }
	};

	let restoration = YLEditorGUI.prototype.restoreEditWorkspace.call(gui);
	await Promise.resolve();
	context = {userID: 7, projectID: 5};
	YLEditorGUI.prototype._advanceProjectContext.call(gui);
	componentLoad.resolve({restoreWorkspaceState: async () => true});

	assert.deepEqual(await restoration, {found: true, hadWindows: true, restored: 0, cancelled: true});
	assert.equal(registrations, 0);
	assert.equal(gui._workspaceRestoring, false);
});

test('project activation requests execute serially instead of racing manager and workspace state', async () => {
	let firstActivation = deferred();
	let active = 0;
	let maximumActive = 0;
	let order = [];
	let gui = {
		_projectActivationQueue: Promise.resolve(),
		async _activateProjectNow(project) {
			active++;
			maximumActive = Math.max(maximumActive, active);
			order.push('start-'+project.id);
			if ( project.id === 1 ) await firstActivation.promise;
			order.push('end-'+project.id);
			active--;
			return true;
		}
	};

	let first = YLEditorGUI.prototype.activateProject.call(gui, {id: 1});
	let second = YLEditorGUI.prototype.activateProject.call(gui, {id: 2});
	await Promise.resolve();
	assert.deepEqual(order, ['start-1']);
	firstActivation.resolve();
	assert.deepEqual(await Promise.all([first, second]), [true, true]);
	assert.equal(maximumActive, 1);
	assert.deepEqual(order, ['start-1', 'end-1', 'start-2', 'end-2']);
});

test('failed service project initialization restores the complete previous manager context', async () => {
	let oldProject = createProject(4);
	let nextProject = createProject(5);
	let oldImport = {id: 41};
	let oldTrash = {id: 42};
	let manager = Object.create(YLServiceManager.prototype);
	Object.assign(manager, {
		_state: 2,
		_project: oldProject,
		_role: 'ADMIN',
		_importGroup: oldImport,
		_trashGroup: oldTrash,
		_projectColors: ['#112233'],
		_projectPolygons: ['legacy-polygon'],
		_projectRoles: new Map([[4, 'ADMIN']]),
		_thumbnailCache: new Map([['old', 'thumbnail']]),
		IN_PROJECT: 2,
		_invalidateProjectUserCache() {},
		async refreshCurrentRole() { return 'USER'; },
		async getImportGroup() { throw new Error('offline while loading import group'); }
	});

	await assert.rejects(() => manager.setProject(nextProject), /offline/);
	assert.equal(manager._state, 2);
	assert.equal(manager._project, oldProject);
	assert.equal(manager._role, 'ADMIN');
	assert.equal(manager._importGroup, oldImport);
	assert.equal(manager._trashGroup, oldTrash);
	assert.deepEqual(manager._projectColors, ['#112233']);
	assert.deepEqual(manager._projectPolygons, ['legacy-polygon']);
	assert.deepEqual(Array.from(manager._projectRoles), [[4, 'ADMIN']]);
});

test('message and notification propagation remain inside the active project and registered windows', () => {
	let received = [];
	let sender = Object.create(YLComponent.prototype);
	let receiver = Object.create(YLComponent.prototype);
	receiver.receiveMessage = (message, base) => received.push(['component', message, base]);
	let perspective = {receiveMessage: (message, base) => received.push(['perspective', message, base])};
	let gui = {
		_components: [sender, receiver],
		_ui: {perspectives: new Map([['edit', perspective]])},
		_getEditWorkspaceContext: () => ({userID: 7, projectID: 4}),
		_getMessageProjectID: YLEditorGUI.prototype._getMessageProjectID,
		_deliverMessage: YLEditorGUI.prototype._deliverMessage,
		refreshRuntimeAccessState() { received.push(['access']); }
	};

	assert.equal(YLEditorGUI.prototype.sendMessage.call(gui, YLMessageTypes.ENTITY_CHANGED, {id: 8, projectID: 5}, sender), false);
	assert.deepEqual(received, []);
	assert.equal(YLEditorGUI.prototype.sendMessage.call(gui, YLMessageTypes.ENTITY_CHANGED, {id: 9, projectID: 4}, sender), true);
	assert.deepEqual(received.map((entry) => entry[0]), ['component', 'perspective']);

	received.length = 0;
	let staleSender = Object.create(YLComponent.prototype);
	assert.equal(YLEditorGUI.prototype.sendMessage.call(gui, YLMessageTypes.PREFERENCE_MODIFIED, null, staleSender), false);
	assert.deepEqual(received, []);

	let triggered = [];
	let displayed = [];
	globalThis.YLEditor = {
		manager: {state: 2, IN_PROJECT: 2, getProject: () => ({id: 4})}
	};
	let notificationGUI = {
		ui: {trigger: (...args) => triggered.push(args)},
		displayNotification: (notification) => displayed.push(notification)
	};
	YLEditorGUI.prototype.dispatchNotification.call(notificationGUI, {message: 'entity-updated', projectID: 5});
	YLEditorGUI.prototype.dispatchNotification.call(notificationGUI, {message: 'entity-updated', projectID: 4});
	assert.equal(triggered.length, 1);
	assert.equal(displayed.length, 1);
});

test('role refresh updates project badges, settings and all surviving components without one failure blocking the rest', () => {
	let project = {id: 4};
	let projectRoles = [];
	let settingsRefreshes = 0;
	let healthyRefreshes = 0;
	let originalConsoleError = console.error;
	console.error = () => {};
	let gui = {
		_components: [{refreshRuntimeState() { throw new Error('closing'); }}, {refreshRuntimeState() { healthyRefreshes++; }}],
		_logRuntimeRefreshError: YLEditorGUI.prototype._logRuntimeRefreshError,
		_getEditorRuntime: () => ({manager: {
			state: 2,
			IN_PROJECT: 2,
			getProject: () => project,
			getCurrentRole: () => 'GUEST'
		}}),
		getPerspective(name) {
			if ( name === 'projects' ) return {setProjectRole: (value, role) => projectRoles.push([value, role])};
			if ( name === 'settings' ) return {refreshProjectState: () => { settingsRefreshes++; }};
			return null;
		}
	};
	try {
		assert.equal(YLEditorGUI.prototype.refreshRuntimeAccessState.call(gui), true);
	} finally {
		console.error = originalConsoleError;
	}
	assert.deepEqual(projectRoles, [[project, 'GUEST']]);
	assert.equal(settingsRefreshes, 1);
	assert.equal(healthyRefreshes, 1);
});

test('a revoked project assignment stores navigation state, closes the workspace and returns to project selection', async () => {
	let events = [];
	let dialogs = [];
	globalThis.YLEditor = {
		manager: {
			leaveProject() { events.push('leave-project'); return true; }
		}
	};
	let gui = {
		_projectContextGeneration: 5,
		_workspaceRestoreRun: Symbol('restore'),
		_workspaceRestoring: true,
		_workspacePersistencePaused: false,
		_ui: {notificationpane: {empty() { events.push('clear-notifications'); }}},
		persistEditWorkspaceNow() { events.push('persist-workspace'); },
		_advanceProjectContext: YLEditorGUI.prototype._advanceProjectContext,
		async closeAllComponents(force) { events.push(['close-components', force]); return true; },
		getPerspective(name) {
			if ( name === 'preview' ) return {clearProject() { events.push('clear-preview'); }};
			return null;
		},
		_setProjectState(value) { events.push(['project-state', value]); },
		updateProjectTitle() { events.push('update-title'); },
		showPerspective(name) { events.push(['show-perspective', name]); },
		displayInfoDialog(title, detail) { dialogs.push({title, detail}); }
	};

	await YLEditorGUI.prototype._leaveLostProjectContext.call(gui, createProject(4));
	assert.deepEqual(events.slice(0, 3), ['persist-workspace', ['close-components', true], 'leave-project']);
	assert.equal(gui._projectContextGeneration, 6);
	assert.equal(gui._workspacePersistencePaused, false);
	assert.equal(gui._workspaceRestoring, false);
	assert.equal(events.some((event) => Array.isArray(event) && event[0] === 'show-perspective' && event[1] === 'projects'), true);
	assert.equal(dialogs.length, 1);
	assert.match(dialogs[0].title, /Projektzugriff/);
});

test('project-user broadcasts refresh both membership data and settings access sections', () => {
	let membershipMessages = 0;
	let runtimeRefreshes = 0;
	let perspective = {
		_projectUsersSettingsPanel: {handleMessage() { membershipMessages++; }},
		refreshProjectState() { runtimeRefreshes++; }
	};
	YLSettingsPerspective.prototype.receiveMessage.call(perspective, YLMessageTypes.PROJECT_USERS_CHANGED, {id: 4});
	assert.equal(membershipMessages, 1);
	assert.equal(runtimeRefreshes, 1);
});
