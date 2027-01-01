import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import test from 'node:test';

import YLServiceManager from '../../public/js/YLServiceManager.js';

const repositoryRoot = fileURLToPath(new URL('../../', import.meta.url));

function managerFixture() {
	let manager = Object.create(YLServiceManager.prototype);
	manager._accountRecoveryURL = '/api/browser/account-recovery';
	manager._browserSessionCSRFToken = '';
	return manager;
}

function ajaxQueue(responses, requests) {
	return {
		ajax(options) {
			requests.push(options);
			let response = responses.shift();
			let request = {
				done(callback) { if ( response.ok ) queueMicrotask(() => callback(response.data)); return request; },
				fail(callback) { if ( !response.ok ) queueMicrotask(() => callback(response.error)); return request; }
			};
			return request;
		}
	};
}

test('recovery API is generic, one-time, revokes sessions, and exposes only sysop-safe audit evidence', () => {
	let command = spawnSync('php', ['tests/php/account_recovery_contract.php'], {
		cwd: repositoryRoot,
		encoding: 'utf8'
	});
	assert.equal(command.status, 0, command.stderr || command.stdout);
	let result = JSON.parse(command.stdout);
	assert.deepEqual(result.capability, {
		status: 200,
		available: true,
		expiresInSeconds: 1800,
		minimumPasswordLength: 6,
		csrfLength: 64,
		noStore: true
	});
	assert.equal(result.missingCsrf, 403);
	assert.deepEqual(result.genericRequests.unknown, result.genericRequests.known);
	assert.deepEqual(result.genericRequests.known, {status: 202, body: {status: 'accepted'}});
	assert.deepEqual(result.genericRequests.limited, Array(4).fill({status: 202, body: {status: 'accepted'}}));
	assert.equal(result.reset.status, 200);
	assert.deepEqual(result.reset.body, {status: 'password_changed'});
	assert.equal(result.reset.secondStatus, 400);
	assert.equal(result.reset.sessionAuthenticated, false);
	assert.ok(Number.isInteger(result.reset.notificationBefore));
	assert.equal(result.reset.notificationAfter, null);
	assert.equal(result.reset.oldPasswordStatus, 401);
	assert.equal(result.reset.newPasswordStatus, 200);
	assert.equal(result.audit.userStatus, 403);
	assert.equal(result.audit.sysopStatus, 200);
	assert.equal(result.audit.available, true);
	assert.ok(result.audit.actions.includes('password_recovered'));
	assert.equal(result.audit.containsSensitiveField, false);
	assert.equal(result.sysopRecovery.userStatus, 403);
	assert.equal(result.sysopRecovery.triggerStatus, 200);
	assert.deepEqual(result.sysopRecovery.triggerBodyKeys.sort(), ['expiresAt', 'status']);
	assert.equal(result.sysopRecovery.overviewStatus, 200);
	assert.equal(result.sysopRecovery.available, true);
	assert.equal(result.sysopRecovery.item.status, 'active');
	assert.equal(result.sysopRecovery.item.requestedBy, 'sysop');
	assert.match(result.sysopRecovery.item.expiresAt, /^\d{4}-\d{2}-\d{2}T/);
	assert.deepEqual(result.sysopRecovery.limitedStatuses, [200, 200, 429]);
	assert.ok(Number(result.sysopRecovery.limitedRetryAfter) > 0);
	assert.equal(result.sysopRecovery.completedStatus, 'completed');
	assert.equal(result.sysopRecovery.messageCount, 4);
	assert.equal(result.sysopRecovery.messageExplainsSysop, true);
	assert.equal(result.sysopRecovery.containsSensitiveField, false);
});

test('browser recovery sends credentials only in JSON bodies with CSRF protection', async (context) => {
	let previousJQuery = globalThis.jQuery;
	context.after(() => {
		if ( previousJQuery === undefined ) delete globalThis.jQuery;
		else globalThis.jQuery = previousJQuery;
	});
	let requests = [];
	globalThis.jQuery = ajaxQueue([
		{ok: true, data: {available: true, csrfToken: 'recovery-csrf', expiresInSeconds: 1800, minimumPasswordLength: 6}},
		{ok: true, data: {status: 'accepted'}},
		{ok: true, data: {status: 'password_changed'}}
	], requests);
	let manager = managerFixture();
	assert.deepEqual(await manager.getAccountRecoveryCapability(), {available: true, expiresInSeconds: 1800, minimumPasswordLength: 6});
	assert.equal(await manager.requestAccountRecovery('alice'), true);
	assert.equal(await manager.resetAccountPassword('a'.repeat(43), 'new-secret'), true);
	assert.equal(requests[1].headers['X-Yenda-CSRF-Token'], 'recovery-csrf');
	assert.equal(requests[2].headers['X-Yenda-CSRF-Token'], 'recovery-csrf');
	assert.equal(requests[2].url, '/api/browser/account-recovery/reset');
	assert.doesNotMatch(requests[2].url, /a{43}|new-secret/);
	assert.deepEqual(JSON.parse(requests[2].data), {token: 'a'.repeat(43), password: 'new-secret'});
});

test('recovery journey is localized, accessible, debug-compatible, and visible only when configured', () => {
	let dialog = readFileSync(repositoryRoot + 'public/js/gui/AccountRecoveryDialog.js', 'utf8');
	let login = readFileSync(repositoryRoot + 'public/js/gui/LoginDialog.js', 'utf8');
	let startup = readFileSync(repositoryRoot + 'public/js/YLEditor.js', 'utf8');
	let localization = readFileSync(repositoryRoot + 'public/js/util/Localization.js', 'utf8');
	let sysop = readFileSync(repositoryRoot + 'public/sysop/app.js', 'utf8');
	let recoveryService = readFileSync(repositoryRoot + 'src/Security/AccountRecoveryService.php', 'utf8');
	let environment = readFileSync(repositoryRoot + '.env', 'utf8');
	assert.match(dialog, /aria-labelledby="yenda-recovery-title"/);
	assert.match(dialog, /autocomplete="new-password"/);
	assert.match(dialog, /reportValidity\(\)/);
	assert.match(login, /setRecoveryAvailable\(available\)/);
	assert.match(login, /!this\._reauthentication/);
	assert.match(startup, /\^#recovery=.*\{43\}/);
	assert.match(startup, /history\.replaceState/);
	assert.match(startup, /if \( recoveryToken \)[\s\S]*else if \( debugAutoLogin \)/);
	for ( let key of ['recovery.request.accepted', 'recovery.reset.success', 'recovery.failure.invalid'] ) {
		assert.equal(localization.split(`'${key}'`).length - 1, 2);
	}
	assert.match(sysop, /data-tab="security"/);
	assert.match(sysop, /requestUserAccountRecovery\(user\.id\)/);
	assert.match(sysop, /Reset-Link senden/);
	assert.match(sysop, /Über „Passwort vergessen“/);
	assert.match(sysop, /Es werden keine Kennwörter, Codes, Links, E-Mail-Adressen oder IP-Adressen gespeichert/);
	assert.match(recoveryService, /YENDA_ACCOUNT_RECOVERY_ENABLED/);
	assert.match(recoveryService, /\^null:/);
	assert.match(environment, /YENDA_ACCOUNT_RECOVERY_ENABLED=0/);
	assert.match(environment, /MAILER_DSN=null:\/\/null/);
});


