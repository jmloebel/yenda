import assert from 'node:assert/strict';
import test from 'node:test';

import YLGroupBrowser from '../../public/js/components/YLGroupBrowser.js';
import YLLayerEditor from '../../public/js/components/YLLayerEditor.js';
import YLObjectEditor from '../../public/js/components/YLObjectEditor.js';
import YLTagExplorer from '../../public/js/components/YLTagExplorer.js';
import YLGroup from '../../public/js/model/YLGroup.js';
import YLLayer from '../../public/js/model/YLLayer.js';
import YLObjectContent from '../../public/js/model/YLObjectContent.js';
import YLEventData from '../../public/js/events/YLEventData.js';
import LightTableEditorView from '../../public/js/gui/views/LightTableEditorView.js';
import LayerPropertyEditorView from '../../public/js/gui/views/LayerPropertyEditorView.js';
import {
	LEGACY_TRANSFER_MIME,
	createLegacyTransferPayload,
	moveIDInCompleteOrder,
	normalizeCompleteIDOrder,
	readLegacyTransfer,
	writeLegacyTransfer
} from '../../public/js/util/LegacyTransfer.js';

const originalEditorRuntime = globalThis.YLEditor;

test.afterEach(() => {
	if ( originalEditorRuntime === undefined ) delete globalThis.YLEditor;
	else globalThis.YLEditor = originalEditorRuntime;
});

function dataTransfer(initial={}) {
	let values = new Map(Object.entries(initial));
	return {
		effectAllowed: 'none',
		dropEffect: 'none',
		getData(type) { return values.get(type) || ''; },
		setData(type, value) { values.set(type, String(value)); },
		values
	};
}

function transferEvent(payload, {altKey=false, target=null}={}) {
	let dt = dataTransfer({[LEGACY_TRANSFER_MIME]: JSON.stringify(payload)});
	return {target, originalEvent: {dataTransfer: dt, altKey}};
}

function objectDragFixture({editable=true, dirty=false, selected=true}={}) {
	const content = new YLObjectContent({id: 41, projectID: 4, base: 'YLView', uuid: 'view-41', metadata: []});
	const editor = Object.create(YLObjectEditor.prototype);
	let selections = 0;
	Object.assign(editor, {_base: {id: 40, projectID: 4, views: [content]},
		_objectContentsListView: {getCurrentContent: () => selected ? content : null},
		_objectContentEditView: {hasChanges: () => dirty}, setContent: () => selections++});
	globalThis.YLEditor = {manager: {getProject: () => ({id: 4, defLang: {languageId: 'de'}})},
		gui: {checkEditAbility: () => editable}};
	const dt = dataTransfer();
	const event = {data: new YLEventData(content, editor), originalEvent: {dataTransfer: dt},
		preventDefault() { this.defaultPrevented = true; }};
	return {editor, content, dt, event, selections: () => selections};
}

test('Object drag source permits actual Light Table copy and Layer link target effects, including protected dragover', () => {
	const {editor, dt, event} = objectDragFixture();
	assert.equal(editor.contentListDragStartListener(event), true);
	assert.equal(dt.effectAllowed, 'all');
	const envelope = readLegacyTransfer(dt);
	assert.equal(envelope.source, 'YLObjectEditorContentList');
	assert.equal(envelope.projectID, 4); assert.equal(envelope.objectID, 40);
	assert.equal(envelope.items[0].type, 'HIView');
	assert.equal(editor._extractObjectContentDragPayload(event).contentID, 41, 'reordering remains supported');
	// Native dragover cannot read bytes; a different wrapper can expose only MIME types.
	const protectedTransfer = {getData: () => '', types: [LEGACY_TRANSFER_MIME], effectAllowed: dt.effectAllowed};
	const hover = {originalEvent: {dataTransfer: protectedTransfer}, preventDefault() { this.defaultPrevented = true; }};
	const table = Object.create(LightTableEditorView.prototype);
	Object.assign(table, {_canEdit: () => true, _ui: {viewportWrapper: {addClass() {}}}});
	table._handleDragOver(hover);
	assert.equal(hover.defaultPrevented, true); assert.equal(protectedTransfer.dropEffect, 'copy');
	const properties = Object.create(LayerPropertyEditorView.prototype);
	Object.assign(properties, {_layer: {id: 50}, _canEdit: () => true, _setLinkDropActive() {}});
	hover.defaultPrevented = false; properties._handleLinkDragOver(hover);
	assert.equal(hover.defaultPrevented, true); assert.equal(protectedTransfer.dropEffect, 'link');
	let target;
	properties._setLinkTarget = id => { target = id; };
	properties._handleLinkDrop(event); assert.equal(target, 41);
});

