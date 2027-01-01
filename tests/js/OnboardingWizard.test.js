import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import test from 'node:test';
import {parseHTML} from 'linkedom';

import YLOnboardingWizard, {
	ONBOARDING_VERSION,
	createOnboardingAccessContext,
	createOnboardingStorageKey,
	isOnboardingCompleted,
	markOnboardingCompleted
} from '../../public/js/gui/YLOnboardingWizard.js';

const repositoryRoot = fileURLToPath(new URL('../../', import.meta.url));

function createStorage() {
	let data = new Map();
	return {
		getItem: (key) => data.has(key) ? data.get(key) : null,
		setItem: (key, value) => data.set(key, String(value)),
		removeItem: (key) => data.delete(key)
	};
}

function createWizardFixture() {
	let {document, window} = parseHTML(`<html><body>
		<section class="projects-hero-card"></section>
		<div class="projects-grid"></div>
		<button class="edit-tab yendaui-tab"></button>
		<button class="groupbrowser-action"></button>
		<button class="search-action"></button>
		<button class="tagexplorer-action"></button>
		<button class="preview-tab yendaui-tab"></button>
		<button class="settings-tab yendaui-tab"></button>
		<section class="ylcomponent-frame"><div class="frame-titlebar"><button class="frame-help"></button></div></section>
	</body></html>`);
	Object.defineProperty(window, 'innerWidth', {value: 1200, configurable: true});
	Object.defineProperty(window, 'innerHeight', {value: 800, configurable: true});
	window.requestAnimationFrame = (callback) => { callback(); return 1; };
	window.setTimeout = (callback) => { callback(); return 1; };
	window.clearTimeout = () => {};
	let targets = document.querySelectorAll('section, div.projects-grid, button');
	for ( let [index, target] of Array.from(targets).entries() ) {
		let rect = {left: 60 + index * 10, top: 70 + index * 10, right: 180 + index * 10, bottom: 120 + index * 10, width: 120, height: 50};
		target.getClientRects = () => [rect];
		target.getBoundingClientRect = () => rect;
	}
	let storage = createStorage();
	let phases = [];
	let paused = 0;
	let wizard = new YLOnboardingWizard({
		documentObject: document,
		windowObject: window,
		storage,
		showPerspective: (name) => phases.push(name),
		onPauseForProject: () => paused++
	});
	wizard.setUser({id: 42, userName: 'archaeologist'});
	return {document, window, storage, wizard, phases, get paused() { return paused; }};
}

function clickPrimary(document) {
	let button = document.querySelector('.ylo-onboarding-btn-primary');
	assert.ok(button, 'current onboarding step has a primary action');
	button.click();
}

function setTargetRect(target, rect) {
	target.getClientRects = () => [rect];
	target.getBoundingClientRect = () => rect;
}

test('completion is versioned, robust and isolated per signed-in user', () => {
	let storage = createStorage();
	assert.equal(createOnboardingStorageKey({id: 7}), `yenda.onboarding.v${ONBOARDING_VERSION}.user.7`);
	assert.equal(isOnboardingCompleted({id: 7}, storage), false);
	assert.equal(markOnboardingCompleted({id: 7}, storage), true);
	assert.equal(isOnboardingCompleted({id: 7}, storage), true);
	assert.equal(isOnboardingCompleted({id: 8}, storage), false);
	storage.setItem(createOnboardingStorageKey({id: 8}), '{broken');
	assert.equal(isOnboardingCompleted({id: 8}, storage), false);
	let blockedStorage = {
		getItem() { throw new Error('blocked'); },
		setItem() { throw new Error('blocked'); }
	};
	assert.equal(isOnboardingCompleted({id: 9}, blockedStorage), false);
	assert.equal(markOnboardingCompleted({id: 9}, blockedStorage), false);
});

