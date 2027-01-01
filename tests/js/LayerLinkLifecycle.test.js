import test from 'node:test';
import assert from 'node:assert/strict';
import YLLayerEditor from '../../public/js/components/YLLayerEditor.js';
import YLLayer from '../../public/js/model/YLLayer.js';
import YLQuickInfo from '../../public/js/model/YLQuickInfo.js';

const original = globalThis.YLEditor;
test.afterEach(() => { if (original === undefined) delete globalThis.YLEditor; else globalThis.YLEditor = original; });
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return {promise, resolve, reject}; };
const info = id => new YLQuickInfo({baseID: id, type: 'HIView', title: `View ${id}`});

function fixture() {
    const layer = new YLLayer({id: 8, metadata: [], opacity: 0.41234567, polygons: 'legacy-byte-string', linkInfo: info(10).model});
    const component = Object.create(YLLayerEditor.prototype), view = {id: 7};
    const writes = [], reads = [], messages = [], errors = [];
    let generation = 1, editable = true, updates = 0;
    const manager = {
        setLayerLink: async (...args) => { writes.push(['set', ...args]); return true; },
        removeLayerLink: async (...args) => { writes.push(['remove', ...args]); return true; },
        getBaseQuickInfo: async id => { reads.push(id); return info(id); }
    };
    const gui = {checkEditAbility: () => editable, sendMessage: (...args) => messages.push(args), reportError: error => errors.push(error),
        _captureProjectContextToken: () => ({generation}), _isProjectContextTokenCurrent: token => token.generation === generation};
    Object.assign(component, {_view: view, _layers: [layer], _layerListView: {getCurrentLayer: () => layer, updateUI() {}},
        _propertyEditorView: {updateLayerLink: () => { updates++; }, updateUI() {}}});
    globalThis.YLEditor = {manager, gui};
    return {component, layer, view, manager, gui, writes, reads, messages, errors, updates: () => updates,
        replaceContext: () => { generation++; }, makeGuest: () => { editable = false; }};
}

test('Layer links keep immediate legacy persistence and refresh only link UI without touching metadata or geometry', async () => {
    const f = fixture(), before = JSON.stringify([f.layer.metadata, f.layer.polygons, f.layer.opacity]);
    assert.equal(await f.component.setLayerLinkTarget(11, f.layer), true);
    assert.equal(f.layer.linkInfo.baseID, 11);
    assert.deepEqual(f.writes, [['set', 8, 11]]); assert.deepEqual(f.reads, [11]);
    assert.deepEqual(f.messages.map(message => message[1]), [f.layer, f.view]);
    assert.equal(await f.component.removeLayerLinkTarget(f.layer), true);
    assert.equal(f.layer.linkInfo, null); assert.equal(f.layer.model.linkInfo, null);
    assert.deepEqual(f.writes[1], ['remove', 8]); assert.equal(f.updates(), 2);
    assert.equal(JSON.stringify([f.layer.metadata, f.layer.polygons, f.layer.opacity]), before);
});

test('overlapping Layer link operations are refused rather than queued and Guest calls make no writes', async () => {
    const f = fixture(), pending = deferred(); let writes = 0;
    f.manager.setLayerLink = () => { writes++; return pending.promise; };
    const first = f.component.setLayerLinkTarget(11, f.layer);
    assert.equal(await f.component.setLayerLinkTarget(12, f.layer), false);
    assert.equal(await f.component.removeLayerLinkTarget(f.layer), false);
    assert.equal(writes, 1); pending.resolve(true); assert.equal(await first, true);
    assert.equal(f.component._linkOperations.size, 0);
    f.makeGuest(); assert.equal(await f.component.setLayerLinkTarget(12, f.layer), false);
    assert.equal(await f.component.removeLayerLinkTarget(f.layer), false); assert.equal(writes, 1);
});

test('late Layer-link writes cannot read, mutate, report or dispatch into replacement contexts', async () => {
    const invalidations = [f => f.replaceContext(), f => { globalThis.YLEditor.manager = {}; },
        f => { globalThis.YLEditor.gui = {}; }, f => { f.component._view = {id: 7}; },
        f => { f.component._layers = []; }, f => f.component.dispose()];
    for (const invalidate of invalidations) for (const remove of [false, true]) for (const failure of [false, true]) {
        const f = fixture(), pending = deferred(), before = JSON.stringify(f.layer.model);
        f.manager[remove ? 'removeLayerLink' : 'setLayerLink'] = () => pending.promise;
        const operation = remove ? f.component.removeLayerLinkTarget(f.layer) : f.component.setLayerLinkTarget(11, f.layer);
        await Promise.resolve(); invalidate(f);
        if (failure) pending.reject(new Error('obsolete failure')); else pending.resolve(true);
        assert.equal(await operation, false); assert.equal(JSON.stringify(f.layer.model), before);
        assert.equal(f.reads.length + f.messages.length + f.errors.length + f.updates(), 0);
        assert.equal(f.component._linkOperations.size, 0);
    }
});

test('late link-label lookup is ignored, and context/permission changes before dispatch make no request', async () => {
    const f = fixture(), lookup = deferred(); f.manager.getBaseQuickInfo = () => lookup.promise;
    const operation = f.component.setLayerLinkTarget(11, f.layer);
    await Promise.resolve(); await Promise.resolve(); f.replaceContext(); lookup.resolve(info(11));
    assert.equal(await operation, false); assert.equal(f.layer.linkInfo.baseID, 10);
    assert.equal(f.messages.length + f.errors.length + f.updates(), 0);
    for (const invalidate of [f => f.replaceContext(), f => f.makeGuest()]) {
        const next = fixture(), pending = next.component.setLayerLinkTarget(11, next.layer); invalidate(next);
        assert.equal(await pending, false); assert.equal(next.writes.length, 0);
    }
});

test('current Layer-link failures retain the previous display, release single-flight state and allow explicit retry', async () => {
    for (const stage of ['write', 'lookup', 'missing-label', 'wrong-label', 'refused', 'remove']) {
        const f = fixture();
        if (stage === 'refused') f.manager.setLayerLink = async () => false;
        else if (stage === 'missing-label') f.manager.getBaseQuickInfo = async () => null;
        else if (stage === 'wrong-label') f.manager.getBaseQuickInfo = async () => info(99);
        else f.manager[stage === 'lookup' ? 'getBaseQuickInfo' : stage === 'remove' ? 'removeLayerLink' : 'setLayerLink'] = async () => { throw new Error('controlled 503'); };
        const saved = stage === 'remove' ? await f.component.removeLayerLinkTarget(f.layer) : await f.component.setLayerLinkTarget(11, f.layer);
        assert.equal(saved, false); assert.equal(f.layer.linkInfo.baseID, 10);
        assert.equal(f.errors.length, stage === 'refused' ? 0 : 1);
        assert.equal(f.component._linkOperations.size, 0); assert.equal(f.messages.length, 0);
        f.manager.setLayerLink = async () => true; f.manager.removeLayerLink = async () => true;
        f.manager.getBaseQuickInfo = async id => info(id);
        assert.equal(await f.component.setLayerLinkTarget(11, f.layer), true);
        assert.equal(f.layer.linkInfo.baseID, 11);
    }
});
