import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import test from 'node:test';

import YLExportSettingsPanel from '../../public/js/gui/settings/YLExportSettingsPanel.js';
import {
	getLocalizationCatalogKeys,
	initializeLocalization,
	setUILocale,
	t
} from '../../public/js/util/Localization.js';
import {
	XML_IMPORT_FORMATS,
	getXMLImportFormatLabel,
	inspectXMLImportFile
} from '../../public/js/util/XMLImportInspector.js';
import {installBrowserDOMGlobals} from './helpers/browserDOM.js';

const repositoryRoot = fileURLToPath(new URL('../../', import.meta.url));
installBrowserDOMGlobals();

test('export, background-job and XML-import workflows have matching German and English coverage', () => {
	initializeLocalization({storage: null, navigatorObject: {languages: ['de']}, documentObject: null});
	assert.equal(t('export.actions.directPublication'), 'Publikation direkt');
	assert.equal(t('export.jobs.state.queued'), 'Wartet');
	assert.equal(t('export.import.status.ready').startsWith('Bereit'), true);
	assert.equal(getXMLImportFormatLabel(XML_IMPORT_FORMATS.UNRECOGNISED), 'Unbekanntes XML-Format');

	setUILocale('en', {persist: false});
	assert.equal(t('export.actions.directPublication'), 'Direct publication');
	assert.equal(t('export.jobs.state.queued'), 'Queued');
	assert.equal(t('export.import.status.ready').startsWith('Ready'), true);
	assert.equal(getXMLImportFormatLabel(XML_IMPORT_FORMATS.UNRECOGNISED), 'Unknown XML format');
	assert.deepEqual(getLocalizationCatalogKeys('en'), getLocalizationCatalogKeys('de'));
});

test('XML preflight diagnostics follow the active interface language without changing detection semantics', () => {
	let xml = '<petal xmlns="http://hyperimage.ws/PeTAL/3.0"><img src="img/missing.jpg" /></petal>';
	setUILocale('de', {persist: false});
	let german = inspectXMLImportFile({xmlText: xml});
	assert.equal(german.detectedFormat, XML_IMPORT_FORMATS.PETAL_3_0_XML);
	assert.match(german.warnings[0], /Bildreferenzen/);
	assert.deepEqual(german.warningDetails[0], {code: 'missingAssets', parameters: {count: 1}});

	setUILocale('en', {persist: false});
	let english = inspectXMLImportFile({xmlText: xml});
	assert.equal(english.detectedFormat, german.detectedFormat);
	assert.match(english.warnings[0], /image references/);
	assert.deepEqual(english.warningDetails, german.warningDetails);
});

test('live language updates preserve export selections, chosen files and background-job state', () => {
	let panel = Object.create(YLExportSettingsPanel.prototype);
	let selection = {groups: new Set(['group-a']), texts: new Set(['text-a']), lightTables: new Set()};
	let xmlFile = {name: 'project.xml'};
	let jobs = [{id: '0123456789abcdef0123456789abcdef'}];
	let node = {
		text() { return this; },
		attr() { return this; },
		find() { return this; }
	};
	panel._ui = {
		element: node,
		heroKicker: node,
		heroTitle: node,
		heroNote: node,
		refreshButton: node,
		selectAllButton: node,
		clearAllButton: node,
		petalPackageButton: node,
		petalExportButton: node,
		exportButton: node,
		jobsKicker: node,
		jobsTitle: node,
		jobsPill: node,
		jobsNote: node,
		exportJobsRefreshButton: node,
		asyncPublicationButton: node,
		asyncPeTALButton: node,
		importKicker: node,
		importTitle: node,
		importFormatLabel: node,
		importXMLLabel: node,
		importAssetsLabel: node,
		importClearButton: node,
		importRunButton: node,
		importExecuteButton: node
	};
	panel._selection = selection;
	panel._importXMLFile = xmlFile;
	panel._exportJobs = jobs;
	let formatRefreshes = 0;
	let renders = 0;
	panel._populateImportFormatOptions = () => { formatRefreshes += 1; };
	panel._render = () => { renders += 1; };

	setUILocale('en', {persist: false});
	panel.updateLanguage();
	assert.strictEqual(panel._selection, selection);
	assert.strictEqual(panel._importXMLFile, xmlFile);
	assert.strictEqual(panel._exportJobs, jobs);
	assert.equal(formatRefreshes, 1);
	assert.equal(renders, 1);
});

test('export settings use semantic copy and accessible action groups', () => {
	let panelSource = readFileSync(repositoryRoot + 'public/js/gui/settings/YLExportSettingsPanel.js', 'utf8');
	assert.match(panelSource, /updateLanguage\(\)/);
	assert.match(panelSource, /formatUILocaleDate/);
	assert.match(panelSource, /'aria-label', t\('export\.actions\.label'\)/);
	assert.match(panelSource, /'aria-label', t\('export\.jobs\.actionsLabel'\)/);
	assert.match(panelSource, /'aria-label', t\('export\.import\.actionsLabel'\)/);
	assert.doesNotMatch(panelSource, /Liste aktualisieren|XML-Datei und Projektzustand werden geprüft|Nur für Projektadmins/);
});
