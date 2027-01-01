import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';

import YLServiceManager from '../../public/js/YLServiceManager.js';
import {normalizeLegacyBaseReference} from '../../public/js/util/LegacyBaseReference.js';
import {
	legacyRichTextModelToEditorHTML,
	parseLegacyRichTextModel,
	serializeLegacyRichTextChunks
} from '../../public/js/util/LegacyRichTextCodec.js';

const representative = JSON.parse(await readFile(
	new URL('../fixtures/legacy-rich-text-representative.json', import.meta.url),
	'utf8'
));

const FIRST_UUID = '11111111-1111-4111-8111-111111111111';

function createManager() {
	let manager = Object.create(YLServiceManager.prototype);
	manager._state = 2;
	manager._project = {id: 4};
	manager._serverURL = 'https://legacy.example/api/legacy/';
	manager._username = 'fixture-user';
	manager._password = 'fixture-password';
	return manager;
}

function installAjax(handler) {
	globalThis.jQuery = {
		ajax(options) {
			let doneHandler = () => {};
			let failHandler = () => {};
			let request = {
				done(callback) {
					doneHandler = callback;
					return request;
				},
				fail(callback) {
					failHandler = callback;
					return request;
				}
			};
			queueMicrotask(() => {
				Promise.resolve(handler(options)).then(doneHandler, failHandler);
			});
			return request;
		}
	};
}

test('representative fixture records a content-free real-project structural audit', () => {
	assert.deepEqual(representative.provenance, {
		auditDate: '2026-07-29',
		source: 'Read-only structural audit of six local legacy projects',
		privacy: 'Only aggregate counts and mode sequences were retained. All fixture text and UUIDs below are deterministic synthetic replacements; no research metadata or identifiers were copied.',
		projectCount: 6,
		persistedModelCount: 2186,
		multilineModelCount: 1684,
		distinctModeSequenceCount: 30,
		maximumObservedChunkCount: 100,
		fragmentQualifiedUUIDLinkCount: 592,
		emptyChunkCount: 0,
		unknownModeCount: 0
	});
	assert.equal(representative.cases.length, 8);
});

test('anonymized observed models remain byte-stable through the legacy codec', () => {
	for ( let fixture of representative.cases ) {
		let parsed = parseLegacyRichTextModel(fixture.model);
		assert.deepEqual(parsed, fixture.chunks, fixture.name);
		assert.equal(serializeLegacyRichTextChunks(parsed), fixture.model, fixture.name);
		assert.equal(
			fixture.chunks.map((chunk) => chunk.mode).join('>'),
			fixture.observedSequence,
			fixture.name
		);
		assert.ok(fixture.observedCount > 0, fixture.name);
	}
});

test('fragment-qualified link identity survives editing representation unchanged', () => {
	let fixture = representative.cases.find((entry) => entry.name === 'regular text around fragment-qualified link');
	let html = legacyRichTextModelToEditorHTML(fixture.model);

	assert.match(html, new RegExp('href="PeTAL://#' + FIRST_UUID + '"'));
	assert.match(html, new RegExp('data-yenda-link-target="#' + FIRST_UUID + '"'));
	assert.equal(serializeLegacyRichTextChunks(parseLegacyRichTextModel(fixture.model)), fixture.model);
});

test('codec handles the audited 100-chunk upper boundary deterministically', () => {
	let chunks = Array.from({length: representative.provenance.maximumObservedChunkCount}, (_, index) => ({
		mode: index % 2 === 0 ? 'bold' : 'regular',
		text: 'Anonymisiertes Segment ' + String(index + 1).padStart(3, '0'),
		ref: ''
	}));
	let model = serializeLegacyRichTextChunks(chunks);

	assert.equal(parseLegacyRichTextModel(model).length, 100);
	assert.deepEqual(parseLegacyRichTextModel(model), chunks);
	assert.equal(serializeLegacyRichTextChunks(parseLegacyRichTextModel(model)), model);
});

test('legacy lookup normalization accepts persisted and exported reference forms', () => {
	assert.equal(normalizeLegacyBaseReference('#' + FIRST_UUID), FIRST_UUID);
	assert.equal(normalizeLegacyBaseReference('PeTAL://#' + FIRST_UUID), FIRST_UUID);
	assert.equal(normalizeLegacyBaseReference('https://legacy.example/project/P4/' + FIRST_UUID + '/'), FIRST_UUID);
	assert.equal(normalizeLegacyBaseReference(42), 42);
	assert.equal(normalizeLegacyBaseReference(null), '');
});

test('service lookups resolve fragment UUIDs without changing their persisted model', async () => {
	let previousJQuery = globalThis.jQuery;
	let requestedURLs = [];
	installAjax((options) => {
		requestedURLs.push(options.url);
		if ( options.url.includes('getBaseQuickInfoByUUID') ) {
			return {baseID: 17, uuid: FIRST_UUID, title: 'Anonymisierter Verweis', type: 'YLText'};
		}
		return {
			id: 17,
			uuid: FIRST_UUID,
			base: 'YLText',
			projectID: 4,
			timestamp: 1,
			metadata: []
		};
	});

	try {
		let manager = createManager();
		let quickInfo = await manager.getBaseQuickInfo('#' + FIRST_UUID);
		let base = await manager.getBaseElement('PeTAL://#' + FIRST_UUID);

		assert.equal(quickInfo.uuid, FIRST_UUID);
		assert.equal(base.uuid, FIRST_UUID);
		assert.deepEqual(requestedURLs, [
			'https://legacy.example/api/legacy/getBaseQuickInfoByUUID/project/4/uuid/' + FIRST_UUID,
			'https://legacy.example/api/legacy/getBaseElementByUUID/project/4/uuid/' + FIRST_UUID
		]);
	} finally {
		if ( previousJQuery === undefined ) delete globalThis.jQuery;
		else globalThis.jQuery = previousJQuery;
	}
});
