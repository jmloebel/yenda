import test from 'node:test';
import assert from 'node:assert/strict';
import YLGroupBrowser from '../../public/js/components/YLGroupBrowser.js';
import YLTagExplorer from '../../public/js/components/YLTagExplorer.js';
import GroupPropertyEditorView from '../../public/js/gui/views/GroupPropertyEditorView.js';
import YLGenericMetadataEditor from '../../public/js/components/YLGenericMetadataEditor.js';
import YLLightTableEditor from '../../public/js/components/YLLightTableEditor.js';
import YLGroup from '../../public/js/model/YLGroup.js';
import YLMessageTypes from '../../public/js/events/YLMessageTypes.js';

const group = (title='Baseline', type='regular', id=5) => new YLGroup({id,base:'YLGroup',uuid:`fixture-${id}`,projectID:1,type,
    sortOrder:'14,15', metadata:[{id:10,language:'de',contents:[{key:'HIBase.title',value:title}]}]});
const deferred = () => {let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};};
const original = globalThis.YLEditor;
test.afterEach(()=>{if(original===undefined) delete globalThis.YLEditor;else globalThis.YLEditor=original;});

function fixture(Type=YLGroupBrowser) {
    const current=group('Baseline',Type===YLTagExplorer?'tag':'regular');
    const component=Object.create(Type.prototype), properties=Object.create(GroupPropertyEditorView.prototype);
    const fields={draft:'Baseline',baseline:'Baseline',setMetadata(records) {this.records=records;this.draft=this.baseline=records[0].model.contents[0].value;},
        setEmptyText() {},hasChanges() {return this.draft!==this.baseline;}};
    Object.assign(properties,{_group:current,_metadataEditorControl:fields,_options:{editableTypes:[current.type]},_ui:{},setTagCount() {},updateUI() {}});
    const list={_groups:[current],getCurrentGroup:()=>component._group,setGroups(groups) {this._groups=groups;},
        setSelectedGroup(value) {component._group=value;},setBadge() {},updateUI() {},updateGroup() {}};
    const contents={current,values:[],getCurrentGroup() {return this.current;},setContents(value) {this.values=value;}};
    Object.assign(component,{_group:current,_groupListView:list,_groupContentsView:contents,_metadataEditorView:properties,
        _getDefaultLanguageID:()=> 'de',_syncSpecialGroups() {},_loadInitialBadges() {},_refreshGroupTagCount:async()=>0,
        _refreshGroupBadge:async()=>null,_refreshDisplayedContentInfo:async()=>false,_updateTitle() {},_sortTags:value=>value});
    let generation=1,errors=0;
    globalThis.YLEditor={manager:{},gui:{checkEditAbility:()=>true,reportError:()=>{errors++;},
        _captureProjectContextToken:()=>({generation}),_isProjectContextTokenCurrent:token=>token.generation===generation}};
    return {component,current,properties,fields,contents,list,replaceContext:()=>{generation++;},errors:()=>errors};
}

test('clean Group and Tag notifications update typed metadata and keep detached stable selection wrappers', () => {
    for (const Type of [YLGroupBrowser,YLTagExplorer]) {
        const {component,current,fields,contents}=fixture(Type), remote=group('Remote',current.type);
        component.receiveMessage(YLMessageTypes.ENTITY_CHANGED,remote);
        assert.equal(fields.draft,'Remote');assert.equal(current.metadata[0].model.contents[0].value,'Remote');
        assert.equal(contents.current,current);assert.notEqual(current.metadata,remote.metadata);
        remote.metadata[0].model.contents[0].value='Foreign mutation';
        assert.equal(current.metadata[0].model.contents[0].value,'Remote');
    }
});

