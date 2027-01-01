import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import test from 'node:test';

import YLServiceManager from '../../public/js/YLServiceManager.js';

const repositoryRoot = fileURLToPath(new URL('../../', import.meta.url));

function ajaxQueue(responses, captured) {
	return {
		ajax(options) {
			captured.push(options);
			let response = responses.shift() || {ok: false, error: {status: 500}};
			let request = {
				done(callback) {
					if ( response.ok ) queueMicrotask(() => callback(response.data, 'success', request));
					return request;
				},
				fail(callback) {
					if ( !response.ok ) queueMicrotask(() => callback(response.error));
					return request;
				}
			};
			return request;
		}
	};
}

function managerFixture() {
	let manager = Object.create(YLServiceManager.prototype);
	manager._serverURL = '/api/legacy/';
	manager._browserSessionURL = '/api/browser/session';
	manager._browserMfaURL = '/api/browser/mfa';
	manager._browserSessionActive = false;
	manager._browserSessionCSRFToken = '';
	manager._browserNotificationToken = '';
	manager._pendingMfaChallenge = null;
	manager._pendingMfaContext = null;
	manager._logoutPromise = null;
	manager._username = '';
	manager._password = '';
	manager._state = 0;
	manager._role = null;
	manager._curUser = null;
	manager._lastAuthenticationFailure = null;
	manager._reauthenticationRequired = false;
	manager._reauthenticationUsername = '';
	manager._authenticationRequestGuard = null;
	manager._project = null;
	manager._projects = null;
	manager._projectRoles = new Map();
	manager._systemUsers = null;
	manager._projectUsers = new Map();
	manager._projectUserRoles = new Map();
	manager._notificationQueue = [];
	manager._notificationSocket = null;
	return manager;
}

test('real MFA HTTP contract is encrypted, replay-safe, recoverable, audited, and Java compatible', () => {
	let command = spawnSync('php', ['tests/php/browser_mfa_contract.php'], {
		cwd: repositoryRoot,
		encoding: 'utf8'
	});
	assert.equal(command.status, 0, command.stderr || command.stdout);
	let result = JSON.parse(command.stdout);

	assert.deepEqual(result.initialLogin, {status: 200, mode: 'session'});
	assert.deepEqual(result.statusBefore, {available: true, enabled: false, enrolledAt: null, recoveryCodesRemaining: 0});
	assert.equal(result.enrollment.beginStatus, 201);
	assert.equal(result.enrollment.confirmStatus, 200);
	assert.equal(result.enrollment.secretLength, 32);
	assert.equal(result.enrollment.qrIsInlineSvg, true);
	assert.equal(result.enrollment.uriHasExpectedContract, true);
	assert.equal(result.enrollment.recoveryCodeCount, 10);
	assert.equal(result.enrollment.recoveryCodeShape, 10);
	assert.equal(result.enrollment.oldSessionAuthenticated, false);
	assert.equal(result.enrollment.enabledStatus.enabled, true);
	assert.equal(result.enrollment.enabledStatus.recoveryCodesRemaining, 10);
	assert.equal(result.enrollment.recordEncrypted, true);
	assert.deepEqual(result.challenge, {
		loginStatus: 202,
		mode: 'mfa-challenge',
		passwordResponseHasNoUser: true,
		totpStatus: 200,
		recoveryStatus: 200,
		reusedRecoveryStatus: 401,
		exhaustedError: 'mfa_challenge_expired'
	});
	assert.equal(result.management.regenerateStatus, 200);
	assert.equal(result.management.replacementCodeCount, 10);
	assert.equal(result.management.disableStatus, 200);
	assert.equal(result.management.statusAfterDisable.enabled, false);
	assert.equal(result.compatibility.javaBasicStatus, 200);
	assert.deepEqual(result.sysop, {
		ordinaryUserStatus: 403,
		listStatus: 200,
		listedEnabled: true,
		wrongConfirmationStatus: 400,
		resetStatus: 200,
		passwordOnlyAfterReset: 200,
		deletedUserStatus: 200,
		deletedUserMfaPurged: true
	});
	for ( let action of ['mfa_enabled', 'mfa_recovery_code_used', 'mfa_recovery_codes_regenerated', 'mfa_disabled', 'mfa_sysop_reset'] ) {
		assert.ok(result.audit.actions.includes(action), `Missing audit action ${action}`);
	}
	assert.equal(result.audit.containsSensitiveField, false);
});

test('browser login pauses at MFA without retaining the password and submits only the challenge credential', async (context) => {
	let previousJQuery = globalThis.jQuery;
	context.after(() => {
		if ( previousJQuery === undefined ) delete globalThis.jQuery;
		else globalThis.jQuery = previousJQuery;
	});
	let requests = [];
	globalThis.jQuery = ajaxQueue([
		{ok: true, data: {authenticated: false, csrfToken: 'anonymous-csrf'}},
		{ok: true, data: {
			authenticated: false,
			mfaRequired: true,
			challengeId: 'a'.repeat(32),
			expiresAt: 123456,
			csrfToken: 'challenge-csrf',
			methods: ['totp', 'recovery_code']
		}},
		{ok: true, data: {
			authenticated: true,
			user: {id: 7, userName: 'alice', firstName: 'Alice', lastName: 'A', email: 'alice@example.test'},
			csrfToken: 'session-csrf',
			notificationToken: 'notification-token'
		}}
	], requests);

	let manager = managerFixture();
	assert.equal(await manager.login('alice', 'one-use-password'), false);
	assert.equal(manager.hasPendingMfaChallenge(), true);
	assert.equal(manager._password, '');
	assert.equal(manager._username, '');
	assert.deepEqual(manager.getPendingMfaChallenge(), {
		challengeId: 'a'.repeat(32), expiresAt: 123456, username: 'alice'
	});
	let completed = await manager.completeMfaChallenge('123456');
	assert.equal(completed.success, true);
	assert.equal(manager.hasPendingMfaChallenge(), false);
	assert.equal(manager._password, '');
	assert.equal(manager.getCurrentUser().userName, 'alice');
	assert.equal(manager.isBrowserSessionActive(), true);
	assert.equal(requests[1].headers['X-Yenda-CSRF-Token'], 'anonymous-csrf');
	assert.deepEqual(JSON.parse(requests[2].data), {challengeId: 'a'.repeat(32), credential: '123456'});
	assert.equal(requests[2].url, '/api/browser/session/mfa');
	assert.doesNotMatch(requests[2].url, /one-use-password|123456/);
});

