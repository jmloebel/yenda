import test from 'node:test';
import assert from 'node:assert/strict';
import MetadataEditorControl from '../../public/js/gui/MetadataEditorControl.js';
import YLSimpleTextFieldControl from '../../public/js/gui/YLSimpleTextFieldControl.js';
import YLRichTextFieldControl from '../../public/js/gui/YLRichTextFieldControl.js';
import YLFlexMetadataRecord from '../../public/js/model/YLFlexMetadataRecord.js';
import LayerPropertyEditorView from '../../public/js/gui/views/LayerPropertyEditorView.js';
import LayerPolygonEditorView from '../../public/js/gui/views/LayerPolygonEditorView.js';
import GroupPropertyEditorView from '../../public/js/gui/views/GroupPropertyEditorView.js';
import FlexMetadataEditorView from '../../public/js/gui/views/FlexMetadataEditorView.js';
import ObjectContentEditView from '../../public/js/gui/views/ObjectContentEditView.js';

// Primitive DOM adapters only; permission/lifecycle logic comes from real controls.
const ui = () => ({state:{}, prop(key,value) { this.state[key]=value; return this; },
    attr(values) { Object.assign(this.state,values); return this; }, empty() { return this; }, trigger() {},
    val(value) { if (arguments.length) this.value=value; return arguments.length?this:this.value; },
    toggleClass() { return this; }, setEnabled(value) { this.enabled=value; }});
const field = () => ({text:'', setEditable(value,options={}) { this.editable=value; this.readOnly=options.readOnly; }, setFocus() {}, setAssistanceAction() {}, setTranscriptionAction() {}});
function control() {
    const c=Object.create(MetadataEditorControl.prototype);
    Object.assign(c,{_editable:true,_titleEnabled:true,_sourceEnabled:false,_contentEnabled:true,_titleKey:'title',_contentKey:'comment',
        _titleField:field(),_sourceField:field(),_annotationRichTextControl:field(),_ui:{languages:ui(),element:ui()}});
    c.buildLanguages=function() { this._languageKeys=(this._metadata||[]).map(r=>r.language); this._curLang=this._languageKeys[0]||null; };
    return c;
}
const records=()=>['de','en'].map((language,id)=>new YLFlexMetadataRecord({id:id+1,language,contents:[
    {key:'HIBase.title',value:language}, {key:'HIBase.comment',value:'{#}literal{#}<p><b>Original '+language+'</b></p>'}]}));

test('metadata refresh preserves permission, exact literal bytes and Guest language navigation',()=>{
    const c=control(), data=records(), before=JSON.stringify(data.map(r=>r.model));
    c.setEditable(false); c.setMetadata(data,'de');
    assert.equal(c._titleField.editable,false); assert.equal(c._titleField.readOnly,true);
    assert.equal(c._annotationRichTextControl.editable,false);
    assert.equal(c._ui.languages.state.disabled,false);
    c._ui.languages.val('en'); c._languageSelected({data:c});
    assert.equal(c._titleField.text,'en'); assert.equal(c._titleField.editable,false);
    assert.equal(c.hasChanges(),false);
    c.setMetadata(data,'de'); assert.equal(c._titleField.editable,false);
    c.setEditable(true); assert.equal(c._titleField.editable,true);
    c.setEditable(false); assert.equal(c._titleField.editable,false);
    assert.equal(JSON.stringify(data.map(r=>r.model)),before);
    c.setMetadata(null,'de'); assert.equal(c._ui.languages.state.disabled,true);
    assert.equal(c._titleField.text,''); assert.equal(c._titleField.readOnly,false);
});

test('simple read-only text remains focusable/copyable, while absent data can stay disabled', async()=>{
    const c=Object.create(YLSimpleTextFieldControl.prototype);
    c._ui={value:ui(),assistanceButton:ui()}; c._ui.value.val('Original');
    c.setEditable(false,{readOnly:true});
    assert.equal(c._ui.value.state.disabled,false); assert.equal(c._ui.value.state.readOnly,true);
    await assert.rejects(c.applyAssistanceText('Changed','replace'),/readonly/);
    assert.equal(c.text,'Original');
    c.setEditable(false); assert.equal(c._ui.value.state.disabled,true);
    c.setEditable(true); assert.equal(c._ui.value.state.disabled,false); assert.equal(c._ui.value.state.readOnly,false);
});

