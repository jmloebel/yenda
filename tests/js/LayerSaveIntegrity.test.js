import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import LayerPropertyEditorView from '../../public/js/gui/views/LayerPropertyEditorView.js';
import LayerPolygonEditorView from '../../public/js/gui/views/LayerPolygonEditorView.js';
import YLLayerEditor from '../../public/js/components/YLLayerEditor.js';
import YLLayer from '../../public/js/model/YLLayer.js';

const originalRuntime = globalThis.YLEditor;
test.afterEach(() => { if (originalRuntime === undefined) delete globalThis.YLEditor; else globalThis.YLEditor = originalRuntime; });
const RECT = 'R;0.100000#0.100000;0.400000#0.100000;0.400000#0.400000;0.100000#0.400000';
const MOVED = 'R;0.2#0.1;0.5#0.1;0.5#0.4;0.2#0.4';
const NEWER = 'R;0.3#0.1;0.6#0.1;0.6#0.4;0.3#0.4';
const field = () => ({value: '', val(value) { if (arguments.length) this.value = value; return arguments.length ? this : this.value; }});
function layer() { return new YLLayer({id: 8, uuid: 'fixture-layer', metadata: [], red: 240, green: 190, blue: 60, opacity: 0.41234567, polygons: RECT}); }
function properties(target) {
    const view = Object.create(LayerPropertyEditorView.prototype);
    Object.assign(view, {_layer: null, _propertyDirty: false, _syncingOpacity: false,
        _metadataEditorControl: {setMetadata() {}, setEmptyText() {}, resetChanges() {}, hasChanges: () => false},
        _ui: {opacitySlider: field(), opacityField: field(), colorPicker: field(), tagsButton: {setBase() {}}}});
    for (const name of ['_setEditingEnabled', '_syncColorSelection', 'updateLayerLink', 'refreshTagCount', 'updateUI',
        '_updatePropertySummary', '_refreshDependentViews', '_updateColorSwatch', 'updateContent']) view[name] = () => {};
    view.setLayer(target);
    return view;
}
function polygons(target) {
    const view = Object.create(LayerPolygonEditorView.prototype);
    Object.assign(view, {_layerPolygonDirty: new WeakMap([[target, false]]), _notifyPendingChangesUpdated() {},
        cleanupPolygons() {}, updateUI() {}, _serializeLayerPolygons: () => MOVED});
    return view;
}
function editor(target, props, shapes, update, canEdit = true) {
    globalThis.YLEditor = {manager: {updateLayerProperties: update}, gui: {checkEditAbility: () => canEdit, sendMessage() {}, reportError() {}}};
    const component = Object.create(YLLayerEditor.prototype);
    Object.assign(component, {_layers: [target], _layer: target, _propertyEditorView: props, _polygonEditorView: shapes,
        _layerListView: {getCurrentLayer: () => target, updateUI() {}}, _updateTitle() {}});
    return component;
}

test('opening, refreshing and resetting Layer properties preserve exact stored opacity and polygon bytes', () => {
    const target = layer(), before = JSON.stringify(target.model), view = properties(target);
    assert.equal(JSON.stringify(target.model), before);
    assert.equal(view.hasPropertyChanges(), false);
    view.refreshLayerDisplay();
    assert.equal(JSON.stringify(target.model), before);
    view._setOpacityValue(180);
    view._applyLayerColor({red: 10, green: 20, blue: 30});
    assert.equal(view.hasPropertyChanges(), true);
    view.resetChanges();
    assert.equal(JSON.stringify(target.model), before);
    assert.equal(view.hasPropertyChanges(), false);
});

test('a late successful Layer save acknowledges only submitted geometry and properties, retaining newer edits', async () => {
    const target = layer(), props = properties(target), shapes = polygons(target);
    shapes._markLayerDirty(target); props._setOpacityValue(160);
    let resolve, calls = [];
    const component = editor(target, props, shapes, (...args) => { calls.push(args); return new Promise(r => { resolve = r; }); });
    const pending = component.saveChanges();
    assert.equal(component.saveChanges(), pending, 'Save remains single-flight.');
    await Promise.resolve();
    props._setOpacityValue(210); props._applyLayerColor({red: 5, green: 15, blue: 25});
    shapes._serializeLayerPolygons = () => NEWER; shapes._markLayerDirty(target);
    resolve(true); assert.equal(await pending, true);
    assert.deepEqual(calls[0].slice(0, 6), [8, 240, 190, 60, 160 / 255, MOVED]);
    assert.equal(target.polygons, MOVED, 'Server baseline acknowledges the submitted polygon only.');
    assert.equal(target.opacity, 210 / 255, 'New local properties remain visible.');
    assert.equal(props.hasPropertyChanges(), true);
    assert.equal(shapes.hasPolygonChanges(target), true);
    assert.equal(shapes.getPolygonModelForSave(target), NEWER);
    props.resetChanges();
    assert.equal(target.opacity, 160 / 255, 'Reset returns to the successful save, not the newer draft.');
    assert.equal(target.red, 240);
    globalThis.YLEditor.manager.updateLayerProperties = async (...args) => { calls.push(args); return true; };
    assert.equal(await component.saveChanges(), true);
    assert.equal(target.polygons, NEWER);
    assert.equal(shapes.hasPolygonChanges(target), false);
});

