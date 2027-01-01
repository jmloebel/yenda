import YLEditorGUI from './gui/YLEditorGUI.js';
import YLServiceManager from './YLServiceManager.js';
import {CLIENT_BUILD, CLIENT_VERSION} from './util/ClientVersion.js';
import {getDebugAutoLogin} from './util/DevelopmentEntry.js';
import {
	getUILocale,
	initializeLocalization,
	setUILocale
} from './util/Localization.js';

class YendaLegacyEditor {
	constructor(runtimeConfig={}) {
		this.system = {
			debug: runtimeConfig && runtimeConfig.debug === true,
			publicationEnabled: runtimeConfig && runtimeConfig.publicationEnabled === true,
			researchAssistanceEnabled: runtimeConfig && runtimeConfig.researchAssistanceEnabled === true,
			selfHosting: runtimeConfig && runtimeConfig.selfHosting === true,
			clientVersion: CLIENT_VERSION,
			clientBuild: CLIENT_BUILD
		};
		if (this.system.debug) console.log("YendaEditor::Init");

		this._gui = new YLEditorGUI({selfHosting: this.system.selfHosting});
		this._manager = new YLServiceManager('/');
		this._gui.bindManager(this._manager);
	}

	
	get gui() {
		return this._gui;
	}

	get manager() {
		return this._manager;
	}

	get locale() {
		return getUILocale();
	}

	setLocale(locale) {
		return setUILocale(locale);
	}
}

window.addEventListener('load', async function() {
	let runtimeConfig = window.YendaRuntimeConfig || {};
	let localeStorage = null;
	try {
		localeStorage = window.localStorage;
	} catch (error) {
		// Some hardened browser contexts block the storage getter itself.
	}
	initializeLocalization({
		storage: localeStorage,
		navigatorObject: window.navigator,
		documentObject: window.document
	});
	let editor = new YendaLegacyEditor(runtimeConfig);
	window.YLEditor = editor;
	let recoveryToken = '';
	let recoveryMatch = String(window.location.hash || '').match(/^#recovery=([A-Za-z0-9_-]{43})$/);
	if ( recoveryMatch ) {
		recoveryToken = recoveryMatch[1];
		// Fragments are not sent to the server, and clearing it immediately also
		// keeps the credential out of copied URLs and browser history entries.
		window.history.replaceState(null, '', window.location.pathname + window.location.search);
	}

	let debugAutoLogin = getDebugAutoLogin(editor.system, runtimeConfig, window.location.hostname);
	delete window.YendaRuntimeConfig;
	if ( recoveryToken ) {
		editor.gui.showAccountRecoveryReset(recoveryToken);
	}
	else if ( debugAutoLogin ) {
		await editor.gui.startDevelopmentSession(debugAutoLogin.username, debugAutoLogin.password);
	}
	else if ( !(await editor.gui.restoreBrowserSession()) ) editor.gui.promptLogin(false);
});
