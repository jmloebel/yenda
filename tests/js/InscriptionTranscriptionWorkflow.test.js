import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import test from 'node:test';
import {
	legacyRichTextModelToEditorHTML,
	parseLegacyRichTextModel,
	serializeLegacyRichTextChunks
} from '../../public/js/util/LegacyRichTextCodec.js';

const root=fileURLToPath(new URL('../../',import.meta.url));
const read=(path)=>readFileSync(root+path,'utf8');

test('inscription OCR is an explicit whole sibling-View workflow',()=>{
	let editor=read('public/js/components/YLObjectEditor.js');
	let view=read('public/js/gui/views/ObjectContentEditView.js');
	let chooser=read('public/js/gui/ViewSourceChoiceDialog.js');
	let controller=read('src/Controller/ResearchAssistanceController.php');
	let registry=read('src/Service/ResearchAssistanceRegistry.php');
	assert.match(editor,/targetType:'INSCRIPTION'/);
	assert.match(editor,/region:\{x:0,y:0,width:view\.width,height:view\.height,rotation:0\}/);
	assert.match(editor,/ViewSourceChoiceDialog/);
	assert.match(chooser,/dialogSequence/);
	assert.match(chooser,/aria-labelledby="\$\{id\}-title"/);
	assert.match(chooser,/shown\.bs\.modal[\s\S]*trigger\('focus'\)/);
	assert.match(view,/instanceof YLInscription/);
	assert.match(view,/prepareTranscriptionAdoption/);
	assert.match(controller,/\['LAYER','INSCRIPTION'\]/);
	assert.match(registry,/vc\.OBJECT_id = ic\.OBJECT_id/);
	assert.match(controller,/\/api\/editor\/assistance\/projects/);
});

test('reported OCR style runs and intentional spacing remain Legacy-compatible',()=>{
	let chunks=[
		{mode:'bold',text:'Inschrift',ref:''},
		{mode:'regular',text:'  Zeile\n',ref:''},
		{mode:'italic',text:'Aegypten',ref:''},
		{mode:'underline',text:' II',ref:''},
		{mode:'superscript',text:'2',ref:''},
		{mode:'subscript',text:'3',ref:''}
	];
	let model=serializeLegacyRichTextChunks(chunks);
	assert.deepEqual(parseLegacyRichTextModel(model),chunks);
	let html=legacyRichTextModelToEditorHTML(model);
	assert.match(html,/<b>Inschrift<\/b>/);
	assert.match(html,/&nbsp;&nbsp;Zeile/);
	assert.match(html,/<i>Aegypten<\/i>/);
	assert.match(html,/<u> II<\/u><sup>2<\/sup><sub>3<\/sub>/);
});

test('rich evidence is never silently retained after text correction',()=>{
	let view=read('public/js/gui/views/ObjectContentEditView.js');
	assert.match(view,/reviewedText===review\.proposal/);
	assert.match(view,/proposalChunks/);
	assert.match(view,/researcher correction remains safe regular text/);
	assert.match(view,/normal Legacy toolbar before Save/);
});

test('inscription review presents one concise editable transcription',()=>{
	let view=read('public/js/gui/views/ObjectContentEditView.js');
	let localization=read('public/js/util/Localization.js');
	assert.equal((view.match(/class="form-control form-control-sm yl-transcription-text"/g)||[]).length,1);
	assert.doesNotMatch(view,/yl-transcription-formatted-preview|transcriptionFormatting/);
	assert.match(localization,/'transcription\.inscriptionReady': 'Vergleichen und korrigieren Sie den Vorschlag anhand der vollständigen Ansicht\.'/);
	assert.doesNotMatch(localization,/Erkannte Zeilenabstände|Recognised line spacing|transcription\.formattingEvidence/);
});

test('the existing Layer OCR wire contract remains available',()=>{
	let layerEditor=read('public/js/components/YLLayerEditor.js');
	let controller=read('src/Controller/ResearchAssistanceController.php');
	assert.match(layerEditor,/viewId:this\._view\.id, layerId:payload\.layer\.id/);
	assert.match(controller,/\$targetType=\$body\['targetType'\]\?\?'LAYER'/);
	assert.match(controller,/\$body\['layerId'\]\?\?null/);
});