test('expanded native effects do not bypass Guest or unsaved selection guards', () => {
	for (const options of [{editable: false}, {selected: false, dirty: true}]) {
		const {editor, event, dt, selections} = objectDragFixture(options);
		assert.equal(editor.contentListDragStartListener(event), false);
		assert.equal(event.defaultPrevented, true); assert.equal(dt.values.size, 0);
		assert.equal(selections(), 0);
	}
	const {editor, event, selections} = objectDragFixture({selected: false});
	assert.equal(editor.contentListDragStartListener(event), true); assert.equal(selections(), 1);
});

test('Guest and unsupported Light Table targets still refuse native transfer negotiation', () => {
	const {editor, event, dt} = objectDragFixture();
	editor.contentListDragStartListener(event);
	const table = Object.create(LightTableEditorView.prototype);
	Object.assign(table, {_canEdit: () => false, _ui: {viewportWrapper: {addClass() { assert.fail('Guest hover'); }}}});
	table._handleDragOver(event); assert.equal(dt.dropEffect, 'none');
	const properties = Object.create(LayerPropertyEditorView.prototype);
	Object.assign(properties, {_layer: {id: 50}, _canEdit: () => false,
		_setLinkDropActive() {}, _setLinkTarget() { assert.fail('Guest write'); }});
	properties._handleLinkDragOver(event); properties._handleLinkDrop(event);
	assert.equal(dt.dropEffect, 'none');
	table._canEdit = () => true;
	table._handleDragOver(transferEvent(payload('YLObjectEditorContentList', {baseID: 42, type: 'HIInscription'})));
});

function group(id, type='regular', projectID=4) {
	return new YLGroup({
		base: 'YLGroup', id, uuid: `group-${id}`, projectID, type,
		timestamp: 100, sortOrder: '', metadata: []
	});
}

function metadataRecord(value='') {
	return {id: 1, language: 'de', contents: [
		{id: 2, key: 'HIBase.title', value},
		{id: 3, key: 'HIBase.comment', value: ''}
	]};
}

function layer(id, projectID=4, title='') {
	return new YLLayer({
		base: 'YLLayer', id, uuid: `layer-${id}`, projectID, timestamp: 100,
		red: 10, green: 20, blue: 30, opacity: 0.5, polygons: 'R;0#0;1#0;1#1',
		linkInfo: null, metadata: [metadataRecord(title)]
	});
}

function payload(source, item, context={}) {
	return createLegacyTransferPayload(source, [item], {projectID: 4, ...context});
}

test('drag envelopes accept only standard HTML allowed-effect values before writing any transfer data', () => {
	const created = payload('YLContentList', {baseID: 17, type: 'HIObject'});
	for (const effect of ['none', 'copy', 'copyLink', 'copyMove', 'link', 'linkMove', 'move', 'all', 'uninitialized']) {
		const dt = dataTransfer();
		assert.equal(writeLegacyTransfer(dt, created, {effectAllowed: effect}), true);
		assert.equal(dt.effectAllowed, effect);
	}
	for (const effect of ['copyMoveLink', 'COPY', '', null, 7, {}]) {
		const dt = dataTransfer();
		assert.equal(writeLegacyTransfer(dt, created, {effectAllowed: effect}), false);
		assert.equal(dt.values.size, 0);
		assert.equal(dt.effectAllowed, 'none');
	}
	assert.equal(writeLegacyTransfer(dataTransfer(), created), true, 'omission retains the native default');
});

