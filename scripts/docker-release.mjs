#!/usr/bin/env node

import {createHash} from 'node:crypto';
import {appendFile, readFile, writeFile} from 'node:fs/promises';
import process from 'node:process';

const root = new URL('../', import.meta.url);
const sourceRepository = 'https://github.com/jmloebel/yenda';
const applicationRepository = 'ghcr.io/jmloebel/yenda';
const databaseRepository = 'ghcr.io/jmloebel/yenda-mariadb';
const oidcIssuer = 'https://token.actions.githubusercontent.com';
const lockFiles = [
	'Dockerfile',
	'docker/mariadb/Dockerfile',
	'composer.lock',
	'package-lock.json',
	'resources/docker/release-contract-v1.json',
	'symfony.lock'
];

function fail(message) {
	throw new Error(message);
}

function argumentsFor(values) {
	const options = new Map();
	for (let index = 0; index < values.length; index += 1) {
		const name = values[index];
		if (!name.startsWith('--') || index + 1 >= values.length || values[index + 1].startsWith('--')) {
			fail(`Invalid or missing value for ${name}.`);
		}
		if (options.has(name)) fail(`Duplicate option ${name}.`);
		options.set(name, values[index + 1]);
		index += 1;
	}
	return {
		required(name) {
			const value = options.get(`--${name}`);
			if (!value) fail(`Missing --${name}.`);
			return value;
		},
		optional(name) {
			return options.get(`--${name}`) ?? null;
		}
	};
}

async function text(path) {
	return readFile(new URL(path, root), 'utf8');
}

async function json(path) {
	return JSON.parse(await text(path));
}

function exactMatch(value, expression, name) {
	const match = value.match(expression);
	if (!match) fail(`Could not determine ${name}.`);
	return match[1];
}

async function fileHash(path) {
	return createHash('sha256').update(await readFile(new URL(path, root))).digest('hex');
}

async function sourceIdentity(tag, revision, created) {
	if (!/^[0-9a-f]{40}$/.test(revision)) fail('Source revision must be a full lowercase Git SHA.');
	if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(created) || Number.isNaN(Date.parse(created))) {
		fail('Created timestamp must be a normalized UTC timestamp.');
	}
	const client = await text('public/js/util/ClientVersion.js');
	const php = await text('src/Service/YendaReleaseVersion.php');
	const compose = await text('compose.yaml');
	const contract = await json('resources/docker/release-contract-v1.json');
	const version = exactMatch(client, /CLIENT_VERSION = '([^']+)'/, 'client version');
	const build = Number(exactMatch(client, /CLIENT_BUILD = ([0-9]+)/, 'client build'));
	if (exactMatch(php, /VERSION = '([^']+)'/, 'server version') !== version
		|| Number(exactMatch(php, /BUILD = ([0-9]+)/, 'server build')) !== build
		|| contract.version !== version
		|| contract.build !== build) {
		fail('Client, server and embedded release contract identities differ.');
	}
	const composeVersions = [...compose.matchAll(/YENDA_VERSION: "([^"]+)"/g)].map(match => match[1]);
	const composeBuilds = [...compose.matchAll(/YENDA_BUILD: "([0-9]+)"/g)].map(match => Number(match[1]));
	if (composeVersions.length !== 2 || composeVersions.some(value => value !== version)
		|| composeBuilds.length !== 2 || composeBuilds.some(value => value !== build)) {
		fail('Application and database Compose build identities must match the release contract.');
	}
	if (tag !== `v${version}`) fail(`Release tag must be exactly v${version}.`);
	const hashes = {};
	for (const path of lockFiles) hashes[path] = await fileHash(path);
	return {version, build, major: version.split('.')[0], tag, revision, created, hashes};
}

function digest(value, name) {
	if (!/^sha256:[0-9a-f]{64}$/.test(value)) fail(`${name} must be an immutable SHA-256 digest.`);
	return value;
}

