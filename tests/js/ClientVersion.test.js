import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import test from 'node:test';

import {CLIENT_BUILD, CLIENT_VERSION, getClientVersionLabel} from '../../public/js/util/ClientVersion.js';

const repositoryRoot = fileURLToPath(new URL('../../', import.meta.url));

test('login displays the canonical client version at its bottom-right edge', () => {
	let login = readFileSync(repositoryRoot + 'public/js/gui/LoginDialog.js', 'utf8');
	let startup = readFileSync(repositoryRoot + 'public/js/YLEditor.js', 'utf8');
	let stylesheet = readFileSync(repositoryRoot + 'public/css/yleditor.css', 'utf8');

	assert.match(CLIENT_VERSION, /^\d+\.\d+\.\d+$/);
	assert.equal(getClientVersionLabel(), `v${CLIENT_VERSION} · Build ${CLIENT_BUILD}`);
	assert.match(login, /class="login-client-version"/);
	assert.match(login, /login\.clientVersion/);
	assert.match(startup, /clientVersion: CLIENT_VERSION/);
	assert.match(startup, /clientBuild: CLIENT_BUILD/);
	assert.match(stylesheet, /\.login-client-version \{[^}]*position: absolute/s);
	assert.match(stylesheet, /\.login-client-version \{[^}]*right: 1\.15rem/s);
	assert.match(stylesheet, /\.login-client-version \{[^}]*bottom: 0\.48rem/s);
});

test('client build advances independently of private or public history length', () => {
	assert.ok(Number.isSafeInteger(CLIENT_BUILD) && CLIENT_BUILD > 0);
	let head = spawnSync('git', ['show', 'HEAD:public/js/util/ClientVersion.js'], {
		cwd: repositoryRoot,
		encoding: 'utf8'
	});
	if ( head.status !== 0 ) return; // Source archive without Git metadata.

	let status = spawnSync('git', ['status', '--porcelain', '--untracked-files=no'], {
		cwd: repositoryRoot,
		encoding: 'utf8'
	});
	assert.equal(status.status, 0, status.stderr);

	if (status.stdout.trim()) {
		assert.ok(CLIENT_BUILD > Number(head.stdout.match(/CLIENT_BUILD = (\d+)/)[1]), 'Advance the build for this pending change.');
	} else {
		let parent = spawnSync('git', ['show', 'HEAD^:public/js/util/ClientVersion.js'], {cwd: repositoryRoot, encoding: 'utf8'});
		if (parent.status === 0) assert.ok(CLIENT_BUILD > Number(parent.stdout.match(/CLIENT_BUILD = (\d+)/)[1]), 'Each change commit advances the build.');
		// A reviewed public root commit legitimately has no private ancestors.
	}
});
