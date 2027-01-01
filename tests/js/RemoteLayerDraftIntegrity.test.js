import test from 'node:test';
import assert from 'node:assert/strict';
import YLLayerEditor from '../../public/js/components/YLLayerEditor.js';
import YLObjectEditor from '../../public/js/components/YLObjectEditor.js';
import YLMessageTypes from '../../public/js/events/YLMessageTypes.js';
import YLView from '../../public/js/model/YLView.js';
import YLObject from '../../public/js/model/YLObject.js';
import YLInscription from '../../public/js/model/YLInscription.js';
import LayerPropertyEditorView from '../../public/js/gui/views/LayerPropertyEditorView.js';
import LayerPolygonEditorView from '../../public/js/gui/views/LayerPolygonEditorView.js';
import ObjectContentEditView from '../../public/js/gui/views/ObjectContentEditView.js';

const RECT = 'R;0.100000#0.100000;0.4#0.1;0.4#0.4;0.1#0.4';
const MOVED = 'R;0.2#0.1;0.5#0.1;0.5#0.4;0.2#0.4';
const metadata = title => [{id: 100, language: {languageId: 'de'}, contents: [{key: 'HIBase.title', value: title}]}];
const layerModel = (id, title='Baseline', polygons=RECT) => ({id, base:'YLLayer', projectID:4, uuid:`layer-${id}`,
    metadata:metadata(title), polygons, red:240, green:190, blue:60, opacity:0.41234567, linkInfo:null});
const view = (layers=[layerModel(31), layerModel(32,'Other')]) => new YLView({id:30, base:'YLView', uuid:'view-30', projectID:4,
    width:100, height:100, sortOrder:layers.map(layer => layer.id).join(','), metadata:metadata('Front'), layers});
const field = () => ({val() {return this;}});
const previousRuntime=globalThis.YLEditor;
test.afterEach(() => {if(previousRuntime===undefined) delete globalThis.YLEditor; else globalThis.YLEditor=previousRuntime;});

function fixture() {
    globalThis.YLEditor={gui:{checkEditAbility:()=>true}};
    const source=view(), local=YLLayerEditor.detachView(source), component=Object.create(YLLayerEditor.prototype);
    let selected=local.layers[0];
    const records={draft:'Baseline', baseline:'Baseline', setMetadata(records) {
        this.baseline=this.draft=records[0].model.contents[0].value;
    }, setEmptyText() {}, hasChanges() {return this.draft!==this.baseline;}};
    const properties=Object.create(LayerPropertyEditorView.prototype);
    Object.assign(properties,{_metadataEditorControl:records,_ui:{tagsButton:{setBase() {}},opacitySlider:field(),opacityField:field(),colorPicker:field()}});
    for(const method of ['_setEditingEnabled','_syncColorSelection','updateLayerLink','refreshTagCount','updateUI','updateContent','_updatePropertySummary','discardTranscription']) properties[method]=()=>{};
    properties.setLayer(selected);
    const geometry=Object.create(LayerPolygonEditorView.prototype);
    Object.assign(geometry,{_layerPolygonDirty:new WeakMap(),_notifyPendingChangesUpdated() {},
        setUserSelectedLayer(layer) {this._userSelectedLayer=layer;}, synchronizeLayers() {},updateUI() {},repaintShapes() {}});
    geometry.setUserSelectedLayer(selected);
    const list={getCurrentLayer:()=>selected,getLayerUI:()=>null,updateUI() {},updateLayerList() {
        selected=local.layers.find(layer => layer.id===selected?.id)||local.layers[0]||null;
    }};
    Object.assign(component,{_view:local,_base:local,_layers:local.layers,_layer:selected,_layerListView:list,
        _propertyEditorView:properties,_polygonEditorView:geometry,_updateTitle() {},notifyWorkspaceStateChanged() {}});
    return {source,local,component,properties,geometry,records,selected};
}

test('Layer editor snapshots detach all mutable wrappers without normalizing legacy data', () => {
    const {source,local}=fixture();
    assert.deepEqual(local.model,source.model);
    assert.notEqual(local.model,source.model); assert.notEqual(local.layers[0],source.layers[0]);
    source.layers[0].model.opacity=0.9;
    source.layers[0].metadata[0].model.contents[0].value='Other receiver changed its wrapper';
    assert.equal(local.layers[0].opacity,0.41234567);
    assert.equal(local.layers[0].polygons,RECT);
    assert.equal(local.layers[0].metadata[0].model.contents[0].value,'Baseline');
});

