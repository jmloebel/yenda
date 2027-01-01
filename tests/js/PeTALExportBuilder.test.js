import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import test from 'node:test';

import {buildPeTALProjectXMLExport} from '../../public/js/util/PeTALExportBuilder.js';
import {executePeTALImport} from '../../public/js/util/PeTALImportExecutor.js';
import {parseLightTableXML} from '../../public/js/lighttable/YLLightTableXML.js';
import {parseLegacyRichTextModel} from '../../public/js/util/LegacyRichTextCodec.js';
import {inspectXMLImportFile, XML_IMPORT_FORMATS} from '../../public/js/util/XMLImportInspector.js';
import InMemoryPeTALManager from './helpers/InMemoryPeTALManager.js';
import {installBrowserDOMGlobals, parseXML} from './helpers/browserDOM.js';

installBrowserDOMGlobals();

const fixture = JSON.parse(await readFile(new URL('../fixtures/petal-project.json', import.meta.url), 'utf8'));
const RDF_XMLNS = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
const XML_XMLNS = 'http://www.w3.org/XML/1998/namespace';
const XMLNS_XMLNS = 'http://www.w3.org/2000/xmlns/';
const XLINK_XMLNS = 'http://www.w3.org/1999/xlink';

function clone(value) {
	return JSON.parse(JSON.stringify(value));
}

function createFixtureManager(sourceFixture = fixture) {
	let project = clone(sourceFixture.project);
	return {
		_project: project,
		_serverURL: 'https://legacy.example/api/legacy/',
		_buildLegacyUrl() {
			return 'https://legacy.example/api/legacy/';
		},
		getLegacyAPIBaseURL() {
			return this._buildLegacyUrl();
		},
		getProject() {
			return project;
		},
		async getGroups() {
			return clone(sourceFixture.groups);
		},
		async getImportGroup() {
			return null;
		},
		async getTagGroups() {
			return [];
		},
		async getGroupContents(groupID) {
			return clone(sourceFixture.groupContents[String(groupID)] || []);
		},
		async getBaseElement(baseID) {
			let base = sourceFixture.bases[String(baseID)];
			if ( !base ) throw new Error('Unknown fixture base ' + baseID);
			return clone(base);
		}
	};
}

function getElementsByName(root, localName) {
	return Array.from(root.getElementsByTagName('*')).filter((element) => {
		let name = String(element.localName || element.nodeName || '').toLowerCase();
		if ( name.includes(':') ) name = name.split(':').pop();
		return name === localName.toLowerCase();
	});
}

function getFirstByName(root, localName) {
	return getElementsByName(root, localName)[0] || null;
}

function getHref(element) {
	return element.getAttributeNS(XLINK_XMLNS, 'href') || element.getAttribute('xlink:href') || '';
}

function countMap(summaryCounts) {
	return Object.fromEntries(summaryCounts.map((entry) => [entry.key, entry.value]));
}

function canonicalPeTALXML(xml) {
	let document = parseXML(xml);
	return canonicalElement(document.documentElement, true);
}

function canonicalElement(element, isRoot = false) {
	let attributes = Array.from(element.attributes || [])
		.filter((attribute) => !isIgnoredAttribute(attribute, element, isRoot))
		.map((attribute) => ({
			name: (attribute.namespaceURI || '') + '|' + String(attribute.localName || attribute.name || ''),
			value: attribute.value
		}))
		.sort((left, right) => left.name.localeCompare(right.name));
	let children = [];

	for ( let node of Array.from(element.childNodes || []) ) {
		if ( node.nodeType === Node.ELEMENT_NODE ) {
			let child = canonicalElement(node, false);
			if ( child ) children.push(child);
			continue;
		}
		if ( node.nodeType !== Node.TEXT_NODE && node.nodeType !== Node.CDATA_SECTION_NODE ) continue;
		let textValue = String(node.nodeValue || '').replace(/\r\n?/g, '\n');
		if ( textValue.trim().length > 0 ) children.push({text: textValue});
	}

	let meaningfulAttributes = attributes.filter((attribute) => attribute.name !== XML_XMLNS + '|lang');
	let hasText = children.some((child) => Object.hasOwn(child, 'text') && child.text.trim().length > 0);
	let hasElements = children.some((child) => !Object.hasOwn(child, 'text'));
	if ( !isRoot && meaningfulAttributes.length === 0 && !hasText && !hasElements ) return null;

	return {
		name: (element.namespaceURI || '') + '|' + String(element.localName || element.nodeName || ''),
		attributes,
		children
	};
}

