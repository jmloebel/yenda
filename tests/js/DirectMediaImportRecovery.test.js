import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import test from 'node:test';

import YLServiceManager from '../../public/js/YLServiceManager.js';

const repositoryRoot = fileURLToPath(new URL('../../', import.meta.url));

test('direct media imports request guarded empty-wrapper cleanup and explain storage outages', () => {
	let manager = readFileSync(repositoryRoot + 'public/js/YLServiceManager.js', 'utf8');
	let groupBrowser = readFileSync(repositoryRoot + 'public/js/components/YLGroupBrowser.js', 'utf8');
	let localization = readFileSync(repositoryRoot + 'public/js/util/Localization.js', 'utf8');
	let storageManager = readFileSync(repositoryRoot + 'src/Repository/YendaStorageManager.php', 'utf8');

	assert.match(manager, /createView\(objectID, filename, repositoryIDString, file, uuid = MetadataHelper\.create_UUIDv4\(\), options = \{\}\)/);
	assert.match(manager, /options\.discardEmptyObjectOnFailure === true[\s\S]*\?discardEmptyObjectOnFailure=1/);
	assert.match(groupBrowser, /createView\([\s\S]*\{discardEmptyObjectOnFailure: true\}[\s\S]*\);/);
	assert.match(groupBrowser, /getResponseHeader\('X-Yenda-Error-Code'\)/);
	assert.match(groupBrowser, /errorCode === 'media-storage-unavailable'/);
	assert.equal((localization.match(/'groups\.mediaStorageUnavailableTitle':/g) || []).length, 2);
	assert.equal((localization.match(/'groups\.mediaStorageUnavailable':/g) || []).length, 2);
	assert.match(storageManager, /writeImage\(\$temporaryOutput\)/);
	assert.match(storageManager, /publishFile\(\$temporaryOutput, \$outputFile/);
	assert.doesNotMatch(storageManager, /writeImage\(\$outputFile\)/);
	assert.match(storageManager, /hash_equals\(\$expectedSha256, \$storedHash\)/);
	assert.match(storageManager, /ensureOwnerPermissions\(\$stagedFile, 0600/);
	assert.match(storageManager, /ensureOwnerPermissions\(\$directory, 0700/);
});

test('view uploads keep nested repository provenance out of the Apache route segment', (context) => {
	let previousJQuery = globalThis.jQuery;
	let request = null;
	globalThis.jQuery = {
		ajax(options) {
			request = options;
			let chain = {done() { return chain; }, fail() { return chain; }};
			return chain;
		}
	};
	context.after(() => {
		if ( previousJQuery === undefined ) delete globalThis.jQuery;
		else globalThis.jQuery = previousJQuery;
	});

	let manager = Object.create(YLServiceManager.prototype);
	manager._state = 2;
	manager._serverURL = '/api/legacy/';
	manager.requestHeaders = () => ({'X-Yenda-CSRF-Token': 'test'});
	let provenance = '[PeTAL XML Import] img/21000000-0000-4000-8000-000000000021.png';
	manager.createView(
		7,
		'21000000-0000-4000-8000-000000000021.png',
		provenance,
		new File(['demo'], '21000000-0000-4000-8000-000000000021.png', {type: 'image/png'}),
		'21000000-0000-4000-8000-000000000021'
	);

	assert.ok(request);
	assert.equal(request.data.get('repositoryIDString'), provenance);
	assert.doesNotMatch(request.url, /%2f/i);
	assert.match(request.url, /repository\/%5BPeTAL%20XML%20Import%5D%20img%20-%2021000000/);
});
