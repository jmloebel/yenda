import test from 'node:test';
import assert from 'node:assert/strict';
import YLLightTableEditor from '../../public/js/components/YLLightTableEditor.js';
import LightTableEditorView from '../../public/js/gui/views/LightTableEditorView.js';
import YLEditorGUI from '../../public/js/gui/YLEditorGUI.js';
import YLLightTable from '../../public/js/model/YLLightTable.js';
import {installBrowserDOMGlobals} from './helpers/browserDOM.js';

installBrowserDOMGlobals();
const originalRuntime = globalThis.YLEditor;
test.afterEach(() => {if (originalRuntime === undefined) delete globalThis.YLEditor; else globalThis.YLEditor = originalRuntime;});
const defer = () => {let resolve, reject; const promise = new Promise((a, b) => {resolve = a; reject = b;}); return {promise, resolve, reject};};
const XML = '<lita><title xml:lang="de">Saved</title><title xml:lang="en">English</title><frame x="24" y="88" width="160" height="100"><frameContent ref="view-uuid" x="0" y="0" width="160" height="100"/></frame><frameAnn visible="true" x="14" y="88" width="200" height="200"><annotation xml:lang="de"><line>First</line><line>Second</line></annotation></frameAnn><legacyFlag value="preserve"/></lita>';

function fixture() {
    const table = new YLLightTable({id: 16, uuid: 'table-uuid', title: 'Saved', timestamp: 100, xml: XML, projectID: 1});
    const view = Object.create(LightTableEditorView.prototype);
    Object.assign(view, {_assetPromises: new Map(), _resolvedAssets: new Map(), _defaultLanguage: 'de', _projectLanguages: ['de', 'en'], _propertiesView: null});
    // DOM rendering is covered separately; execute actual snapshot, XML,
    // dirty/baseline, Reset, component Save and navigation/context methods.
    for (const name of ['_syncTitleInput', '_render', '_refreshDebugXML', 'updateUI', 'emitIntent']) view[name] = () => {};
    view.setLightTable(table);
    const gui = Object.create(YLEditorGUI.prototype), pending = defer(), writes = [], messages = [], errors = [];
    let user = {id: 2}, project = {id: 1};
    const manager = {state: 2, IN_PROJECT: 2, getCurrentUser: () => user, getProject: () => project,
        updateLightTable: submitted => {writes.push(submitted); return pending.promise;}};
    const runtime = {manager, gui}; globalThis.YLEditor = runtime;
    Object.assign(gui, {_projectContextGeneration: 0, _getEditorRuntime: () => runtime,
        checkEditAbility: () => true, displayUserChoiceDialog: async () => 1,
        sendMessage: (...args) => messages.push(args), reportError: error => errors.push(error)});
    const component = Object.create(YLLightTableEditor.prototype);
    Object.assign(component, {_lightTable: table, _editorView: view, _savePromise: null, _updateTitle() {}});
    return {component, view, table, gui, manager, runtime, pending, writes, messages, errors,
        setProject: value => {project = value;}, setUser: value => {user = value;}};
}

test('Light Table save acknowledges only its submitted title, annotation and geometry; newer edits remain dirty', async () => {
    const f = fixture(), {component, view, table, pending, writes} = f;
    view.applyPrimaryTitle('Submitted'); view._state.frames[0].x = 40;
    const before = JSON.stringify(table.model), saved = view.captureSaveState();
    const saving = component.saveChanges(); assert.equal(component.saveChanges(), saving);
    assert.equal(writes.length, 1); assert.ok(writes[0] instanceof YLLightTable);
    assert.notEqual(writes[0], table); assert.equal(JSON.stringify(table.model), before);
    view.applyPrimaryTitle('Newer'); view._state.frames[0].x = 90;
    view._state.frameAnnotation.annotationMap.de = 'Later<br>text';
    pending.resolve(true); assert.equal(await saving, true);
    assert.equal(table.title, 'Submitted'); assert.match(table.xml, /x="40"/); assert.doesNotMatch(table.xml, /Later/);
    assert.equal(view.getPrimaryTitle(), 'Newer'); assert.equal(view._state.frames[0].x, 90);
    assert.equal(view.hasChanges(), true); assert.deepEqual(view._baseline, saved);
    assert.equal(f.messages.length, 1); assert.equal(f.messages[0][1], table);
    f.manager.updateLightTable = async submitted => {writes.push(submitted); return true;};
    assert.equal(await component.saveChanges(), true); assert.equal(view.hasChanges(), false);
    assert.equal(table.title, 'Newer'); assert.match(table.xml, /Later/); assert.match(table.xml, /legacyFlag value="preserve"/);
});

