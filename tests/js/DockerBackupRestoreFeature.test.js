import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import test from 'node:test';

const root = fileURLToPath(new URL('../../', import.meta.url));
const read = path => readFile(new URL(`../../${path}`, import.meta.url), 'utf8');
const coordinator = await read('bin/yenda-docker');
const operations = await read('docker/ops/yenda-ops.php');
const bootstrap = await read('docker/bin/yenda-bootstrap');
const compose = await read('compose.yaml');
const dockerfile = await read('Dockerfile');
const readme = await read('README.md');



test('coordinated format verifies fixity, rejects tampering and rolls back an injected restore failure', () => {
	const result = spawnSync('php', ['tests/php/docker_backup_restore_contract.php'], {cwd: root, encoding: 'utf8'});
	assert.equal(result.status, 0, result.stderr || result.stdout);
	const audit = JSON.parse(result.stdout);
	for (const [check, passed] of Object.entries(audit)) assert.equal(passed, true, check);
});

test('host coordinator creates a bounded offline boundary and mandatory safety backup', () => {
	assert.match(coordinator, /compose stop -t 60 setup migrations web notifications jobs assistance/);
	assert.match(coordinator, /ops backup-dump[\s\S]*compose stop -t 90 database[\s\S]*ops backup-finalize/);
	assert.match(coordinator, /app_image_id=\$\(running_image_id web\)[\s\S]*database_image_id=\$\(running_image_id database\)/);
	assert.match(coordinator, /capture_backup pre-restore-safety 1[\s\S]*ops restore-offline/);
	assert.match(coordinator, /trap cleanup EXIT HUP INT TERM/);
	assert.match(coordinator, /compose up -d --wait \$running_before/);
	assert.doesNotMatch(coordinator, /docker compose down|(?:^|\s)-v(?:\s|$)|volume prune|system prune/m);
	assert.doesNotMatch(coordinator, /(?:cat|echo|printf)[^\n]*\$key_file|YENDA_BACKUP_(?:PASSWORD|PASSPHRASE)=/i);
});

test('backup set is completed only after encryption, hashing and full verification', () => {
	assert.match(operations, /yenda-coordinated-backup-v1/);
	assert.match(operations, /mariadb-dump[\s\S]*--single-transaction[\s\S]*--databases', 'yenda'/);
	assert.match(operations, /aes-256-gcm/);
	assert.match(operations, /PBKDF2_ITERATIONS = 600_000/);
	assert.match(operations, /yenda-secret-tree-v1', 'directories'[\s\S]*applyMetadata\(\$path, \$directory\)/);
	assert.match(operations, /hash_file\('sha256'/);
	assert.match(operations, /imageIdentities[\s\S]*schemaProfiles/);
	assert.match(operations, /writeFile\(\$draft.'\/COMPLETE'[\s\S]*verifyBackupDirectory\(\$draft[\s\S]*rename\(\$draft, \$final\)/);
	assert.match(operations, /safeRelative[\s\S]*contains traversal/);
	assert.match(operations, /disk_free_space/);
	assert.match(operations, /REPLACE YENDA INSTALLATION/);
	assert.match(operations, /YENDA_OPS_INJECT_RESTORE_FAILURE_AFTER/);
});

test('custody service is explicit, least-capability and has no Docker socket', () => {
	assert.match(dockerfile, /mariadb-client/);
	assert.match(dockerfile, /COPY docker\/ops\/yenda-ops\.php \/usr\/local\/bin\/yenda-ops/);
	assert.match(compose, /yenda-ops:[\s\S]*profiles: \[operations\][\s\S]*entrypoint: \["\/usr\/local\/bin\/yenda-ops"\]/);
	const service = compose.match(/\n  yenda-ops:[\s\S]*?\nnetworks:/)?.[0] ?? '';
	assert.match(service, /cap_drop: \[ALL\]/);
	assert.match(service, /cap_add: \[CHOWN, DAC_OVERRIDE, FOWNER\]/);
	assert.match(service, /\$\{YENDA_DATA_DIR:-\.\/yenda-data}:\/data/);
	assert.doesNotMatch(service, /docker\.sock|privileged: true/);
});

test('bootstrap supports ownership-virtualizing bind mounts without weakening installed-state refusal', () => {
	assert.match(bootstrap, /ownership_probe[\s\S]*virtualized_bind/);
	assert.match(bootstrap, /setpriv --reuid/);
	assert.match(bootstrap, /preclaim_repair_allowed[\s\S]*UNPROVISIONED\|CLAIMABLE/);
	assert.match(bootstrap, /for tree in "\$data\/database" "\$data\/media" "\$data\/publications"/);
	assert.match(bootstrap, /\.restore-transaction\.json[\s\S]*interrupted coordinated data operation/);
	assert.doesNotMatch(bootstrap, /chown\s+-R|chmod\s+-R|777/);
	assert.match(compose, /cap_add: \[CHOWN, DAC_OVERRIDE, FOWNER, SETUID, SETGID\]/);
});