test('child plus reordered parent notifications preserve unsaved metadata, appearance and polygon drafts', () => {
    for(const kind of ['metadata','properties','polygons','saving','polygon-review','transcription-review']) {
        const {component,properties,geometry,records,selected,local}=fixture();
        if(kind==='metadata') records.draft='Local draft';
        if(kind==='properties') {selected.opacity=0.73;properties._propertyDirty=true;}
        if(kind==='polygons') geometry._markLayerDirty(selected);
        if(kind==='saving') component._savePromise=Promise.resolve(true);
        if(kind==='polygon-review') geometry._smartReview={layer:selected};
        if(kind==='transcription-review') properties._transcriptionReview={suggestionId:'fixture'};
        const before=JSON.stringify(selected.model), remote=view([layerModel(32,'Other changed'),layerModel(31,'Remote',MOVED),layerModel(33,'Added')]);
        component.receiveMessage(YLMessageTypes.ENTITY_CHANGED,remote.layers[1]);
        component.receiveMessage(YLMessageTypes.ENTITY_CHANGED,remote);
        assert.equal(component._getCurrentLayer(),selected,kind);
        assert.equal(JSON.stringify(selected.model),before,kind);
        assert.equal(properties._layer,selected);
        assert.equal(records.draft,kind==='metadata'?'Local draft':'Baseline');
        assert.equal(component._shouldPreserveLayerDraft(),true,kind);
        assert.deepEqual(local.layers.map(layer=>layer.id),[32,31,33]);
        assert.equal(local.layers[0].metadata[0].model.contents[0].value,'Other changed');
        assert.equal(local.layers[1].polygons,RECT);
    }
});

test('clean Layer refresh retains selection identity and accepts canonical metadata and geometry', () => {
    const {component,records,selected,local}=fixture();
    const remote=view([layerModel(32,'Other'),layerModel(31,'Remote',MOVED)]);
    component.receiveMessage(YLMessageTypes.ENTITY_CHANGED,remote.layers[1]);
    component.receiveMessage(YLMessageTypes.ENTITY_CHANGED,remote);
    assert.equal(component._getCurrentLayer(),selected);
    assert.equal(records.draft,'Remote'); assert.equal(records.hasChanges(),false);
    assert.equal(selected.polygons,MOVED);
    assert.equal(local.model.layers[1],selected.model);
    remote.layers[1].model.polygons='Later foreign mutation';
    assert.equal(selected.polygons,MOVED);
});

test('removal of a dirty selected Layer does not silently discard or resurrect its draft', () => {
    const {component,records,selected,local}=fixture(); records.draft='Copy this draft';
    const before=JSON.stringify(local.model), remote=view([layerModel(32,'Other')]);
    assert.equal(component._synchronizeRemoteView(remote),false);
    assert.equal(records.draft,'Copy this draft');assert.equal(component._getCurrentLayer(),selected);
    assert.equal(JSON.stringify(local.model),before);assert.deepEqual(remote.layers.map(layer=>layer.id),[32]);
    records.draft=records.baseline;
    assert.equal(component._synchronizeRemoteView(remote),true);
    assert.deepEqual(local.layers.map(layer=>layer.id),[32]);assert.equal(component._getCurrentLayer().id,32);
});

test('rendered Layer groups add/remove and update only changed clean geometry', () => {
    const previousL=globalThis.L;
    const makeGroup=()=>({removed:false,remove() {this.removed=true;}});
    globalThis.L={featureGroup:makeGroup};
    try {
        const component=Object.create(LayerPolygonEditorView.prototype);
        const [kept,changed,removed]=view([layerModel(31),layerModel(32),layerModel(33)]).layers;
        const added=view([layerModel(34)]).layers[0];
        const groups=new WeakMap([[kept,makeGroup()],[changed,makeGroup()],[removed,makeGroup()]]);
        const removedGroup=groups.get(removed), resets=[],addedGroups=[];
        const old=new Map([kept,changed,removed].map(layer=>[layer,layer.polygons]));
        changed.polygons=MOVED;
        Object.assign(component,{_layers:[kept,changed,added],_ui:{dispLayers:groups,viewer:{addLayer:group=>addedGroups.push(group)}},
            _selectedPolygon:{_ylLayer:kept},_getLayerGroup:layer=>groups.get(layer),
            _resetLayerPolygons:layer=>resets.push(layer.id),_clearSelection() {this._selectedPolygon=null;},
            discardAssistance() {},sortLayerUI() {},updateUI() {}});
        component.synchronizeLayers(old,kept);
        assert.deepEqual(resets,[32,34]);assert.equal(addedGroups.length,1);assert.equal(removedGroup.removed,true);
        assert.equal(groups.has(removed),false);assert.equal(component._selectedPolygon._ylLayer,kept);
        resets.length=0;
        component.synchronizeLayers(new Map(component._layers.map(layer=>[layer,layer.polygons])),kept);
        assert.deepEqual(resets,[],'Metadata-only refresh does not rebuild polygon edits/selection.');
    } finally {if(previousL===undefined) delete globalThis.L; else globalThis.L=previousL;}
});

