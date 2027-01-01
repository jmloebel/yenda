import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import test from 'node:test';

const repositoryRoot = fileURLToPath(new URL('../../', import.meta.url));

test('scan probes are limited per client without throttling application traffic', () => {
	let command = spawnSync('php', ['tests/php/http_security.php'], {
		cwd: repositoryRoot,
		encoding: 'utf8'
	});

	assert.equal(command.status, 0, command.stderr);
	let result = JSON.parse(command.stdout);
	assert.equal(result.scannerRejected, true);
	assert.equal(result.ordinaryRequestAllowed, true);
	assert.equal(result.clientLimited, true);
	assert.equal(result.limitedClientApplicationAllowed, true);
	assert.equal(result.scannerStillLimited, true);
	assert.equal(result.differentClientAllowed, true);
	assert.equal(result.benignBrowserMissesIgnored, true);
	assert.equal(result.plainHttpHasHsts, false);
	assert.equal(result.browserApiWwwAuthenticate, null);
	assert.deepEqual(result.apiHeaders, {
		cacheControl: 'no-store, private',
		contentSecurityPolicy: "base-uri 'self'; frame-ancestors 'self'; object-src 'none'; connect-src 'self'",
		strictTransportSecurity: 'max-age=31536000',
		wwwAuthenticate: 'Basic realm="Yenda", charset="UTF-8"',
		xContentTypeOptions: 'nosniff',
		xFrameOptions: 'SAMEORIGIN',
		xRobotsTag: 'noindex, nofollow, noarchive'
	});
});