test('failed or rejected property saves keep geometry, exact baseline and retryable changes; Guests cannot write', async () => {
    for (const rejection of [false, new Error('synthetic 503')]) {
        const target = layer(), props = properties(target), shapes = polygons(target);
        shapes._markLayerDirty(target);
        const component = editor(target, props, shapes, async () => { if (rejection instanceof Error) throw rejection; return rejection; });
        assert.equal(await component.saveChanges(), false);
        assert.equal(target.opacity, 0.41234567);
        assert.equal(target.polygons, RECT);
        assert.equal(shapes.hasPolygonChanges(target), true);
        globalThis.YLEditor.manager.updateLayerProperties = async () => true;
        assert.equal(await component.saveChanges(), true);
        assert.equal(target.polygons, MOVED);
        assert.equal(shapes.hasPolygonChanges(target), false);
    }
    const target = layer(), props = properties(target), shapes = polygons(target);
    shapes._markLayerDirty(target);
    const component = editor(target, props, shapes, () => { throw new Error('Guest issued a write'); }, false);
    assert.equal(await component.saveChanges(), false);
    assert.equal(target.polygons, RECT);
});

test('navigation cannot discard edits made during its awaited save or reuse an earlier clean decision', async () => {
    const target = layer(), props = properties(target), shapes = polygons(target);
    props._setOpacityValue(160);
    let finish, submitted;
    const received = new Promise(resolve => { submitted = resolve; });
    const response = new Promise(resolve => { finish = resolve; });
    const component = editor(target, props, shapes, () => { submitted(); return response; });
    globalThis.YLEditor.gui.displayUserChoiceDialog = async () => 1;
    const leaving = component.askToSaveOrCancelChanges();
    await received; props._setOpacityValue(210); finish(true);
    assert.equal(await leaving, false, 'Do not close/switch after only the earlier draft was saved.');
    assert.equal(props.hasPropertyChanges(), true);
    let finishSecond;
    globalThis.YLEditor.manager.updateLayerProperties = () => new Promise(resolve => { finishSecond = resolve; });
    const saving = component.saveChanges();
    let prompted = 0;
    globalThis.YLEditor.gui.displayUserChoiceDialog = async () => { prompted++; return -1; };
    const secondLeaving = component.askToSaveOrCancelChanges();
    props._setOpacityValue(230); finishSecond(true);
    assert.equal(await saving, true);
    assert.equal(await secondLeaving, false);
    assert.equal(prompted, 1, 'Recheck pending changes after an existing save finishes.');
});

test('an assistance preflight cannot mix newer property values into the captured polygon save', async () => {
    const target = layer(), props = properties(target), shapes = polygons(target);
    shapes._markLayerDirty(target);
    let allow;
    shapes.prepareAssistanceAdoption = () => new Promise(resolve => { allow = resolve; });
    let sent;
    const component = editor(target, props, shapes, async (...args) => { sent = args; return true; });
    const pending = component.saveChanges();
    props._setOpacityValue(220); allow('fixture-adoption');
    assert.equal(await pending, true);
    assert.equal(sent[4], 0.41234567);
    assert.equal(sent[5], MOVED);
    assert.deepEqual(sent[6], {adoptionToken: 'fixture-adoption'});
    assert.equal(props.hasPropertyChanges(), true);
});

test('rich-text toolbar layout permits wrapping instead of hiding narrow-panel controls', () => {
    const css = readFileSync(new URL('../../public/css/yleditor.css', import.meta.url), 'utf8');
    const toolbar = css.match(/\.yltextfield-rich \.note-toolbar \{([^}]+)\}/)[1];
    const group = css.match(/\.yltextfield-rich \.note-toolbar \.btn-group \{([^}]+)\}/)[1];
    assert.match(toolbar, /display:\s*flex/);
    assert.match(toolbar, /flex-wrap:\s*wrap/);
    assert.doesNotMatch(toolbar, /overflow:\s*hidden|white-space:\s*nowrap/);
    assert.match(group, /flex-wrap:\s*wrap/);
    assert.match(group, /max-width:\s*100%/);
});
