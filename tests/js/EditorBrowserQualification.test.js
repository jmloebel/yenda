import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {mkdtemp, realpath, mkdir, symlink, writeFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {randomBytes} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createEditorBrowserProxy} from '../../scripts/lib/editor-browser-proxy.mjs';

test('the disposable editor gateway accepts only explicit unprivileged loopback ports', async () => {
    for (const port of [0, 80, 65536, 'localhost', '443', NaN, null]) {
        await assert.rejects(createEditorBrowserProxy({httpPort: port, websocketPort: 12345}), /loopback ports/);
        await assert.rejects(createEditorBrowserProxy({httpPort: 12345, websocketPort: port}), /loopback ports/);
    }
});

test('editor browser fixture fails closed for unsafe paths and overrides installation configuration before boot', () => {
    const result = spawnSync('php', ['tests/php/editor_browser_isolation_contract.php'], {encoding: 'utf8', timeout: 10000});
    assert.equal(result.status, 0, result.stderr || result.stdout);
    for (const [name, passed] of Object.entries(JSON.parse(result.stdout))) assert.equal(passed, true, name);
});

test('interactive editor qualification refuses installation arguments and keeps fault injection test-only', () => {
    for (const args of [['--root=/var/www/app.example.org'], ['--database-url=mysql://example'], ['--host=app.example.org'],
        ['--group-reorder', '--group-reorder'], ['--group-reorder', '--host=app.example.org'], ['--group-reorder=1']]) {
        const result = spawnSync(process.execPath, ['scripts/run-editor-browser-qualification.mjs', ...args], {encoding: 'utf8', timeout: 10000});
        assert.notEqual(result.status, 0);
        assert.match(result.stderr, /No existing root, origin, database or credentials/);
    }
    const router = readFileSync('tests/fixtures/editor-browser/router.php', 'utf8');
    assert.match(router, /isMethod\('PATCH'\)/);
    assert.match(router, /unlink\(\$fault\)/);
    assert.match(router, /503/);
    assert.match(router, /updateLightTable.*fail-next-lighttable-save/);
    assert.match(router, /getBaseElement\/14.*fail-next-text-read/);
    const fixture = readFileSync('tests/fixtures/editor-browser/state.php', 'utf8');
    assert.match(fixture, /Refusing an existing database/);
    assert.match(fixture, /phase === 'fail-next-lighttable-save'/);
    assert.match(fixture, /phase === 'fail-next-text-read'/);
    assert.match(fixture, /'lightTables' => \$tables/);
    const manifest = JSON.parse(readFileSync('package.json', 'utf8'));
    assert.equal(manifest.scripts['test:editor-browser'], 'node scripts/run-editor-browser-qualification.mjs');
});

test('fresh reorder fixtures seed two regular-Group items without changing the default scenario or reinitializing data', async () => {
    const run = promisify(execFile);
    for (const phase of ['prepare', 'prepare-group-reorder']) {
        const root = await mkdtemp(path.join(await realpath(tmpdir()), 'yenda-editor-browser-'));
        try {
            await writeFile(path.join(root,'runtime.json'), JSON.stringify({profile:'yenda-editor-browser-v1',
                origin:'http://127.0.0.1:18099', secret:randomBytes(32).toString('hex'), password:randomBytes(16).toString('hex')}), {mode:0o600});
            for (const directory of ['app','app/var','app/var/log','media','sessions']) await mkdir(path.join(root,directory), {mode:0o700});
            for (const entry of ['config','src','vendor','migrations','resources','composer.json']) await symlink(path.resolve(entry),path.join(root,'app',entry));
            const command = stage => run('php',['tests/fixtures/editor-browser/state.php',root,stage],{timeout:60000});
            await command(phase);
            const snapshot = JSON.parse((await command('snapshot')).stdout);
            const regular = snapshot.groups.find(group=>group.id===5);
            assert.equal(regular.sortorder,phase==='prepare'?'':'14,15');
            assert.deepEqual(snapshot.memberships.filter(row=>row.group_id===5).map(row=>row.contents_id),phase==='prepare'?[]:[14,15]);
            assert.deepEqual(snapshot.memberships.filter(row=>row.group_id===1).map(row=>row.contents_id),phase==='prepare'?[6,14,15,16]:[6,16]);
            assert.equal(snapshot.layers[0].opacity,0.41234567);
            assert.match(snapshot.layers[0].polygons,/0\.100000/);
            for (const retry of ['prepare','prepare-group-reorder']) await assert.rejects(command(retry),/Refusing an existing database/);
            assert.deepEqual(JSON.parse((await command('snapshot')).stdout),snapshot,'Neither initializer can replace populated fixture data.');
        } finally {
            // This exact private root was just created by this test, never supplied by an operator.
            await rm(root,{recursive:true,force:true});
        }
    }
});