test('the internal transfer envelope is strict, bounded and project scoped without trusting text fallbacks', () => {
	let dt = dataTransfer();
	let created = payload('LayerListView', {baseID: 17, type: 'YLLayer', uuid: 'layer-17', title: 'Detail'});
	assert.equal(writeLegacyTransfer(dt, created, {effectAllowed: 'all'}), true);
	assert.equal(dt.effectAllowed, 'all');
	assert.equal(dt.getData('text/plain'), '17');
	assert.deepEqual(readLegacyTransfer(dt, {expectedProjectID: 4, allowedTypes: ['HILayer']}), {
		source: 'LayerListView',
		projectID: 4,
		items: [{baseID: 17, type: 'HILayer', uuid: 'layer-17', title: 'Detail'}]
	});

	assert.equal(readLegacyTransfer(dt, {expectedProjectID: 5}), null, 'cross-project envelope');
	assert.equal(readLegacyTransfer(dataTransfer({'text/plain': '17'})), null, 'numeric browser text');
	assert.equal(readLegacyTransfer(dataTransfer({[LEGACY_TRANSFER_MIME]: '{broken'})), null, 'malformed JSON');
	assert.equal(readLegacyTransfer(dataTransfer({[LEGACY_TRANSFER_MIME]: JSON.stringify({
		source: 'YLContentList', items: [{baseID: 1}, {baseID: 1}]
	})})), null, 'duplicate IDs');
});

test('Safari dragover can negotiate the validated in-memory transfer while custom data is hidden or rewrapped', () => {
	let values = new Map();
	let customDataVisible = true;
	let safariTransfer = {
		effectAllowed: 'none',
		getData(type) { return customDataVisible ? (values.get(type) || '') : ''; },
		setData(type, value) { values.set(type, String(value)); }
	};
	let created = payload('YLContentList', {baseID: 17, type: 'HIObject'}, {
		sourceGroupID: 10, sourceGroupType: 'regular'
	});
	assert.equal(writeLegacyTransfer(safariTransfer, created, {effectAllowed: 'all'}), true);
	customDataVisible = false;
	assert.deepEqual(readLegacyTransfer(safariTransfer, {expectedProjectID: 4}), created);
	let rewrappedSafariTransfer = {
		types: [LEGACY_TRANSFER_MIME],
		getData() { return ''; }
	};
	assert.deepEqual(readLegacyTransfer(rewrappedSafariTransfer, {expectedProjectID: 4}), created);

	let unrelatedTransfer = {getData() { return ''; }};
	assert.equal(readLegacyTransfer(unrelatedTransfer, {expectedProjectID: 4}), null);
});

test('group and tag destinations preserve the complete Java move, copy, link and reject matrix', () => {
	let canEdit = true;
	globalThis.YLEditor = {
		manager: {getProject: () => ({id: 4})},
		gui: {checkEditAbility: () => canEdit}
	};
	let sourceGroup = group(10);
	let targetGroup = group(11);
	let importGroup = group(12, 'import');
	let trashGroup = group(13, 'trash');
	let tag = group(20, 'tag');
	let nestedTag = group(21, 'tag');
	let groupsByID = new Map([sourceGroup, targetGroup, importGroup, trashGroup, tag, nestedTag].map((entry) => [entry.id, entry]));

	let browser = Object.create(YLGroupBrowser.prototype);
	browser._resolveGroupReference = (reference) => groupsByID.get(Number(reference && reference.id != null ? reference.id : reference)) || null;

	let content = {baseID: 100, type: 'HIObject', uuid: 'object-100'};
	let regularMove = payload('YLContentList', content, {sourceGroupID: sourceGroup.id, sourceGroupType: 'regular'});
	assert.equal(browser._getGroupListDropEffect(targetGroup, transferEvent(regularMove)), 'move');
	assert.equal(browser._getGroupListDropEffect(targetGroup, transferEvent(regularMove, {altKey: true})), 'copy');
	assert.equal(browser._getGroupListDropEffect(targetGroup, transferEvent(payload('YLContentList', content))), 'copy', 'search result');
	assert.equal(browser._getGroupListDropEffect(targetGroup, transferEvent(payload('LayerListView', {baseID: 30, type: 'HILayer'}))), 'link');
	assert.equal(browser._getGroupListDropEffect(importGroup, transferEvent(regularMove)), false);
	assert.equal(browser._getGroupListDropEffect(trashGroup, transferEvent(regularMove)), 'move');
	assert.equal(browser._getGroupListDropEffect(trashGroup, transferEvent(payload('LayerListView', {baseID: 30, type: 'HILayer'}))), false);
	assert.equal(browser._getGroupContentsDropEffect(sourceGroup, transferEvent(regularMove)), 'move', 'same-list reorder');

	let groupReorder = payload('GroupListView', {baseID: sourceGroup.id, type: 'HIGroup'});
	assert.equal(browser._getGroupListDropEffect(targetGroup, transferEvent(groupReorder)), 'move');
	assert.equal(browser._getGroupListDropEffect(sourceGroup, transferEvent(groupReorder)), false);

	let tagExplorer = Object.create(YLTagExplorer.prototype);
	tagExplorer._resolveGroupReference = browser._resolveGroupReference;
	assert.equal(tagExplorer._getTagTransferDropEffect(tag, regularMove, transferEvent(regularMove)), 'move');
	assert.equal(tagExplorer._getTagTransferDropEffect(tag, regularMove, transferEvent(regularMove, {altKey: true})), 'copy');
	assert.equal(tagExplorer._getTagTransferDropEffect(tag, payload('YLContentList', content), transferEvent(payload('YLContentList', content))), 'copy');
	assert.equal(tagExplorer._getTagTransferDropEffect(tag, payload('LayerListView', {baseID: 30, type: 'HILayer'}), null), 'link');
	assert.equal(tagExplorer._getTagTransferDropEffect(tag, payload('TagListView', {baseID: nestedTag.id, type: 'HIGroup'}), null), false);
	assert.equal(tagExplorer._getTagTransferDropEffect(tag, payload('GroupListView', {baseID: tag.id, type: 'HIGroup'}), null), false);

	canEdit = false;
	assert.equal(browser._getGroupListDropEffect(targetGroup, transferEvent(regularMove)), false, 'Guest target');
});

