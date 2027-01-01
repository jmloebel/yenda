import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import test from 'node:test';

import YLPreferenceSettingsPanel from '../../public/js/gui/settings/YLPreferenceSettingsPanel.js';
import {initializeLocalization, setUILocale, t} from '../../public/js/util/Localization.js';

const repositoryRoot = fileURLToPath(new URL('../../', import.meta.url));

test('preference library exposes the faithful German and English workflow copy', () => {
	initializeLocalization({storage: null, navigatorObject: {languages: ['de']}, documentObject: null});
	assert.equal(t('preferences.kicker'), 'Bibliothek verwalten');
	assert.equal(t('preferences.title'), 'Bibliothek bearbeiten');
	assert.equal(t('preferences.actions.edit'), 'Bearbeiten');
	assert.match(t('preferences.note.existingLayers'), /keine Auswirkungen/);
	assert.match(t('preferences.confirm.irreversible'), /nicht widerrufen/);

	setUILocale('en', {persist: false});
	assert.equal(t('preferences.kicker'), 'Manage library');
	assert.equal(t('preferences.title'), 'Edit library');
	assert.equal(t('preferences.actions.edit'), 'Edit');
	assert.equal(t('preferences.colors.item', {index: 2, red: 12, green: 34, blue: 56}), 'Colour 2: RGB 12, 34, 56');
	assert.match(t('preferences.confirm.irreversible'), /cannot be undone/);
});

test('live language changes preserve library selection and trigger one redraw', () => {
	initializeLocalization({storage: null, navigatorObject: {languages: ['en']}, documentObject: null});
	let panel = Object.create(YLPreferenceSettingsPanel.prototype);
	let node = {text() { return this; }, attr() { return this; }};
	panel._ui = {
		kicker: node,
		title: node,
		polygonTitle: node,
		colorTitle: node,
		noteTitle: node,
		polygonList: node,
		colorList: node,
		actions: node
	};
	panel._selectedColorIndex = 2;
	panel._selectedPolygonIndex = -1;
	panel._pendingColorEditIndex = 2;
	let renderCount = 0;
	panel._render = () => { renderCount += 1; };

	panel.updateLanguage();
	assert.equal(panel._selectedColorIndex, 2);
	assert.equal(panel._selectedPolygonIndex, -1);
	assert.equal(panel._pendingColorEditIndex, 2);
	assert.equal(renderCount, 1);
});

test('preference listboxes support roving keyboard selection without changing data', () => {
	let panel = Object.create(YLPreferenceSettingsPanel.prototype);
	panel._busy = false;
	panel._selectedColorIndex = 1;
	panel._selectedPolygonIndex = -1;
	panel._pendingColorEditIndex = -1;
	let focusedType = null;
	panel._applySelectionState = (type) => { focusedType = type; };
	let prevented = 0;
	let event = {key: 'ArrowDown', preventDefault() { prevented += 1; }};

	panel._handleListKeydown(event, 'color', 1, 3);
	assert.equal(panel._selectedColorIndex, 2);
	assert.equal(panel._selectedPolygonIndex, -1);
	assert.equal(focusedType, 'color');
	assert.equal(prevented, 1);

	event.key = 'Home';
	panel._handleListKeydown(event, 'polygon', 2, 4);
	assert.equal(panel._selectedPolygonIndex, 0);
	assert.equal(panel._selectedColorIndex, -1);
	assert.equal(focusedType, 'polygon');
	assert.equal(prevented, 2);

	event.key = 'Tab';
	panel._handleListKeydown(event, 'polygon', 0, 4);
	assert.equal(prevented, 2);
});

test('preference library keeps legacy operations while adding accessible modern controls', () => {
	let panelSource = readFileSync(repositoryRoot + 'public/js/gui/settings/YLPreferenceSettingsPanel.js', 'utf8');
	let perspectiveSource = readFileSync(repositoryRoot + 'public/js/gui/perspective/YLSettingsPerspective.js', 'utf8');
	let stylesheet = readFileSync(repositoryRoot + 'public/css/yleditor.css', 'utf8');

	assert.match(panelSource, /import \{t\} from '\.\.\/\.\.\/util\/Localization\.js'/);
	assert.match(panelSource, /updateLanguage\(\)/);
	assert.match(panelSource, /'role': 'listbox'/);
	assert.match(panelSource, /'role': 'option'/);
	assert.match(panelSource, /'aria-selected'/);
	assert.match(panelSource, /'tabindex': index === selectedIndex/);
	assert.match(panelSource, /event\.key === 'ArrowDown'/);
	assert.match(panelSource, /event\.key === 'Home'/);
	assert.match(panelSource, /button\.on\('dblclick'/);
	assert.match(panelSource, /updateProjectColorAt/);
	assert.match(panelSource, /removeProjectColorAt/);
	assert.match(panelSource, /removeProjectPolygonAt/);
	assert.match(panelSource, /t\('preferences\.confirm\.removeTitle'\)/);
	assert.doesNotMatch(panelSource, /Bibliothek bearbeiten|Polygonbibliothek|Farbbibliothek|Möchten Sie wirklich/);
	assert.match(perspectiveSource, /panel\.updateLanguage\(\)/);
	assert.match(stylesheet, /preference-settings-item-button\[aria-selected="true"\]/);
	assert.match(stylesheet, /preference-settings-actions \.btn:focus-visible/);
});