function isIgnoredAttribute(attribute, element, isRoot) {
	let namespaceURI = attribute.namespaceURI || '';
	let localName = String(attribute.localName || attribute.name || '');
	let name = String(attribute.name || attribute.nodeName || '');
	let elementName = String(element && (element.localName || element.nodeName) || '').toLowerCase();
	if ( elementName.includes(':') ) elementName = elementName.split(':').pop();
	if ( namespaceURI === XMLNS_XMLNS || name === 'xmlns' || name.startsWith('xmlns:') ) return true;
	if ( localName === 'timestamp' || localName === 'hash' ) return true;
	if ( elementName === 'frame' && localName === 'order' ) return true;
	if ( namespaceURI === RDF_XMLNS && localName === 'about' ) return true;
	if ( isRoot && localName === 'id' ) return true;
	if ( isRoot && namespaceURI === XML_XMLNS && localName === 'base' ) return true;
	return false;
}

test('representative PeTAL export remains import-readable and complete', async () => {
	let result = await buildPeTALProjectXMLExport({manager: createFixtureManager()});
	let companion = new File(['fixture image'], '21000000-0000-4000-8000-000000000021.jpg', {type: 'image/jpeg'});
	let inspection = inspectXMLImportFile({xmlText: result.xml, companionFiles: [companion]});

	assert.equal(inspection.isValid, true);
	assert.equal(inspection.detectedFormat, XML_IMPORT_FORMATS.PETAL_3_0_XML);
	assert.equal(inspection.expectedFormatMatches, true);
	assert.deepEqual(inspection.blockingIssues, []);
	assert.deepEqual(inspection.missingLocalAssets, []);
	assert.deepEqual(inspection.languageIDs, ['de', 'en']);
	assert.deepEqual(countMap(inspection.summaryCounts), {
		languages: 2,
		templates: 1,
		groups: 1,
		members: 4,
		texts: 1,
		objects: 1,
		views: 1,
		inscriptions: 1,
		layers: 1,
		urls: 1,
		lightTables: 1
	});
	assert.deepEqual(result.stats, {
		languages: 2,
		templates: 1,
		importGroup: 0,
		regularGroups: 1,
		tagGroups: 0,
		memberships: 4,
		texts: 1,
		objects: 1,
		views: 1,
		inscriptions: 1,
		layers: 1,
		lightTables: 1,
		urls: 1,
		imageAssets: 1
	});
	assert.deepEqual(result.assets.images, [{
		baseID: 21,
		uuid: '21000000-0000-4000-8000-000000000021',
		path: 'img/21000000-0000-4000-8000-000000000021.jpg',
		filename: 'ansicht ä.jpg',
		mimeType: 'image/jpeg',
		hash: 'sha256-test'
	}]);
	assert.equal((result.xml.match(/<\?xml/g) || []).length, 1);
});

