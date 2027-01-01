import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import test from 'node:test';

import YLTemplateSettingsPanel from '../../public/js/gui/settings/YLTemplateSettingsPanel.js';
import {initializeLocalization, setUILocale, t, tp} from '../../public/js/util/Localization.js';

const repositoryRoot = fileURLToPath(new URL('../../', import.meta.url));

test('template management exposes complete German and English workflow copy', () => {
	initializeLocalization({storage: null, navigatorObject: {languages: ['de']}, documentObject: null});
	assert.equal(t('template.kicker'), 'Templateeditor');
	assert.equal(t('template.actions.moveUp'), 'Nach oben');
	assert.equal(t('template.field.screenLanguage'), 'Bildschirmsprache');
	assert.equal(tp('template.count.fields', 1), 'ein Feld');
	assert.match(t('template.confirm.removeTemplate'), /nicht widerrufen/);

	setUILocale('en', {persist: false});
	assert.equal(t('template.kicker'), 'Template editor');
	assert.equal(t('template.actions.moveUp'), 'Move up');
	assert.equal(t('template.field.screenLanguage'), 'On-screen language');
	assert.equal(tp('template.count.fields', 2), '2 fields');
	assert.match(t('template.confirm.removeTemplate'), /cannot be undone/);

	let panel = Object.create(YLTemplateSettingsPanel.prototype);
	let node = {text() { return this; }, attr() { return this; }};
	let draft = {mode: 'edit', namespaceURI: 'https://example.test/draft'};
	panel._ui = {listKicker: node, listTitle: node, detailKicker: node, detailTitle: node, actions: node, list: node, empty: node};
	panel._formState = draft;
	let renderCount = 0;
	panel._render = () => { renderCount += 1; };
	panel.updateLanguage();
	assert.strictEqual(panel._formState, draft);
	assert.equal(renderCount, 1);
});

test('template ordering controls share the persisted drag-and-drop order contract', async () => {
	initializeLocalization({storage: null, navigatorObject: {languages: ['en']}, documentObject: null});
	let panel = Object.create(YLTemplateSettingsPanel.prototype);
	panel._busy = false;
	panel._project = {
		templates: [
			{id: 1, namespacePrefix: 'dc', entries: []},
			{id: 2, namespacePrefix: 'custom', entries: [{id: 10}, {id: 11}, {id: 12}]},
			{id: 3, namespacePrefix: 'vra4', entries: []}
		]
	};
	panel._selectedTemplateID = 2;
	panel._selectedFieldID = 11;
	panel._canAdmin = () => true;
	let templateOrder = null;
	let fieldOrder = null;
	panel._persistTemplateOrder = async (order) => { templateOrder = order; return true; };
	panel._persistFieldOrder = async (template, order) => { fieldOrder = {template, order}; return true; };

	assert.equal(await panel._moveSelectedTemplate(-1), true);
	assert.deepEqual(templateOrder, [2, 1, 3]);
	assert.equal(await panel._moveSelectedField(1, panel._project.templates[1]), true);
	assert.equal(fieldOrder.template.id, 2);
	assert.deepEqual(fieldOrder.order, [10, 12, 11]);

	assert.equal(panel._getInterfaceLanguageID(), 'en');
	assert.equal(panel._getTemplateSubtitle(panel._project.templates[1]), '3 fields · Custom');
	assert.deepEqual(panel._validateAddFieldState(panel._project.templates[1], 'newField'), {valid: true, message: ''});
	assert.match(panel._validateAddFieldState(panel._project.templates[1], '').message, /must not be empty/);
});

test('template and field order persistence use the existing service contract with localized feedback', async () => {
	initializeLocalization({storage: null, navigatorObject: {languages: ['en']}, documentObject: null});
	let panel = Object.create(YLTemplateSettingsPanel.prototype);
	let template = {id: 2, namespacePrefix: 'custom', entries: [{id: 10}, {id: 11}]};
	panel._project = {id: 8, templates: [{id: 1, namespacePrefix: 'dc', entries: []}, template]};
	panel._busy = false;
	panel._canAdmin = () => true;
	panel._render = () => {};
	panel._setBusy = (busy) => { panel._busy = !!busy; };
	let persisted = [];
	let dialogs = [];
	let messages = [];
	let editor = {
		manager: {
			async updateProjectTemplateSortOrder(order) { persisted.push({kind: 'templates', order}); return true; },
			async updateTemplateFieldSortOrder(templateID, order) { persisted.push({kind: 'fields', templateID, order}); return true; }
		},
		gui: {
			displayInfoDialog(title, message) { dialogs.push({title, message}); },
			reportError() {},
			sendMessage(message) { messages.push(message); }
		}
	};
	panel._getEditorRuntime = () => editor;

	assert.equal(await panel._persistTemplateOrder([2, 1]), true);
	assert.equal(await panel._persistFieldOrder(template, [11, 10]), true);
	assert.deepEqual(persisted, [
		{kind: 'templates', order: '2,1'},
		{kind: 'fields', templateID: 2, order: '11,10'}
	]);
	assert.equal(messages.length, 4);
	assert.equal(panel._busy, false);
	assert.equal(await panel._persistTemplateOrder([2]), false, 'incomplete DOM order is rejected');
	assert.equal(await panel._persistFieldOrder(template, [11, 11]), false, 'duplicate field order is rejected');

	editor.manager.updateProjectTemplateSortOrder = async () => false;
	assert.equal(await panel._persistTemplateOrder([1, 2]), false);
	assert.deepEqual(dialogs.at(-1), {
		title: 'Sort templates',
		message: 'The template order could not be saved.'
	});
});

test('template settings preserve drag and drop while adding localized accessible controls', () => {
	let panelSource = readFileSync(repositoryRoot + 'public/js/gui/settings/YLTemplateSettingsPanel.js', 'utf8');
	let stylesheet = readFileSync(repositoryRoot + 'public/css/yleditor.css', 'utf8');

	assert.match(panelSource, /import \{getUILocale, t, tp\}/);
	assert.match(panelSource, /updateLanguage\(\)/);
	assert.match(panelSource, /'role': 'listbox'/);
	assert.match(panelSource, /'role': 'option'/);
	assert.match(panelSource, /aria-selected/);
	assert.match(panelSource, /rowMain\.append\(selectButton\)[\s\S]*rowMain\.append\(handle\)/);
	assert.match(panelSource, /_moveSelectedTemplate\(-1\)/);
	assert.match(panelSource, /_moveSelectedField\(-1, template\)/);
	assert.match(panelSource, /_persistTemplateOrder\(this\._readTemplateOrderFromDOM\(\)\)/);
	assert.match(panelSource, /_persistFieldOrder\(template, this\._readFieldOrderFromDOM\(\)\)/);
	assert.match(panelSource, /\.sortable\(\{/);
	assert.match(panelSource, /displayInfoDialog\(t\('template\.error\./);
	assert.doesNotMatch(panelSource, /navigator\.language/);
	assert.doesNotMatch(panelSource, /Templates werden verarbeitet|Keine sichtbaren Projekttemplates|Metadatenfeld löschen|Änderungen speichern/);
	assert.match(stylesheet, /\.template-settings-move-button/);
	assert.match(stylesheet, /\.template-settings-field-select:focus/);
});