function platformInventory(index, name) {
	if (index?.schemaVersion !== 2 || !Array.isArray(index.manifests)) fail(`${name} is not an OCI image index.`);
	const required = {};
	for (const architecture of ['amd64', 'arm64']) {
		const matches = index.manifests.filter(manifest => manifest?.platform?.os === 'linux' && manifest?.platform?.architecture === architecture);
		if (matches.length !== 1) fail(`${name} must contain exactly one linux/${architecture} image.`);
		required[`linux/${architecture}`] = digest(matches[0].digest, `${name} linux/${architecture} manifest`);
	}
	const unexpected = index.manifests.filter(manifest => manifest?.platform?.os === 'linux'
		&& !['amd64', 'arm64', 'unknown'].includes(manifest?.platform?.architecture));
	if (unexpected.length > 0) fail(`${name} contains an unsupported runnable platform.`);
	const attestations = index.manifests.filter(manifest => manifest?.platform?.os === 'unknown'
		&& manifest?.platform?.architecture === 'unknown'
		&& manifest?.annotations?.['vnd.docker.reference.type'] === 'attestation-manifest');
	if (attestations.length < 2) fail(`${name} is missing per-platform build attestations.`);
	return required;
}

function assertExactKeys(value, keys, name) {
	if (!value || typeof value !== 'object' || Array.isArray(value)) fail(`${name} must be an object.`);
	const actual = Object.keys(value).sort();
	const expected = [...keys].sort();
	if (actual.length !== expected.length || actual.some((key, index) => key !== expected[index])) {
		fail(`${name} has an unexpected shape.`);
	}
}

async function validateBundle(bundle, compareSource = false) {
	assertExactKeys(bundle, ['profile', 'version', 'build', 'source', 'platforms', 'images', 'signature', 'attestations', 'policy'], 'Release bundle');
	if (bundle.profile !== 'yenda-oci-release-v1' || !/^\d+\.\d+\.\d+$/.test(bundle.version)
		|| !Number.isInteger(bundle.build) || bundle.build < 1) fail('Release bundle identity is invalid.');
	if (JSON.stringify(bundle.platforms) !== JSON.stringify(['linux/amd64', 'linux/arm64'])) fail('Release platform set is invalid.');
	assertExactKeys(bundle.source, ['repository', 'revision', 'tag', 'created', 'lockSha256'], 'Source identity');
	if (bundle.source.repository !== sourceRepository || bundle.source.tag !== `v${bundle.version}`
		|| !/^[0-9a-f]{40}$/.test(bundle.source.revision)
		|| !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(bundle.source.created)) fail('Release source identity is invalid.');
	assertExactKeys(bundle.source.lockSha256, lockFiles, 'Source lock inventory');
	for (const value of Object.values(bundle.source.lockSha256)) if (!/^[0-9a-f]{64}$/.test(value)) fail('Source lock digest is invalid.');
	assertExactKeys(bundle.images, ['application', 'database'], 'Image inventory');
	for (const [role, repository] of [['application', applicationRepository], ['database', databaseRepository]]) {
		const image = bundle.images[role];
		assertExactKeys(image, ['repository', 'digest', 'platformDigests'], `${role} image`);
		if (image.repository !== repository) fail(`${role} image repository is not the canonical release repository.`);
		digest(image.digest, `${role} index`);
		assertExactKeys(image.platformDigests, ['linux/amd64', 'linux/arm64'], `${role} platforms`);
		for (const value of Object.values(image.platformDigests)) digest(value, `${role} platform`);
	}
	const identity = `${sourceRepository}/.github/workflows/release-oci.yml@refs/tags/v${bundle.version}`;
	assertExactKeys(bundle.signature, ['issuer', 'identity'], 'Signature policy');
	if (bundle.signature.issuer !== oidcIssuer || bundle.signature.identity !== identity) fail('Signature identity policy is invalid.');
	assertExactKeys(bundle.attestations, ['sbom', 'provenance'], 'Attestation policy');
	if (bundle.attestations.sbom !== 'https://spdx.dev/Document'
		|| bundle.attestations.provenance !== 'https://slsa.dev/provenance/v1') fail('Attestation predicate policy is invalid.');
	assertExactKeys(bundle.policy, ['criticalVulnerabilities', 'highVulnerabilities', 'latestTagPublished', 'mutableMajorTag'], 'Release policy');
	if (bundle.policy.criticalVulnerabilities !== 0 || bundle.policy.highVulnerabilities !== 0
		|| bundle.policy.latestTagPublished !== false || bundle.policy.mutableMajorTag !== bundle.version.split('.')[0]) {
		fail('Vulnerability or tag policy is invalid.');
	}
	if (compareSource) {
		const local = await sourceIdentity(bundle.source.tag, bundle.source.revision, bundle.source.created);
		if (local.version !== bundle.version || local.build !== bundle.build
			|| JSON.stringify(local.hashes) !== JSON.stringify(bundle.source.lockSha256)) {
			fail('Release bundle does not match this source and lockfile set.');
		}
	}
	return bundle;
}