test('PeTAL references follow the Java UUID and legacy-ID URI contract', async () => {
	let result = await buildPeTALProjectXMLExport({manager: createFixtureManager()});
	let document = parseXML(result.xml);
	let root = document.documentElement;
	let group = getFirstByName(root, 'group');
	let text = getFirstByName(root, 'text');
	let object = getFirstByName(root, 'object');
	let view = getFirstByName(root, 'view');
	let layer = getFirstByName(root, 'layer');
	let lightTable = getFirstByName(root, 'lita');

	assert.equal(root.namespaceURI, 'http://hyperimage.ws/PeTAL/3.0');
	assert.equal(root.getAttribute('xml:base'), 'https://legacy.example/project/P7/');
	assert.equal(root.getAttribute('startRef'), '20000000-0000-4000-8000-000000000020');

	let groupDescription = getFirstByName(group, 'Description');
	assert.equal(groupDescription.getAttribute('rdf:about'), '#https://legacy.example/project/P7/G1');
	assert.deepEqual(
		getElementsByName(group, 'member').map(getHref),
		[
			'#20000000-0000-4000-8000-000000000020',
			'#10000000-0000-4000-8000-000000000010',
			'#30000000-0000-4000-8000-000000000030',
			'#40000000-0000-4000-8000-000000000040'
		]
	);
	assert.equal(getFirstByName(text, 'Description').getAttribute('rdf:about'), '#10000000-0000-4000-8000-000000000010');
	assert.equal(getHref(getFirstByName(object, 'defaultView')), '#21000000-0000-4000-8000-000000000021');
	assert.equal(getHref(layer), '#10000000-0000-4000-8000-000000000010');
	assert.equal(getHref(getFirstByName(text, 'link')), '#21000000-0000-4000-8000-000000000021');
	assert.equal(getFirstByName(lightTable, 'frameContent').getAttribute('ref'), '21000000-0000-4000-8000-000000000021');
	assert.equal(getFirstByName(lightTable, 'link').getAttribute('ref'), '10000000-0000-4000-8000-000000000010');
	assert.equal(getFirstByName(view, 'img').getAttribute('src'), 'img/21000000-0000-4000-8000-000000000021.jpg');
	assert.equal(getFirstByName(root, 'url').getAttribute('xlink:href'), 'https://example.org/?a=1&b=2');
});

test('embedded light-table geometry is rounded like the Java PeTAL exporter', async () => {
	let result = await buildPeTALProjectXMLExport({manager: createFixtureManager()});
	let document = parseXML(result.xml);
	let lightTable = getFirstByName(document.documentElement, 'lita');
	let frame = getFirstByName(lightTable, 'frame');
	let frameContent = getFirstByName(lightTable, 'frameContent');

	assert.equal(lightTable.getAttribute('id'), '30000000-0000-4000-8000-000000000030');
	assert.deepEqual(
		['x', 'y', 'width', 'height'].map((name) => frame.getAttribute(name)),
		['10', '64', '201', '121']
	);
	assert.deepEqual(
		['x', 'y', 'width', 'height'].map((name) => frameContent.getAttribute(name)),
		['0', '0', '200', '121']
	);
});

