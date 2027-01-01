import assert from 'node:assert/strict';
import test from 'node:test';

import YLGenericMetadataEditor from '../../public/js/components/YLGenericMetadataEditor.js';
import YLLightTableEditor from '../../public/js/components/YLLightTableEditor.js';
import YLTagExplorer from '../../public/js/components/YLTagExplorer.js';
import YLMessageTypes from '../../public/js/events/YLMessageTypes.js';
import YLPreferenceSettingsPanel from '../../public/js/gui/settings/YLPreferenceSettingsPanel.js';
import YLProjectSettingsPanel from '../../public/js/gui/settings/YLProjectSettingsPanel.js';
import YLTemplateSettingsPanel from '../../public/js/gui/settings/YLTemplateSettingsPanel.js';
import YLSettingsPerspective from '../../public/js/gui/perspective/YLSettingsPerspective.js';
import YLUserPerspective from '../../public/js/gui/perspective/YLUserPerspective.js';
import GroupPropertyEditorView from '../../public/js/gui/views/GroupPropertyEditorView.js';
import YLText from '../../public/js/model/YLText.js';
import YLURL from '../../public/js/model/YLURL.js';
import YLLightTable from '../../public/js/model/YLLightTable.js';

const originalEditorRuntime = globalThis.YLEditor;

