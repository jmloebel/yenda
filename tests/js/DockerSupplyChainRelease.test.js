import assert from 'node:assert/strict';
import {chmod, mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import test from 'node:test';

const root = new URL('../../', import.meta.url);
const read = path => readFile(new URL(`../../${path}`, import.meta.url), 'utf8');
const [workflow, dockerfile, databaseDockerfile, compose, verifier, framework, apache] = await Promise.all([read('.github/workflows/release-oci.yml'),
read('Dockerfile'),
read('docker/mariadb/Dockerfile'),
read('compose.yaml'),
read('bin/yenda-release'),
read('config/packages/framework.yaml'),
read('resources/docker/apache-yenda-https.conf.example')]);

const revision = '1234567890abcdef1234567890abcdef12345678';
const created = '2026-08-27T12:00:00Z';
const digest = character => `sha256:${character.repeat(64)}`;

function releaseScript(args) {
	return spawnSync('node', ['scripts/docker-release.mjs', ...args], {cwd: root, encoding: 'utf8'});
}

function index(amd64 = digest('1'), arm64 = digest('2')) {
	return {
		schemaVersion: 2,
		mediaType: 'application/vnd.oci.image.index.v1+json',
		manifests: [
			{digest: amd64, platform: {os: 'linux', architecture: 'amd64'}},
			{digest: arm64, platform: {os: 'linux', architecture: 'arm64'}},
			{digest: digest('3'), platform: {os: 'unknown', architecture: 'unknown'}, annotations: {'vnd.docker.reference.type': 'attestation-manifest'}},
			{digest: digest('4'), platform: {os: 'unknown', architecture: 'unknown'}, annotations: {'vnd.docker.reference.type': 'attestation-manifest'}}
		]
	};
}

test('protected workflow qualifies both architectures before immutable promotion', () => {
	assert.match(workflow, /environment: oci-production/);
	assert.match(workflow, /contents: write\s*\n\s+packages: write\s*\n\s+id-token: write/);
	assert.match(workflow, /architecture: amd64[\s\S]*platform: linux\/amd64[\s\S]*runner: ubuntu-24\.04/);
	assert.match(workflow, /architecture: arm64[\s\S]*platform: linux\/arm64[\s\S]*runner: ubuntu-24\.04-arm/);
	assert.match(workflow, /runs-on: \$\{\{ matrix\.runner \}\}/);
	assert.doesNotMatch(workflow, /setup-qemu-action|Register emulation/);
	assert.match(workflow, /Smoke-test the native application image[\s\S]*--platform \$\{\{ matrix\.platform \}\}/);
	assert.match(workflow, /Scan the native application image[\s\S]*Scan the native database image/);
	assert.match(workflow, /Assemble qualified native indexes[\s\S]*application_amd64[\s\S]*application_arm64[\s\S]*imagetools create/);
	assert.equal(workflow.match(/created="\$\(TZ=UTC0 git show -s --date=format-local:%Y-%m-%dT%H:%M:%SZ --format=%cd "\$GITHUB_SHA"\)"/g).length, 3);
	assert.doesNotMatch(workflow, /--format=%cI/);
	assert.match(workflow, /Assemble qualified native indexes[\s\S]*mkdir -p release\n[\s\S]*> release\/application-index\.json/);
	assert.match(workflow, /path: qualified-native[\s\S]*sha256sum release\/\* > "release\/SHA256SUMS"/);
	assert.match(workflow, /severity: HIGH,CRITICAL[\s\S]*exit-code: '1'/);
	assert.match(workflow, /provenance: mode=max/g);
	assert.match(workflow, /sbom: true/g);
	assert.match(workflow, /cosign sign --yes/);
	assert.match(workflow, /cosign sign-blob --yes/);
	assert.match(workflow, /Prove public anonymous image access[\s\S]*docker logout ghcr\.io[\s\S]*imagetools inspect "\$APPLICATION_IMAGE@\$APPLICATION_DIGEST"[\s\S]*imagetools inspect "\$DATABASE_IMAGE@\$DATABASE_DIGEST"/);
	assert.match(workflow, /A version tag already exists; immutable release replacement is refused/);
	assert.match(workflow, /Promote only after all qualification gates pass/);
	assert.match(workflow, /existing_digest[\s\S]*already selects a different digest/);
	assert.match(workflow, /promote_version "\$APPLICATION_IMAGE"[\s\S]*promote_version "\$DATABASE_IMAGE"/);
	assert.match(workflow, /--tag "\$APPLICATION_IMAGE:\$\{\{ steps\.release\.outputs\.major \}\}"/);
	assert.match(workflow, /gh release create[\s\S]*--draft[\s\S]*gh release upload[\s\S]*--clobber[\s\S]*gh release edit[\s\S]*--draft=false/);
	assert.match(workflow, /Published release evidence already exists and will not be replaced/);
	assert.doesNotMatch(workflow, /(?:^|:)latest(?:\s|$)/m);
	for (const use of workflow.matchAll(/uses:\s+([^\s#]+)/g)) {
		assert.match(use[1], /@[0-9a-f]{40}$/, `action must be commit-pinned: ${use[1]}`);
	}
});

test('images carry reproducible OCI source identity and exact runtime selection', () => {
	for (const file of [dockerfile, databaseDockerfile]) {
		for (const label of ['org.opencontainers.image.version', 'org.opencontainers.image.created', 'org.opencontainers.image.source', 'org.opencontainers.image.revision', 'org.opencontainers.image.licenses']) {
			assert.ok(file.includes(label), label);
		}
		assert.match(file, /SOURCE_DATE_EPOCH/);
	}
	assert.match(workflow, /rewrite-timestamp=true/g);
	assert.match(dockerfile, /docker-php-ext-install -j1/, 'architecture builds must use deterministic bounded compilation');
	assert.match(compose, /YENDA_APPLICATION_IMAGE_REPOSITORY[^\n]*YENDA_APPLICATION_DIGEST_SUFFIX/);
	assert.match(compose, /YENDA_DATABASE_IMAGE_REPOSITORY[^\n]*YENDA_DATABASE_DIGEST_SUFFIX/);
	assert.doesNotMatch(compose, /image:\s+[^\n]*:latest/);
});

test('release bundle binds source locks, exact platform manifests and trust identity', async () => {
	const directory = await mkdtemp(join(tmpdir(), 'yenda-release-contract-'));
	try {
		const applicationIndex = join(directory, 'application.json');
		const databaseIndex = join(directory, 'database.json');
		const bundlePath = join(directory, 'release.json');
		await writeFile(applicationIndex, JSON.stringify(index(digest('1'), digest('2'))));
		await writeFile(databaseIndex, JSON.stringify(index(digest('5'), digest('6'))));
		const createdBundle = releaseScript([
			'bundle', '--tag', 'v3.87.47', '--revision', revision, '--created', created,
			'--app-digest', digest('a'), '--app-index', applicationIndex,
			'--database-digest', digest('b'), '--database-index', databaseIndex,
			'--output', bundlePath
		]);
		assert.equal(createdBundle.status, 0, createdBundle.stderr);
		const bundle = JSON.parse(await readFile(bundlePath, 'utf8'));
		assert.equal(bundle.profile, 'yenda-oci-release-v1');
		assert.deepEqual(bundle.platforms, ['linux/amd64', 'linux/arm64']);
		assert.equal(bundle.images.application.digest, digest('a'));
		assert.equal(bundle.images.database.platformDigests['linux/arm64'], digest('6'));
		assert.equal(bundle.signature.identity, 'https://github.com/jmloebel/yenda/.github/workflows/release-oci.yml@refs/tags/v3.87.47');
		assert.deepEqual(Object.keys(bundle.source.lockSha256).sort(), [
			'Dockerfile', 'composer.lock', 'docker/mariadb/Dockerfile', 'package-lock.json',
			'resources/docker/release-contract-v1.json', 'symfony.lock'
		].sort());
		assert.equal(releaseScript(['validate', '--bundle', bundlePath, '--source', '1']).status, 0);

		bundle.images.application.repository = 'ghcr.io/attacker/yenda';
		await writeFile(bundlePath, JSON.stringify(bundle));
		const tampered = releaseScript(['validate', '--bundle', bundlePath]);
		assert.notEqual(tampered.status, 0);
		assert.match(tampered.stderr, /canonical release repository/);

		const missingPlatform = index();
		missingPlatform.manifests = missingPlatform.manifests.filter(manifest => manifest.platform.architecture !== 'arm64');
		await writeFile(applicationIndex, JSON.stringify(missingPlatform));
		const incomplete = releaseScript([
			'bundle', '--tag', 'v3.87.47', '--revision', revision, '--created', created,
			'--app-digest', digest('a'), '--app-index', applicationIndex,
			'--database-digest', digest('b'), '--database-index', databaseIndex,
			'--output', bundlePath
		]);
		assert.notEqual(incomplete.status, 0);
		assert.match(incomplete.stderr, /exactly one linux\/arm64/);
	} finally {
		await rm(directory, {recursive: true, force: true});
	}
});

test('wrong tag and incomplete lock identity fail before a release build', () => {
	const wrongTag = releaseScript(['source', '--tag', 'v3.82.2', '--revision', revision, '--created', created]);
	assert.notEqual(wrongTag.status, 0);
	assert.match(wrongTag.stderr, /Release tag must be exactly v3\.87\.47/);
	assert.match(workflow, /Install exactly locked dependencies[\s\S]*npm ci --ignore-scripts[\s\S]*composer install/);
	assert.match(workflow, /composer validate --strict[\s\S]*composer audit --locked[\s\S]*npm run security:check[\s\S]*npm run vendor:check[\s\S]*npm test[\s\S]*lint:container/);
});

test('operator verifier never converts a mutable tag into release authority', () => {
	assert.match(verifier, /cosign verify-blob "\$bundle"[\s\S]*--bundle "\$signature_bundle"/);
	assert.match(verifier, /cosign verify[\s\S]*--certificate-identity[\s\S]*--certificate-oidc-issuer/);
	assert.match(verifier, /imagetools inspect "\$reference" --raw/);
	assert.match(verifier, /imagetools inspect "\$reference" --format '\{\{json \.SBOM\}\}'/);
	assert.match(verifier, /imagetools inspect "\$reference" --format '\{\{json \.Provenance\}\}'/);
	assert.match(verifier, /\.signature \| keys \| sort/);
	assert.match(verifier, /\.attestations \| keys \| sort/);
	assert.match(verifier, /\.policy \| keys \| sort/);
	assert.match(verifier, /YENDA_APPLICATION_DIGEST_SUFFIX=@/);
	assert.match(verifier, /mktemp[\s\S]*chmod 0600[\s\S]*mv -f/);
	assert.doesNotMatch(verifier, /eval|source\s+"?\$|\.\s+"?\$/);
});

test('online verification gates atomic Compose configuration on signature and platform evidence', async () => {
	const directory = await mkdtemp(join(tmpdir(), 'yenda-release-verifier-'));
	try {
		const applicationIndex = join(directory, 'application.json');
		const databaseIndex = join(directory, 'database.json');
		const bundlePath = join(directory, 'release.json');
		const bundleSignaturePath = `${bundlePath}.sigstore.json`;
		const envPath = join(directory, '.env.docker');
		const bin = join(directory, 'bin');
		await mkdir(bin);
		await writeFile(applicationIndex, JSON.stringify(index(digest('1'), digest('2'))));
		await writeFile(databaseIndex, JSON.stringify(index(digest('5'), digest('6'))));
		const createdBundle = releaseScript([
			'bundle', '--tag', 'v3.87.47', '--revision', revision, '--created', created,
			'--app-digest', digest('a'), '--app-index', applicationIndex,
			'--database-digest', digest('b'), '--database-index', databaseIndex,
			'--output', bundlePath
		]);
		assert.equal(createdBundle.status, 0, createdBundle.stderr);
		await writeFile(bundleSignaturePath, '{"mediaType":"application/vnd.dev.sigstore.bundle.v0.3+json"}\n');
		const dockerStub = `#!/bin/sh
set -eu
if [ "$1 $2" = "buildx version" ]; then exit 0; fi
if [ "$1 $2 $3" != "buildx imagetools inspect" ]; then exit 2; fi
case "$4" in
  ghcr.io/jmloebel/yenda@*) index="$STUB_APPLICATION_INDEX" ;;
  ghcr.io/jmloebel/yenda-mariadb@*) index="$STUB_DATABASE_INDEX" ;;
  *) exit 3 ;;
esac
if [ "\${5:-}" = "--raw" ]; then cat "$index"; else printf '{"present":true}\n'; fi
`;
		const cosignStub = `#!/bin/sh
set -eu
[ "\${COSIGN_FAIL:-0}" = 0 ] || exit 1
case "$1" in verify|verify-blob) exit 0 ;; *) exit 2 ;; esac
`;
		await writeFile(join(bin, 'docker'), dockerStub);
		await writeFile(join(bin, 'cosign'), cosignStub);
		await chmod(join(bin, 'docker'), 0o755);
		await chmod(join(bin, 'cosign'), 0o755);
		const environment = {
			...process.env,
			PATH: `${bin}:${process.env.PATH}`,
			STUB_APPLICATION_INDEX: applicationIndex,
			STUB_DATABASE_INDEX: databaseIndex,
			COSIGN_FAIL: '0'
		};
		const verified = spawnSync('bin/yenda-release', ['verify', bundlePath], {cwd: root, env: environment, encoding: 'utf8'});
		assert.equal(verified.status, 0, verified.stderr);
		assert.match(verified.stdout, /signed linux\/amd64 \+ linux\/arm64 images/);

		await writeFile(envPath, 'YENDA_URL=https://research.example.org\nYENDA_IMAGE_TAG=local\n', {mode: 0o600});
		const configured = spawnSync('bin/yenda-release', ['configure', bundlePath, envPath], {cwd: root, env: environment, encoding: 'utf8'});
		assert.equal(configured.status, 0, configured.stderr);
		const selected = await readFile(envPath, 'utf8');
		assert.match(selected, /^YENDA_URL=https:\/\/research\.example\.org$/m);
		assert.match(selected, /^YENDA_IMAGE_TAG=3\.87\.47$/m);
		assert.match(selected, new RegExp(`^YENDA_APPLICATION_DIGEST_SUFFIX=@${digest('a')}$`, 'm'));
		assert.equal((selected.match(/^YENDA_IMAGE_TAG=/gm) ?? []).length, 1);

		const beforeFailure = await readFile(envPath, 'utf8');
		const failed = spawnSync('bin/yenda-release', ['configure', bundlePath, envPath], {
			cwd: root, env: {...environment, COSIGN_FAIL: '1'}, encoding: 'utf8'
		});
		assert.notEqual(failed.status, 0);
		assert.equal(await readFile(envPath, 'utf8'), beforeFailure, 'failed trust verification must not rewrite selection');

		await rm(bundleSignaturePath);
		const missingBundleEvidence = spawnSync('bin/yenda-release', ['configure', bundlePath, envPath], {
			cwd: root, env: environment, encoding: 'utf8'
		});
		assert.notEqual(missingBundleEvidence.status, 0);
		assert.match(missingBundleEvidence.stderr, /signed release bundle evidence is unavailable/);
		assert.equal(await readFile(envPath, 'utf8'), beforeFailure, 'missing bundle evidence must not rewrite selection');
	} finally {
		await rm(directory, {recursive: true, force: true});
	}
});

test('supported HTTPS profile is loopback-only and forwarding trust is explicit', () => {
	assert.match(framework, /trusted_proxies: '%env\(csv:YENDA_TRUSTED_PROXIES\)%'/);
	assert.match(apache, /ProxyPreserveHost On/);
	assert.match(apache, /RequestHeader set X-Forwarded-Proto "https"/);
	assert.match(apache, /ws:\/\/127\.0\.0\.1:8080\/api\/legacy\/notification/);
	assert.match(apache, /http:\/\/127\.0\.0\.1:8080\//);
	assert.match(apache, /LocationMatch "\^\/health/);
	assert.match(apache, /Strict-Transport-Security/);
	
});