test('project onboarding pauses for the real project selection workflow', () => {
	let fixture = createWizardFixture();
	assert.equal(fixture.wizard.start({phase: 'projects'}), true);
	assert.equal(fixture.wizard.phase, 'projects');
	assert.equal(fixture.document.querySelector('.ylo-onboarding-title').textContent, 'Willkommen bei Yenda');
	clickPrimary(fixture.document);
	assert.equal(fixture.document.querySelector('.ylo-onboarding-title').textContent, 'Wählen Sie Ihr Projekt');
	clickPrimary(fixture.document);
	assert.equal(fixture.wizard.isActive, false);
	assert.equal(fixture.paused, 1);
	assert.equal(isOnboardingCompleted({id: 42}, fixture.storage), false, 'pausing does not prematurely complete onboarding');
	assert.deepEqual(fixture.phases, ['projects', 'projects']);
});

test('workspace phase resumes after project activation, completes and remains replayable', () => {
	let fixture = createWizardFixture();
	assert.equal(fixture.wizard.start({phase: 'workspace'}), true);
	for ( let step = 0; step < 7; step++ ) clickPrimary(fixture.document);
	assert.equal(fixture.wizard.isActive, false);
	assert.equal(isOnboardingCompleted({id: 42}, fixture.storage), true);
	assert.equal(fixture.wizard.start({phase: 'workspace'}), false, 'automatic start respects completion');
	assert.equal(fixture.wizard.start({phase: 'workspace', force: true}), true, 'explicit replay ignores completion without deleting it');
	fixture.wizard.dismiss();
	assert.equal(isOnboardingCompleted({id: 42}, fixture.storage), true);
});

test('GUEST role keeps visible workflows and explains their read-only behavior', () => {
	let fixture = createWizardFixture();
	fixture.wizard.setRole('GUEST');
	assert.equal(fixture.wizard.start({phase: 'workspace'}), true);
	let desc = fixture.document.querySelector('.ylo-onboarding-description');
	assert.match(desc.textContent.toLowerCase(), /schreibgeschützt/);
	clickPrimary(fixture.document);
	let steps = fixture.wizard._steps;
	assert.ok(steps.some((s) => s.id === 'groupbrowser'), 'GUEST keeps the visible group browser');
	assert.ok(steps.some((s) => s.id === 'settings'), 'GUEST keeps the visible settings perspective');
	assert.ok(steps.some((s) => s.id === 'search'), 'GUEST keeps search');
	assert.ok(steps.some((s) => s.id === 'tagexplorer'), 'GUEST keeps tagexplorer');
	assert.ok(steps.some((s) => s.id === 'preview'), 'GUEST keeps preview');
	for ( let id of ['edit', 'groupbrowser', 'search', 'tagexplorer', 'settings'] ) {
		assert.equal(steps.find((step) => step.id === id).descriptionKey, `onboarding.step.${id}.readonly.desc`);
	}
	fixture.wizard.dismiss();
});

test('USER role shows all workflows with non-administrative settings guidance', () => {
	let fixture = createWizardFixture();
	fixture.wizard.setRole('USER');
	assert.equal(fixture.wizard.start({phase: 'workspace'}), true);
	let steps = fixture.wizard._steps;
	assert.ok(steps.some((s) => s.id === 'groupbrowser'), 'USER has groupbrowser step');
	assert.ok(steps.some((s) => s.id === 'settings'), 'USER has settings step');
	let settingsStep = steps.find((s) => s.id === 'settings');
	assert.equal(settingsStep.titleKey, 'onboarding.step.settings.user.title');
	assert.equal(settingsStep.descriptionKey, 'onboarding.step.settings.user.desc');
	fixture.wizard.dismiss();
});

test('ADMIN role shows admin-specific settings copy', () => {
	let fixture = createWizardFixture();
	fixture.wizard.setRole('ADMIN');
	assert.equal(fixture.wizard.start({phase: 'workspace'}), true);
	let steps = fixture.wizard._steps;
	assert.ok(steps.some((s) => s.id === 'groupbrowser'), 'ADMIN has groupbrowser step');
	let settingsStep = steps.find((s) => s.id === 'settings');
	assert.equal(settingsStep.titleKey, 'onboarding.step.settings.admin.title');
	assert.equal(settingsStep.descriptionKey, 'onboarding.step.settings.admin.desc');
	fixture.wizard.dismiss();
});

