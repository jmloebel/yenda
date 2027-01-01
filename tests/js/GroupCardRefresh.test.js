import test from 'node:test';
import assert from 'node:assert/strict';
import YLGroupBrowser from '../../public/js/components/YLGroupBrowser.js';
import YLTagExplorer from '../../public/js/components/YLTagExplorer.js';
import YLGroup from '../../public/js/model/YLGroup.js';
import YLQuickInfo from '../../public/js/model/YLQuickInfo.js';
import YLMessageTypes from '../../public/js/events/YLMessageTypes.js';
import {JSDOM} from 'jsdom';
import {readFileSync} from 'node:fs';
import YLContentList from '../../public/js/gui/YLContentList.js';
import YLQuickInfoUI from '../../public/js/gui/YLQuickInfoUI.js';
import YLEditorGUI from '../../public/js/gui/YLEditorGUI.js';

const info = (baseID, title = 'old', relatedID = null) => new YLQuickInfo({baseID, title, relatedID, type:'HIText', preview:'{#}regular{#}Two\nlines'});
const defer = () => { let resolve, reject; const promise = new Promise((a,b) => {resolve=a;reject=b;}); return {promise,resolve,reject}; };
function fixture(Type = YLGroupBrowser) {
    const component = Object.create(Type.prototype), updates = [], errors = [], calls = [];
    let project = {id:1}, group = new YLGroup({id:1,type:'import'}), contents = [info(14),info(15),info(16),info(6,'Object',7)];
    component._groupContentsView = {getCurrentGroup:()=>group,getContents:()=>contents,updateQuickInfo(value) {
        updates.push(value); const index = contents.findIndex(i=>i.baseID===value.baseID); if(index<0)return false; contents[index]=value;return true;
    }};
    const manager = {getProject:()=>project, getBaseQuickInfo:async id=>{calls.push(id);return info(id,'saved');}};
    globalThis.YLEditor = {manager,gui:{reportError:e=>errors.push(e)}};
    return {component, manager, calls, updates, errors, setProject:value=>{project=value;},setGroup:value=>{group=value;},setContents:value=>{contents=value;}};
}

test('Group Browser refreshes saved Text, URL, Light Table and related Object cards via the existing message bus', async () => {
    const f=fixture();
    for(const id of [14,15,16,7]) await f.component._refreshDisplayedContentInfo({id});
    assert.deepEqual(f.calls,[14,15,16,6]); assert.deepEqual(f.updates.map(i=>i.title),['saved','saved','saved','saved']);
    await f.component._refreshDisplayedContentInfo({id:999}); assert.equal(f.calls.length,4);
    let received; f.component._refreshDisplayedContentInfo=base=>{received=base;};
    f.component.receiveMessage(YLMessageTypes.ENTITY_CHANGED,{id:14}); assert.equal(received.id,14);
});

test('Tag Explorer inherits the same context-bound card refresh', async () => {
    const f=fixture(YLTagExplorer);
    assert.equal(YLTagExplorer.prototype._refreshDisplayedContentInfo,YLGroupBrowser.prototype._refreshDisplayedContentInfo);
    await f.component._refreshDisplayedContentInfo({id:14}); assert.equal(f.updates[0].title,'saved');
});

test('out-of-order responses cannot roll a card back, while unrelated cards refresh independently', async () => {
    const f=fixture(), a=defer(),b=defer(),c=defer(); let n=0;
    f.manager.getBaseQuickInfo=()=>[a,b,c][n++].promise;
    const first=f.component._refreshDisplayedContentInfo({id:14}), second=f.component._refreshDisplayedContentInfo({id:14}), other=f.component._refreshDisplayedContentInfo({id:15});
    b.resolve(info(14,'latest')); c.resolve(info(15,'other')); await Promise.all([second,other]);
    a.resolve(info(14,'stale')); assert.equal(await first,false);
    assert.deepEqual(f.updates.map(i=>i.title),['latest','other']); assert.equal(f.component._quickInfoRequests.size,0);
});

test('project/group/list replacement and component close reject delayed successes and errors', async () => {
    for(const replace of [f=>f.setProject({id:2}),f=>f.setGroup(new YLGroup({id:2})),f=>f.setContents([info(14)]),f=>f.component.dispose()]) {
        for(const fail of [false,true]) {
            const f=fixture(),pending=defer(); f.manager.getBaseQuickInfo=()=>pending.promise;
            const result=f.component._refreshDisplayedContentInfo({id:14}); replace(f);
            if(fail)pending.reject(new Error('late failure'));else pending.resolve(info(14,'late'));
            assert.equal(await result,false);assert.deepEqual(f.updates,[]);assert.deepEqual(f.errors,[]);
        }
    }
});