test('View metadata drafts survive Layer and parent refresh while clean previews remain refreshable', () => {
    const content=view(), editor=Object.create(YLObjectEditor.prototype);
    let dirty=true, resets=0, refreshed=0;
    const preview=Object.create(ObjectContentEditView.prototype);
    Object.assign(preview,{_content:content,_defLang:'de',metadataEditor:{hasChanges:()=>dirty,setMetadata() {resets++;}},
        resetChanges() {resets++;},refreshTagCount() {},updateUI() {},_ui:{layerViewer:{setView() {refreshed++;}}}});
    Object.assign(editor,{_base:new YLObject({id:20,base:'YLObject',metadata:[],views:[content.model]}),_content:content,_objectContentEditView:preview});
    editor._base.views=[content];
    const remote=view();remote.metadata[0].model.contents[0].value='Remote View';
    assert.equal(editor._syncContentState(remote),content);preview.updateContent();
    assert.equal(resets,0);assert.equal(refreshed,1);
    assert.equal(content.metadata[0].model.contents[0].value,'Front');
    dirty=false;editor._syncContentState(remote);preview.updateContent();
    assert.equal(content.metadata[0].model.contents[0].value,'Remote View');assert.equal(resets,2);
});

test('pending Inscription review/adoption and submitted metadata survive remote content and Object refresh', () => {
    for (const kind of ['review', 'adoption', 'saving']) {
        const content = new YLInscription({id:40,base:'YLInscription',uuid:'inscription-40',metadata:metadata('Original')});
        const preview = Object.create(ObjectContentEditView.prototype), editor = Object.create(YLObjectEditor.prototype);
        let resets = 0, refreshed = 0;
        Object.assign(preview, {_content:content, metadataEditor:{hasChanges:()=>false, setMetadata() {resets++;}},
            resetChanges() {resets++;}, refreshTagCount() {}, updateUI() {},
            _ui:{inscriptionViewer:{setInscription() {refreshed++;}}}});
        if (kind === 'review') preview._transcriptionReview = {suggestionId:'fixture-review'};
        if (kind === 'adoption') preview._transcriptionAdoption = {suggestionId:'fixture-adoption'};
        const object = new YLObject({id:20,base:'YLObject',metadata:metadata('Object'),views:[content.model]});
        object.views = [content];
        Object.assign(editor, {_base:object, _content:content, _objectContentEditView:preview,
            _objectContentsListView:{updateRendering() {}}, _metadataEditorView:{hasChanges:()=>false}});
        if (kind === 'saving') editor._savePromise = Promise.resolve(true);
        const remote = new YLInscription({...content.model,metadata:metadata('Remote')});
        editor.receiveMessage(YLMessageTypes.ENTITY_CHANGED, remote);
        assert.equal(content.metadata[0].model.contents[0].value,'Original',kind);
        assert.equal(resets,0,kind); assert.equal(refreshed,1,kind);
        const parent = new YLObject({...object.model,metadata:metadata('Remote Object'),views:[remote.model]});
        const before = JSON.stringify(parent.model);
        assert.equal(editor._syncObjectState(parent),true);
        assert.equal(editor._base.views[0],content,kind);
        assert.equal(JSON.stringify(parent.model),before,'The incoming graph is not rewritten with a local draft.');
        preview._transcriptionReview = preview._transcriptionAdoption = editor._savePromise = null;
        editor.receiveMessage(YLMessageTypes.ENTITY_CHANGED,remote);
        assert.equal(content.metadata[0].model.contents[0].value,'Remote');
        assert.equal(resets,2);
    }
});
