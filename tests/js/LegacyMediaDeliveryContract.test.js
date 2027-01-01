import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import test from 'node:test';

import YLServiceManager from '../../public/js/YLServiceManager.js';

const repositoryRoot = fileURLToPath(new URL('../../', import.meta.url));

test('authenticated and publication media delivery preserve bytes, fallbacks and project isolation', () => {
	let command = spawnSync('php', ['tests/php/legacy_media_delivery_contract.php'], {
		cwd: repositoryRoot,
		encoding: 'utf8'
	});
	assert.equal(command.status, 0, command.stderr || command.stdout || 'Legacy media-delivery HTTP contract failed.');

	let audit = JSON.parse(command.stdout);
	let {responses, expectedHashes} = audit;
	for ( let [name, expectedHash] of Object.entries(expectedHashes) ) {
		assert.equal(responses[name].status, 200);
		assert.match(responses[name].contentType, /^image\/jpeg(?:;|$)/);
		assert.equal(responses[name].sha256, expectedHash);
		assert.match(responses[name].cacheControl, /no-store/);
	}

	assert.equal(responses.objectFallback.status, 200);
	assert.equal(responses.objectFallback.sha256, expectedHashes.preview);
	assert.equal(responses.layerParent.status, 200);
	assert.equal(responses.layerParent.sha256, expectedHashes.full);
	assert.equal(responses.layerThumbnail.status, 200);
	assert.match(responses.layerThumbnail.contentType, /^image\/jpeg(?:;|$)/);
	assert.ok(responses.layerThumbnail.length > 0);
	assert.ok(responses.layerThumbnail.dimensions[0] <= 128);
	assert.ok(responses.layerThumbnail.dimensions[1] <= 128);

	assert.equal(responses.scaled.status, 200);
	assert.match(responses.scaled.contentType, /^image\/jpeg(?:;|$)/);
	assert.deepEqual(responses.scaled.dimensions, [256, 128]);
	assert.ok(responses.scaled.length > 0);

	for ( let name of ['missingDerivative', 'missingLayerThumbnail', 'missingScaledSource', 'nonVisualBase', 'mislinkedObject', 'publicationMissing', 'publicationMislinked'] ) {
		assert.equal(responses[name].status, 404, `${name} must fail as unavailable media.`);
		assert.equal(responses[name].length, 0);
		assert.match(responses[name].cacheControl, /no-store/);
	}

	assert.equal(responses.crossProject.status, 403);
	assert.equal(responses.missingCredentials.status, 401);
	assert.equal(responses.publicationWrongToken.status, 403);
	for ( let name of ['crossProject', 'missingCredentials', 'publicationWrongToken'] ) {
		assert.match(responses[name].cacheControl, /no-store/);
	}

	assert.equal(responses.publication.status, 200);
	assert.equal(responses.publication.sha256, expectedHashes.original);
	assert.match(responses.publication.contentType, /^image\/jpeg(?:;|$)/);
	assert.match(responses.publication.cacheControl, /no-store/);

	assert.equal(responses.publicationSettings.status, 200);
	assert.deepEqual(responses.publicationSettings.json, {
		datafile: `/api/legacy/publication/${audit.ids.project}/projectdata.json`,
		base: `/api/legacy/publication/${audit.ids.project}/img/`,
		logo: 'yendapub/img/home.png',
		projectVersion: '4.2'
	});
	assert.match(responses.publicationSettings.contentType, /^application\/json(?:;|$)/);

	assert.equal(responses.publicationData.status, 200);
	assert.match(responses.publicationData.contentType, /^application\/json(?:;|$)/);
	assert.equal(responses.publicationData.json.lang, 'de');
	assert.deepEqual(responses.publicationData.json.languages, ['de']);
	assert.deepEqual(responses.publicationData.json.titles, {de: 'Media Contract Project'});
	assert.equal(responses.publicationData.json.start, 0);
	let publishedLayers = responses.publicationData.json.items['10000000-0000-4000-8000-000000000001'].views[0].layers;
	assert.equal(publishedLayers.length, 1);
	assert.equal(publishedLayers[0].uuid, '10000000-0000-4000-8000-000000000021');
	assert.equal(publishedLayers[0].link, 0, 'A cross-project layer link must not expose its target ID.');
	assert.deepEqual(
		responses.publicationData.json.items['10000000-0000-4000-8000-000000000003'].views,
		[],
		'A malformed cross-project object/view relation must never enter publication data.'
	);
	assert.equal(
		JSON.stringify(responses.publicationData.json).includes('20000000-0000-4000-8000-000000000011'),
		false
	);
	assert.equal(
		JSON.stringify(responses.publicationData.json).includes('20000000-0000-4000-8000-000000000021'),
		false,
		'A malformed cross-project layer relation must never enter publication data.'
	);
	assert.match(responses.publicationData.cacheControl, /no-store/);
});

test('the browser image loader treats only unavailable media as a silent empty preview', async (context) => {
	let previousJQuery = globalThis.jQuery;
	let previousWindow = globalThis.window;
	context.after(() => {
		if ( previousJQuery === undefined ) delete globalThis.jQuery;
		else globalThis.jQuery = previousJQuery;
		if ( previousWindow === undefined ) delete globalThis.window;
		else globalThis.window = previousWindow;
	});

	let scenario = 'success';
	let requestOptions = [];
	globalThis.window = {
		URL: {
			createObjectURL(blob) {
				return `blob:contract-${blob.id}`;
			}
		}
	};
	globalThis.jQuery = {
		ajax(options) {
			requestOptions.push(options);
			let doneCallback = null;
			let failCallback = null;
			let request = {
				done(callback) {
					doneCallback = callback;
					return request;
				},
				fail(callback) {
					failCallback = callback;
					queueMicrotask(() => {
						if ( scenario === 'success' ) doneCallback({id: 'preview'});
						else failCallback({status: scenario === 'missing' ? 404 : 500});
					});
					return request;
				}
			};
			return request;
		}
	};

	let manager = Object.create(YLServiceManager.prototype);
	manager._serverURL = '/api/legacy/';
	manager._username = 'guest';
	manager._password = 'guest-secret';
	manager._thumbnailCache = new Map();

	assert.equal(await manager.getImage(7, 'HI_PREVIEW'), 'blob:contract-preview');
	assert.equal(await manager.getImage(7, 'HI_PREVIEW'), 'blob:contract-preview');
	assert.equal(requestOptions.length, 1, 'Cached image URLs must not refetch the same derivative.');
	assert.equal(requestOptions[0].headers.Authorization, `Basic ${btoa('guest:guest-secret')}`);

	scenario = 'missing';
	assert.equal(await manager.getImage(8, 'HI_PREVIEW'), null);
	assert.equal(manager._thumbnailCache.has('8-HI_PREVIEW'), false);

	scenario = 'server-error';
	await assert.rejects(manager.getImage(9, 'HI_PREVIEW'), (error) => error.status === 500);
});
