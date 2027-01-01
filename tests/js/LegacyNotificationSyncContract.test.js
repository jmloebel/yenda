import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';

import YLMessageTypes from '../../public/js/events/YLMessageTypes.js';
import YLLayerEditor from '../../public/js/components/YLLayerEditor.js';
import YLObjectEditor from '../../public/js/components/YLObjectEditor.js';
import YLGroup from '../../public/js/model/YLGroup.js';
import YLLayer from '../../public/js/model/YLLayer.js';
import YLObject from '../../public/js/model/YLObject.js';
import YLView from '../../public/js/model/YLView.js';
import YLEditorGUI from '../../public/js/gui/YLEditorGUI.js';
import {
	getLegacyNotificationEntity,
	getLegacyNotificationEntityTypeKey,
	getLegacyNotificationPresentation,
	synchronizeLegacyNotification
} from '../../public/js/util/LegacyNotificationSync.js';

function descriptor(overrides={}) {
	return {
		_type: 'legacy-entity', schemaVersion: 1, id: 31,
		uuid: '31000000-0000-4000-8000-000000000000', base: 'YLLayer',
		projectID: 4, relatedID: 30, label: 'Northern wall', ...overrides
	};
}

function layer(id=31) {
	return new YLLayer({
		id, uuid: `layer-${id}`, base: 'YLLayer', projectID: 4, timestamp: 10,
		metadata: [], red: 1, green: 2, blue: 3, opacity: 0.5, polygons: '', linkInfo: null
	});
}

function view(id=30) {
	return new YLView({
		id, uuid: `view-${id}`, base: 'YLView', projectID: 4, timestamp: 10,
		metadata: [], layers: [layer()], sortOrder: '31', filename: 'view.jpg', hash: 'hash',
		repositoryID: '', width: 100, height: 100
	});
}

test('notification descriptors provide safe, typed labels without the former placeholder', () => {
	let notification = {message: 'update-element', projectID: 4, data: descriptor()};
	let entity = getLegacyNotificationEntity(notification);
	assert.deepEqual(entity && {
		id: entity.id, base: entity.base, type: entity.type, projectID: entity.projectID,
		relatedID: entity.relatedID, label: entity.label
	}, {
		id: 31, base: 'YLLayer', type: 'HILayer', projectID: 4,
		relatedID: 30, label: 'Northern wall'
	});
	assert.equal(getLegacyNotificationEntityTypeKey(entity), 'notifications.entityType.layer');
	assert.equal(getLegacyNotificationPresentation(notification).messageKey, 'notifications.elementUpdated');

	let oldPayload = getLegacyNotificationEntity({message: 'update-element', projectID: 4, data: {
		id: 8, base: 'YLGroup', type: 3, uuid: 'tag-8', metadata: [{contents: [
			{key: 'HIBase.title', value: '<strong>Architecture</strong>'}
		]}]
	}});
	assert.equal(oldPayload.groupType, 'tag');
	assert.equal(oldPayload.label, 'Architecture');
});

test('remote entity changes use the local message bus and refresh their parent graph', async () => {
	let changedLayer = layer();
	let parentView = view();
	let fetched = [];
	let messages = [];
	let manager = {
		async getBaseElement(id) {
			fetched.push(id);
			return id === 31 ? changedLayer : parentView;
		}
	};
	let sendMessage = (message, base) => messages.push([message, base]);

	assert.equal(await synchronizeLegacyNotification({
		message: 'update-element', projectID: 4, data: descriptor()
	}, {manager, sendMessage}), true);
	assert.deepEqual(fetched, [31, 30]);
	assert.deepEqual(messages.map(([message]) => message), [
		YLMessageTypes.ENTITY_CHANGED,
		YLMessageTypes.ENTITY_CHANGED
	]);
	assert.equal(messages[0][1], changedLayer);
	assert.equal(messages[1][1], parentView);
});

test('remote membership, trash and deletion events trigger canonical component reload messages', async () => {
	let group = new YLGroup({
		id: 12, uuid: 'group-12', base: 'YLGroup', projectID: 4,
		timestamp: 1, metadata: [], type: 0, sortOrder: ''
	});
	let manager = {getBaseElement: async (id) => id === 12 ? group : view()};
	let messages = [];
	let sendMessage = (message, base) => messages.push([message, base]);

	await synchronizeLegacyNotification({message: 'add-group', projectID: 4, data: descriptor({
		id: 12, base: 'YLGroup', relatedID: undefined, groupType: 'regular', label: 'Finds'
	})}, {manager, sendMessage});
	assert.deepEqual(messages.map(([message]) => message), [
		YLMessageTypes.GROUP_CONTENTS_CHANGED,
		YLMessageTypes.ENTITY_CHANGED
	]);

	messages.length = 0;
	await synchronizeLegacyNotification({message: 'add-trash', projectID: 4, data: descriptor()}, {manager, sendMessage});
	assert.deepEqual(messages.map(([message]) => message), [
		YLMessageTypes.MOVED_TO_TRASH,
		YLMessageTypes.CONTENT_MOVED_TO_TRASH,
		YLMessageTypes.ENTITY_CHANGED,
		YLMessageTypes.CHILD_REMOVED
	]);

	messages.length = 0;
	await synchronizeLegacyNotification({message: 'delete-element', projectID: 4, data: descriptor()}, {manager, sendMessage});
	assert.deepEqual(messages.map(([message]) => message), [
		YLMessageTypes.ENTITY_REMOVED,
		YLMessageTypes.ENTITY_CHANGED,
		YLMessageTypes.CHILD_REMOVED,
		YLMessageTypes.CONTENT_MOVED_TO_TRASH
	]);
});