test('delayed rich-text initialization uses latest permission without repeated enable/disable or draft loss',async()=>{
    let resolve; const ready=new Promise(r=>{resolve=r;}); const calls=[], editable=ui();
    const c=Object.create(YLRichTextFieldControl.prototype);
    c._ui={init:ready,value:{summernote:command=>calls.push(command)},assistanceButton:ui(),element:{find:()=>editable}};
    c._updateLegacyModeButtons=()=>{}; c._text='{#}literal{#}<i>Unchanged</i>';
    c.setEditable(true); c.setEditable(false,{readOnly:true}); resolve(); await ready; await Promise.resolve();
    assert.deepEqual(calls,['disable']); assert.equal(editable.state['aria-readonly'],'true'); assert.equal(editable.state.tabindex,'0');
    c.setEditable(false,{readOnly:true}); await Promise.resolve(); assert.deepEqual(calls,['disable']);
    c._getSummernoteContext=()=>{throw new Error('A read-only formatting action reached the editor');};
    c._applyLegacyMode('bold');
    await assert.rejects(c.applyAssistanceText('Replacement','replace'),/readonly/);
    assert.equal(c._text,'{#}literal{#}<i>Unchanged</i>');
    c.setEditable(true); await Promise.resolve(); assert.deepEqual(calls,['disable','enable']);
    assert.equal(editable.state['aria-readonly'],'false');
});

test('owning metadata views reflect runtime role changes without resetting data or hiding navigation',()=>{
    let canEdit=false;
    const base={timestamp:Date.now(),type:'regular'};
    const common={emitIntent:()=>canEdit,setTimeLabel(){},_updateMetadataAssistanceActions(){},_updateTranscriptionAction(){}};
    const group=Object.assign(Object.create(GroupPropertyEditorView.prototype),common,{_group:base,_options:{editableTypes:['regular']},_metadataEditorControl:field(),_ui:{resetButton:ui(),saveButton:ui(),tagsButton:ui()}});
    const flexField=field(); flexField.text='Draft kept on role downgrade';
    const flex=Object.assign(Object.create(FlexMetadataEditorView.prototype),common,{_base:base,_ui:{metadataFields:{'dc.note':flexField},resetButton:ui(),saveButton:ui(),tagsButton:ui()}});
    const content=Object.assign(Object.create(ObjectContentEditView.prototype),common,{_content:base,metadataEditor:field(),_ui:{editLayersButton:ui(),tagsButton:ui()}});
    for (const permission of [false,true,false,true]) {
        canEdit=permission; group.updateUI(); flex.updateUI(); content.updateUI();
        assert.equal(group._metadataEditorControl.editable,permission);
        assert.equal(group._ui.resetButton.enabled,permission);
        assert.equal(flexField.editable,permission); assert.equal(flex._ui.saveButton.enabled,permission);
        assert.equal(content.metadataEditor.editable,permission);
        assert.equal(content._ui.editLayersButton.enabled,true,'Reading Layer geometry remains available.');
        assert.equal(flexField.text,'Draft kept on role downgrade');
    }
});

test('Layer runtime refresh disables properties and blocks queued input without altering exact model values',()=>{
    let canEdit=false; const layer={red:1,green:2,blue:3,opacity:0.41234567,timestamp:Date.now()}, before=JSON.stringify(layer);
    const c=Object.create(LayerPropertyEditorView.prototype);
    Object.assign(c,{_layer:layer,_canEdit:()=>canEdit,_metadataEditorControl:field(),_ui:{},_hideColorMenu(){},_syncColorSelection(){},
        hasChanges:()=>false,_hasPolygonChanges:()=>false,setTimeLabel(){}});
    for(const key of ['colorSelectButton','colorSelect','colorPicker','opacitySlider','opacityField','addColorButton','tagsButton','saveButton','resetButton']) c._ui[key]=ui();
    c.updateUI(); assert.equal(c._ui.opacityField.state.disabled,true); assert.equal(c._metadataEditorControl.editable,false);
    c._handleOpacityField(); c._handleOpacitySlider(); c._handleColorPicker(); c._handleColorSelect();
    assert.equal(JSON.stringify(layer),before);
    canEdit=true; c.updateUI(); assert.equal(c._ui.opacityField.state.disabled,false);
    canEdit=false; c.updateUI(); assert.equal(c._ui.colorSelectButton.state.disabled,true);
});

test('Guest polygon tools stop a pending drawing while preserving isolation and model geometry',()=>{
    let canEdit=true,stopped=0,cleared=0; const c=Object.create(LayerPolygonEditorView.prototype);
    const buttons={}; for(const key of ['freeform','freehand','smart','rectangle','circle','arrow','isolation']) buttons[key]={ui:ui(),setEnabled(value){this.enabled=value;}};
    Object.assign(c,{_ui:{buttons,viewer:{editTools:{drawing:()=>true,stopDrawing(){stopped++;}}}},_layers:[{}],
        _hasLayerContext:()=>true,_canEdit:()=>canEdit,_polygonEditorViewCommand:'add_rectangle',
        setPlaceFirstAnchorMode(){},_clearSmartPreview(){cleared++;}});
    c.updateToolbarButtons(); assert.equal(buttons.rectangle.enabled,true);
    canEdit=false; c.updateToolbarButtons();
    assert.equal(stopped,1); assert.equal(c._polygonEditorViewCommand,'');
    for(const key of ['freeform','freehand','smart','rectangle','circle','arrow']) assert.equal(buttons[key].enabled,false);
    assert.equal(buttons.isolation.enabled,true); assert.ok(cleared>0);
});