test('Group and Tag drafts and pending saves survive entity, membership, sort and list refreshes', async () => {
    for (const Type of [YLGroupBrowser,YLTagExplorer]) for (const pending of [false,true]) {
        const {component,current,fields,contents,list}=fixture(Type);
        if(pending) component._savePromise=Promise.resolve(true);else fields.draft='Local unsaved annotation/title';
        const before=JSON.stringify(current.metadata.map(record=>record.model)),remote=group('Remote',current.type);
        remote.sortOrder='15,14';const remoteBefore=JSON.stringify(remote.model);
        component.receiveMessage(YLMessageTypes.ENTITY_CHANGED,remote);
        await component._applyLoadedContents(current,[{baseID:15},{baseID:14}]);
        component._setGroups([remote,group('Added',current.type,20)],current);
        assert.equal(fields.draft,pending?'Baseline':'Local unsaved annotation/title');
        assert.equal(JSON.stringify(current.metadata.map(record=>record.model)),before);
        assert.equal(current.sortOrder,'15,14');assert.deepEqual(contents.values.map(item=>item.baseID),[15,14]);
        assert.equal(list._groups[0],current);assert.equal(contents.current,current);
        assert.equal(JSON.stringify(remote.model),remoteBefore,'Local draft cannot rewrite the incoming event.');
    }
});

test('Group content loads reject out-of-order success/failure and old project/account or disposed completions', async () => {
    const {component,current,contents,fields,replaceContext,errors}=fixture();
    fields.draft='Keep draft';
    const first=deferred(),second=deferred();let calls=0;
    component._loadGroupContents=()=>++calls===1?first.promise:second.promise;
    const a=component.loadGroup(current),b=component.loadGroup(current);
    second.resolve([{baseID:15}]);await b;first.reject(new Error('older failure'));await a;
    assert.deepEqual(contents.values,[{baseID:15}]);assert.equal(errors(),0);assert.equal(fields.draft,'Keep draft');
    for(const invalidate of [replaceContext,()=>{component._disposed=true;}]) {
        const pending=deferred();component._loadGroupContents=()=>pending.promise;
        const operation=component.loadGroup(current);invalidate();pending.resolve([{baseID:14}]);await operation;
        assert.deepEqual(contents.values,[{baseID:15}]);
    }
});

test('Group loads ignore stale same-ID return journeys but report a current failure without resetting metadata', async () => {
    const {component,current,contents,fields,errors}=fixture();fields.draft='Keep';
    const older=deferred(),latest=deferred();let calls=0;
    component._loadGroupContents=()=>++calls===1?older.promise:latest.promise;
    const old=component.loadGroup(current);contents.current=group('Other','regular',20);
    const skipped=component.loadGroup(contents.current);latest.reject(new Error('current failure'));await skipped;
    assert.equal(errors(),1);assert.equal(contents.values,null);assert.equal(fields.draft,'Keep');
    contents.current=current;component._loadGroupContents=async()=>[{baseID:15}];await component.loadGroup(current);
    older.resolve([{baseID:14}]);await old;assert.deepEqual(contents.values,[{baseID:15}]);
});

test('Group navigation cannot acknowledge edits made during either an existing or requested save', async () => {
    for(const existing of [false,true]) {
        const {component,fields}=fixture(),pending=deferred();
        fields.draft='Before Save';
        globalThis.YLEditor.gui.displayUserChoiceDialog=async()=>1;
        component.saveChanges=()=>pending.promise;
        if(existing) component._savePromise=pending.promise;
        const navigation=component.askToSaveOrCancelChanges();await Promise.resolve();
        fields.baseline='Before Save';fields.draft='Typed during Save';pending.resolve(true);
        assert.equal(await navigation,false);assert.equal(fields.draft,'Typed during Save');
    }
});

test('Text/URL and Light Table notifications cannot replace a clean-looking model during pending Save', () => {
    for(const Type of [YLGenericMetadataEditor,YLLightTableEditor]) {
        const component=Object.create(Type.prototype),original={id:14},remote={id:14};let replaced=0;
        Object.assign(component,{_base:original,_lightTable:original,_savePromise:Promise.resolve(true),
            _editorView:{hasChanges:()=>false,setBase:()=>{replaced++;},setLightTable:()=>{replaced++;}},_updateTitle() {}});
        component.receiveMessage(YLMessageTypes.ENTITY_CHANGED,remote);assert.equal(replaced,0);
        component._savePromise=null;component.receiveMessage(YLMessageTypes.ENTITY_CHANGED,remote);assert.equal(replaced,1);
    }
});
