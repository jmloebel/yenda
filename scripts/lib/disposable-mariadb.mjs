import {spawn} from 'node:child_process';
import {chmod, mkdir, readFile, writeFile} from 'node:fs/promises';
import {randomBytes} from 'node:crypto';
import path from 'node:path';

// No DSN, host, existing datadir or credentials are accepted from the caller.
// This helper owns only a fresh runner-created directory and child process.
export async function startDisposableMariaDB(root, php, repository, signal) {
	signal?.throwIfAborted();
	const directory = path.join(root, 'mariadb');
	const socket = path.join(root, 'db.sock');
	await mkdir(directory, {mode: 0o700}); // Existing state is an error, never reused.
	await chmod(root, 0o700);
	await writeFile(path.join(root, 'database.json'), JSON.stringify({
		profile: 'yenda-disposable-mariadb-v1', socket, directory,
		password: randomBytes(24).toString('hex'),
	}), {mode: 0o600, flag: 'wx'});
	const run = (command, args, timeout = 60000) => new Promise((resolve, reject) => {
		const child = spawn(command, args, {cwd: repository, signal, stdio: ['ignore', 'pipe', 'pipe']});
		let output = '', error;
		for (const stream of [child.stdout, child.stderr]) stream.on('data', bytes => { output = (output + bytes).slice(-16384); });
		const timer = setTimeout(() => child.kill('SIGKILL'), timeout);
		child.on('error', value => { error = value; });
		child.on('close', code => {
			clearTimeout(timer);
			if (error) reject(error);
			else if (code === 0) resolve(output);
			else reject(new Error(`Disposable MariaDB command failed (${code}): ${output}`));
		});
	});
	await run(process.env.YENDA_TEST_MARIADB_INSTALL_BINARY || 'mariadb-install-db', [
		'--no-defaults', `--datadir=${directory}`, '--auth-root-authentication-method=normal', '--skip-test-db', '--skip-name-resolve',
	]);
	let server;
	async function start() {
		signal?.throwIfAborted();
		server = spawn(process.env.YENDA_TEST_MARIADB_BINARY || 'mariadbd', [
			'--no-defaults', `--datadir=${directory}`, `--socket=${socket}`, `--pid-file=${root}/db.pid`,
			`--log-error=${root}/db.log`, '--skip-networking', '--skip-log-bin', '--innodb-buffer-pool-size=64M', '--max-connections=16',
		], {cwd: repository, stdio: ['ignore', 'ignore', 'ignore']});
		let error;
		server.on('error', value => { error = value; });
		const deadline = Date.now() + 20000;
		while (Date.now() < deadline) {
			signal?.throwIfAborted();
			if (error) throw error;
			if (server.exitCode !== null) throw new Error('Isolated MariaDB failed to start: ' + await readFile(path.join(root, 'db.log'), 'utf8').catch(() => 'no log'));
			try { await run(php, ['tests/fixtures/native-worker/mariadb.php', root, 'ping'], 3000); return; } catch {}
			await new Promise(resolve => setTimeout(resolve, 100));
		}
		throw new Error('Isolated MariaDB startup timed out.');
	}
	async function stop() {
		if (!server?.pid || server.exitCode !== null || server.signalCode !== null) return;
		await new Promise(resolve => {
			const timer = setTimeout(() => server.kill('SIGKILL'), 5000);
			server.once('exit', () => { clearTimeout(timer); resolve(); });
			server.kill('SIGTERM');
		});
	}
	try { await start(); } catch (error) { await stop(); throw error; }
	return {stop, start, run: phase => run(php, ['tests/fixtures/native-worker/mariadb.php', root, phase])};
}