test.afterEach(() => {
	if ( originalEditorRuntime === undefined ) delete globalThis.YLEditor;
	else globalThis.YLEditor = originalEditorRuntime;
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

function metadataRecord(value='saved') {
	return {
		model: {
			id: 11,
			language: 'de',
			contents: [{id: 12, key: 'HIBase.title', value}]
		}
	};
}

function metadataEditorView(records, syncDraft, state) {
	return {
		hasChanges: () => state.dirty,
		getMetadata: () => records,
		syncChanges: () => {
			syncDraft();
			state.dirty = false;
		},
		markChangesPending: () => { state.dirty = true; },
		resetChanges: () => { state.dirty = false; },
		updateUI: () => { state.renderCount += 1; }
	};
}

test('text and URL saves are single-flight, await navigation and keep rejected drafts retryable', async () => {
	let pending = deferred();
	let updateCalls = 0;
	let messages = [];
	globalThis.YLEditor = {
		manager: {
			updateURL: () => {
				updateCalls += 1;
				return pending.promise;
			},
			updateFlexMetadataRecords: async () => true
		},
		gui: {
			checkEditAbility: () => true,
			displayUserChoiceDialog: async () => 1,
			reportError: () => {},
			sendMessage: (message, base) => messages.push([message, base.id])
		}
	};

	let url = new YLURL({id: 20, uuid: 'url-20', timestamp: 100, title: 'Saved title', url: 'https://saved.test', lastAccess: 'Saved note', metadata: []});
	let records = [metadataRecord('Saved title')];
	let state = {dirty: true, renderCount: 0};
	let editor = Object.create(YLGenericMetadataEditor.prototype);
	editor._base = url;
	editor._savePromise = null;
	editor._updateTitle = () => {};
	editor._editorView = metadataEditorView(records, () => {
		records[0].model.contents[0].value = 'Draft title';
		url.title = 'Draft title';
		url.url = 'https://draft.test';
		url.lastAccess = 'Draft note';
	}, state);

	let firstSave = editor.saveChanges();
	let duplicateSave = editor.saveChanges();
	let closeDuringSave = editor.requestClose();
	assert.strictEqual(firstSave, duplicateSave);
	assert.equal(updateCalls, 1);
	pending.resolve(false);
	assert.deepEqual(await Promise.all([firstSave, duplicateSave, closeDuringSave]), [false, false, false]);
	assert.equal(url.title, 'Saved title');
	assert.equal(url.url, 'https://saved.test');
	assert.equal(url.lastAccess, 'Saved note');
	assert.equal(url.timestamp, 100);
	assert.equal(records[0].model.contents[0].value, 'Saved title');
	assert.equal(state.dirty, true);
	assert.deepEqual(messages, []);

	pending = deferred();
	let retry = editor.saveChanges();
	pending.resolve(true);
	assert.equal(await retry, true);
	assert.equal(updateCalls, 2);
	assert.equal(url.title, 'Draft title');
	assert.equal(state.dirty, false);
	assert.deepEqual(messages, [[YLMessageTypes.ENTITY_CHANGED, 20]]);

	let textRecords = [metadataRecord('Saved text')];
	let textState = {dirty: true, renderCount: 0};
	let text = new YLText({id: 21, uuid: 'text-21', timestamp: 100, metadata: []});
	let textEditor = Object.create(YLGenericMetadataEditor.prototype);
	textEditor._base = text;
	textEditor._savePromise = null;
	textEditor._updateTitle = () => {};
	textEditor._editorView = metadataEditorView(textRecords, () => {
		textRecords[0].model.contents[0].value = 'Draft text';
	}, textState);
	assert.equal(await textEditor.saveChanges(), true);
	assert.equal(textRecords[0].model.contents[0].value, 'Draft text');
});

test('tag metadata rejection restores the legacy record while retaining the visible draft', async () => {
	let records = [metadataRecord('Saved tag')];
	let state = {dirty: true, renderCount: 0};
	let reports = 0;
	let messages = [];
	let saveResult = false;
	globalThis.YLEditor = {
		manager: {updateFlexMetadataRecords: async () => saveResult},
		gui: {
			checkEditAbility: () => true,
			reportError: () => { reports += 1; },
			sendMessage: (message) => messages.push(message)
		}
	};

	let tag = {id: 30, timestamp: 100};
	let explorer = Object.create(YLTagExplorer.prototype);
	explorer._savePromise = null;
	explorer._groupContentsView = {getCurrentGroup: () => tag};
	explorer._groupListView = {updateUI: () => {}};
	explorer._updateTitle = () => {};
	explorer._metadataEditorView = metadataEditorView(records, () => {
		records[0].model.contents[0].value = 'Draft tag';
	}, state);

	assert.equal(await explorer.saveChanges(), false);
	assert.equal(records[0].model.contents[0].value, 'Saved tag');
	assert.equal(tag.timestamp, 100);
	assert.equal(state.dirty, true);
	assert.equal(reports, 0);
	assert.deepEqual(messages, []);

	saveResult = true;
	assert.equal(await explorer.saveChanges(), true);
	assert.equal(records[0].model.contents[0].value, 'Draft tag');
	assert.equal(state.dirty, false);
	assert.deepEqual(messages, [YLMessageTypes.ENTITY_CHANGED, YLMessageTypes.TAG_MODIFIED]);

	let pendingMarks = 0;
	GroupPropertyEditorView.prototype.markChangesPending.call({
		_metadataEditorControl: {markChangesPending: () => { pendingMarks += 1; }}
	});
	assert.equal(pendingMarks, 1, 'the concrete group/tag view exposes the rollback bridge');
});

test('light-table persistence is single-flight and rollback leaves the editor dirty', async () => {
	let pending = deferred();
	let updateCalls = 0;
	let dirty = true;
	let lightTable = new YLLightTable({id: 40, uuid: 'light-40', title: 'Saved title', xml: '<saved/>', timestamp: 100});
	globalThis.YLEditor = {
		manager: {updateLightTable: () => { updateCalls += 1; return pending.promise; }},
		gui: {
			_captureProjectContextToken: () => ({}),
			_isProjectContextTokenCurrent: () => true,
			checkEditAbility: () => true,
			displayUserChoiceDialog: async () => 1,
			reportError: () => {},
			sendMessage: () => {}
		}
	};
	let editor = Object.create(YLLightTableEditor.prototype);
	editor._lightTable = lightTable;
	editor._savePromise = null;
	editor._updateTitle = () => {};
	editor._editorView = {
		hasChanges: () => dirty,
		getPrimaryTitle: () => 'Draft title',
		captureSaveState: () => ({}),
		getSerializedXML: () => '<draft/>',
		markSaved: () => { dirty = false; },
		resetChanges: () => { dirty = false; }
	};

	let save = editor.saveChanges();
	let duplicate = editor.saveChanges();
	let close = editor.requestClose();
	assert.strictEqual(save, duplicate);
	assert.equal(updateCalls, 1);
	pending.resolve(false);
	assert.deepEqual(await Promise.all([save, duplicate, close]), [false, false, false]);
	assert.deepEqual(lightTable.model, {id: 40, uuid: 'light-40', title: 'Saved title', xml: '<saved/>', timestamp: 100});
	assert.equal(dirty, true);
});

test('project and template settings expose one guarded draft contract to perspective navigation', async () => {
	let firstWrite = deferred();
	let persisted = [];
	let reports = 0;
	let projectPanel = Object.create(YLProjectSettingsPanel.prototype);
	projectPanel._project = {id: 50};
	projectPanel._languageIDs = ['de', 'en'];
	projectPanel._titleBuffer = new Map([['de', 'Neuer Titel'], ['en', 'New title']]);
	projectPanel._baselineTitles = new Map([['de', 'Alter Titel'], ['en', 'Old title']]);
	projectPanel._savePromise = null;
	projectPanel._syncCurrentInput = () => {};
	projectPanel._canEdit = () => true;
	projectPanel._setBusy = () => {};
	projectPanel._render = () => {};
	projectPanel._getEditorRuntime = () => ({
		manager: {
			updateProjectMetadata: async (projectID, languageID, title) => {
				persisted.push([projectID, languageID, title]);
				if ( languageID === 'de' ) return firstWrite.promise;
				return false;
			}
		},
		gui: {
			reportError: () => { reports += 1; },
			updateProjectTitle: () => {},
			loadProjectsOverview: async () => {}
		}
	});

	let firstSave = projectPanel.saveChanges();
	let duplicateSave = projectPanel.saveChanges();
	assert.strictEqual(firstSave, duplicateSave);
	firstWrite.resolve(true);
	assert.equal(await firstSave, false);
	assert.deepEqual(persisted, [[50, 'de', 'Neuer Titel'], [50, 'en', 'New title']]);
	assert.equal(projectPanel._baselineTitles.get('de'), 'Neuer Titel');
	assert.equal(projectPanel._baselineTitles.get('en'), 'Old title');
	assert.equal(projectPanel.hasChanges(), true);
	assert.equal(reports, 1);

	let refreshedProject = {
		id: 50,
		languages: [{languageId: 'de'}, {languageId: 'en'}],
		defLang: {languageId: 'de'},
		metadata: [{lang: 'de', title: 'Server title'}, {lang: 'en', title: 'Server title EN'}]
	};
	projectPanel._ui = {titleInput: {val: () => projectPanel._titleBuffer.get('de')}};
	projectPanel._render = () => {};
	projectPanel._currentLanguageID = 'de';
	projectPanel._selectedProjectLanguageID = 'de';
	projectPanel._selectedAvailableLanguageID = null;
	projectPanel._collectAvailableLanguageIDs = () => [];
	projectPanel.setProject(refreshedProject);
	assert.equal(projectPanel._titleBuffer.get('en'), 'New title', 'a same-project template refresh keeps the project-title draft');
	assert.equal(projectPanel._baselineTitles.get('en'), 'Server title EN');

	let formSave = deferred();
	let templatePanel = Object.create(YLTemplateSettingsPanel.prototype);
	templatePanel._formState = {mode: 'editField', displayName: 'Draft label', initialDisplayName: 'Saved label'};
	templatePanel._formSavePromise = null;
	templatePanel._submitEditFieldForm = () => formSave.promise;
	templatePanel._closeForm = () => { templatePanel._formState = null; };
	let templateSave = templatePanel.saveChanges();
	assert.strictEqual(templateSave, templatePanel.saveChanges());
	formSave.resolve(false);
	assert.equal(await templateSave, false);
	assert.equal(templatePanel.hasChanges(), true);

	let decision = 1;
	let projectSaveCalls = 0;
	let templateSaveCalls = 0;
	let perspective = Object.create(YLSettingsPerspective.prototype);
	perspective._project = {id: 50};
	perspective._projectSettingsPanel = {
		hasChanges: () => true,
		waitForPendingChanges: async () => true,
		saveChanges: async () => { projectSaveCalls += 1; return true; },
		resetChanges: () => {}
	};
	perspective._templateSettingsPanel = {
		hasChanges: () => true,
		waitForPendingChanges: async () => true,
		saveChanges: async () => { templateSaveCalls += 1; return false; },
		resetChanges: () => {}
	};
	perspective._preferenceSettingsPanel = {waitForPendingChanges: async () => true};
	perspective._getEditorRuntime = () => ({gui: {displayUserChoiceDialog: async () => decision}});
	assert.equal(await perspective.requestClose(), false);
	assert.equal(projectSaveCalls, 1);
	assert.equal(templateSaveCalls, 1);

	decision = 0;
	let resetCalls = 0;
	perspective._projectSettingsPanel.resetChanges = () => { resetCalls += 1; };
	perspective._templateSettingsPanel.resetChanges = () => { resetCalls += 1; };
	assert.equal(await perspective.prepareProjectSwitch({id: 51}), true);
	assert.equal(resetCalls, 2);
});

test('preference writes finish before navigation and failed password writes keep their retry draft', async () => {
	let preferenceWrite = deferred();
	let preferencePanel = Object.create(YLPreferenceSettingsPanel.prototype);
	preferencePanel._project = {id: 60};
	preferencePanel._busy = false;
	preferencePanel._mutationPromise = null;
	preferencePanel._pendingColorEditIndex = 0;
	preferencePanel._selectedColorIndex = 0;
	preferencePanel._ui = {colorPicker: {val: () => '#112233'}};
	preferencePanel._canEdit = () => true;
	preferencePanel._setBusy = (busy) => { preferencePanel._busy = busy; };
	preferencePanel._getEditorRuntime = () => ({
		manager: {updateProjectColorAt: () => preferenceWrite.promise},
		gui: {sendMessage: () => {}, reportError: () => {}}
	});

	let preferenceSave = preferencePanel._commitPickedColor();
	assert.strictEqual(preferenceSave, preferencePanel._commitPickedColor());
	let navigationWait = preferencePanel.waitForPendingChanges();
	preferenceWrite.resolve(true);
	assert.equal(await preferenceSave, true);
	assert.equal(await navigationWait, true);
	assert.equal(preferencePanel._busy, false);

	let passwordWrite = deferred();
	let profile = Object.create(YLUserPerspective.prototype);
	profile._user = {id: 61};
	profile._savedProfile = {firstName: 'Ada', lastName: 'Lovelace', email: 'ada@example.test', userName: 'ada'};
	profile._profileDraft = {...profile._savedProfile};
	profile._newPassword = 'new-secret';
	profile._passwordConfirmation = 'new-secret';
	profile._passwordVisible = false;
	profile._saving = false;
	profile._savePromise = null;
	profile._ui = null;
	profile._render = () => {};
	profile._focusFirstInvalidField = () => {};
	profile._getEditorRuntime = () => ({
		manager: {updateUserPassword: () => passwordWrite.promise},
		gui: {reportError: () => {}, displayInfoDialog: async () => {}}
	});

	let passwordSave = profile.saveChanges();
	assert.strictEqual(passwordSave, profile.saveChanges());
	let profileClose = profile.requestClose();
	passwordWrite.resolve(false);
	assert.deepEqual(await Promise.all([passwordSave, profileClose]), [false, false]);
	assert.equal(profile._newPassword, 'new-secret');
	assert.equal(profile._passwordConfirmation, 'new-secret');
	assert.equal(profile.hasUnsavedChanges(), true);

	passwordWrite = deferred();
	let retry = profile.saveChanges();
	passwordWrite.resolve(true);
	assert.equal(await retry, true);
	assert.equal(profile.hasUnsavedChanges(), false);
});