test('Reset during a pending save cannot falsely discard the later successful server baseline', async () => {
    const {component, view, table, pending} = fixture();
    view.applyPrimaryTitle('Submitted'); view._state.frames[0].x = 40;
    const saving = component.saveChanges(); view.resetChanges();
    assert.equal(view.getPrimaryTitle(), 'Saved'); assert.equal(view.hasChanges(), false);
    pending.resolve(true); await saving;
    assert.equal(table.title, 'Submitted'); assert.equal(view.getPrimaryTitle(), 'Saved');
    assert.equal(view.hasChanges(), true, 'The reset-to-old composition differs from the accepted server version.');
    view.resetChanges(); assert.equal(view.getPrimaryTitle(), 'Submitted');
    assert.equal(view._state.frames[0].x, 40); assert.equal(view.hasChanges(), false);
});

test('failed and false Light Table responses preserve canonical bytes and all newer drafts for explicit retry', async () => {
    for (const fails of [true, false]) {
        const {component, view, table, pending, manager, errors} = fixture();
        const before = JSON.stringify(table.model); view.applyPrimaryTitle('First draft');
        const saving = component.saveChanges(); view.applyPrimaryTitle('Retained newer draft');
        if (fails) pending.reject(new Error('synthetic 503')); else pending.resolve(false);
        assert.equal(await saving, false); assert.equal(JSON.stringify(table.model), before);
        assert.equal(view.getPrimaryTitle(), 'Retained newer draft'); assert.equal(view.hasChanges(), true);
        assert.equal(errors.length, fails ? 1 : 0);
        manager.updateLightTable = async () => true; assert.equal(await component.saveChanges(), true);
        assert.equal(table.title, 'Retained newer draft'); assert.equal(view.hasChanges(), false);
    }
    const f = fixture(); f.view.applyPrimaryTitle('Guest draft'); f.gui.checkEditAbility = () => false;
    assert.equal(await f.component.saveChanges(), false); assert.equal(f.writes.length, 0);
});

test('Light Table navigation rechecks unsaved work after both a new save and an already pending save', async () => {
    const f = fixture(); f.view.applyPrimaryTitle('Submitted');
    const leaving = f.component.requestClose(); await Promise.resolve();
    f.view.applyPrimaryTitle('Newer'); f.pending.resolve(true);
    assert.equal(await leaving, false); assert.equal(f.view.hasChanges(), true);
    const next = defer(); f.manager.updateLightTable = () => next.promise;
    const saving = f.component.saveChanges(); let prompts = 0;
    f.gui.displayUserChoiceDialog = async () => {prompts++; return -1;};
    const leavingAgain = f.component.requestClose();
    f.view.applyPrimaryTitle('Newest'); next.resolve(true);
    assert.equal(await saving, true); assert.equal(await leavingAgain, false); assert.equal(prompts, 1);
});

test('late Light Table success or failure cannot acknowledge or notify a disposed/replaced project or account', async () => {
    for (const replace of [f => f.component.dispose(), f => f.gui._projectContextGeneration++,
        f => f.setProject({id: 2}), f => f.setUser({id: 3}), f => {f.runtime.manager = {};},
        f => {f.component._lightTable = new YLLightTable({...f.table.model});}]) {
        for (const fail of [false, true]) {
            const f = fixture(), before = JSON.stringify(f.table.model); f.view.applyPrimaryTitle('Submitted');
            const saving = f.component.saveChanges(); replace(f);
            if (fail) f.pending.reject(new Error('late failure')); else f.pending.resolve(true);
            assert.equal(await saving, false); assert.equal(JSON.stringify(f.table.model), before);
            assert.equal(f.view.hasChanges(), true); assert.equal(f.messages.length, 0); assert.equal(f.errors.length, 0);
        }
    }
});