test('representative PeTAL project survives a full export-import-export round trip', async () => {
	let sourceFixture = clone(fixture);
	sourceFixture.groups[0].uuid = '01000000-0000-4000-8000-000000000001';
	let textContent = sourceFixture.bases['10'].metadata[0].contents.find((entry) => entry.key === 'HIBase.content');
	textContent.value += '\n{#}regular{#}Literal {\\#} marker';

	let firstExport = await buildPeTALProjectXMLExport({manager: createFixtureManager(sourceFixture)});
	let companion = new File(['fixture image'], '21000000-0000-4000-8000-000000000021.jpg', {type: 'image/jpeg'});
	Object.defineProperties(companion, {
		webkitRelativePath: {value: 'img/21000000-0000-4000-8000-000000000021.jpg'},
		testWidth: {value: 1200},
		testHeight: {value: 800}
	});
	let expectedMediaHash = createHash('sha256').update('fixture image').digest('hex');
	let inspection = inspectXMLImportFile({xmlText: firstExport.xml, companionFiles: [companion]});
	let destinationManager = new InMemoryPeTALManager();
	let imported = await executePeTALImport({
		manager: destinationManager,
		xmlText: firstExport.xml,
		xmlFileName: 'project.xml',
		companionFiles: [companion],
		inspection
	});
	let importedText = await destinationManager.getBaseElement('10000000-0000-4000-8000-000000000010');
	let importedObject = await destinationManager.getBaseElement('20000000-0000-4000-8000-000000000020');
	let importedView = await destinationManager.getBaseElement('21000000-0000-4000-8000-000000000021');
	let importedLayer = await destinationManager.getBaseElement('31000000-0000-4000-8000-000000000031');
	let importedTextModel = importedText.metadata[0].contents.find((entry) => entry.key === 'HIBase.content').value;
	let importedNoteModel = importedObject.metadata[0].contents.find((entry) => entry.key === 'custom.note').value;
	let secondExport = await buildPeTALProjectXMLExport({manager: destinationManager});
	let secondInspection = inspectXMLImportFile({xmlText: secondExport.xml, companionFiles: [companion]});

	assert.deepEqual(imported.skipped, {
		tags: 0,
		layers: 0,
		lightTables: 0,
		viewsWithoutAsset: 0,
		remoteViews: 0
	});
	assert.deepEqual(imported.warnings, []);
	assert.equal(parseLegacyRichTextModel(importedTextModel).at(-1).text, 'Literal {#} marker');
	assert.deepEqual(parseLegacyRichTextModel(importedNoteModel), [{mode: 'regular', text: 'Objektnotiz', ref: ''}]);
	assert.equal(importedLayer.polygons, sourceFixture.bases['20'].views[0].layers[0].polygons);
	assert.equal(importedView.hash, expectedMediaHash);
	assert.equal(secondExport.assets.images[0].hash, expectedMediaHash);
	assert.deepEqual({
		groups: imported.stats.groupsCreated,
		texts: imported.stats.textsCreated,
		objects: imported.stats.objectsCreated,
		views: imported.stats.viewsCreated,
		inscriptions: imported.stats.inscriptionsCreated,
		layers: imported.stats.layersCreated,
		lightTables: imported.stats.lightTablesCreated,
		urls: imported.stats.urlsCreated,
		memberships: imported.stats.membershipsAdded,
		links: imported.stats.layerLinksSet,
		startReferences: imported.stats.projectStartElementUpdated
	}, {
		groups: 1,
		texts: 1,
		objects: 1,
		views: 1,
		inscriptions: 1,
		layers: 1,
		lightTables: 1,
		urls: 1,
		memberships: 4,
		links: 1,
		startReferences: 1
	});
	assert.equal(secondInspection.isValid, true);
	assert.deepEqual(countMap(secondInspection.summaryCounts), countMap(inspection.summaryCounts));
	assert.deepEqual(secondExport.stats, firstExport.stats);
	assert.deepEqual(canonicalPeTALXML(secondExport.xml), canonicalPeTALXML(firstExport.xml));
});

test('PeTAL import keeps object metadata in every project language', async () => {
	let sourceFixture = clone(fixture);
	sourceFixture.groups[0].uuid = '01000000-0000-4000-8000-000000000001';
	sourceFixture.bases['20'].metadata.push({language: 'en', contents: [{key: 'custom.note', value: '{#}regular{#}Object note'}]});
	let exported = await buildPeTALProjectXMLExport({manager: createFixtureManager(sourceFixture)});
	let getObjectMetadata = (root) => Array.from(getFirstByName(root, 'object').childNodes).filter((node) => node.localName === 'metadata');

	// HyperImage 3 and Yenda write one metadata element per language.
	let document = parseXML(exported.xml);
	assert.deepEqual(getObjectMetadata(document).map((element) => element.getAttribute('xml:lang')), ['de', 'en']);

	// The order of the languages must not decide which one survives.
	let reversed = parseXML(exported.xml);
	let [german, english] = getObjectMetadata(reversed);
	german.parentNode.insertBefore(english, german);

	// A single metadata element holding every language is equally valid.
	let combined = parseXML(exported.xml);
	let [first, second] = getObjectMetadata(combined);
	getFirstByName(first, 'rdf').appendChild(getFirstByName(second, 'description'));
	second.parentNode.removeChild(second);

	for ( let [layout, source] of Object.entries({document, reversed, combined}) ) {
		let xmlText = new XMLSerializer().serializeToString(source);
		let companion = new File(['fixture image'], '21000000-0000-4000-8000-000000000021.jpg', {type: 'image/jpeg'});
		let destinationManager = new InMemoryPeTALManager();
		await executePeTALImport({
			manager: destinationManager,
			xmlText,
			companionFiles: [companion],
			inspection: inspectXMLImportFile({xmlText, companionFiles: [companion]})
		});
		let imported = await destinationManager.getBaseElement('20000000-0000-4000-8000-000000000020');
		let notes = Object.fromEntries(imported.metadata.map((record) => {
			let value = record.contents.find((entry) => entry.key === 'custom.note').value;
			return [record.language, parseLegacyRichTextModel(value || '').map((chunk) => chunk.text).join('')];
		}));
		assert.deepEqual(notes, {de: 'Objektnotiz', en: 'Object note'}, layout);
	}
});

