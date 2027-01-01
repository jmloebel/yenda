import assert from 'node:assert/strict';
import test from 'node:test';

import LayerPolygonEditorView from '../../public/js/gui/views/LayerPolygonEditorView.js';

const LEGACY_RECTANGLE = 'R;0.1234#0.2345;0.3456#0.2345;0.3456#0.4567;0.1234#0.4567';

function createEditor(layer) {
	let editor = Object.create(LayerPolygonEditorView.prototype);
	editor._pendingNewPolygonLayer = null;
	editor._drawingPolygon = null;
	editor._freehandDrawing = null;
	editor._layerPolygonDirty = new WeakMap([[layer, false]]);
	editor._notifyPendingChangesUpdated = () => {};
	return editor;
}

test('untouched legacy polygon strings remain authoritative and are never reserialized', () => {
	let layer = {polygons: LEGACY_RECTANGLE};
	let editor = createEditor(layer);
	let serializeCalls = 0;
	editor._serializeLayerPolygons = () => {
		serializeCalls++;
		return 'R;normalized-by-display-geometry';
	};

	assert.equal(editor.hasPolygonChanges(layer), false);
	editor.syncPolygonChanges(layer);

	assert.equal(serializeCalls, 0);
	assert.equal(layer.polygons, LEGACY_RECTANGLE);
});

test('an explicit polygon edit serializes once and establishes the new clean baseline', () => {
	let layer = {polygons: LEGACY_RECTANGLE};
	let editor = createEditor(layer);
	let editedModel = 'R;0.3#0.2;0.4#0.2;0.4#0.4;0.3#0.4';
	let serializeCalls = 0;
	editor._serializeLayerPolygons = () => {
		serializeCalls++;
		return editedModel;
	};

	editor._markLayerDirty(layer);
	assert.equal(editor.hasPolygonChanges(layer), true);

	editor.syncPolygonChanges(layer);

	assert.equal(serializeCalls, 1);
	assert.equal(layer.polygons, editedModel);
	assert.equal(editor.hasPolygonChanges(layer), false);
});

test('active drawing state remains pending without changing the stored model', () => {
	let layer = {polygons: LEGACY_RECTANGLE};
	let editor = createEditor(layer);
	editor._drawingPolygon = {_ylLayer: layer};

	assert.equal(editor.hasPolygonChanges(layer), true);
	assert.equal(layer.polygons, LEGACY_RECTANGLE);
});

test('cancelling a new drawing does not clear earlier polygon edits', () => {
	let layer = {polygons: LEGACY_RECTANGLE};
	let editor = createEditor(layer);
	editor._markLayerDirty(layer);
	editor._pendingNewPolygonLayer = layer;
	editor._drawingPolygon = {_ylLayer: layer};
	editor._pendingNewPolygonType = 'F';
	editor._clearPendingDrawingCommand = () => {};

	editor._handleDrawingCancel();

	assert.equal(editor.hasPolygonChanges(layer), true);
	assert.equal(layer.polygons, LEGACY_RECTANGLE);
});

test('an incomplete freehand gesture is discarded without dirtying the layer', () => {
	let layer = {polygons: LEGACY_RECTANGLE};
	let editor = createEditor(layer);
	let polyline = {};
	let removed = false;
	editor._freehandDrawing = {layer, polyline};
	editor._ui = {viewer: {dragging: {enable() {}}}};
	editor._getLayerGroup = () => ({removeLayer() { removed = true; }});
	editor._getPolygonLatLngs = () => [{lat: 1, lng: 1}, {lat: 2, lng: 2}];
	editor._simplifyFreehandLatLngs = (latlngs) => latlngs;
	editor._selectedPolygon = polyline;
	editor._clearSelection = () => { editor._selectedPolygon = null; };

	editor._handleFreehandEnd();

	assert.equal(removed, true);
	assert.equal(editor.hasPolygonChanges(layer), false);
	assert.equal(layer.polygons, LEGACY_RECTANGLE);
});

test('explicit create, drag, delete and drawing-commit paths mark the layer dirty', () => {
	let layer = {polygons: LEGACY_RECTANGLE};
	let editor = createEditor(layer);
	let polygon = {};
	let group = {
		hasLayer: () => true,
		removeLayer: () => {}
	};
	editor._getLayerGroup = () => group;
	editor._userSelectedLayer = null;
	editor.sortLayerUI = () => {};
	editor._selectPolygon = () => {};

	editor._addPolygonToLayerGroup(layer, polygon, true);
	assert.equal(editor.hasPolygonChanges(layer), true, 'create');

	editor._clearLayerDirty(layer);
	let handlers = {};
	polygon.on = (name, callback) => { handlers[name] = callback; };
	editor._clampPolygonToImageBounds = () => {};
	editor._updateSelectionOverlay = () => {};
	editor._registerPolygon(polygon, layer, 'F');
	handlers.dragend();
	assert.equal(editor.hasPolygonChanges(layer), true, 'drag');

	editor._clearLayerDirty(layer);
	editor._selectedPolygon = polygon;
	editor._clearSelection = () => {};
	editor._deleteSelectedPolygon();
	assert.equal(editor.hasPolygonChanges(layer), true, 'delete');

	editor._clearLayerDirty(layer);
	editor._drawingPolygon = polygon;
	editor._getPolygonLatLngs = () => [{lat: 1, lng: 1}, {lat: 2, lng: 2}, {lat: 3, lng: 3}];
	editor._clampLatLngToImageBounds = (latlng) => latlng;
	editor._isOpenPolygonPath = () => false;
	editor._clearPendingDrawingCommand = () => {};
	polygon.setLatLngs = () => {};
	editor._handleDrawingCommit({layer: polygon});
	assert.equal(editor.hasPolygonChanges(layer), true, 'drawing commit');
});
