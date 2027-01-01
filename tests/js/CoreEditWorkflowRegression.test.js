import assert from 'node:assert/strict';
import test from 'node:test';

import YLMessageTypes from '../../public/js/events/YLMessageTypes.js';
import YLGroupBrowser from '../../public/js/components/YLGroupBrowser.js';
import YLLayerEditor from '../../public/js/components/YLLayerEditor.js';
import YLObjectEditor from '../../public/js/components/YLObjectEditor.js';
import YLEditorGUI from '../../public/js/gui/YLEditorGUI.js';
import YLLayer from '../../public/js/model/YLLayer.js';
import YLQuickInfo from '../../public/js/model/YLQuickInfo.js';
import {createMetadataSavepoint, restoreMetadataSavepoint} from '../../public/js/util/MetadataSavepoint.js';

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

function record(value='saved') {
	return {
		model: {
			id: 1,
			language: 'de',
			contents: [{id: 2, key: 'HIBase.title', value}]
		}
	};
}

function layer(id, polygonModel='F;0#0:10#0:10#10') {
	return new YLLayer({
		base: 'YLLayer',
		id,
		uuid: `layer-${id}`,
		projectID: 4,
		timestamp: 100,
		red: 10,
		green: 20,
		blue: 30,
		opacity: 0.5,
		polygons: polygonModel,
		linkInfo: null,
		metadata: [record().model]
	});
}

test('metadata savepoints restore legacy record models in place', () => {
	let records = [record('before')];
	let modelReference = records[0].model;
	let savepoint = createMetadataSavepoint(records);
	records[0].model.contents[0].value = 'after';
	records[0].model.extra = true;

	assert.equal(restoreMetadataSavepoint(records, savepoint), true);
	assert.equal(records[0].model, modelReference);
	assert.equal(records[0].model.contents[0].value, 'before');
	assert.equal('extra' in records[0].model, false);
});

test('group navigation waits for persistence and keeps a failed metadata draft retryable', async () => {
	let pendingSave = deferred();
	let records = [record('saved group')];
	let dirty = true;
	let errorCount = 0;
	let updateCalls = 0;
	let group = {id: 7, timestamp: 100};
	globalThis.YLEditor = {
		manager: {updateFlexMetadataRecords: () => {
			updateCalls++;
			return pendingSave.promise;
		}},
		gui: {
			checkEditAbility: () => true,
			displayUserChoiceDialog: async () => 1,
			reportError: () => { errorCount++; },
			sendMessage: () => {}
		}
	};

	let editor = Object.create(YLGroupBrowser.prototype);
	editor._metadataEditorView = {
		hasChanges: () => dirty,
		getMetadata: () => records,
		syncChanges: () => {
			records[0].model.contents[0].value = 'draft group';
			dirty = false;
		},
		markChangesPending: () => { dirty = true; },
		updateUI: () => {}
	};
	editor._groupContentsView = {getCurrentGroup: () => group};
	editor._groupListView = {updateUI: () => {}};
	editor._updateTitle = () => {};

	let settled = false;
	let navigationGuard = editor.askToSaveOrCancelChanges().finally(() => { settled = true; });
	await Promise.resolve();
	assert.equal(settled, false);
	pendingSave.reject(new Error('offline'));
	assert.equal(await navigationGuard, false);
	assert.equal(errorCount, 1);
	assert.equal(dirty, true);
	assert.equal(records[0].model.contents[0].value, 'saved group');

	pendingSave = deferred();
	let retry = editor.saveChanges();
	let duplicateSave = editor.saveChanges();
	let navigationDuringSave = editor.askToSaveOrCancelChanges();
	assert.equal(updateCalls, 2);
	pendingSave.resolve(true);
	assert.deepEqual(await Promise.all([retry, duplicateSave, navigationDuringSave]), [true, true, true]);
	assert.equal(updateCalls, 2);
	assert.equal(dirty, false);
	assert.equal(records[0].model.contents[0].value, 'draft group');
});

