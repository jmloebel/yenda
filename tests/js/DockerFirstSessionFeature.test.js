import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import test from 'node:test';

import {installDemoProject, DemoProjectInstallError} from '../../public/js/util/DemoProjectInstaller.js';
import {loadDemoProjectPackage} from '../../public/js/util/DemoProjectPackage.js';
import {
	createFirstSessionEntryKey,
	markFirstSessionEntry,
	readFirstSessionEntry,
	shouldShowFirstSessionEntry
} from '../../public/js/util/FirstSessionEntry.js';
import InMemoryPeTALManager from './helpers/InMemoryPeTALManager.js';
import {installBrowserDOMGlobals} from './helpers/browserDOM.js';

installBrowserDOMGlobals();

const fixtureBaseURL = '/app/demo/yenda-demo-v1/';
const fixtureRoot = new URL('../../public/app/demo/yenda-demo-v1/', import.meta.url);
const read = path => readFile(new URL(path, fixtureRoot), 'utf8');
const readProjectFile = path => readFile(new URL(`../../${path}`, import.meta.url), 'utf8');

class MemoryStorage {
	constructor() { this.values = new Map(); }
	getItem(key) { return this.values.has(key) ? this.values.get(key) : null; }
	setItem(key, value) { this.values.set(key, String(value)); }
}

function fixtureFetch(overrides={}) {
	return async url => {
		let path = String(url);
		if ( !path.startsWith(fixtureBaseURL) ) return {ok: false};
		let relative = path.slice(fixtureBaseURL.length);
		let text = Object.hasOwn(overrides, relative) ? overrides[relative] : await read(relative);
		return {
			ok: true,
			async text() { return text; },
			async json() { return JSON.parse(text); }
		};
	};
}

async function loadFixturePackage(overrides={}) {
	return loadDemoProjectPackage({
		fetchFunction: fixtureFetch(overrides),
		manifestURL: fixtureBaseURL + 'manifest.json'
	});
}

function createManager() {
	let manager = new InMemoryPeTALManager({projectID: 1});
	manager.canAdministrateProject = () => true;
	return manager;
}

test('first-session entry is Docker-only, project/user scoped, replayable, and storage-failure tolerant', () => {
	let storage = new MemoryStorage();
	let user = {id: 7, userName: 'researcher'};
	let otherUser = {id: 8, userName: 'other'};
	let project = {id: 11};
	let otherProject = {id: 12};

	assert.equal(shouldShowFirstSessionEntry({selfHosting: false, user, project, storage}), false);
	assert.equal(shouldShowFirstSessionEntry({selfHosting: true, user, project, storage}), true);
	assert.match(createFirstSessionEntryKey(user, project), /user\.7\.project\.11$/);
	assert.equal(markFirstSessionEntry(user, project, 'demo', storage), true);
	assert.deepEqual(readFirstSessionEntry(user, project, storage), {version: 1, completed: true, choice: 'demo'});
	assert.equal(shouldShowFirstSessionEntry({selfHosting: true, user, project, storage}), false);
	assert.equal(shouldShowFirstSessionEntry({selfHosting: true, user, project, force: true, storage}), true);
	assert.equal(shouldShowFirstSessionEntry({selfHosting: true, user: otherUser, project, storage}), true);
	assert.equal(shouldShowFirstSessionEntry({selfHosting: true, user, project: otherProject, storage}), true);

	storage.setItem(createFirstSessionEntryKey(user, project), '{damaged');
	assert.equal(readFirstSessionEntry(user, project, storage), null);
	let failingStorage = {getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); }};
	assert.equal(shouldShowFirstSessionEntry({selfHosting: true, user, project, storage: failingStorage}), true);
	assert.equal(markFirstSessionEntry(user, project, 'start', failingStorage), false);
});

test('versioned demo package verifies XML, media, expected graph and expected journey before import', async () => {
	let demoPackage = await loadFixturePackage();
	let mediaBytes = Buffer.from(await demoPackage.companionFiles[0].arrayBuffer());

	assert.equal(demoPackage.manifest.profile, 'yenda-demo-petal-package-v1');
	assert.equal(demoPackage.manifest.packageVersion, '1.0.0');
	assert.equal(demoPackage.companionFiles[0].webkitRelativePath, 'img/21000000-0000-4000-8000-000000000021.png');
	assert.equal(createHash('sha256').update(mediaBytes).digest('hex'), demoPackage.manifest.media[0].sha256);
	assert.deepEqual(demoPackage.expectedGraph.counts, demoPackage.manifest.expectedGraph.counts);
	assert.deepEqual(demoPackage.expectedUiJourney.steps.map(step => step.id), ['groups', 'search', 'object', 'layers', 'link', 'preview']);
});