test('MFA management uses authenticated JSON mutations and rotates the browser session credentials', async (context) => {
	let previousJQuery = globalThis.jQuery;
	context.after(() => {
		if ( previousJQuery === undefined ) delete globalThis.jQuery;
		else globalThis.jQuery = previousJQuery;
	});
	let requests = [];
	globalThis.jQuery = ajaxQueue([
		{ok: true, data: {available: true, enabled: false, recoveryCodesRemaining: 0}},
		{ok: true, data: {enrollmentId: 'b'.repeat(32), secret: 'A'.repeat(32), qrDataUri: 'data:image/svg+xml;base64,PHN2Zz4=', otpauthUri: 'otpauth://totp/Yenda'}},
		{ok: true, data: {status: 'enabled', recoveryCodes: ['AAAAA-BBBBB'], session: {csrfToken: 'rotated-csrf', notificationToken: 'rotated-notification'}}}
	], requests);

	let manager = managerFixture();
	manager._browserSessionActive = true;
	manager._browserSessionCSRFToken = 'original-csrf';
	manager._browserNotificationToken = 'original-notification';
	assert.equal((await manager.getBrowserMfaStatus()).enabled, false);
	await manager.beginBrowserMfaEnrollment('current-password');
	let result = await manager.confirmBrowserMfaEnrollment('b'.repeat(32), '654321');
	assert.equal(result.status, 'enabled');
	assert.equal(manager._browserSessionCSRFToken, 'rotated-csrf');
	assert.equal(manager._browserNotificationToken, 'rotated-notification');
	for ( let request of requests ) assert.doesNotMatch(request.url, /current-password|654321|b{32}/);
	assert.deepEqual(JSON.parse(requests[1].data), {password: 'current-password'});
	assert.deepEqual(JSON.parse(requests[2].data), {enrollmentId: 'b'.repeat(32), code: '654321'});
	assert.equal(requests[1].headers['X-Yenda-CSRF-Token'], 'original-csrf');
});

test('localized MFA UI, sysop fallback, and deployment controls form one production workflow', () => {
	let dialog = readFileSync(repositoryRoot + 'public/js/gui/BrowserMfaDialog.js', 'utf8');
	let login = readFileSync(repositoryRoot + 'public/js/gui/LoginDialog.js', 'utf8');
	let shell = readFileSync(repositoryRoot + 'public/js/gui/YLEditorGUI.js', 'utf8');
	let profile = readFileSync(repositoryRoot + 'public/js/gui/perspective/YLUserPerspective.js', 'utf8');
	let localization = readFileSync(repositoryRoot + 'public/js/util/Localization.js', 'utf8');
	let sysop = readFileSync(repositoryRoot + 'public/sysop/app.js', 'utf8');
	let environment = readFileSync(repositoryRoot + '.env', 'utf8');
	
	
	
	let composer = readFileSync(repositoryRoot + 'composer.json', 'utf8');

	assert.match(login, /autocomplete="one-time-code"/);
	assert.match(login, /login-mfa-cancel/);
	assert.match(dialog, /backdrop: 'static', keyboard: false/);
	assert.match(dialog, /autocomplete="current-password"/);
	assert.match(dialog, /mfa-recovery-warning/);
	assert.match(dialog, /mfa-acknowledge/);
	assert.match(dialog, /yenda-recovery-codes\.txt/);
	assert.doesNotMatch(dialog, /localStorage|sessionStorage/);
	assert.match(profile, /new BrowserMfaDialog\(\)/);
	assert.match(profile, /profile\.mfa\.enabledStatus/);
	assert.match(shell, /mfaAutoSelectProject/);
	assert.match(shell, /startDevelopmentSession[\s\S]*hasPendingMfaChallenge/);
	assert.match(sysop, /2FA zurücksetzen/);
	assert.match(sysop, /manager\.hasPendingMfaChallenge\(\)/);
	assert.match(sysop, /manager\.completeMfaChallenge\(form\.elements\.mfa\.value\)/);
	assert.match(sysop, /autocomplete="one-time-code"/);
	assert.match(sysop, /form\.elements\.confirmation\.value !== String\(user\.userName\)/);
	assert.match(sysop, /manager\.resetUserBrowserMfa/);
	for ( let key of ['login.mfa.title', 'login.mfa.expired', 'profile.mfa.recovery.acknowledge', 'profile.mfa.error.unavailable'] ) {
		assert.equal(localization.split(`'${key}'`).length - 1, 2, `Missing bilingual key ${key}`);
	}
	assert.match(environment, /YENDA_BROWSER_MFA_ENABLED=0/);
	assert.match(environment, /YENDA_BROWSER_MFA_ENCRYPTION_KEY=\n/);
	
	
	
	assert.equal(JSON.parse(composer).require['endroid/qr-code'], '^6.0');
});
