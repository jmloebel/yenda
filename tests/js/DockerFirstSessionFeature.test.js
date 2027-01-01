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
const expectedGraph = JSON.parse(await read('expected-graph.json'));
const {texts: [textUUID], objects: [startUUID, , printsUUID, caseUUID], views, layers: [lensUUID, houseUUID, groupUUID, lockUUID]} = expectedGraph.identities;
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

	assert.equal(demoPackage.manifest.profile, 'yenda-demo-petal-package-v1');
	assert.equal(demoPackage.manifest.packageVersion, '2.0.1');
	assert.deepEqual(demoPackage.companionFiles.map(file => file.webkitRelativePath), views.map(uuid => `img/${uuid}.jpg`));
	for ( let [index, file] of demoPackage.companionFiles.entries() ) {
		assert.equal(file.type, 'image/jpeg');
		assert.equal(createHash('sha256').update(Buffer.from(await file.arrayBuffer())).digest('hex'), demoPackage.manifest.media[index].sha256);
	}
	assert.deepEqual(demoPackage.expectedGraph.counts, demoPackage.manifest.expectedGraph.counts);
	assert.deepEqual(demoPackage.expectedUiJourney.steps.map(step => step.id), ['groups', 'search', 'object', 'layers', 'link', 'preview']);
});

test('a demo package with missing, doubled, unsupported or oversized images is rejected', async () => {
	let manifest = JSON.parse(await read('manifest.json'));
	let [first, second, ...rest] = manifest.media;
	for ( let media of [
		[],
		[first, second],
		[first, first, ...rest],
		[{...first, mimeType: 'image/svg+xml'}, second, ...rest],
		[{...first, bytes: 2 * 1024 * 1024}, second, ...rest]
	] ) {
		await assert.rejects(
			loadFixturePackage({'manifest.json': JSON.stringify({...manifest, media})}),
			error => error.code === 'package_invalid'
		);
	}
});

test('the demo credits its photographer in every language', async () => {
	let [xml, notice, localization] = await Promise.all([read('project.xml'), read('NOTICE.md'), readProjectFile('public/js/util/Localization.js')]);
	assert.equal(xml.match(/<dc:source>congerdesign \(Pixabay\), CC0 1\.0<\/dc:source>/g).length, views.length * 2);
	assert.match(notice, /congerdesign/);
	assert.equal(localization.match(/'firstSession\.demo\.attribution': '[^']*congerdesign/g).length, 2);
});

test('the demo is complete in English and German and tells users how to switch', async () => {
	let xml = new DOMParser().parseFromString(await read('project.xml'), 'application/xml');
	let items = new Map();
	for ( let description of Array.from(xml.getElementsByTagName('rdf:Description')) ) {
		let id = description.getAttribute('rdf:about');
		let fields = Array.from(description.childNodes).filter(node => node.nodeType === 1 && node.textContent.trim() !== '').map(node => node.nodeName);
		items.set(id, {...items.get(id), [description.getAttribute('xml:lang')]: fields});
	}
	assert.equal(items.size, 1 + Object.values(expectedGraph.identities).flat().length);
	for ( let [id, languages] of items ) {
		assert.deepEqual(Object.keys(languages).sort(), ['de', 'en'], id);
		assert.deepEqual(languages.de, languages.en, id);
	}
	let text = Array.from(xml.getElementsByTagName('text'))[0].textContent;
	assert.match(text, /switch the language at the top right to read it in German/);
	assert.match(text, /oben rechts die Sprache umschalten und es auf Englisch lesen/);
});

test('tampered demo artifacts fail closed before any Project write', async () => {
	let originalXML = await read('project.xml');
	let originalJourney = await read('expected-ui-journey.json');
	for (const overrides of [
		{'project.xml': originalXML.replace('Travel keepsakes', 'Edited keepsakes')},
		...views.map(uuid => ({[`img/${uuid}.jpg.base64`]: 'eWVuZGE='})),
		{'expected-ui-journey.json': originalJourney + '\n'}
	]) {
		let manager = createManager();
		await assert.rejects(
			installDemoProject({manager, packageLoader: () => loadFixturePackage(overrides)}),
			error => error instanceof DemoProjectInstallError && error.code === 'integrity_failed'
		);
		assert.equal((await manager.getGroups()).length, 0);
		assert.equal((await manager.getTagGroups()).length, 0);
		await assert.rejects(manager.getBaseElement(views[0]));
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
	let groups = await manager.getGroups();
	let tag = (await manager.getTagGroups())[0];
	let groupContents = await Promise.all(groups.map(group => manager.getGroupContents(group.id)));
	let tagContents = await manager.getGroupContents(tag.id);
	let object = await manager.getBaseElement(startUUID);
	let layers = await Promise.all([lensUUID, houseUUID, groupUUID, lockUUID].map(uuid => manager.getBaseElement(uuid)));

	assert.equal(result.inspection.isValid, true);
	assert.equal(result.execution.stats.objectsCreated, 4);
	assert.equal(result.execution.stats.viewsCreated, 4);
	assert.equal(result.execution.stats.layersCreated, 4);
	assert.equal(result.execution.stats.layerLinksSet, 3);
	assert.equal((await manager.getProject()).languages.length, 2);
	assert.deepEqual(groupContents.map(contents => contents.length), [5, 3]);
	assert.equal(tagContents.length, 3);
	assert.equal(object.views[0].uuid, views[0]);
	assert.deepEqual(layers.map(layer => layer.linkInfo ? layer.linkInfo.uuid : null), [textUUID, printsUUID, null, caseUUID]);
	for ( let layer of layers ) assert.match(layer.polygons, /^F;/);
	assert.equal(manager.getProject().startObjectInfo.uuid, object.uuid);
	for ( let [index, uuid] of views.entries() ) assert.equal((await manager.getBaseElement(uuid)).hash, result.manifest.media[index].sha256);
	assert.ok(progress.length > 0);
	assert.deepEqual(result.inspection.summaryCounts.reduce((counts, entry) => ({...counts, [entry.key]: entry.value}), {}), {
		languages: 2, templates: 1, groups: 2, tags: 1, members: 11, texts: 1, objects: 4, views: 4, layers: 4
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
	await assert.rejects(changed.getBaseElement(views[0]));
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
	assert.equal((await manager.getGroups()).length, 2);
	assert.equal((await manager.getTagGroups()).length, 1);
	await assert.rejects(manager.getBaseElement(views[0]));
	let partialObject = await manager.getBaseElement(startUUID);
	await manager.copyToGroup(partialObject.id, (await manager.getGroups())[0].id);

	let resumed = await installDemoProject({manager, packageLoader: loadFixturePackage});
	assert.equal(resumed.execution.stats.viewsCreated, 4);
	assert.equal(attempts, 5);
	assert.equal((await manager.getGroups()).length, 2);
	assert.equal((await manager.getTagGroups()).length, 1);
	assert.equal((await manager.getBaseElement(views[0])).hash, resumed.manifest.media[0].sha256);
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
	let object = await manager.getBaseElement(startUUID);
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
	await assert.rejects(manager.getBaseElement(views[0]));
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