test('failed or mismatched reads preserve the existing card and remain retryable without research writes', async () => {
    const f=fixture(); f.manager.getBaseQuickInfo=async()=>{throw new Error('unavailable');};
    assert.equal(await f.component._refreshDisplayedContentInfo({id:14}),false); assert.equal(f.errors.length,1); assert.deepEqual(f.updates,[]);
    f.manager.getBaseQuickInfo=async()=>info(15,'wrong entity');
    assert.equal(await f.component._refreshDisplayedContentInfo({id:14}),false);assert.deepEqual(f.updates,[]);
    f.manager.getBaseQuickInfo=async()=>info(14,'retry');
    assert.equal(await f.component._refreshDisplayedContentInfo({id:14}),true);assert.equal(f.updates[0].title,'retry');
});

test('an older multi-card refresh cannot start another stale read after newer data was applied', async () => {
    const f=fixture(), first=defer(); f.setContents([info(14,'a',7),info(15,'b',7)]); let calls=0;
    f.manager.getBaseQuickInfo=async id=>{calls++;return calls===1?first.promise:info(id,'new');};
    const old=f.component._refreshDisplayedContentInfo({id:7});
    await f.component._refreshDisplayedContentInfo({id:7}); first.resolve(info(14,'old')); await old;
    assert.equal(calls,3);assert.deepEqual(f.updates.map(i=>i.title),['new','new']);assert.equal(f.component._quickInfoRequests.size,0);
});

test('incremental card refresh keeps row identity, selection, order and unaffected image previews', t => {
    const dom=new JSDOM('<!doctype html><body></body>',{runScripts:'outside-only'});
    dom.window.eval(readFileSync(new URL('../../public/libs/jquery.min.js',import.meta.url),'utf8'));
    const old=globalThis.$; globalThis.$=dom.window.$;t.after(()=>{globalThis.$=old;dom.window.close();});
    const list=new YLContentList(null,{autoLoadPreviews:false});
    list.contents=[new YLQuickInfo({baseID:1,title:'old',type:'HIURL',preview:'https://example.test'}),new YLQuickInfo({baseID:2,title:'image',type:'HIView',preview:null})];
    dom.window.document.body.append(list.ui[0]);list.selectIndex(0);list.selectIndex(1,true);
    list.itemUIs[1].setPreview('blob:synthetic-existing');
    const rows=list.itemUIs.map(i=>i.ui[0]),background=list.itemUIs[1]._ui.preview.css('background-image');
    assert.equal(list.updateContent(new YLQuickInfo({baseID:1,title:'saved',type:'HIURL',preview:'https://example.test'})),true);
    assert.deepEqual(list.itemUIs.map(i=>i.ui[0]),rows);assert.deepEqual(list.selection.map(i=>i.baseID),[1,2]);
    assert.equal(list.itemUIs[0]._ui.title.text(),'saved');assert.equal(list.itemUIs[1]._ui.preview.css('background-image'),background);
    assert.equal(list.updateContent(new YLQuickInfo({baseID:99})),false);
});

test('older thumbnail success or failure cannot settle a refreshed card preview', async t => {
    const dom=new JSDOM('<!doctype html><body></body>',{runScripts:'outside-only'});
    dom.window.eval(readFileSync(new URL('../../public/libs/jquery.min.js',import.meta.url),'utf8'));
    const old=globalThis.$; globalThis.$=dom.window.$;t.after(()=>{globalThis.$=old;dom.window.close();});
    for(const fail of [false,true]) {
        const pending=defer(), current=defer(); let calls=0;
        globalThis.YLEditor={manager:{getImage:()=>[pending,current][calls++].promise}};
        const card=new YLQuickInfoUI(new YLQuickInfo({baseID:6,title:'Object',relatedID:7,type:'HIObject',count:2,preview:null}));
        const first=YLEditorGUI.prototype.loadPreview(card);
        // Even a refreshed representation of the same image invalidates old data.
        card.setContent(new YLQuickInfo({baseID:6,title:'Object refreshed',relatedID:7,type:'HIObject',count:2,preview:null}));
        const second=YLEditorGUI.prototype.loadPreview(card);
        if(fail)pending.reject(new Error('stale image failure'));else pending.resolve('blob:stale');
        await first;assert.equal(card.needsPreview,true);assert.equal(card._ui.preview.css('background-image'),'');
        current.resolve('blob:current');await second;
        assert.equal(card.needsPreview,false);assert.match(card._ui.preview.css('background-image'),/blob:current/);
    }
});