test('role and capability normalization is strict, isolated and error tolerant', () => {
	assert.deepEqual(createOnboardingAccessContext(' guest '), {role: 'GUEST', canEdit: false, canAdmin: false});
	assert.deepEqual(createOnboardingAccessContext({role: 'invalid'}), {role: null, canEdit: null, canAdmin: null});
	assert.deepEqual(createOnboardingAccessContext({role: 'USER', canAdmin: true}), {role: 'USER', canEdit: true, canAdmin: true});
	let fixture = createWizardFixture();
	fixture.wizard.setRole('ADMIN');
	assert.equal(fixture.wizard.start({phase: 'workspace', role: 'GUEST'}), true);
	let steps = fixture.wizard._steps;
	assert.equal(fixture.wizard.role, 'GUEST');
	assert.equal(steps.find((step) => step.id === 'settings').descriptionKey, 'onboarding.step.settings.readonly.desc');
	fixture.wizard.dismiss();
	fixture.wizard.setUser({id: 99});
	assert.deepEqual(fixture.wizard.accessContext, {role: null, canEdit: null, canAdmin: null}, 'access does not leak to another user');
});

test('read-only component help adds a neutral permission preface and ignores invalid selectors', () => {
	let fixture = createWizardFixture();
	let root = fixture.document.createElement('section');
	root.innerHTML = '<div class="valid-target"></div>';
	fixture.document.body.append(root);
	setTargetRect(root, {left: 40, top: 40, right: 440, bottom: 340, width: 400, height: 300});
	setTargetRect(root.querySelector('.valid-target'), {left: 60, top: 80, right: 200, bottom: 140, width: 140, height: 60});
	assert.equal(fixture.wizard.startComponentHelp({
		root,
		accessContext: {role: 'GUEST'},
		steps: [
			{id: 'broken', selector: '[', titleKey: 'unused.title', descriptionKey: 'unused.desc'},
			{id: 'valid', selector: '.valid-target', titleKey: 'onboarding.component.search.simple.title', descriptionKey: 'onboarding.component.search.simple.desc'}
		]
	}), true);
	assert.equal(fixture.wizard._steps.length, 2);
	assert.equal(fixture.document.querySelector('.ylo-onboarding-title').textContent, 'Schreibgeschützter Projektzugriff');
	clickPrimary(fixture.document);
	assert.equal(fixture.document.querySelector('.ylo-onboarding-title').textContent, 'Projektweite Schnellsuche');
	fixture.wizard.dismiss();
});

test('component help is scoped to the requesting window and independent from first-use completion', () => {
	let fixture = createWizardFixture();
	let firstWindow = fixture.document.createElement('section');
	let secondWindow = fixture.document.createElement('section');
	firstWindow.innerHTML = '<div class="shared-target"></div>';
	secondWindow.innerHTML = '<div class="shared-target"></div><div class="second-target"></div>';
	fixture.document.body.append(firstWindow, secondWindow);
	setTargetRect(firstWindow.querySelector('.shared-target'), {left: 50, top: 50, right: 150, bottom: 100, width: 100, height: 50});
	setTargetRect(secondWindow.querySelector('.shared-target'), {left: 500, top: 200, right: 650, bottom: 280, width: 150, height: 80});
	setTargetRect(secondWindow.querySelector('.second-target'), {left: 680, top: 200, right: 800, bottom: 280, width: 120, height: 80});
	fixture.wizard.setUser({id: 77});
	markOnboardingCompleted({id: 77}, fixture.storage);
	let started = fixture.wizard.startComponentHelp({
		root: secondWindow,
		steps: [
			{id: 'one', selector: '.shared-target', icon: 'fas fa-search', titleKey: 'onboarding.component.search.simple.title', descriptionKey: 'onboarding.component.search.simple.desc'},
			{id: 'missing', selector: '.not-present', icon: 'fas fa-times', titleKey: 'unused.title', descriptionKey: 'unused.desc'},
			{id: 'two', selector: '.second-target', icon: 'fas fa-list', titleKey: 'onboarding.component.search.results.title', descriptionKey: 'onboarding.component.search.results.desc'}
		]
	});
	assert.equal(started, true, 'on-demand help ignores completed first-use onboarding');
	assert.equal(fixture.wizard.phase, 'component-help');
	assert.equal(fixture.document.querySelector('.ylo-onboarding-title').textContent, 'Projektweite Schnellsuche');
	assert.equal(fixture.document.querySelector('.ylo-onboarding-kicker').textContent, 'Fensterhilfe · Schritt 1 von 2');
	assert.equal(fixture.document.querySelector('.ylo-onboarding-btn-skip').textContent, 'Hilfe schließen');
	assert.equal(fixture.document.querySelector('.ylo-onboarding-spotlight').style.left, '492px', 'the second window target is highlighted');
	clickPrimary(fixture.document);
	assert.equal(fixture.document.querySelector('.ylo-onboarding-title').textContent, 'Treffer prüfen und weiterverwenden');
	clickPrimary(fixture.document);
	assert.equal(fixture.wizard.isActive, false);
});