test('object and layer targets accept only their scoped internal source, type and project', () => {
	globalThis.YLEditor = {manager: {getProject: () => ({id: 4})}, gui: {checkEditAbility: () => true}};
	let objectEditor = Object.create(YLObjectEditor.prototype);
	objectEditor._base = {id: 40, projectID: 4, views: [{id: 41}]};
	let objectPayload = payload('YLObjectEditorContentList', {baseID: 41, type: 'YLView'}, {objectID: 40});
	assert.equal(objectEditor._extractObjectContentDragPayload(transferEvent(objectPayload)).contentID, 41);
	assert.equal(objectEditor._extractObjectContentDragPayload(transferEvent(payload('YLContentList', {baseID: 41, type: 'HIView'}, {objectID: 40}))), null);
	assert.equal(objectEditor._extractObjectContentDragPayload(transferEvent({...objectPayload, projectID: 5})), null);
	assert.equal(objectEditor._extractObjectContentDragPayload({originalEvent: {dataTransfer: dataTransfer({'text/plain': '41'})}}), null);

	let layerEditor = Object.create(YLLayerEditor.prototype);
	layerEditor._view = {id: 50, projectID: 4};
	assert.equal(layerEditor._extractLayerDragPayload(transferEvent(payload('LayerListView', {baseID: 51, type: 'YLLayer'}))).layerID, 51);
	assert.equal(layerEditor._extractLayerDragPayload(transferEvent(payload('YLContentList', {baseID: 51, type: 'HILayer'}))).layerID, 51);
	assert.equal(layerEditor._extractLayerDragPayload(transferEvent(payload('GroupListView', {baseID: 51, type: 'HILayer'}))), null);
	assert.equal(layerEditor._extractLayerDragPayload(transferEvent(payload('LayerListView', {baseID: 51, type: 'HIView'}))), null);
	assert.equal(layerEditor._extractLayerDragPayload(transferEvent({...payload('LayerListView', {baseID: 51, type: 'HILayer'}), projectID: 5})), null);
});

