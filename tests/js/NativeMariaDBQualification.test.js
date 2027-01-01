import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtemp, mkdir, readFile, readdir, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {startDisposableMariaDB} from '../../scripts/lib/disposable-mariadb.mjs';

const repository = new URL('../../', import.meta.url);
test('native MariaDB descriptor rejects fallback, foreign sockets, links and unsafe permissions', () => {
    const result = spawnSync('php', ['tests/php/native_mariadb_isolation_contract.php'], {cwd: repository, encoding: 'utf8', timeout: 10000});
    assert.equal(result.status, 0, result.stderr || result.stdout);
    for (const [name, passed] of Object.entries(JSON.parse(result.stdout))) assert.equal(passed, true, name);
});

test('real database qualification rejects existing state before executing a database binary', async () => {
    const root = await mkdtemp(join(tmpdir(), 'yenda-mariadb-guard-'));
    try {
        await mkdir(join(root, 'mariadb'));
        await writeFile(join(root, 'mariadb/sentinel'), 'retain');
        await assert.rejects(startDisposableMariaDB(root, '/not-a-php-binary', repository), {code: 'EEXIST'});
        assert.equal(await readFile(join(root, 'mariadb/sentinel'), 'utf8'), 'retain');
    } finally { await rm(root, {recursive: true, force: true}); }
});

test('explicit integration runner cannot accept a deployment database or datadir', () => {
    for (const argument of ['--database-url=mysql://example', '--datadir=/var/lib/mysql']) {
        const result = spawnSync(process.execPath, ['scripts/test-native-background-worker-fpm.mjs', argument], {cwd: repository, encoding: 'utf8', timeout: 10000});
        assert.notEqual(result.status, 0);
        assert.match(result.stderr, /no existing database paths or DSNs are accepted/);
    }
});

test('interrupted qualification refuses before creating persistent test state', async () => {
    const root = await mkdtemp(join(tmpdir(), 'yenda-mariadb-abort-'));
    const controller = new AbortController();
    controller.abort(new Error('deliberate fixture interruption'));
    try {
        await assert.rejects(startDisposableMariaDB(root, '/not-a-php-binary', repository, controller.signal), /deliberate fixture interruption/);
        assert.deepEqual(await readdir(root), []);
    } finally { await rm(root, {recursive: true, force: true}); }
});
