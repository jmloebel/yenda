import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import test from 'node:test';

import YLGroupBrowser from '../../public/js/components/YLGroupBrowser.js';
import YLLayerEditor from '../../public/js/components/YLLayerEditor.js';
import YLGroup from '../../public/js/model/YLGroup.js';
import YLLayer from '../../public/js/model/YLLayer.js';
import MetadataHelper from '../../public/js/util/MetadataHelper.js';
import {
	getDefaultTitlePrefix,
	getNextDefaultEntityTitle,
	prepareDefaultEntityTitle
} from '../../public/js/util/DefaultEntityTitle.js';

const repositoryRoot = fileURLToPath(new URL('../../', import.meta.url));

let metadataID = 1;

function metadata(language, title='') {
	return {
		id: metadataID++,
		language,
		contents: [
			{id: null, key: 'HIBase.title', value: title},
			{id: null, key: 'HIBase.comment', value: ''}
		]
	};
}

function group(id, deTitle='', enTitle='') {
	return new YLGroup({
		id,
		uuid: 'group-'+id,
		type: 0,
		sortOrder: '',
		metadata: [metadata('de', deTitle), metadata('en', enTitle)]
	});
}

function layer(id, deTitle='', enTitle='') {
	return new YLLayer({
		id,
		uuid: 'layer-'+id,
		red: 0,
		green: 156,
		blue: 215,
		opacity: 0.5,
		polygons: '',
		metadata: [metadata('de', deTitle), metadata('en', enTitle)]
	});
}

test('default creation titles follow the project language and use the first collision-free number', () => {
	let groups = [group(1, 'Gruppe 1'), group(2, '  gruppe   2  '), group(3, 'Funde')];
	let layers = [layer(1, '', 'Layer 1'), layer(2, '', 'Annotation')];

	assert.equal(getDefaultTitlePrefix('group', 'de-DE'), 'Gruppe');
	assert.equal(getDefaultTitlePrefix('layer', 'en_GB'), 'Layer');
	assert.equal(getDefaultTitlePrefix('group', 'fr'), 'Group');
	assert.equal(getNextDefaultEntityTitle('group', groups, 'de'), 'Gruppe 3');
	assert.equal(getNextDefaultEntityTitle('layer', layers, 'en'), 'Layer 2');

	let newGroup = group(4, '', 'Keep this English value');
	let prepared = prepareDefaultEntityTitle(newGroup, 'group', groups, 'de');
	assert.equal(prepared.title, 'Gruppe 3');
	assert.equal(MetadataHelper.findValue('HIBase', 'title', MetadataHelper.getDefaultMetadataRecord(newGroup, 'de')), 'Gruppe 3');
	assert.equal(MetadataHelper.findValue('HIBase', 'title', MetadataHelper.getDefaultMetadataRecord(newGroup, 'en')), 'Keep this English value');
});

test('group creation persists its localized title before selection and focuses the title editor', async (context) => {
	let existingGroups = [group(1, 'Gruppe 1')];
	let newGroup = group(2);
	let events = [];
	let focusCount = 0;
	let previousEditor = globalThis.YLEditor;
	context.after(() => {
		if (previousEditor === undefined) delete globalThis.YLEditor;
		else globalThis.YLEditor = previousEditor;
	});

	globalThis.YLEditor = {
		manager: {
			async createGroup() { events.push('create'); return newGroup; },
			async updateFlexMetadataRecords(records) { events.push('persist:'+MetadataHelper.findValue('HIBase', 'title', records[0])); return true; },
			async deleteGroup() { events.push('cleanup'); return true; }
		},
		gui: {
			checkEditAbility() { return true; },
			sendMessage() { events.push('message'); },
			reportError(error) { throw error; }
		}
	};

	let browser = Object.create(YLGroupBrowser.prototype);
	browser._getDefaultLanguageID = () => 'de';
	browser._groupListView = {getGroups: () => existingGroups};
	browser._metadataEditorView = {focusTitle() { focusCount++; return true; }};
	browser._reloadGroups = async () => { events.push('reload'); return true; };
	browser.selectGroup = async () => { events.push('select'); return true; };

	assert.equal(await browser._createGroup(), true);
	assert.deepEqual(events, ['create', 'persist:Gruppe 2', 'reload', 'select', 'message']);
	assert.equal(focusCount, 1);
});