test('object content switching waits for a successful save and does not mutate for read-only roles', async () => {
	let pendingSave = deferred();
	let records = [record('saved view')];
	let dirty = true;
	let updateCalls = 0;
	let messages = [];
	globalThis.YLEditor = {
		manager: {
			updateFlexMetadataRecords: () => {
				updateCalls++;
				return pendingSave.promise;
			}
		},
		gui: {
			checkEditAbility: () => true,
			displayUserChoiceDialog: async () => 1,
			reportError: () => {},
			sendMessage: (message, base) => messages.push([message, base])
		}
	};

	let content = {id: 15, timestamp: 100, metadata: records};
	let editor = Object.create(YLObjectEditor.prototype);
	editor._content = content;
	editor._base = {id: 9, metadata: []};
	editor._objectContentEditView = {
		hasChanges: () => dirty,
		syncChanges: () => {
			records[0].model.contents[0].value = 'draft view';
			dirty = false;
		},
		markChangesPending: () => { dirty = true; }
	};
	editor._metadataEditorView = {hasChanges: () => false};
	editor._refreshEditedContent = () => {};

	let guard = editor.askToSaveOrCancelChanges(false);
	await Promise.resolve();
	assert.equal(updateCalls, 1);
	pendingSave.resolve(false);
	assert.equal(await guard, false);
	assert.equal(dirty, true);
	assert.equal(records[0].model.contents[0].value, 'saved view');
	assert.deepEqual(messages, []);

	globalThis.YLEditor.gui.checkEditAbility = () => false;
	assert.equal(await editor.saveChanges(false), false);
	assert.equal(updateCalls, 1);
});

test('layer switching waits for metadata, property and polygon persistence as one operation', async () => {
	let currentLayer = layer(21);
	let propertySave = deferred();
	let metadataDirty = true;
	let propertyDirty = true;
	let polygonDirty = true;
	let messages = [];
	globalThis.YLEditor = {
		manager: {
			updateFlexMetadataRecords: async () => true,
			updateLayerProperties: () => propertySave.promise
		},
		gui: {
			checkEditAbility: () => true,
			displayUserChoiceDialog: async () => 1,
			reportError: () => {},
			sendMessage: (message, base) => messages.push([message, base.id])
		}
	};

	let editor = Object.create(YLLayerEditor.prototype);
	editor._layers = [currentLayer];
	editor._layer = currentLayer;
	editor._view = {id: 12};
	editor._layerListView = {
		getCurrentLayer: () => currentLayer,
		updateUI: () => {}
	};
	editor._propertyEditorView = {
		hasMetadataChanges: () => metadataDirty,
		hasPropertyChanges: () => propertyDirty,
		syncMetadataChanges: () => {
			currentLayer.metadata[0].model.contents[0].value = 'draft layer';
			metadataDirty = false;
		},
		markMetadataChangesPending: () => { metadataDirty = true; },
		syncPropertyChanges: () => { propertyDirty = false; },
		updateContent: () => {},
		updateUI: () => {}
	};
	editor._polygonEditorView = {
		hasPolygonChanges: () => polygonDirty,
		cleanupPolygons: () => {},
		getPolygonModelForSave: () => 'F;1#1:11#1:11#11',
		markPolygonChangesSaved: (target, model) => {
			target.polygons = model;
			polygonDirty = false;
		},
		updateUI: () => {}
	};
	editor._updateTitle = () => {};

	let guard = editor.askToSaveOrCancelChanges();
	await Promise.resolve();
	assert.equal(metadataDirty, false);
	assert.equal(propertyDirty, true);
	assert.equal(polygonDirty, true);
	propertySave.resolve(false);
	assert.equal(await guard, false);
	assert.equal(currentLayer.metadata[0].model.contents[0].value, 'draft layer');
	assert.equal(propertyDirty, true);
	assert.equal(polygonDirty, true);
	assert.equal(currentLayer.polygons, 'F;0#0:10#0:10#10');
	assert.deepEqual(messages, [[YLMessageTypes.ENTITY_CHANGED, 21]]);

	globalThis.YLEditor.manager.updateLayerProperties = async () => true;
	assert.equal(await editor.saveChanges(), true);
	assert.equal(propertyDirty, false);
	assert.equal(polygonDirty, false);
	assert.equal(currentLayer.polygons, 'F;1#1:11#1:11#11');
});