test('tampered demo artifacts fail closed before any Project write', async () => {
	let originalXML = await read('project.xml');
	let originalJourney = await read('expected-ui-journey.json');
	for (const overrides of [
		{'project.xml': originalXML.replace('Reading Places', 'Changed Places')},
		{'img/21000000-0000-4000-8000-000000000021.png.base64': 'eWVuZGE='},
		{'expected-ui-journey.json': originalJourney + '\n'}
	]) {
		let manager = createManager();
		await assert.rejects(
			installDemoProject({manager, packageLoader: () => loadFixturePackage(overrides)}),
			error => error instanceof DemoProjectInstallError && error.code === 'integrity_failed'
		);
		assert.equal((await manager.getGroups()).length, 0);
		assert.equal((await manager.getTagGroups()).length, 0);
		await assert.rejects(manager.getBaseElement('21000000-0000-4000-8000-000000000021'));
	}
});

test('demo installation uses the production PeTAL path and yields the documented research journey', async () => {
	let manager = createManager();
	let progress = [];
	let result = await installDemoProject({
		manager,
		project: manager.getProject(),
		packageLoader: loadFixturePackage,
		onProgress: message => progress.push(message)
	});
	let group = (await manager.getGroups())[0];
	let tag = (await manager.getTagGroups())[0];
	let groupContents = await manager.getGroupContents(group.id);
	let tagContents = await manager.getGroupContents(tag.id);
	let object = await manager.getBaseElement('20000000-0000-4000-8000-000000000020');
	let view = await manager.getBaseElement('21000000-0000-4000-8000-000000000021');
	let linkedLayer = await manager.getBaseElement('31000000-0000-4000-8000-000000000031');
	let polygonLayer = await manager.getBaseElement('32000000-0000-4000-8000-000000000032');

	assert.equal(result.inspection.isValid, true);
	assert.equal(result.execution.stats.objectsCreated, 1);
	assert.equal(result.execution.stats.viewsCreated, 1);
	assert.equal(result.execution.stats.layersCreated, 2);
	assert.equal(result.execution.stats.layerLinksSet, 1);
	assert.equal((await manager.getProject()).languages.length, 2);
	assert.equal(groupContents.length, 2);
	assert.equal(tagContents.length, 1);
	assert.equal(object.views[0].uuid, view.uuid);
	assert.equal(linkedLayer.linkInfo.uuid, '10000000-0000-4000-8000-000000000010');
	assert.match(linkedLayer.polygons, /^R;/);
	assert.match(polygonLayer.polygons, /^F;/);
	assert.equal(manager.getProject().startObjectInfo.uuid, object.uuid);
	assert.equal(view.hash, result.manifest.media[0].sha256);
	assert.ok(progress.length > 0);
	assert.deepEqual(result.inspection.summaryCounts.reduce((counts, entry) => ({...counts, [entry.key]: entry.value}), {}), {
		languages: 2, templates: 1, groups: 1, tags: 1, members: 3, texts: 1, objects: 1, views: 1, layers: 2
	});
});

test('demo import is admin-only, empty-target-only, and detects a concurrent target change', async () => {
	let denied = new InMemoryPeTALManager();
	denied.canAdministrateProject = () => false;
	await assert.rejects(
		installDemoProject({manager: denied, packageLoader: () => { throw new Error('must not load'); }}),
		error => error.code === 'admin_required'
	);

	let nonEmpty = createManager();
	await nonEmpty.createGroup('99000000-0000-4000-8000-000000000099');
	let packageLoads = 0;
	await assert.rejects(
		installDemoProject({manager: nonEmpty, packageLoader: () => { packageLoads++; return loadFixturePackage(); }}),
		error => error.code === 'target_not_empty'
	);
	assert.equal(packageLoads, 1, 'the verified package identity contract is needed to distinguish an interrupted demo from unrelated content');

	let changed = createManager();
	await assert.rejects(
		installDemoProject({
			manager: changed,
			packageLoader: async () => {
				let packageData = await loadFixturePackage();
				await changed.createGroup('98000000-0000-4000-8000-000000000098');
				return packageData;
			}
		}),
		error => error.code === 'target_changed'
	);
	await assert.rejects(changed.getBaseElement('21000000-0000-4000-8000-000000000021'));
});

