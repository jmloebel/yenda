import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import test from 'node:test';

import {
	SUPPORTED_UI_LOCALES,
	UI_LOCALE_STORAGE_KEY,
	getUILocale,
	initializeLocalization,
	normalizeUILocale,
	resolveInitialUILocale,
	setUILocale,
	subscribeUILocale,
	t,
	tp
} from '../../public/js/util/Localization.js';
import {getAuthenticationFailureMessage} from '../../public/js/util/AuthenticationFeedback.js';
import {PUBLICATION_PREVIEW_STATES, getPublicationPreviewPresentation} from '../../public/js/util/PublicationPreviewProtocol.js';

const repositoryRoot = fileURLToPath(new URL('../../', import.meta.url));

test('on-screen locale follows stored preference, browser language and the German fallback', () => {
	assert.deepEqual(SUPPORTED_UI_LOCALES, ['de', 'en']);
	assert.equal(normalizeUILocale('EN-gb'), 'en');
	assert.equal(normalizeUILocale('de_DE'), 'de');
	assert.equal(normalizeUILocale('fr'), null);
	assert.equal(resolveInitialUILocale({storedLocale: 'de', browserLanguages: ['en-GB']}), 'de');
	assert.equal(resolveInitialUILocale({browserLanguages: ['fr-FR', 'en-GB']}), 'en');
	assert.equal(resolveInitialUILocale({browserLanguages: ['fr-FR']}), 'de');
});

test('runtime changes are immediate, persistent, accessible and independent of project languages', () => {
	let stored = new Map([[UI_LOCALE_STORAGE_KEY, 'en-GB']]);
	let storage = {
		getItem(key) { return stored.get(key) || null; },
		setItem(key, value) { stored.set(key, value); }
	};
	let documentObject = {documentElement: {lang: '', dataset: {}}};
	let notifications = [];

	initializeLocalization({storage, navigatorObject: {languages: ['de-DE']}, documentObject});
	let unsubscribe = subscribeUILocale((locale) => notifications.push(locale));
	try {
		assert.equal(getUILocale(), 'en');
		assert.equal(documentObject.documentElement.lang, 'en');
		assert.equal(t('shell.projects'), 'My projects');
		assert.equal(t('language.native.de'), 'Deutsch');
		assert.equal(t('language.native.en'), 'English');
		assert.equal(tp('projects.count', 2), '2 projects');
		assert.match(getAuthenticationFailureMessage({kind: 'credentials'}), /username or password/i);
		assert.equal(getPublicationPreviewPresentation(PUBLICATION_PREVIEW_STATES.LOADING).label, 'Loading');

		assert.equal(setUILocale('de'), true);
		assert.deepEqual(notifications, ['de']);
		assert.equal(stored.get(UI_LOCALE_STORAGE_KEY), 'de');
		assert.equal(documentObject.documentElement.lang, 'de');
		assert.equal(documentObject.documentElement.dataset.uiLocale, 'de');
		assert.equal(t('shell.projects'), 'Meine Projekte');
	} finally {
		unsubscribe();
		initializeLocalization({storage: null, navigatorObject: {languages: ['de']}, documentObject: null});
	}
});

test('login and signed-in shell both expose the switch and propagate changes to active views', () => {
	let startup = readFileSync(repositoryRoot + 'public/js/YLEditor.js', 'utf8');
	let login = readFileSync(repositoryRoot + 'public/js/gui/LoginDialog.js', 'utf8');
	let stylesheet = readFileSync(repositoryRoot + 'public/css/yleditor.css', 'utf8');
	let shell = readFileSync(repositoryRoot + 'public/js/gui/YLEditorGUI.js', 'utf8');
	let switcher = readFileSync(repositoryRoot + 'public/js/gui/UILanguageSwitcher.js', 'utf8');
	let preview = readFileSync(repositoryRoot + 'public/js/gui/perspective/YLPreviewPerspective.js', 'utf8');
	let projectSettings = readFileSync(repositoryRoot + 'public/js/gui/settings/YLProjectSettingsPanel.js', 'utf8');

	assert.match(startup, /initializeLocalization/);
	assert.match(login, /new UILanguageSwitcher\(\)/);
	assert.match(login, /addClass\('login-page-language-switcher'\)/);
	assert.match(login, /this\._ui\.element\.prepend\(this\._languageSwitcher\.element\)/);
	assert.doesNotMatch(login, /login-footer/);
	assert.doesNotMatch(login, /Legacy-kompatible Anmeldung|Projektwahl folgt nach dem Login/);
	assert.match(stylesheet, /> \.login-page-language-switcher/);
	assert.match(stylesheet, /calc\(1\.25rem \+ env\(safe-area-inset-top, 0px\)\)/);
	assert.match(stylesheet, /calc\(1\.25rem \+ env\(safe-area-inset-right, 0px\)\)/);
	assert.match(shell, /new UILanguageSwitcher\(\{compact: true\}\)/);
	assert.match(shell, /class="yleditor-preferencepane"/);
	assert.match(shell, /class="yleditor-sessionpane"/);
	assert.match(shell, /this\._ui\.preferencepane\.append\(this\._ui\.languageSwitcher\.element\)/);
	assert.match(shell, /this\._ui\.sessionpane\.append\(this\._ui\.exitButton\)/);
	assert.doesNotMatch(shell, /this\._ui\.tablist\.append\(this\._ui\.(?:languageSwitcher\.element|exitButton)\)/);
	assert.match(switcher, /aria-haspopup="menu" aria-expanded="false"/);
	assert.match(switcher, /role', 'menuitemradio'/);
	assert.match(switcher, /\.on\('mouseenter'/);
	assert.match(switcher, /_scheduleCompactOpen\(delay = 100\)/);
	assert.match(switcher, /\.on\('focusin'/);
	assert.match(switcher, /event\.key === 'Escape'/);
	assert.match(switcher, /'pointerdown' \+ this\._eventNamespace/);
	assert.match(stylesheet, /\.yenda-language-trigger > i \{\s*font-size: 19px/);
	assert.match(stylesheet, /\.yenda-language-current \{[^}]*position: absolute/s);
	assert.match(stylesheet, /\.yenda-language-switcher\.compact\.open \.yenda-language-options/);
	assert.match(stylesheet, /@media \(prefers-reduced-motion: reduce\)/);
	assert.match(shell, /subscribeUILocale\(\(\) => this\.updateLanguage\(\)\)/);
	assert.match(shell, /component\.updateLanguage\(\)/);
	assert.match(preview, /searchParams\.set\('lang', getUILocale\(\)\)/);
	assert.match(projectSettings, /_getDefaultLanguageID/);
	assert.doesNotMatch(projectSettings, /setUILocale/);
});