test('PeTAL import resolves Java-style references with trailing slashes', async () => {
	let sourceFixture = clone(fixture);
	sourceFixture.groups[0].uuid = '01000000-0000-4000-8000-000000000001';
	let firstExport = await buildPeTALProjectXMLExport({manager: createFixtureManager(sourceFixture)});
	let document = parseXML(firstExport.xml);
	let root = document.documentElement;
	root.setAttribute('startRef', root.getAttribute('startRef') + '/');
	for ( let member of getElementsByName(root, 'member') ) member.setAttributeNS(XLINK_XMLNS, 'xlink:href', getHref(member) + '/');
	let layer = getFirstByName(root, 'layer');
	layer.setAttributeNS(XLINK_XMLNS, 'xlink:href', getHref(layer) + '/');
	let textLink = getFirstByName(getFirstByName(root, 'text'), 'link');
	textLink.setAttributeNS(XLINK_XMLNS, 'xlink:href', getHref(textLink) + '/');
	for ( let referenceElement of [getFirstByName(root, 'frameContent'), getFirstByName(getFirstByName(root, 'lita'), 'link')] ) {
		referenceElement.setAttribute('ref', referenceElement.getAttribute('ref') + '/');
	}
	let compatibilityXML = new XMLSerializer().serializeToString(document);
	let companion = new File(['fixture image'], '21000000-0000-4000-8000-000000000021.jpg', {type: 'image/jpeg'});
	let destinationManager = new InMemoryPeTALManager();
	let imported = await executePeTALImport({
		manager: destinationManager,
		xmlText: compatibilityXML,
		companionFiles: [companion],
		inspection: inspectXMLImportFile({xmlText: compatibilityXML, companionFiles: [companion]})
	});
	let layerBase = await destinationManager.getBaseElement('31000000-0000-4000-8000-000000000031');
	let textBase = await destinationManager.getBaseElement('10000000-0000-4000-8000-000000000010');
	let lightTableBase = await destinationManager.getBaseElement('30000000-0000-4000-8000-000000000030');
	let textModel = textBase.metadata[0].contents.find((entry) => entry.key === 'HIBase.content').value;
	let linkChunk = parseLegacyRichTextModel(textModel).find((chunk) => chunk.mode === 'link');
	let lightTableState = parseLightTableXML(lightTableBase.xml, {defaultLanguage: 'de'});

	assert.equal(imported.stats.membershipsAdded, 4);
	assert.equal(imported.stats.layerLinksSet, 1);
	assert.equal(imported.stats.projectStartElementUpdated, 1);
	assert.equal(layerBase.linkInfo.uuid, '10000000-0000-4000-8000-000000000010');
	assert.equal(linkChunk.ref, '#21000000-0000-4000-8000-000000000021');
	assert.equal(lightTableState.frames[0].reference, '21000000-0000-4000-8000-000000000021');
	assert.match(lightTableState.frameAnnotation.annotationMap.de, /data-ref="10000000-0000-4000-8000-000000000010"/);
});
