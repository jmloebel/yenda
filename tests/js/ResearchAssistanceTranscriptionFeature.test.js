import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import test from 'node:test';

const root=fileURLToPath(new URL('../../',import.meta.url));
const read=path=>readFileSync(join(root,path),'utf8');

test('F4-T2 registry lifecycle and atomic Legacy adoption contract pass',()=>{
	for (let script of ['tests/php/research_assistance_transcription_registry_contract.php','tests/php/research_assistance_ocr_engine_contract.php','tests/php/research_assistance_http_contract.php']) {
		let output=execFileSync('php',[join(root,script)],{encoding:'utf8',timeout:30_000,stdio:['ignore','pipe','pipe']});
		for (let [name,passed] of Object.entries(JSON.parse(output))) assert.equal(passed,true,script+': '+name);
	}
});

test('transcription is self-hosted, closed to DE/EN, and has no remote provider surface',()=>{
	let engine=read('src/Service/ResearchAssistanceOcrEngine.php');
	let worker=read('src/Command/ResearchAssistanceWorkerCommand.php');
	let controller=read('src/Controller/ResearchAssistanceController.php');
	assert.match(engine,/proc_open\(\[\$this->command/);
	assert.doesNotMatch(engine,/curl|https?:\/\//i);
	assert.match(engine,/deu\.traineddata/);
	assert.match(engine,/eng\.traineddata/);
	assert.match(engine,/finally[\s\S]*unlink/);
	assert.match(worker,/app:research-assistance-worker/);
	assert.doesNotMatch(worker,/proposal|reviewedText|finalValue/);
	assert.doesNotMatch(controller,/providerUrl|remoteUrl|modelUrl/);
	assert.match(read('compose.yaml'),/assistance:[\s\S]*internal: true/);
});

test('layer annotation UX shows crop evidence, correction, deliberate modes and ordinary Save boundary',()=>{
	let property=read('public/js/gui/views/LayerPropertyEditorView.js');
	let layerEditor=read('public/js/components/YLLayerEditor.js');
	let metadata=read('public/js/gui/MetadataEditorControl.js');
	assert.match(property,/yl-transcription-evidence/);
	assert.match(property,/aria-live="polite"/);
	assert.match(property,/_adoptTranscription\('insert'\)/);
	assert.match(property,/_adoptTranscription\('append'\)/);
	assert.match(property,/_adoptTranscription\('replace'\)/);
	assert.match(property,/confirm-transcription-replace/);
	assert.match(property,/prepareTranscriptionAdoption/);
	assert.match(property,/restoreTranscription\(adoption\.beforeValue\)/);
	assert.match(property,/discardTranscription\('language_changed'\)/);
	assert.match(layerEditor,/updateFlexMetadataRecords\(records, \{adoptionToken\}\)/);
	assert.match(metadata,/\['de','en'\]\.includes\(this\._curLang\)/);
	assert.match(read('public/js/util/Localization.js'),/transcription\.reviewTitle/);
});

test('F4-T2 remains additive to Legacy persistence and schema',()=>{
	let schema=read('src/Service/ResearchAssistanceRegistrySchema.php');
	let controller=read('src/Controller/ResearchAssistanceController.php');
	assert.doesNotMatch(schema,/ALTER\s+TABLE/i);
	assert.doesNotMatch(controller,/\/api\/legacy/);
	assert.equal(JSON.parse(read('tests/fixtures/legacy-rest-routes.json')).routes.length,99);
});
