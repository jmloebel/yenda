import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {fileURLToPath} from 'node:url';
import test from 'node:test';

const repositoryRoot = fileURLToPath(new URL('../../', import.meta.url));
const compatibilitySource = readFileSync(
	repositoryRoot + 'public/js/vendor/SummernoteJQuery4Compat.js',
	'utf8',
);

test('Summernote receives the removed jQuery 4 timestamp helper in production', () => {
	let jquery = {};
	let date = {now() { return 1721318400000; }};
	runInNewContext(compatibilitySource, {window: {jQuery: jquery}, Date: date});

	assert.equal(jquery.now(), 1721318400000);
});

test('Summernote bridge leaves a compatibility implementation supplied by jQuery Migrate intact', () => {
	let migrateNow = () => 42;
	let jquery = {now: migrateNow};
	runInNewContext(compatibilitySource, {window: {jQuery: jquery}, Date});

	assert.equal(jquery.now, migrateNow);
});

test('Summernote bridge is harmless if jQuery did not load', () => {
	assert.doesNotThrow(() => {
		runInNewContext(compatibilitySource, {window: {}, Date});
	});
});