test('layer creation stores its title and order before focusing the selected layer', async (context) => {
	let existingLayer = layer(1, '', 'Layer 1');
	let newLayer = layer(2);
	let events = [];
	let previousEditor = globalThis.YLEditor;
	context.after(() => {
		if (previousEditor === undefined) delete globalThis.YLEditor;
		else globalThis.YLEditor = previousEditor;
	});

	globalThis.YLEditor = {
		manager: {
			async createLayer() { events.push('create'); return newLayer; },
			async updateFlexMetadataRecords(records) { events.push('persist:'+MetadataHelper.findValue('HIBase', 'title', records[0])); return true; },
			async removeLayer() { events.push('cleanup'); return true; }
		},
		gui: {
			checkEditAbility() { return true; },
			sendMessage() { events.push('message'); },
			reportError(error) { throw error; }
		}
	};

	let editor = Object.create(YLLayerEditor.prototype);
	editor._view = {id: 9};
	editor._layers = [existingLayer];
	editor._getDefaultLanguageID = () => 'en';
	editor.askToSaveOrCancelChanges = async () => true;
	editor.updateSortOrder = async () => { events.push('sort'); return true; };
	editor._updateLayerGUI = () => events.push('render');
	editor.displayLayerByID = async () => { events.push('select'); return true; };
	editor._propertyEditorView = {focusTitle() { events.push('focus'); return true; }};

	assert.equal(await editor.addLayer(), true);
	assert.equal(editor._layers.at(-1), newLayer);
	assert.deepEqual(events, ['create', 'persist:Layer 2', 'sort', 'render', 'select', 'focus', 'message', 'message', 'message']);
});

test('failed default-title persistence removes incomplete groups and layers', async (context) => {
	let failedGroup = group(10);
	let failedLayer = layer(11);
	let events = [];
	let previousEditor = globalThis.YLEditor;
	let previousConsoleLog = console.log;
	console.log = () => {};
	context.after(() => {
		console.log = previousConsoleLog;
		if (previousEditor === undefined) delete globalThis.YLEditor;
		else globalThis.YLEditor = previousEditor;
	});

	globalThis.YLEditor = {
		manager: {
			async createGroup() { events.push('create-group'); return failedGroup; },
			async createLayer() { events.push('create-layer'); return failedLayer; },
			async updateFlexMetadataRecords() { events.push('reject-title'); return false; },
			async deleteGroup(groupToDelete) { events.push('delete-group:'+groupToDelete.id); return true; },
			async removeLayer(layerID) { events.push('delete-layer:'+layerID); return true; }
		},
		gui: {
			checkEditAbility() { return true; },
			sendMessage() { events.push('unexpected-message'); },
			reportError() { events.push('report-error'); }
		}
	};

	let browser = Object.create(YLGroupBrowser.prototype);
	browser._getDefaultLanguageID = () => 'de';
	browser._groupListView = {getGroups: () => []};
	assert.equal(await browser._createGroup(), false);

	let editor = Object.create(YLLayerEditor.prototype);
	editor._view = {id: 9};
	editor._layers = [];
	editor._getDefaultLanguageID = () => 'de';
	editor.askToSaveOrCancelChanges = async () => true;
	editor._updateLayerGUI = () => events.push('unexpected-render');
	assert.equal(await editor.addLayer(), false);

	assert.deepEqual(events, [
		'create-group', 'reject-title', 'delete-group:10', 'report-error',
		'create-layer', 'reject-title', 'delete-layer:11', 'report-error'
	]);
	assert.deepEqual(editor._layers, []);
});

test('creation focus is explicit and automatic drawing-layer creation suppresses it', () => {
	let metadataControl = readFileSync(repositoryRoot + 'public/js/gui/MetadataEditorControl.js', 'utf8');
	let simpleTextControl = readFileSync(repositoryRoot + 'public/js/gui/YLSimpleTextFieldControl.js', 'utf8');
	let layerEditor = readFileSync(repositoryRoot + 'public/js/components/YLLayerEditor.js', 'utf8');

	assert.match(metadataControl, /focusTitle\(\{select=true\}=\{\}\)/);
	assert.match(simpleTextControl, /input\.focus\(\)[\s\S]*input\.select\(\)/);
	assert.match(layerEditor, /layer-polygon:ensure-drawing-layer[\s\S]*addLayer\(\{focusTitle: false\}\)/);
});
