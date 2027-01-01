import assert from 'node:assert/strict';
import {access, readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import test from 'node:test';

const repositoryRoot = fileURLToPath(new URL('../../', import.meta.url));
const routeManifest = JSON.parse(await readFile(new URL('../fixtures/legacy-rest-routes.json', import.meta.url), 'utf8'));
const coverageManifest = JSON.parse(await readFile(new URL('../fixtures/legacy-rest-behavior-coverage.json', import.meta.url), 'utf8'));

function contractKey(route) {
	return `${String(route.method).toUpperCase()} ${String(route.path).replace(/^\/+|\/+$/g, '')}`;
}

async function assertEvidenceExists(relativePath) {
	assert.match(relativePath, /^tests\/(?:js|php)\/[A-Za-z0-9_.-]+$/);
	await access(repositoryRoot + relativePath);
}

test('every active Java operation belongs to one executable behavioral contract family', async () => {
	assert.equal(coverageManifest.schemaVersion, 1);
	assert.equal(coverageManifest.source, 'tests/fixtures/legacy-rest-routes.json');
	assert.match(coverageManifest.reviewedAt, /^\d{4}-\d{2}-\d{2}$/);

	let expectedContracts = routeManifest.routes.map(contractKey).sort();
	let coveredContracts = [];
	let familyIDs = new Set();
	for ( let family of coverageManifest.families ) {
		assert.match(family.id, /^[a-z0-9-]+$/);
		assert.equal(familyIDs.has(family.id), false, `Duplicate behavior family ${family.id}.`);
		familyIDs.add(family.id);
		assert.ok(['read', 'delivery', 'workflow'].includes(family.mode), `${family.id} has an unknown mode.`);
		assert.ok(Array.isArray(family.contracts) && family.contracts.length > 0, `${family.id} has no routes.`);
		assert.equal(new Set(family.contracts).size, family.contracts.length, `${family.id} repeats a route.`);

		let guarantees = new Set(family.guarantees);
		for ( let guarantee of ['route', 'status', 'payload', 'failure'] ) {
			assert.ok(guarantees.has(guarantee), `${family.id} lacks the ${guarantee} guarantee.`);
		}
		for ( let accessMode of family.access ) {
			let requiredGuarantee = {
				public: 'public-access',
				'publication-token': 'token-authorization',
				basic: 'authentication'
			}[accessMode];
			assert.ok(requiredGuarantee, `${family.id} has an unknown access mode.`);
			assert.ok(guarantees.has(requiredGuarantee), `${family.id} lacks its ${accessMode} boundary.`);
		}
		if ( family.mode === 'workflow' ) {
			for ( let guarantee of ['authorization', 'persistence', 'side-effects'] ) {
				assert.ok(guarantees.has(guarantee), `${family.id} lacks the ${guarantee} workflow guarantee.`);
			}
		}

		assert.ok(Array.isArray(family.evidence) && family.evidence.length > 0, `${family.id} has no evidence.`);
		await Promise.all(family.evidence.map(assertEvidenceExists));
		let javascriptEvidence = family.evidence.filter((path) => path.endsWith('.test.js'));
		assert.ok(javascriptEvidence.length > 0, `${family.id} is not reachable through npm test.`);
		let javascriptSources = await Promise.all(
			javascriptEvidence.map((path) => readFile(repositoryRoot + path, 'utf8'))
		);
		for ( let phpEvidence of family.evidence.filter((path) => path.endsWith('.php')) ) {
			assert.ok(
				javascriptSources.some((source) => source.includes(phpEvidence)),
				`${family.id} declares ${phpEvidence} but none of its JavaScript tests executes it.`
			);
		}

		coveredContracts.push(...family.contracts);
	}

	let duplicates = coveredContracts.filter((contract, index) => coveredContracts.indexOf(contract) !== index);
	assert.deepEqual(duplicates, [], 'A Java operation may belong to only one behavior family.');
	assert.deepEqual(coveredContracts.sort(), expectedContracts);
	assert.equal(coveredContracts.length, 99);
});

test('the global route and access-policy evidence remains part of the default test suite', async () => {
	assert.deepEqual(coverageManifest.globalEvidence, [
		'tests/js/LegacyServiceRouteContract.test.js',
		'tests/js/ApiAuthorizationPolicy.test.js'
	]);
	await Promise.all(coverageManifest.globalEvidence.map(assertEvidenceExists));
});