test('open object and layer editors reconcile remotely added and removed children', () => {
	let firstView = view(30);
	let object = new YLObject({
		id: 20, uuid: 'object-20', base: 'YLObject', projectID: 4, timestamp: 1,
		metadata: [], views: [firstView.model], defaultView: firstView.model, sortOrder: '30'
	});
	let addedView = view(32);
	let remoteObject = new YLObject({
		id: 20, uuid: 'object-20', base: 'YLObject', projectID: 4, timestamp: 2,
		metadata: [], views: [firstView.model, addedView.model], defaultView: firstView.model, sortOrder: '30,32'
	});
	let objectEditor = Object.create(YLObjectEditor.prototype);
	objectEditor._base = object;
	objectEditor._content = object.views[0];
	objectEditor._objectContentEditView = {hasChanges: () => false};
	objectEditor._metadataEditorView = {hasChanges: () => false};
	assert.equal(objectEditor._syncObjectState(remoteObject), true);
	assert.deepEqual(objectEditor._base.views.map((content) => content.id), [30, 32]);

	let localView = view(40);
	let remoteView = new YLView({...view(40).model, timestamp: 3, layers: [layer(31).model, layer(33).model], sortOrder: '31,33'});
	let layerEditor = Object.create(YLLayerEditor.prototype);
	layerEditor._view = localView;
	layerEditor._layers = localView.layers;
	layerEditor._layer = localView.layers[0];
	layerEditor._layerListView = {getCurrentLayer: () => layerEditor._layers[0] || null};
	layerEditor._getCurrentLayerChangeState = () => ({hasMetadataChanges: false, hasPropertyChanges: false, hasPolygonChanges: false});
	layerEditor._updateLayerGUI = () => {};
	layerEditor._updateTitle = () => {};
	assert.equal(layerEditor._synchronizeRemoteView(remoteView), true);
	assert.deepEqual(layerEditor._layers.map((entry) => entry.id), [31, 33]);
});

test('notification UI and localization no longer contain unsafe HTML placeholders', async () => {
	let guiSource = await readFile(new URL('../../public/js/gui/YLEditorGUI.js', import.meta.url), 'utf8');
	let localizationSource = await readFile(new URL('../../public/js/util/Localization.js', import.meta.url), 'utf8');
	assert.doesNotMatch(localizationSource, /notifications\.element(?:Created|Updated|Deleted)'\s*:\s*'[^']*xxx/);
	assert.match(guiSource, /notification-message'\)\.text\(message\)/);
	assert.doesNotMatch(guiSource, /notification-message'\)\.html\(message\)/);
});

test('failed notification reads never replace open records with synthetic empty metadata or geometry', async () => {
	for (const action of ['create-element', 'update-element', 'add-content', 'add-group', 'remove-group']) {
		const messages = [];
		const result = await synchronizeLegacyNotification({message: action, projectID: 4, data: descriptor()}, {
			manager: {getBaseElement: async () => {throw new Error('synthetic 503');}},
			sendMessage: (...args) => messages.push(args)
		});
		assert.equal(result, false); assert.deepEqual(messages, [], action);
	}
});

test('notification synchronization stops after a context change without fetching a parent in the new context', async () => {
	let resolve, current = true; const calls = [], messages = [];
	const pending = synchronizeLegacyNotification({message: 'update-element', projectID: 4, data: descriptor()}, {
		manager: {getBaseElement: id => {calls.push(id); return id === 31 ? new Promise(done => {resolve = done;}) : Promise.resolve(view());}},
		isCurrent: () => current, sendMessage: (...args) => messages.push(args)
	});
	current = false; resolve(layer()); await pending;
	assert.deepEqual(calls, [31]); assert.deepEqual(messages, []);
});

test('mismatched canonical responses cannot change another entity or project', async () => {
	for (const changed of [layer(99), new YLLayer({...layer().model, projectID: 5})]) {
		const messages = [];
		await synchronizeLegacyNotification({message: 'update-element', projectID: 4, data: descriptor({relatedID: null})}, {
			manager: {getBaseElement: async () => changed}, sendMessage: (...args) => messages.push(args)
		});
		assert.deepEqual(messages, []);
	}
});

test('GUI notification queue captures the original activation and cannot rebind an old event after A-B-A', async () => {
	const previous = globalThis.YLEditor, gui = Object.create(YLEditorGUI.prototype);
	let generation = 1, release; const events = [], calls = [];
	const project = {id: 4}, manager = {state: 2, IN_PROJECT: 2, getProject: () => project,
		getBaseElement: async id => {calls.push(id); return layer(id);}};
	globalThis.YLEditor = {manager};
	Object.assign(gui, {_ui: {element: {trigger() {}}},
		_captureProjectContextToken: () => ({generation}),
		_isProjectContextTokenCurrent: token => token.generation === generation,
		displayNotification() {}, sendMessage: (...args) => events.push(args),
		_remoteNotificationQueue: new Promise(done => {release = done;})});
	try {
		gui.dispatchNotification({message: 'update-element', projectID: 4, data: descriptor()});
		generation += 2; release(); await gui._remoteNotificationQueue;
		assert.deepEqual(calls, []); assert.deepEqual(events, []);
	} finally {globalThis.YLEditor = previous;}
});
