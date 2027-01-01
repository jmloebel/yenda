import assert from 'node:assert/strict';
import {chmod, mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import test from 'node:test';

const root = new URL('../../', import.meta.url);
const read = path => readFile(new URL(`../../${path}`, import.meta.url), 'utf8');
const [contract, qualification, storeFingerprint] = await Promise.all([read('resources/docker/qualification-contract-v1.json').then(JSON.parse),
read('bin/yenda-docker-qualification'),
read('docker/ops/yenda-qualification-fingerprint.php')]);

const digest = character => character.repeat(64);
const indexDigest = character => `sha256:${digest(character)}`;
const revision = '1234567890abcdef1234567890abcdef12345678';

function run(args, environment) {
	return spawnSync('bin/yenda-docker-qualification', args, {
		cwd: root,
		env: environment,
		encoding: 'utf8'
	});
}

function isoAt(base, seconds) {
	return new Date(Date.parse(base) + seconds * 1000).toISOString().replace('.000Z', 'Z');
}

function evidenceFor(scenario) {
	const evidence = {};
	for (const [key, type] of Object.entries(scenario.evidence)) {
		evidence[key] = ({
			boolean: true,
			nonNegativeInteger: key === 'loginToAnnotationSeconds' ? 45 : 1,
			sha256: digest('a'),
			backupId: 'yenda-backup-20260827T100000Z-123456789abc',
			updateId: 'yenda-update-20260827T100000Z-123456789abc',
			httpsUrl: `https://research.example.org/iiif/${key}`,
			assistance: 'none',
			shortText: '720 x 900 CSS px'
		})[type];
	}
	Object.assign(evidence, scenario.expected ?? {});
	for (const group of scenario.equalGroups ?? []) {
		const value = evidence[group[0]];
		for (const key of group) evidence[key] = value;
	}
	for (const group of scenario.differentGroups ?? []) {
		group.forEach((key, index) => evidence[key] = digest(String.fromCharCode(97 + index)));
	}
	return evidence;
}

async function recordAll(report, directory, environment, base = '2026-08-27T10:00:00Z') {
	for (const [index, scenario] of contract.scenarios.entries()) {
		const evidence = join(directory, `${scenario.id}.json`);
		await writeFile(evidence, `${JSON.stringify(evidenceFor(scenario))}\n`, {mode: 0o600});
		const started = isoAt(base, 60 + index * 120);
		const completed = isoAt(base, 120 + index * 120);
		const result = run([
			'record', report, scenario.id, evidence,
			'--started-at', started, '--completed-at', completed
		], environment);
		assert.equal(result.status, 0, result.stderr || result.stdout);
	}
}

async function fixture() {
	const directory = await mkdtemp(join(tmpdir(), 'yenda-docker-qualification-'));
	const bin = join(directory, 'bin');
	await mkdir(bin);
	await writeFile(join(directory, '.env.docker'), '# qualification fixture\n', {mode: 0o600});
	const releaseBundle = join(directory, 'yenda-3.87.40.release.json');
	const lockSha256 = Object.fromEntries([
		'Dockerfile', 'composer.lock', 'docker/mariadb/Dockerfile', 'package-lock.json',
		'resources/docker/release-contract-v1.json', 'symfony.lock'
	].map(name => [name, digest('a')]));
	await writeFile(releaseBundle, `${JSON.stringify({
		profile: 'yenda-oci-release-v1',
		version: '3.87.40',
		build: 387,
		platforms: ['linux/amd64', 'linux/arm64'],
		source: {
			repository: 'https://github.com/jmloebel/yenda',
			tag: 'v3.87.40',
			revision,
			created: '2026-08-27T09:00:00Z',
			lockSha256
		},
		images: {
			application: {repository: 'ghcr.io/jmloebel/yenda', digest: indexDigest('c'), platformDigests: {'linux/amd64': indexDigest('e'), 'linux/arm64': indexDigest('f')}},
			database: {repository: 'ghcr.io/jmloebel/yenda-mariadb', digest: indexDigest('d'), platformDigests: {'linux/amd64': indexDigest('1'), 'linux/arm64': indexDigest('2')}}
		},
		signature: {
			identity: 'https://github.com/jmloebel/yenda/.github/workflows/release-oci.yml@refs/tags/v3.87.40',
			issuer: 'https://token.actions.githubusercontent.com'
		},
		attestations: {sbom: 'https://spdx.dev/Document', provenance: 'https://slsa.dev/provenance/v1'},
		policy: {criticalVulnerabilities: 0, highVulnerabilities: 0, latestTagPublished: false, mutableMajorTag: '3'}
	})}\n`, {mode: 0o600});
	await writeFile(`${releaseBundle}.sigstore.json`, '{"fixture":true}\n', {mode: 0o600});
	const docker = `#!/bin/sh
set -eu
hash_a='${digest('a')}'
hash_b='${digest('b')}'
case "\${1:-} \${2:-}" in
  'compose version')
    case "\${3:-}" in --short) printf '5.4.0\\n' ;; *) printf 'Docker Compose version v5.4.0\\n' ;; esac
    ;;
  'buildx version') printf 'github.com/docker/buildx v0.36.1 fixture\\n' ;;
  'buildx imagetools')
    case " $* " in
      *' --raw '*)
        case "$4" in
          *yenda-mariadb*) amd='${indexDigest('1')}'; arm='${indexDigest('2')}' ;;
          *) amd='${indexDigest('e')}'; arm='${indexDigest('f')}' ;;
        esac
        printf '{"schemaVersion":2,"manifests":[{"digest":"%s","platform":{"os":"linux","architecture":"amd64"}},{"digest":"%s","platform":{"os":"linux","architecture":"arm64"}}]}\\n' "$amd" "$arm"
        ;;
      *) printf '{"present":true}\\n' ;;
    esac
    ;;
  'version --format') printf '{"Arch":"%s","Os":"linux","Version":"29.7.2"}\\n' "\${STUB_ARCH:-amd64}" ;;
  'image inspect')
    reference=$3
    case "$reference" in *mariadb*) id=$hash_b ;; *) id=$hash_a ;; esac
    printf '{"Id":"sha256:%s","Architecture":"%s","Config":{"Labels":{"org.opencontainers.image.version":"3.87.40","eu.yenda.build":"387","org.opencontainers.image.revision":"${revision}"}}}\\n' "$id" "\${STUB_ARCH:-amd64}"
    ;;
  'compose '*)
    case " $* " in
      *' config --format json '*)
        if [ "\${STUB_RELEASE:-0}" = 1 ]; then
          printf '{"services":{"web":{"image":"ghcr.io/jmloebel/yenda@${indexDigest('c')}"},"database":{"image":"ghcr.io/jmloebel/yenda-mariadb@${indexDigest('d')}"}}}\\n'
        else
          printf '{"services":{"web":{"image":"yenda-app:local"},"database":{"image":"yenda-mariadb:local"}}}\\n'
        fi
        ;;
      *' exec -T database '*)
        [ "\${STUB_DB_FAIL:-0}" = 0 ] || exit 91
        case "$*" in *--no-data*) printf '%s\\n' "$hash_b" ;; *) printf '%s\\n' "$hash_a" ;; esac
        ;;
      *' run --rm --no-deps --entrypoint php bootstrap '*)
        printf 'media=%s\\npublications=%s\\ninstallation=%s\\nsecurity=%s\\nsecrets=%s\\n' "$hash_a" "$hash_b" "$hash_a" "$hash_b" "$hash_a"
        ;;
      *) exit 92 ;;
    esac
    ;;
  *) exit 93 ;;
esac
`;
	const date = `#!/bin/sh
set -eu
printf '%s\\n' "\${STUB_NOW:-2026-08-27T10:00:00Z}"
`;
	const cosign = `#!/bin/sh
set -eu
[ "\${STUB_COSIGN_FAIL:-0}" = 0 ] || exit 95
case "\${1:-}" in verify|verify-blob) exit 0 ;; *) exit 96 ;; esac
`;
	await writeFile(join(bin, 'docker'), docker);
	await writeFile(join(bin, 'date'), date);
	await writeFile(join(bin, 'cosign'), cosign);
	await chmod(join(bin, 'docker'), 0o755);
	await chmod(join(bin, 'date'), 0o755);
	await chmod(join(bin, 'cosign'), 0o755);
	return {
		directory,
		releaseBundle,
		environment: {
			...process.env,
			PATH: `${bin}:${process.env.PATH}`,
			YENDA_DOCKER_ENV_FILE: join(directory, '.env.docker'),
			STUB_NOW: '2026-08-27T10:00:00Z'
		}
	};
}

test('qualification contract covers every product outcome and fixes human timing gates', () => {
	assert.equal(contract.profile, 'yenda-docker-qualification-contract-v1');
	assert.deepEqual(contract.release, {version: '3.87.40', build: 387});
	assert.deepEqual(contract.architectures, ['amd64', 'arm64']);
	assert.equal(contract.scenarios.length, 16);
	assert.equal(new Set(contract.scenarios.map(scenario => scenario.id)).size, 16);
	assert.equal(contract.scenarios.find(scenario => scenario.id === 'clone_to_first_annotation').maxSeconds, 300);
	assert.equal(contract.scenarios.find(scenario => scenario.id === 'petal_to_exploration').maxSeconds, 600);
	for (const id of [
		'demo_install_remove', 'accessibility', 'restart_down_up_replacement', 'host_reboot',
		'backup_destructive_restore', 'compatible_update_rollback',
		'notification_and_degraded_health', 'publication_privacy_and_public_iiif',
		'permission_failure', 'disk_exhaustion_failure', 'corrupt_backup_failure',
		'database_outage_failure', 'interrupted_bootstrap_failure', 'concurrent_setup_failure'
	]) assert.ok(contract.scenarios.some(scenario => scenario.id === id), id);
	assert.ok(contract.scenarios.filter(scenario => scenario.category === 'failure-injection').length >= 6);
});

test('host qualification tool is append-only, privacy-bounded and failure-safe', () => {
	assert.match(qualification, /Output already exists/);
	assert.match(qualification, /Recorded scenario evidence is immutable/);
	assert.match(qualification, /A completed report is immutable/);
	assert.match(qualification, /Only signed-release reports can close F5-T7/);
	assert.match(qualification, /signed release bundle is required/i);
	assert.match(qualification, /bin\/yenda-release" verify/);
	assert.match(qualification, /first report must be native amd64/i);
	assert.match(qualification, /second report must be native arm64/i);
	assert.match(qualification, /Reports contain bounded outcome evidence only/);
	assert.match(qualification, /mkfifo[\s\S]*sha256sum < "\$temporary_directory\/dump"[\s\S]*if ! mariadb-dump[\s\S]*wait "\$hasher"/);
	assert.match(qualification, /yenda-qualification-fingerprint\.php/);
	assert.match(storeFingerprint, /YendaQualificationFingerprint/);
	assert.match(storeFingerprint, /isLink\(\)[\s\S]*!\$item->isFile\(\)/);
	assert.match(storeFingerprint, /pack\('N', strlen\(\$relative\)\)/);
	assert.match(storeFingerprint, /array_keys\(\$paths\) !== array_keys\(\$this->scan\(\$roots\)\)/);
	assert.doesNotMatch(qualification, /(?:^|\n)\s*(?:eval|source)\s|docker compose down.*-v|docker system prune|rm -rf/);
	
	
	
	
	
	
	
});

test('partial development evidence validates but cannot be completed or promoted', async () => {
	const {directory, environment} = await fixture();
	try {
		const report = join(directory, 'development.json');
		const initialized = run([
			'init', report, '--participant-role', 'researcher', '--experience', 'first-time',
			'--browser', 'Firefox 153', '--cold-images', '1'
		], environment);
		assert.equal(initialized.status, 0, initialized.stderr || initialized.stdout);
		const parsed = JSON.parse(await readFile(report, 'utf8'));
		assert.equal(parsed.qualificationLevel, 'development');
		assert.equal(parsed.environment.architecture, 'amd64');
		assert.equal(run(['validate', report], environment).status, 0);
		const incomplete = run(['complete', report], {...environment, STUB_NOW: '2026-08-27T12:00:00Z'});
		assert.notEqual(incomplete.status, 0);
		assert.equal(JSON.parse(await readFile(report, 'utf8')).completedAt, null, 'failed completion is atomic');
		const merge = run(['merge', join(directory, 'signoff.json'), report, report], environment);
		assert.notEqual(merge.status, 0);
	} finally {
		await rm(directory, {recursive: true, force: true});
	}
});

test('strict evidence records once, rejects excess timing and closes only when complete', async () => {
	const {directory, environment} = await fixture();
	try {
		const report = join(directory, 'complete.json');
		assert.equal(run([
			'init', report, '--participant-role', 'evaluator', '--experience', 'returning',
			'--browser', 'Safari 26.5', '--cold-images', '0'
		], environment).status, 0);

		const first = contract.scenarios[0];
		const invalidEvidence = join(directory, 'invalid.json');
		await writeFile(invalidEvidence, `${JSON.stringify(evidenceFor(first))}\n`, {mode: 0o600});
		const before = await readFile(report, 'utf8');
		const tooSlow = run([
			'record', report, first.id, invalidEvidence,
			'--started-at', '2026-08-27T10:01:00Z', '--completed-at', '2026-08-27T10:06:01Z'
		], environment);
		assert.notEqual(tooSlow.status, 0);
		assert.equal(await readFile(report, 'utf8'), before, 'rejected evidence must not mutate the report');
		const impossible = evidenceFor(first);
		impossible.loginToAnnotationSeconds = 61;
		await writeFile(invalidEvidence, `${JSON.stringify(impossible)}\n`, {mode: 0o600});
		assert.notEqual(run([
			'record', report, first.id, invalidEvidence,
			'--started-at', '2026-08-27T10:01:00Z', '--completed-at', '2026-08-27T10:02:00Z'
		], environment).status, 0, 'a sub-time cannot exceed the complete journey');
		const publication = contract.scenarios.find(scenario => scenario.id === 'publication_privacy_and_public_iiif');
		const credentialUrl = evidenceFor(publication);
		credentialUrl.manifestUrl += '?token=not-public';
		await writeFile(invalidEvidence, `${JSON.stringify(credentialUrl)}\n`, {mode: 0o600});
		assert.notEqual(run([
			'record', report, publication.id, invalidEvidence,
			'--started-at', '2026-08-27T10:01:00Z', '--completed-at', '2026-08-27T10:02:00Z'
		], environment).status, 0, 'public evidence URLs cannot carry a query capability');
		assert.equal(await readFile(report, 'utf8'), before, 'all rejected evidence remains atomic');

		await recordAll(report, directory, environment);
		const duplicate = run([
			'record', report, first.id, invalidEvidence,
			'--started-at', '2026-08-27T11:00:00Z', '--completed-at', '2026-08-27T11:01:00Z'
		], environment);
		assert.notEqual(duplicate.status, 0);
		assert.match(duplicate.stderr, /immutable/);
		const completed = run(['complete', report], {...environment, STUB_NOW: '2026-08-27T12:00:00Z'});
		assert.equal(completed.status, 0, completed.stderr || completed.stdout);
		assert.equal(run(['validate', report, '--complete'], environment).status, 0);
		assert.equal(JSON.parse(await readFile(report, 'utf8')).scenarios.clone_to_first_annotation.elapsedSeconds, 60);
		assert.notEqual(run([
			'record', report, first.id, invalidEvidence,
			'--started-at', '2026-08-27T12:01:00Z', '--completed-at', '2026-08-27T12:02:00Z'
		], environment).status, 0);
	} finally {
		await rm(directory, {recursive: true, force: true});
	}
});

test('only complete native reports for one immutable signed release merge', async () => {
	const {directory, environment, releaseBundle} = await fixture();
	try {
		const reports = {};
		const withoutBundle = run([
			'init', join(directory, 'unsigned.json'), '--participant-role', 'dh-lab',
			'--experience', 'first-time', '--browser', 'Firefox 153', '--cold-images', '1'
		], {...environment, STUB_RELEASE: '1'});
		assert.notEqual(withoutBundle.status, 0);
		assert.match(withoutBundle.stderr, /signed release bundle is required/i);
		for (const architecture of ['amd64', 'arm64']) {
			const report = join(directory, `${architecture}.json`);
			const native = {...environment, STUB_RELEASE: '1', STUB_ARCH: architecture};
			const initialized = run([
				'init', report, '--participant-role', 'dh-lab', '--experience', 'first-time',
				'--browser', 'Firefox 153', '--cold-images', '1', '--release-bundle', releaseBundle
			], native);
			assert.equal(initialized.status, 0, initialized.stderr || initialized.stdout);
			await recordAll(report, directory, native);
			assert.equal(run(['complete', report], {...native, STUB_NOW: '2026-08-27T12:00:00Z'}).status, 0);
			reports[architecture] = report;
		}
		const signoff = join(directory, 'signoff.json');
		const merged = run(['merge', signoff, reports.amd64, reports.arm64], {...environment, STUB_NOW: '2026-08-27T13:00:00Z'});
		assert.equal(merged.status, 0, merged.stderr || merged.stdout);
		const parsed = JSON.parse(await readFile(signoff, 'utf8'));
		assert.equal(parsed.profile, 'yenda-docker-release-qualification-v1');
		assert.deepEqual(Object.keys(parsed.architectures).sort(), ['amd64', 'arm64']);
		assert.equal(parsed.passedScenarios.length, contract.scenarios.length);
		assert.match(parsed.release.bundleSha256, /^[0-9a-f]{64}$/);
		assert.match(parsed.release.applicationIndexDigest, /^sha256:[0-9a-f]{64}$/);
		assert.notEqual(run(['merge', join(directory, 'wrong-order.json'), reports.arm64, reports.amd64], environment).status, 0);
	} finally {
		await rm(directory, {recursive: true, force: true});
	}
});

test('content-free persistence fingerprint propagates database failure and never overwrites', async () => {
	const {directory, environment} = await fixture();
	try {
		const fingerprint = join(directory, 'fingerprint.json');
		const created = run(['fingerprint', fingerprint], environment);
		assert.equal(created.status, 0, created.stderr || created.stdout);
		const parsed = JSON.parse(await readFile(fingerprint, 'utf8'));
		assert.equal(parsed.profile, 'yenda-docker-persistent-fingerprint-v1');
		for (const value of [...Object.values(parsed.research), ...Object.values(parsed.continuity)]) {
			assert.match(value, /^[0-9a-f]{64}$/);
		}
		assert.notEqual(run(['fingerprint', fingerprint], environment).status, 0, 'existing evidence is immutable');
		const failed = join(directory, 'failed.json');
		assert.notEqual(run(['fingerprint', failed], {...environment, STUB_DB_FAIL: '1'}).status, 0);
		await assert.rejects(readFile(failed), /ENOENT/);
	} finally {
		await rm(directory, {recursive: true, force: true});
	}
});