test('programmatic layer navigation honors the same dirty-state guard', async () => {
	let first = layer(31);
	let second = layer(32);
	let selected = first;
	let allowSwitch = false;
	let syncCount = 0;
	let editor = Object.create(YLLayerEditor.prototype);
	editor._layers = [first, second];
	editor._layer = first;
	editor._layerListView = {
		getCurrentLayer: () => selected,
		setSelectedLayer: (next) => { selected = next; }
	};
	editor.askToSaveOrCancelChanges = async () => allowSwitch;
	editor._syncSelectedLayerViews = () => { editor._layer = selected; syncCount++; };

	assert.equal(await editor.displayLayerByID(32), false);
	assert.equal(selected, first);
	allowSwitch = true;
	assert.equal(await editor.displayLayerByID(32), true);
	assert.equal(selected, second);
	assert.equal(syncCount, 1);
});

test('layer links propagate through the message bus and refresh an already open layer editor', async () => {
	let sourceLayer = layer(41);
	let targetInfo = new YLQuickInfo({baseID: 99, relatedID: 0, type: 'HIText', uuid: 'target-99', title: 'Target'});
	let sent = [];
	globalThis.YLEditor = {
		manager: {
			setLayerLink: async () => true,
			getBaseQuickInfo: async () => targetInfo
		},
		gui: {
			checkEditAbility: () => true,
			sendMessage: (message, base) => sent.push([message, base]),
			reportError: () => {}
		}
	};

	let source = Object.create(YLLayerEditor.prototype);
	source._view = {id: 18};
	source._layerListView = {getCurrentLayer: () => sourceLayer, updateUI: () => {}};
	source._propertyEditorView = {updateLayerLink: () => {}, updateUI: () => {}};
	assert.equal(await source.setLayerLinkTarget(99, sourceLayer), true);
	assert.equal(sourceLayer.linkInfo, targetInfo);
	assert.deepEqual(sent.map(([message, base]) => [message, base.id]), [
		[YLMessageTypes.ENTITY_CHANGED, 41],
		[YLMessageTypes.ENTITY_CHANGED, 18]
	]);

	let receiverLayer = layer(41);
	let linkRefreshes = 0;
	let receiver = Object.create(YLLayerEditor.prototype);
	receiver._layers = [receiverLayer];
	receiver._layerListView = {getCurrentLayer: () => receiverLayer, updateUI: () => {}};
	receiver._propertyEditorView = {
		updateLayerLink: () => { linkRefreshes++; },
		updateContent: () => {},
		updateUI: () => {}
	};
	receiver.receiveMessage(YLMessageTypes.ENTITY_CHANGED, sourceLayer);
	assert.notEqual(receiverLayer.linkInfo, targetInfo, 'Receivers do not share mutable source wrappers.');
	assert.deepEqual(receiverLayer.linkInfo.model, targetInfo.model);
	assert.deepEqual(receiverLayer.model.linkInfo, targetInfo.model);
	assert.equal(linkRefreshes, 1);
});

test('GUI editor hand-offs reuse and focus existing object and layer windows', () => {
	let focused = [];
	let displayedContent = [];
	let displayedLayers = [];
	let objectComponent = {displayContentByID: (id) => displayedContent.push(id)};
	let layerComponent = {displayLayerByID: (id) => displayedLayers.push(id)};
	let gui = {
		showPerspective: () => {},
		getEditingComponentForElement: () => objectComponent,
		getLayerEditingComponentForView: () => layerComponent,
		focusComponent: (component) => focused.push(component)
	};

	YLEditorGUI.prototype.openContentEditor.call(gui, {type: 'HIView', baseID: 51});
	YLEditorGUI.prototype.openLayerEditor.call(gui, {id: 52}, 53);
	assert.deepEqual(focused, [objectComponent, layerComponent]);
	assert.deepEqual(displayedContent, [51]);
	assert.deepEqual(displayedLayers, [53]);
});
