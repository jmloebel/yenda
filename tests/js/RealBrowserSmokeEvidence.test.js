import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import test from 'node:test';

const repositoryRoot = fileURLToPath(new URL('../../', import.meta.url));
const evidence = JSON.parse(readFileSync(repositoryRoot + 'tests/fixtures/r3-real-browser-smoke.json', 'utf8'));
const requiredClusters = ['R3-T1', 'R3-T2', 'R3-T3', 'R3-T4'];

test('R3 real-browser evidence covers desktop and practical narrow viewports', () => {
	assert.equal(evidence.schemaVersion, 1);
	assert.equal(Number.isNaN(Date.parse(evidence.runAt)), false);
	assert.match(evidence.client.version, /^\d+\.\d+\.\d+$/);
	assert.ok(Number.isSafeInteger(evidence.client.build) && evidence.client.build > 0);

	let profiles = new Map(evidence.profiles.map((profile) => [profile.id, profile]));
	assert.deepEqual([...profiles.keys()].sort(), ['desktop', 'narrow']);
	let desktop = profiles.get('desktop');
	let narrow = profiles.get('narrow');
	assert.ok(desktop.viewport.width >= 1280 && desktop.viewport.height >= 800);
	assert.ok(narrow.viewport.width >= 960 && narrow.viewport.width < desktop.viewport.width);
	assert.ok(narrow.viewport.height >= 700 && narrow.viewport.height < desktop.viewport.height);

	for ( let profile of profiles.values() ) {
		assert.deepEqual(Object.keys(profile.clusters).sort(), requiredClusters);
		for ( let cluster of requiredClusters ) assert.equal(profile.clusters[cluster], 'pass');
		assert.ok(Array.isArray(profile.signals) && profile.signals.length >= requiredClusters.length);
		assert.equal(profile.console.errors, 0);
		assert.equal(profile.console.unexpectedWarnings, 0);
		assert.ok(Number.isSafeInteger(profile.console.knownWarnings) && profile.console.knownWarnings >= 0);
		if ( profile.console.knownWarnings > 0 ) assert.ok(profile.console.knownWarning.length > 0);
	}
});
