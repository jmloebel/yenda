import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';

import MetadataHelper from '../../public/js/util/MetadataHelper.js';
import {
	extractLightTableRootMetadata,
	parseLightTableXML,
	serializeLightTableXML
} from '../../public/js/lighttable/YLLightTableXML.js';
import {installBrowserDOMGlobals} from './helpers/browserDOM.js';

installBrowserDOMGlobals();

const legacyXML = await readFile(new URL('../fixtures/legacy-light-table.xml', import.meta.url), 'utf8');

function stableState(state) {
	return {
		rootID: state.rootID,
		rootTimestamp: state.rootTimestamp,
		titleMap: state.titleMap,
		frames: state.frames.map((frame) => ({
			reference: frame.reference,
			x: frame.x,
			y: frame.y,
			width: frame.width,
			height: frame.height,
			imageX: frame.imageX,
			imageY: frame.imageY,
			imageWidth: frame.imageWidth,
			imageHeight: frame.imageHeight
		})),
		frameAnnotation: state.frameAnnotation,
		preservedExtraChildrenXML: state.preservedExtraChildrenXML
	};
}

test('legacy light-table XML parses namespaced and alternate frame dialects', () => {
	let state = parseLightTableXML(legacyXML, {defaultLanguage: 'de'});

	assert.equal(state.rootID, 'X17');
	assert.equal(state.rootTimestamp, '2024-02-03T04:05:06.000Z');
	assert.deepEqual(state.titleMap, {de: 'Licht & Raum', en: 'Light & Space'});
	assert.deepEqual(stableState(state).frames, [
		{reference: 'V42', x: 11, y: 0, width: 200, height: 121, imageX: -8, imageY: -5, imageWidth: 220, imageHeight: 131},
		{reference: 'V43', x: 48, y: 48, width: 96, height: 80, imageX: 0, imageY: 0, imageWidth: 96, imageHeight: 80}
	]);
	assert.equal(
		state.frameAnnotation.annotationMap.de,
		'<b>Fett</b> und <a href="#T10" class="yl-lighttable-annotation-link" data-ref="T10">verlinkt</a><br>Zweite Zeile'
	);
	assert.equal(state.frameAnnotation.annotationMap.en, 'English note');
	assert.deepEqual(state.frameAnnotation.preservedExtraChildrenXML, [
		'<petal:legacyFlag value="preserve-me" xmlns:petal="http://hyperimage.ws/PeTAL/3.0"/>'
	]);
	assert.deepEqual(state.preservedExtraChildrenXML, [
		'<petal:futureExtension enabled="true" xmlns:petal="http://hyperimage.ws/PeTAL/3.0"><petal:value>unbekannt</petal:value></petal:futureExtension>'
	]);
});

test('light-table parse/serialize/parse keeps semantic state and legacy Y coordinates', () => {
	let parsed = parseLightTableXML(legacyXML, {defaultLanguage: 'de'});
	let serialized = serializeLightTableXML(parsed, {
		languages: [{languageId: 'de'}, {languageId: 'en'}],
		defaultLanguage: 'de'
	});
	let reparsed = parseLightTableXML(serialized, {defaultLanguage: 'de'});

	assert.deepEqual(stableState(reparsed), stableState(parsed));
	assert.match(serialized, /<frame order="1" x="11" y="64"/);
	assert.match(serialized, /<frame order="2" x="48" y="112"/);
	assert.match(serialized, /<frameAnn visible="true" x="14" y="88"/);
	assert.match(serialized, /<link ref="T10">verlinkt<\/link>/);
	assert.match(serialized, /<petal:legacyFlag value="preserve-me" xmlns:petal="http:\/\/hyperimage\.ws\/PeTAL\/3\.0"\/>/);
	assert.match(serialized, /<petal:futureExtension enabled="true" xmlns:petal="http:\/\/hyperimage\.ws\/PeTAL\/3\.0"><petal:value>unbekannt<\/petal:value><\/petal:futureExtension>/);
});

test('default light-table XML is valid, timestamped and safe for arbitrary identifiers', () => {
	let timestamp = Date.UTC(2024, 1, 3, 4, 5, 6);
	let xml = MetadataHelper.getDefaultLightTableXML('X&"<17', timestamp);
	let metadata = extractLightTableRootMetadata(xml);
	let state = parseLightTableXML(xml);

	assert.equal(metadata.id, 'X&"<17');
	assert.equal(metadata.timestamp, '2024-02-03T04:05:06.000Z');
	assert.equal(state.rootID, 'X&"<17');
	assert.deepEqual(state.titleMap, {'': ''});
	assert.match(xml, /id="X&amp;&quot;&lt;17"/);
	assert.match(MetadataHelper.getDefaultLightTableXML('X17', Number.MAX_VALUE), /timestamp=""/);
});