test('finishing component help never marks the first-use tour complete', () => {
	let fixture = createWizardFixture();
	let component = fixture.document.createElement('section');
	component.innerHTML = '<div class="target"></div>';
	fixture.document.body.append(component);
	setTargetRect(component.querySelector('.target'), {left: 100, top: 100, right: 300, bottom: 200, width: 200, height: 100});
	fixture.wizard.setUser({id: 78});
	assert.equal(fixture.wizard.startComponentHelp({root: component, steps: [
		{id: 'only', selector: '.target', titleKey: 'onboarding.component.search.simple.title', descriptionKey: 'onboarding.component.search.simple.desc'}
	]}), true);
	clickPrimary(fixture.document);
	assert.equal(isOnboardingCompleted({id: 78}, fixture.storage), false);
});

test('wizard keeps the target visible, traps focus and cleans up on Escape', () => {
	let fixture = createWizardFixture();
	fixture.wizard.start({phase: 'workspace'});
	assert.equal(fixture.document.querySelectorAll('.ylo-onboarding-shade').length, 4);
	assert.ok(fixture.document.querySelector('.ylo-onboarding-spotlight').style.width);
	assert.equal(fixture.document.querySelector('.ylo-onboarding-overlay').getAttribute('aria-modal'), 'true');
	let escape = new fixture.window.Event('keydown', {bubbles: true, cancelable: true});
	Object.defineProperty(escape, 'key', {value: 'Escape'});
	fixture.document.dispatchEvent(escape);
	assert.equal(fixture.wizard.isActive, false);
	assert.equal(fixture.document.querySelector('.ylo-onboarding-overlay'), null);
});

test('editor lifecycle separates normal project onboarding from debug auto-project startup', () => {
	let gui = readFileSync(repositoryRoot + 'public/js/gui/YLEditorGUI.js', 'utf8');
	assert.match(gui, /startSession\(username, password, \{[\s\S]*?closeLoginDialog: false,[\s\S]*?startOnboarding: false,[\s\S]*?mfaAutoSelectProject: true[\s\S]*?\}\)/);
	assert.match(gui, /hasPendingMfaChallenge\(\)/);
	assert.match(gui, /activateProject\(projects\[0\], \{showPerspective:'edit', openDefaultLayout:true\}\)/);
	assert.match(gui, /await this\._tryStartOnboarding\(\{phase: 'workspace'\}\)/);
	assert.match(gui, /this\.showPerspective\('projects'\)[\s\S]*await this\._tryStartOnboarding\(\{phase: 'projects'\}\)/);
	assert.match(gui, /class="yenda-help-trigger"/);
	assert.match(gui, /this\.replayOnboarding\(\)/);
	assert.match(gui, /let tour = component\.getHelpTour\(\)/);
	assert.match(gui, /this\._wizard\.startComponentHelp\(\{\.\.\.tour, accessContext: this\._getOnboardingAccessContext\(\)\}\)/);
	assert.match(gui, /canEditProject/);
	assert.match(gui, /canAdministrateProject/);
	assert.doesNotMatch(gui, /registerHelpItem/);
});