test('failed object and layer reorder persistence restores the exact previous client order', async () => {
	let layerOne = layer(1);
	let layerTwo = layer(2);
	let layerThree = layer(3);
	let view = {id: 50, projectID: 4, sortOrder: '1,2,3', layers: [layerOne, layerTwo, layerThree]};
	let updateLayerOrder = false;
	globalThis.YLEditor = {
		manager: {updateViewSortOrder: async () => updateLayerOrder, getProject: () => ({id: 4})},
		gui: {checkEditAbility: () => true, reportError() {}, sendMessage() {}}
	};
	let layerEditor = Object.create(YLLayerEditor.prototype);
	layerEditor._view = view;
	layerEditor._layers = view.layers;
	layerEditor._layerListView = {getSortOrder: () => layerEditor._layers.map((entry) => entry.id).join(',')};
	layerEditor._polygonEditorView = {repaintShapes() {}};
	layerEditor._getLayerDropIndex = () => 2;
	layerEditor._updateLayerGUI = () => {};
	layerEditor.displayLayerByID = async () => true;
	let layerEvent = transferEvent(payload('LayerListView', {baseID: 1, type: 'HILayer'}));
	assert.equal(await layerEditor._handleLayerDrop(layerEvent), false);
	assert.deepEqual(layerEditor._layers.map((entry) => entry.id), [1, 2, 3]);
	assert.equal(view.sortOrder, '1,2,3');

	updateLayerOrder = true;
	assert.equal(await layerEditor._handleLayerDrop(layerEvent), true);
	assert.deepEqual(layerEditor._layers.map((entry) => entry.id), [2, 1, 3]);
	assert.equal(view.sortOrder, '2,1,3');

	let contents = [{id: 61, model: {id: 61}}, {id: 62, model: {id: 62}}, {id: 63, model: {id: 63}}];
	let base = {id: 60, projectID: 4, sortOrder: '61,62,63', views: contents, model: {views: []}, defaultView: null};
	globalThis.YLEditor.manager.updateObjectSortOrder = async () => false;
	let objectEditor = Object.create(YLObjectEditor.prototype);
	objectEditor._base = base;
	objectEditor._objectContentsListView = {
		getDropInfo: () => ({index: 2, insertAfter: false}),
		getSortOrder: () => base.views.map((entry) => entry.id).join(',')
	};
	objectEditor._refreshContentList = () => {};
	let objectEvent = transferEvent(payload('YLObjectEditorContentList', {baseID: 61, type: 'HIView'}, {objectID: 60}));
	assert.equal(await objectEditor._handleObjectContentDrop(objectEvent), false);
	assert.deepEqual(base.views.map((entry) => entry.id), [61, 62, 63]);
	assert.equal(base.sortOrder, '61,62,63');
});

test('cross-view layer copy inserts the typed service result exactly once', async () => {
	let existing = [layer(1), layer(2)];
	let sourceLayer = layer(90, 4, 'Source');
	let copiedLayer = layer(91);
	let view = {id: 50, projectID: 4, sortOrder: '1,2', layers: existing};
	let messages = [];
	globalThis.YLEditor = {
		manager: {
			getProject: () => ({id: 4, defLang: {languageId: 'de'}}),
			getBaseElement: async () => sourceLayer,
			createLayer: async () => copiedLayer,
			updateFlexMetadataRecords: async () => true,
			updateLayerProperties: async () => true,
			updateViewSortOrder: async () => true,
			removeLayer: async () => true
		},
		gui: {checkEditAbility: () => true, reportError(error) { throw error; }, sendMessage(message, base) { messages.push([message, base]); }}
	};
	let editor = Object.create(YLLayerEditor.prototype);
	editor._view = view;
	editor._layers = view.layers;
	editor._layerListView = {getSortOrder: () => editor._layers.map((entry) => entry.id).join(',')};
	editor._polygonEditorView = {updateScale() {}, repaintShapes() {}};
	editor._getLayerDropIndex = () => 1;
	editor._updateLayerGUI = () => {};
	editor.displayLayerByID = async () => true;

	let event = transferEvent(payload('LayerListView', {baseID: 90, type: 'HILayer'}));
	assert.equal(await editor._handleLayerDrop(event), true);
	assert.deepEqual(editor._layers.map((entry) => entry.id), [1, 91, 2]);
	assert.equal(editor._layers.filter((entry) => entry.id === 91).length, 1);
	assert.equal(view.layers, editor._layers, 'view and editor intentionally share one layer array');
	assert.equal(view.sortOrder, '1,91,2');
	assert.equal(messages.length, 3);
});

test('template order contracts reject incomplete or duplicate moves', () => {
	assert.deepEqual(normalizeCompleteIDOrder([3, 1, 2], [1, 2, 3]), [3, 1, 2]);
	assert.equal(normalizeCompleteIDOrder([3, 1], [1, 2, 3]), null);
	assert.equal(normalizeCompleteIDOrder([3, 1, 1], [1, 2, 3]), null);
	assert.deepEqual(moveIDInCompleteOrder([1, 2, 3], 2, 1), [1, 3, 2]);
	assert.equal(moveIDInCompleteOrder([1, 2, 3], 3, 1), null);
});