async function sourceCommand(options) {
	const identity = await sourceIdentity(options.required('tag'), options.required('revision'), options.required('created'));
	const output = options.optional('github-output');
	if (output) {
		await appendFile(output, `version=${identity.version}\nbuild=${identity.build}\nmajor=${identity.major}\ncreated=${identity.created}\n`);
	}
	process.stdout.write(`${JSON.stringify(identity, null, 2)}\n`);
}

async function bundleCommand(options) {
	const identity = await sourceIdentity(options.required('tag'), options.required('revision'), options.required('created'));
	const appIndex = JSON.parse(await readFile(options.required('app-index'), 'utf8'));
	const databaseIndex = JSON.parse(await readFile(options.required('database-index'), 'utf8'));
	const bundle = {
		profile: 'yenda-oci-release-v1',
		version: identity.version,
		build: identity.build,
		source: {repository: sourceRepository, revision: identity.revision, tag: identity.tag, created: identity.created, lockSha256: identity.hashes},
		platforms: ['linux/amd64', 'linux/arm64'],
		images: {
			application: {repository: applicationRepository, digest: digest(options.required('app-digest'), 'Application index'), platformDigests: platformInventory(appIndex, 'Application index')},
			database: {repository: databaseRepository, digest: digest(options.required('database-digest'), 'Database index'), platformDigests: platformInventory(databaseIndex, 'Database index')}
		},
		signature: {issuer: oidcIssuer, identity: `${sourceRepository}/.github/workflows/release-oci.yml@refs/tags/${identity.tag}`},
		attestations: {sbom: 'https://spdx.dev/Document', provenance: 'https://slsa.dev/provenance/v1'},
		policy: {criticalVulnerabilities: 0, highVulnerabilities: 0, latestTagPublished: false, mutableMajorTag: identity.major}
	};
	await validateBundle(bundle, true);
	await writeFile(options.required('output'), `${JSON.stringify(bundle, null, 2)}\n`, {mode: 0o644});
}

async function validateCommand(options) {
	const bundle = JSON.parse(await readFile(options.required('bundle'), 'utf8'));
	await validateBundle(bundle, options.optional('source') === '1');
	process.stdout.write(`Valid Yenda OCI release ${bundle.version} · Build ${bundle.build}\n`);
}

async function licensesCommand(options) {
	const npmLock = await json('package-lock.json');
	const composerLock = await json('composer.lock');
	const npm = Object.entries(npmLock.packages ?? {}).filter(([path]) => path !== '').map(([path, value]) => ({
		name: value.name ?? path.replace(/^node_modules\//, ''), version: value.version ?? 'unknown', license: value.license ?? 'NOASSERTION'
	})).sort((left, right) => `${left.name}@${left.version}`.localeCompare(`${right.name}@${right.version}`));
	const composer = [...(composerLock.packages ?? []), ...(composerLock['packages-dev'] ?? [])].map(value => ({
		name: value.name, version: value.version, license: value.license ?? ['NOASSERTION']
	})).sort((left, right) => `${left.name}@${left.version}`.localeCompare(`${right.name}@${right.version}`));
	const inventory = {
		profile: 'yenda-dependency-license-inventory-v1',
		generatedFromLocks: true,
		application: {name: 'bitgilde/yenda-php-api', license: 'Apache-2.0', authors: ['Jens-Martin Loebel (@jmloebel)', 'Heinz-Günter Kuper (@hgkuper)']},
		npm,
		composer
	};
	await writeFile(options.required('output'), `${JSON.stringify(inventory, null, 2)}\n`, {mode: 0o644});
}

const [command, ...rawOptions] = process.argv.slice(2);
try {
	const options = argumentsFor(rawOptions);
	if (command === 'source') await sourceCommand(options);
	else if (command === 'bundle') await bundleCommand(options);
	else if (command === 'validate') await validateCommand(options);
	else if (command === 'licenses') await licensesCommand(options);
	else fail('Use source, bundle, validate or licenses.');
} catch (error) {
	process.stderr.write(`Yenda release contract refused: ${error.message}\n`);
	process.exitCode = 1;
}
