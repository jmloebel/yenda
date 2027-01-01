import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import test from 'node:test';
import {runInNewContext} from 'node:vm';

const repositoryRoot = fileURLToPath(new URL('../../', import.meta.url));
const localizationPath = repositoryRoot + 'public/app/previewer/yenda.previewer.localization.js';
const previewMainPath = repositoryRoot + 'public/app/previewer/yendapub/js/yenda.pub.main.js';

function loadPreviewLocalization() {
	let context = {};
	runInNewContext(readFileSync(localizationPath, 'utf8'), context);
	return context.YendaPubLocalization;
}

test('preview chrome catalogs expose identical complete DE/EN contracts', () => {
	let localization = loadPreviewLocalization();
	let germanKeys = Object.keys(localization.catalogs.de).sort();
	let englishKeys = Object.keys(localization.catalogs.en).sort();

	assert.deepEqual(englishKeys, germanKeys);
	assert.ok(germanKeys.length >= 75);
	for ( let locale of localization.SUPPORTED_LOCALES ) {
		for ( let key of germanKeys ) {
			assert.ok(String(localization.catalogs[locale][key]).trim().length > 0, `${locale}:${key}`);
		}
	}
});

test('preview localization normalizes locale variants and has deterministic German fallback', () => {
	let localization = loadPreviewLocalization();

	assert.equal(localization.normalizeLocale('EN-gb'), 'en');
	assert.equal(localization.normalizeLocale('de_DE'), 'de');
	assert.equal(localization.normalizeLocale('fr'), 'de');
	assert.equal(localization.t('en', 'chrome.metadata'), 'Metadata');
	assert.equal(localization.t('fr', 'chrome.metadata'), 'Metadaten');
	assert.equal(localization.t('en', 'chrome.contentLanguage', {current: 'DE', next: 'EN'}), 'Content language: DE. Switch to EN.');
	assert.equal(localization.tp('en', 'search.results', 1), '1 result');
	assert.equal(localization.tp('en', 'search.results', 12), '12 results');
});

test('preview runtime only references cataloged translation keys', () => {
	let localization = loadPreviewLocalization();
	let source = readFileSync(previewMainPath, 'utf8');
	let singularKeys = Array.from(source.matchAll(/YendaPub\.t\('([^']+)'/g), (match) => match[1]);
	let pluralKeys = Array.from(source.matchAll(/YendaPub\.tp\('([^']+)'/g), (match) => match[1]);

	for ( let key of singularKeys ) assert.ok(key in localization.catalogs.de, key);
	for ( let key of pluralKeys ) {
		assert.ok(key + '.one' in localization.catalogs.de, key + '.one');
		assert.ok(key + '.other' in localization.catalogs.de, key + '.other');
	}
});

test('preview bootstrap loads localization before application code and forwards the UI locale', () => {
	let entry = readFileSync(repositoryRoot + 'public/app/previewer/index.html', 'utf8');
	let bootstrap = readFileSync(repositoryRoot + 'public/app/previewer/yenda.previewer.init.js', 'utf8');

	assert.match(entry, /yenda\.previewer\.localization\.js[\s\S]*yenda\.previewer\.data-loader\.js[\s\S]*yenda\.previewer\.init\.js/);
	assert.match(bootstrap, /YendaPubLocalization\.normalizeLocale\(getParam\('lang'\)\)/);
	assert.match(bootstrap, /document\.documentElement\.lang = previewLanguage/);
	assert.match(bootstrap, /YendaPub\.init\('#yenda-publication', projdata, previewLanguage\)/);
});

test('preview UI locale remains independent from the publication content language', () => {
	let source = readFileSync(previewMainPath, 'utf8');

	assert.match(source, /YendaPub\.setUILanguage\(uilang\)[\s\S]*YendaPub\._setupUI\(\)[\s\S]*YendaPub\.setLanguage\(YendaPub\.data\.lang\)/);
	assert.match(source, /YendaPub\.state\.uilang = YendaPub\.localization \?/);
	assert.match(source, /YendaPub\.state\.lang = lang;[\s\S]*YendaPub\._updateLanguageControl\(\)/);
	assert.doesNotMatch(source, /YendaPub\.setUILanguage\('de'\)/);
	assert.doesNotMatch(source, /YendaPub\._getDisplayName\(entry, 'de'\)/);
});

test('preview chrome supplies localized accessible names for compact icon controls', () => {
	let source = readFileSync(previewMainPath, 'utf8');

	assert.match(source, /'aria-label': YendaPub\.t\('chrome\.home'\)/);
	assert.match(source, /chrome\.contentLanguage[\s\S]*current:[\s\S]*next:/);
	assert.match(source, /aria-pressed=\"'\+YendaPub\.state\.allLayers/);
	assert.match(source, /id=\"yendapub-sidebar-searchfilter\" aria-expanded=\"false\"/);
	assert.match(source, /YendaPub\.t\('search\.filter'\)/);
	assert.match(source, /leaflet-sidebar-close[\s\S]*chrome\.closePanel/);
	assert.match(source, /a\[href=\"#search\"\][\s\S]*search\.panel/);
	assert.match(source, /leaflet-sidebar-close[\s\S]*'role': 'button'[\s\S]*event\.key !== 'Enter'/);
});
