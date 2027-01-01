import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import test from 'node:test';
import {utf16SelectionToScalarRange} from '../../public/js/gui/MetadataEvidenceDialog.js';
import FlexMetadataEditorView from '../../public/js/gui/views/FlexMetadataEditorView.js';

const root=fileURLToPath(new URL('../../',import.meta.url));
const read=(path)=>readFileSync(join(root,path),'utf8');

test('F4-T3 registry and authenticated HTTP lifecycle contracts pass',()=>{
	for (let script of ['tests/php/research_assistance_metadata_registry_contract.php','tests/php/research_assistance_http_contract.php']) {
		let output=execFileSync('php',[join(root,script)],{encoding:'utf8',timeout:30_000,stdio:['ignore','pipe','ignore']});
		for (let [name,passed] of Object.entries(JSON.parse(output))) assert.equal(passed,true,`${script}: ${name}`);
	}
});

test('browser selection offsets are converted to server Unicode scalar offsets',()=>{
	let text='A𓀀 Befund';
	assert.deepEqual(utf16SelectionToScalarRange(text,4,10),{selectionStart:3,selectionEnd:9,selectedText:'Befund'});
	assert.equal(utf16SelectionToScalarRange(text,0,0),null);
	assert.equal(utf16SelectionToScalarRange('   ',0,3),null);
});

test('legacy rich evidence is displayed as text without carrying link or style commands',()=>{
	let view=Object.create(FlexMetadataEditorView.prototype);
	assert.equal(view._plainEvidence('{#}bold{#}Befund{#}link:target{#} Referenz{#}literal{#} {\\#}',true),'Befund Referenz {#}');
	assert.equal(view._plainEvidence('Befund',false),'Befund');
});

test('metadata UX requires an explicit source span, distinguishes extraction and uses ordinary Save',()=>{
	let dialog=read('public/js/gui/MetadataEvidenceDialog.js');
	let editor=read('public/js/gui/views/FlexMetadataEditorView.js');
	let objectEditor=read('public/js/components/YLObjectEditor.js');
	let service=read('public/js/YLServiceManager.js');
	assert.match(dialog,/readonly/);
	assert.match(dialog,/selectionStart/);
	assert.match(dialog,/utf16SelectionToScalarRange/);
	assert.doesNotMatch(dialog,/prompt|providerUrl|remoteUrl/i);
	assert.match(editor,/metadataAssistance\.extraction/);
	assert.match(editor,/_adoptMetadataSuggestion\('insert'\)/);
	assert.match(editor,/_adoptMetadataSuggestion\('append'\)/);
	assert.match(editor,/_adoptMetadataSuggestion\('replace'\)/);
	assert.match(editor,/prepareMetadataAssistanceAdoption/);
	assert.match(editor,/discardMetadataSuggestion\('language_changed'\)/);
	assert.match(objectEditor,/updateFlexMetadataRecords\(records,\{adoptionToken\}\)/);
	assert.match(service,/metadata-value-suggestions/);
});

test('F4-T3 remains additive and has no remote provider or Legacy route/schema mutation',()=>{
	let registry=read('src/Service/ResearchAssistanceRegistry.php');
	let controller=read('src/Controller/ResearchAssistanceController.php');
	let schema=read('src/Service/ResearchAssistanceRegistrySchema.php');
	assert.match(registry,/local-evidence-extraction-v1/);
	assert.match(registry,/kind'=>'extractive/);
	assert.doesNotMatch(registry,/curl|https?:\/\//i);
	assert.doesNotMatch(controller,/providerUrl|remoteUrl|modelUrl/);
	assert.doesNotMatch(schema,/ALTER\s+TABLE/i);
	assert.equal(JSON.parse(read('tests/fixtures/legacy-rest-routes.json')).routes.length,99);
});
