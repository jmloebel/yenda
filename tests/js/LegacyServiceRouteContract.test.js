import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {access, readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import test from 'node:test';

const repositoryRoot = fileURLToPath(new URL('../../', import.meta.url));
const manifest = JSON.parse(await readFile(new URL('../fixtures/legacy-rest-routes.json', import.meta.url), 'utf8'));
const LEGACY_ROUTE_PREFIX = '/api/legacy/';
const javaSourcePath = fileURLToPath(new URL('../../legacy-webservice/src/de/bitgilde/yenda/api/legacy/YendaLegacyREST.java', import.meta.url));

let javaSourceAvailable = true;
try {
	await access(javaSourcePath);
} catch {
	javaSourceAvailable = false;
}

function normalizeContractPath(path) {
	return String(path || '')
		.replace(/^\/+|\/+$/g, '')
		.replace(/\{[^}]+\}/g, '{}');
}

function getSymfonyLegacyContracts() {
	let command = spawnSync('php', ['bin/console', 'debug:router', '--format=json'], {
		cwd: repositoryRoot,
		encoding: 'utf8'
	});
	assert.equal(command.status, 0, command.stderr || command.stdout || 'Symfony router inspection failed.');

	let routes = JSON.parse(command.stdout);
	let contracts = new Set();
	for ( let route of Object.values(routes) ) {
		if ( !route || typeof route.path !== 'string' || !route.path.startsWith(LEGACY_ROUTE_PREFIX) ) continue;
		let path = normalizeContractPath(route.path.substring(LEGACY_ROUTE_PREFIX.length));
		for ( let method of String(route.method || '').split('|') ) {
			let normalizedMethod = method.trim().toUpperCase();
			if ( normalizedMethod.length > 0 && normalizedMethod !== 'ANY' ) contracts.add(normalizedMethod + ' ' + path);
		}
	}
	return contracts;
}

test('Symfony exposes every active YendaLegacyREST route and HTTP method', () => {
	assert.equal(manifest.source, 'YendaLegacyREST.java');
	assert.equal(manifest.routes.length, 99);
	let symfonyContracts = getSymfonyLegacyContracts();
	let missingContracts = manifest.routes
		.map((route) => String(route.method).toUpperCase() + ' ' + normalizeContractPath(route.path))
		.filter((contract) => !symfonyContracts.has(contract));

	assert.deepEqual(missingContracts, []);
});