test('all onboarding copy has matching German and English catalog entries', () => {
	let localization = readFileSync(repositoryRoot + 'public/js/util/Localization.js', 'utf8');
	let componentSteps = {
		groupbrowser: ['groups', 'contents', 'metadata'],
		tagexplorer: ['tags', 'contents', 'metadata'],
		search: ['simple', 'fields', 'results'],
		metadataeditor: ['language', 'fields', 'actions'],
		objecteditor: ['views', 'preview', 'actions', 'metadata'],
		layereditor: ['layers', 'tools', 'canvas', 'properties'],
		lighttableeditor: ['canvas', 'actions', 'properties']
	};
	let keys = [
		'onboarding.skip', 'onboarding.back', 'onboarding.next', 'onboarding.done',
		'onboarding.chooseProject', 'onboarding.replay', 'onboarding.progress',
		'onboarding.step.edit.readonly.title', 'onboarding.step.edit.readonly.desc',
		...['groupbrowser', 'search', 'tagexplorer', 'settings']
			.flatMap((step) => [`onboarding.step.${step}.readonly.title`, `onboarding.step.${step}.readonly.desc`]),
		'onboarding.step.settings.user.title', 'onboarding.step.settings.user.desc',
		'onboarding.step.settings.admin.title', 'onboarding.step.settings.admin.desc',
		'onboarding.component.readonly.title', 'onboarding.component.readonly.desc',
		...['welcome', 'projects', 'edit', 'search', 'groupbrowser', 'tagexplorer', 'preview', 'settings', 'help']
			.flatMap((step) => [`onboarding.step.${step}.title`, `onboarding.step.${step}.desc`]),
		'onboarding.component.trigger', 'onboarding.component.progress', 'onboarding.component.close',
		...Object.entries(componentSteps).flatMap(([component, steps]) => steps.flatMap((step) => [
			`onboarding.component.${component}.${step}.title`,
			`onboarding.component.${component}.${step}.desc`
		]))
	];
	for ( let key of keys ) {
		assert.equal(localization.split(`'${key}'`).length - 1, 2, `${key} has DE/EN parity`);
	}
});

test('every edit component declares a multi-step tour using targets inside its own frame', () => {
	let expected = {
		'YLGroupBrowser.js': ['groups', 'contents', 'metadata'],
		'YLTagExplorer.js': ['tags', 'contents', 'metadata'],
		'YLSearchModule.js': ['simple', 'fields', 'results'],
		'YLGenericMetadataEditor.js': ['language', 'fields', 'actions'],
		'YLObjectEditor.js': ['views', 'preview', 'actions', 'metadata'],
		'YLLayerEditor.js': ['layers', 'tools', 'canvas', 'properties'],
		'YLLightTableEditor.js': ['canvas', 'actions', 'properties']
	};
	for ( let [file, steps] of Object.entries(expected) ) {
		let source = readFileSync(repositoryRoot + 'public/js/components/' + file, 'utf8');
		assert.match(source, /configureHelpTour\(/, `${file} configures contextual help`);
		for ( let step of steps ) assert.match(source, new RegExp(`id: '${step}'`), `${file} contains ${step}`);
	}
	let componentSource = readFileSync(repositoryRoot + 'public/js/components/YLComponent.js', 'utf8');
	assert.match(componentSource, /<span class="frame-title"><\/span><button type="button" class="frame-widget frame-help" hidden/);
	assert.match(componentSource, /this\._ui\.helpWidget\.attr\(\{title: t\('onboarding\.component\.trigger'\)/);
});

test('onboarding visuals use a true four-panel spotlight and respect reduced motion', () => {
	let css = readFileSync(repositoryRoot + 'public/css/yleditor.css', 'utf8');
	let wizard = readFileSync(repositoryRoot + 'public/js/gui/YLOnboardingWizard.js', 'utf8');
	assert.match(wizard, /\['top', 'left', 'right', 'bottom'\]/);
	assert.match(wizard, /'ylo-onboarding-shade ylo-onboarding-shade-' \+ side/);
	assert.match(css, /\.ylo-onboarding-shade/);
	assert.doesNotMatch(css, /\.ylo-onboarding-spotlight[\s\S]*pointer-events:\s*none/);
	assert.match(css, /\.yenda-help-trigger/);
	assert.match(css, /\.frame-help:focus-visible/);
	assert.match(css, /@media \(max-width: 540px\)/);
	assert.match(css, /@media \(prefers-reduced-motion: reduce\)/);
});
