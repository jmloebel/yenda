import assert from 'node:assert/strict';
import {readdirSync, readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import test from 'node:test';

const repositoryRoot = fileURLToPath(new URL('../../', import.meta.url));
const viewsRoot = repositoryRoot + 'public/js/gui/views/';

function collectJavaScriptFiles(directory) {
	let files = [];
	for ( let entry of readdirSync(directory, {withFileTypes: true}) ) {
		let path = directory + entry.name;
		if ( entry.isDirectory() ) files.push(...collectJavaScriptFiles(path + '/'));
		else if ( entry.isFile() && entry.name.endsWith('.js') ) files.push(path);
	}
	return files;
}

test('editor Views do not reach through the global manager or GUI', () => {
	let violations = [];
	for ( let file of collectJavaScriptFiles(viewsRoot) ) {
		let source = readFileSync(file, 'utf8');
		if ( /\bYLEditor\s*\.\s*(?:manager|gui)\b/.test(source) ) violations.push(file.substring(repositoryRoot.length));
	}
	assert.deepEqual(violations, [], 'Views must communicate through their owning component intents.');
});

test('remaining metadata, polygon and Light Table workflows use explicit component intents', () => {
	let metadataView = readFileSync(viewsRoot + 'GenericMetadataEditorView.js', 'utf8');
	let metadataComponent = readFileSync(repositoryRoot + 'public/js/components/YLGenericMetadataEditor.js', 'utf8');
	assert.match(metadataView, /emitIntent\('metadata-editor:can-edit'/);
	assert.match(metadataComponent, /if \( intent === 'metadata-editor:can-edit' \)/);
	assert.match(metadataComponent, /this\.initViews\(\);\s*this\._editorView\.updateUI\(\);/);

	let polygonView = readFileSync(viewsRoot + 'LayerPolygonEditorView.js', 'utf8');
	let layerComponent = readFileSync(repositoryRoot + 'public/js/components/YLLayerEditor.js', 'utf8');
	assert.match(polygonView, /emitIntent\('layer-polygon:can-edit'/);
	assert.match(polygonView, /this\._ui\.contextMenu\.showAt\(clientX, clientY\)/);
	assert.match(polygonView, /setDefaultLanguage\(language\)/);
	assert.match(layerComponent, /case 'layer-polygon:can-edit':/);
	assert.match(layerComponent, /this\._polygonEditorView\.setDefaultLanguage\(defaultLanguageID\)/);

	let lightTableView = readFileSync(viewsRoot + 'LightTableEditorView.js', 'utf8');
	let lightTableProperties = readFileSync(viewsRoot + 'LightTablePropertyEditorView.js', 'utf8');
	let lightTableComponent = readFileSync(repositoryRoot + 'public/js/components/YLLightTableEditor.js', 'utf8');
	for ( let intent of ['can-edit', 'get-base', 'get-quick-info', 'get-image', 'open-content', 'show-info'] ) {
		assert.match(lightTableView, new RegExp(`lighttable-editor:${intent}`));
		assert.match(lightTableComponent, new RegExp(`case 'lighttable-editor:${intent}':`));
	}
	assert.match(lightTableProperties, /this\._projectLanguages/);
	assert.match(lightTableView, /setProjectLanguages\(projectLanguages = \[\]\)/);
	assert.match(lightTableComponent, /new LightTableEditorView\(null, defaultLanguage, projectLanguages\)/);
	assert.match(lightTableComponent, /this\.initViews\(\);\s*this\._editorView\.setLightTable\(lightTable\);/);
});
