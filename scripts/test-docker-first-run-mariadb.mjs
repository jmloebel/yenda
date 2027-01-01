#!/usr/bin/env node
import {spawn} from 'node:child_process';
import {mkdtemp, realpath, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {startDisposableMariaDB} from './lib/disposable-mariadb.mjs';

const native = process.argv.length === 3 && process.argv[2] === '--native-install';
if (process.argv.length !== 2 && !native) throw new Error('No existing directory or DSN is accepted; only --native-install is supported.');
if (process.getuid?.() === 0) throw new Error('Run as a non-root developer, never with sudo.');
const repository = fileURLToPath(new URL('../', import.meta.url));
const root = await mkdtemp(path.join(await realpath(tmpdir()), 'yenda-native-worker-'));
const interruption = new AbortController();
const interrupt = () => interruption.abort();
process.on('SIGINT', interrupt); process.on('SIGTERM', interrupt);
let database;
try {
    database = await startDisposableMariaDB(root, 'php', repository, interruption.signal);
    const result = await new Promise((resolve, reject) => {
        const child = spawn('php', [native ? 'tests/php/native_installation_contract.php' : 'tests/php/docker_first_run_mariadb_contract.php', root], {
            cwd: repository, signal: interruption.signal, stdio: ['ignore', 'pipe', 'pipe'],
        });
        let output = '', error = '';
        child.stdout.on('data', data => output += data);
        child.stderr.on('data', data => error += data);
        child.on('error', reject);
        const timer = setTimeout(() => child.kill('SIGKILL'), 120000);
        child.on('close', code => {
            clearTimeout(timer);
            if (code !== 0) reject(new Error(`First-run qualification failed (${code}): ${error}\n${output}`));
            else resolve(JSON.parse(output));
        });
    });
    console.log(JSON.stringify(result));
    if (Object.values(result.checks).some(passed => passed !== true)) process.exitCode = 1;
} finally {
    await database?.stop();
    await rm(root, {recursive: true, force: true});
    process.off('SIGINT', interrupt); process.off('SIGTERM', interrupt);
}
