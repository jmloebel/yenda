import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {JSDOM} from 'jsdom';
import LightTableEditorView from '../../public/js/gui/views/LightTableEditorView.js';
import YLLightTableEditor from '../../public/js/components/YLLightTableEditor.js';
import YLView from '../../public/js/model/YLView.js';
import YLQuickInfo from '../../public/js/model/YLQuickInfo.js';
import {t} from '../../public/js/util/Localization.js';

const defer = () => {let resolve, reject; const promise = new Promise((a, b) => {resolve = a; reject = b;}); return {promise, resolve, reject};};
const xml = '<lita><title xml:lang="de">Comparison</title>' + [0, 250].map(x =>
    `<frame x="${x}" y="20" width="160" height="100"><frameContent ref="view-uuid" x="0" y="0" width="160" height="100"/></frame>`).join('') + '</lita>';
const table = () => ({id: 16, uuid: 'table-uuid', title: 'Comparison', xml});

function fixture(context) {
    const dom = new JSDOM('<!doctype html><body></body>', {runScripts: 'outside-only'});
    dom.window.eval(readFileSync(new URL('../../public/libs/jquery.min.js', import.meta.url), 'utf8'));
    const previous = new Map();
    for (const key of ['window', 'document', 'DOMParser', 'XMLSerializer', 'Node', 'Element', 'Document', '$']) {
        previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        globalThis[key] = dom.window[key];
    }
    // Only the native resize primitive and service boundary are adapted.
    $.fn.resizable = function() {return this;};
    const view = new LightTableEditorView(), calls = [], pending = defer();
    view.component = {handleViewIntent(intent) {
        calls.push(intent);
        if (intent === 'lighttable-editor:get-base') return new YLView({id: 7, uuid: 'view-uuid', width: 160, height: 100});
        if (intent === 'lighttable-editor:get-quick-info') return new YLQuickInfo({baseID: 7, title: 'Front', type: 'HIView'});
        if (intent === 'lighttable-editor:get-image') return pending.promise;
        if (intent === 'lighttable-editor:can-edit') return true;
    }};
    view.ui.appendTo(dom.window.document.body);
    context.after(() => {
        view.dispose(); dom.window.close();
        for (const [key, descriptor] of previous) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key];
        }
    });
    view.setLightTable(table());
    return {view, calls, pending};
}

test('one shared media read paints every repeated Light Table frame without changing its composition', async context => {
    const {view, calls, pending} = fixture(context);
    const before = view.getSerializedXML();
    const promises = [...view._assetPromises.values()];
    for (const frame of view._state.frames) assert.equal(view._frameElements.get(frame.id).placeholder.text(), t('lighttable.loadingView'));
    pending.resolve('blob:synthetic-view'); await Promise.all(promises);
    assert.equal(calls.filter(call => call === 'lighttable-editor:get-image').length, 1);
    assert.equal(view._assetPromises.size, 0);
    for (const frame of view._state.frames) {
        const binding = view._frameElements.get(frame.id);
        assert.match(binding.media.css('background-image'), /blob:synthetic-view/);
        assert.equal(binding.placeholder.css('display'), 'none');
        assert.equal(binding.title.text(), 'Front');
    }
    assert.equal(view.getSerializedXML(), before); assert.equal(view.hasChanges(), false);
});

test('unavailable shared media settles every placeholder and explicit table reload can retry', async context => {
    const {view, pending} = fixture(context), promises = [...view._assetPromises.values()];
    pending.reject(new Error('synthetic media failure')); await Promise.all(promises);
    for (const frame of view._state.frames) assert.equal(view._frameElements.get(frame.id).placeholder.text(), t('lighttable.viewUnavailable'));
    assert.equal(view._assetPromises.size, 0); assert.equal(view.hasChanges(), false);
    const retry = defer();
    view._resolveReferenceAsset = () => retry.promise;
    view.setLightTable(table()); const retried = [...view._assetPromises.values()];
    retry.resolve({imageUrl: 'blob:retry', title: 'Retried'}); await Promise.all(retried);
    for (const frame of view._state.frames) assert.equal(view._frameElements.get(frame.id).title.text(), 'Retried');
});

test('completion paints current occurrences after duplication, removal, reordering or Reset, not captured frame ids', async context => {
    const {view, pending} = fixture(context), promises = [...view._assetPromises.values()];
    view._selectedFrameID = view._state.frames[0].id;
    view.duplicateSelectedFrame();
    const removed = view._state.frames.shift();
    view._state.frames.reverse(); view._render();
    pending.resolve('blob:current'); await Promise.all(promises);
    assert.equal(view._frameElements.has(removed.id), false);
    for (const [index, frame] of view._state.frames.entries()) {
        const binding = view._frameElements.get(frame.id);
        assert.match(binding.media.css('background-image'), /blob:current/);
        assert.equal(Number(binding.element.css('z-index')), index + 1);
    }
    view.resetChanges(); assert.equal(view.hasChanges(), false);
    assert.equal(view._state.frames.length, 2);
    for (const frame of view._state.frames) assert.match(view._frameElements.get(frame.id).media.css('background-image'), /blob:current/);
});

test('old asset completion cannot replace a reloaded table or paint after component disposal', async context => {
    const {view, pending} = fixture(context), old = [...view._assetPromises.values()];
    // Let the original service chain enter the pending image read first.
    for (let i = 0; i < 10; i++) await Promise.resolve();
    const next = defer(); view._resolveReferenceAsset = () => next.promise;
    view.setLightTable(table()); const current = [...view._assetPromises.values()];
    next.resolve({imageUrl: 'blob:new', title: 'Current'}); await Promise.all(current);
    pending.resolve('blob:obsolete'); await Promise.all(old);
    for (const frame of view._state.frames) assert.equal(view._frameElements.get(frame.id).title.text(), 'Current');
    const closed = defer(); view._resolveReferenceAsset = () => closed.promise;
    view.setLightTable(table()); const final = [...view._assetPromises.values()];
    const component = Object.create(YLLightTableEditor.prototype); component._editorView = view; component.dispose();
    closed.resolve({imageUrl: 'blob:closed', title: 'Must not paint'}); await Promise.all(final);
    assert.equal(view._resolvedAssets.size, 0); assert.equal(view._assetPromises.size, 0);
    for (const frame of view._state.frames) assert.notEqual(view._frameElements.get(frame.id).title.text(), 'Must not paint');
    assert.equal(await view._ensureFrameAsset(view._state.frames[0]), null);
});
