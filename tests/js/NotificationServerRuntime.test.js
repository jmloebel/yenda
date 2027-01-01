import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import test from 'node:test';

const repositoryRoot = fileURLToPath(new URL('../../', import.meta.url));
const composer = JSON.parse(await readFile(new URL('../../composer.json', import.meta.url), 'utf8'));
const commandSource = await readFile(new URL('../../src/Command/LegacyNotificationServerCommand.php', import.meta.url), 'utf8');
const serverSource = await readFile(new URL('../../src/Notification/LegacyNotificationServer.php', import.meta.url), 'utf8');

test('notification runtime uses stable Amp packages without the Ratchet development branch', () => {
	assert.equal(composer.require['amphp/websocket-server'], '^4.0');
	assert.equal(composer.require['amphp/http-server-router'], '^2.0');
	assert.equal(composer.require['ext-pcntl'], '*');
	assert.equal(composer.require['cboden/ratchet'], undefined);
	assert.doesNotMatch(commandSource + serverSource, /Ratchet|React\\EventLoop/);
});

test('notification server preserves its route contract and shuts down on service signals', () => {
	assert.match(commandSource, /new Websocket\(/);
	assert.match(commandSource, /addRoute\('GET', \$path, \$websocket\)/);
	assert.match(commandSource, /trapSignal\(\[\\SIGINT, \\SIGTERM\]\)/);
	assert.match(commandSource, /\$server->stop\(\)/);
	assert.match(serverSource, /implements WebsocketClientHandler/);
	assert.match(serverSource, /LegacyNotificationRequest::fromJson/);
	assert.match(serverSource, /MAX_REQUEST_BYTES/);
});

test('notification command compiles in the container and rejects an invalid port without binding', () => {
	let command = spawnSync('php', [
		'bin/console',
		'app:legacy-notification-server',
		'--port=0',
		'--no-interaction'
	], {
		cwd: repositoryRoot,
		encoding: 'utf8'
	});

	assert.equal(command.status, 2, command.stderr || command.stdout);
	assert.match(command.stdout + command.stderr, /between 1 and 65535/);
});