test('an interrupted demo image upload resumes only its recognizable fixture graph', async () => {
	let manager = createManager();
	let createView = manager.createView.bind(manager);
	let attempts = 0;
	manager.createView = async (...args) => {
		attempts++;
		if ( attempts === 1 ) throw new Error('simulated transport failure');
		return createView(...args);
	};

	await assert.rejects(
		installDemoProject({manager, packageLoader: loadFixturePackage}),
		error => error instanceof DemoProjectInstallError && error.code === 'import_failed'
	);
	assert.equal((await manager.getGroups()).length, 1);
	assert.equal((await manager.getTagGroups()).length, 1);
	await assert.rejects(manager.getBaseElement('21000000-0000-4000-8000-000000000021'));
	let partialObject = await manager.getBaseElement('20000000-0000-4000-8000-000000000020');
	await manager.copyToGroup(partialObject.id, (await manager.getGroups())[0].id);

	let resumed = await installDemoProject({manager, packageLoader: loadFixturePackage});
	assert.equal(resumed.execution.stats.viewsCreated, 1);
	assert.equal(attempts, 2);
	assert.equal((await manager.getGroups()).length, 1);
	assert.equal((await manager.getTagGroups()).length, 1);
	assert.equal((await manager.getBaseElement('21000000-0000-4000-8000-000000000021')).hash, resumed.manifest.media[0].sha256);
});

test('demo retry refuses an interrupted fixture object changed with an unrelated nested view', async () => {
	let manager = createManager();
	let createView = manager.createView.bind(manager);
	let attempts = 0;
	manager.createView = async (...args) => {
		attempts++;
		if ( attempts === 1 ) throw new Error('simulated transport failure');
		return createView(...args);
	};

	await assert.rejects(
		installDemoProject({manager, packageLoader: loadFixturePackage}),
		error => error.code === 'import_failed'
	);
	let object = await manager.getBaseElement('20000000-0000-4000-8000-000000000020');
	await manager.copyToGroup(object.id, (await manager.getGroups())[0].id);
	await manager.createView(
		object.id,
		'unrelated.png',
		'manual content',
		new File(['unrelated'], 'unrelated.png', {type: 'image/png'}),
		'99000000-0000-4000-8000-000000000099'
	);

	await assert.rejects(
		installDemoProject({manager, packageLoader: loadFixturePackage}),
		error => error instanceof DemoProjectInstallError && error.code === 'target_not_empty'
	);
	await assert.rejects(manager.getBaseElement('21000000-0000-4000-8000-000000000021'));
});

test('first-session UI connects all three paths without changing legacy endpoints', async () => {
	let [hub, gui, groups, contents, settings, exports, controller] = await Promise.all([
		readProjectFile('public/js/gui/YLFirstSessionHub.js'),
		readProjectFile('public/js/gui/YLEditorGUI.js'),
		readProjectFile('public/js/components/YLGroupBrowser.js'),
		readProjectFile('public/js/gui/views/GroupContentsView.js'),
		readProjectFile('public/js/gui/perspective/YLSettingsPerspective.js'),
		readProjectFile('public/js/gui/settings/YLExportSettingsPanel.js'),
		readProjectFile('src/Controller/YendaLegacyClientController.php')
	]);

	assert.match(hub, /data-action="start"[\s\S]*data-action="import"[\s\S]*data-action="demo"/);
	assert.match(hub, /first-session-demo-confirm[\s\S]*first-session-demo-license[\s\S]*first-session-demo-install/);
	assert.match(hub, /first-session-demo-confirm-title" tabindex="-1"/);
	assert.match(hub, /hide\.bs\.modal[\s\S]*readFirstSessionEntry[\s\S]*markFirstSessionEntry/);
	assert.match(hub, /aria-live="polite" aria-atomic="true"/);
	assert.match(gui, /_beginFirstProjectWork[\s\S]*focusImageImport/);
	assert.match(gui, /_openFirstSessionImport[\s\S]*showImportSettings/);
	assert.match(gui, /_installFirstSessionDemo[\s\S]*installDemoProject/);
	assert.match(contents, /type="file"[^>]*accept="image\/\*"[^>]*multiple/);
	assert.match(groups, /group-contents-file-import[\s\S]*_importDroppedFiles/);
	assert.match(settings, /showImportSettings[\s\S]*focusImportSelection/);
	assert.match(exports, /focusImportSelection[\s\S]*importXMLInput\.trigger\('focus'\)/);
	assert.match(controller, /\$runtimeConfig\['selfHosting'\] = true/);
	assert.doesNotMatch([hub, gui, groups, contents].join('\n'), /\/api\/legacy\/[A-Za-z]/);
});
