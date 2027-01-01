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
	manager._browserPasskeyURL = '/api/browser/passkeys';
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

function installPasskeyBrowser(context, credentialJSON={}) {
	let descriptors = {
		window: Object.getOwnPropertyDescriptor(globalThis, 'window'),
		navigator: Object.getOwnPropertyDescriptor(globalThis, 'navigator'),
		PublicKeyCredential: Object.getOwnPropertyDescriptor(globalThis, 'PublicKeyCredential')
	};
	class TestPublicKeyCredential {
		toJSON() {
			return {
				id: 'credential-id',
				rawId: 'Y3JlZGVudGlhbC1pZA',
				type: 'public-key',
				response: credentialJSON
			};
		}
	}
	TestPublicKeyCredential.parseRequestOptionsFromJSON = (options) => ({...options, parsed: true});
	TestPublicKeyCredential.parseCreationOptionsFromJSON = (options) => ({...options, parsed: true});
	Object.defineProperty(globalThis, 'window', {configurable: true, value: {isSecureContext: true}});
	Object.defineProperty(globalThis, 'navigator', {configurable: true, value: {
		credentials: {
			get: async ({publicKey}) => {
				assert.equal(publicKey.parsed, true);
				return new TestPublicKeyCredential();
			},
			create: async ({publicKey}) => {
				assert.equal(publicKey.parsed, true);
				return new TestPublicKeyCredential();
			}
		}
	}});
	Object.defineProperty(globalThis, 'PublicKeyCredential', {configurable: true, value: TestPublicKeyCredential});
	context.after(() => {
		for ( let [name, descriptor] of Object.entries(descriptors) ) {
			if ( descriptor ) Object.defineProperty(globalThis, name, descriptor);
			else delete globalThis[name];
		}
	});
}

test('passkey HTTP contract is encrypted, origin-bound, one-time, recoverable, and Java compatible', () => {
	let command = spawnSync('php', ['tests/php/browser_passkey_contract.php'], {
		cwd: repositoryRoot,
		encoding: 'utf8'
	});
	assert.equal(command.status, 0, command.stderr || command.stdout);
	let result = JSON.parse(command.stdout);
	assert.deepEqual(result.capability, {available: true, statusAvailable: true, credentialsBefore: 0});
	assert.deepEqual(result.registration, {
		wrongPasswordStatus: 403,
		optionsStatus: 201,
		residentKey: 'required',
		userVerification: 'required',
		attestation: 'none',
		credentialCount: 1,
		credentialName: 'Office Mac',
		encryptedAtRest: true,
		lookupMatchesUser: true,
		duplicateRejected: true,
		survivesUsernameChange: true
	});
	assert.deepEqual(result.authentication, {
		optionsStatus: 201,
		allowCredentialsEmpty: true,
		userVerification: 'required',
		malformedStatus: 401,
		replayedStatus: 401
	});
	assert.deepEqual(result.sysop, {
		listStatus: 200,
		listedCredentialCount: 1,
		wrongConfirmationStatus: 400,
		resetStatus: 200,
		revokedSessionAuthenticated: false
	});
	assert.equal(result.compatibility.javaBasicStatus, 200);
	assert.deepEqual(result.configuration, {
		invalidOriginFailsReadiness: true,
		invalidOriginUnavailable: true
	});
});

test('passwordless login uses the browser authenticator and confirms the rotated cookie session', async (context) => {
	installPasskeyBrowser(context, {authenticatorData: 'YXV0aA', clientDataJSON: 'Y2xpZW50', signature: 'c2ln'});
	let previousJQuery = globalThis.jQuery;
	context.after(() => {
		if ( previousJQuery === undefined ) delete globalThis.jQuery;
		else globalThis.jQuery = previousJQuery;
	});
	let requests = [];
	let sessionPayload = {
		authenticated: true,
		user: {id: 7, userName: 'alice', firstName: 'Alice', lastName: 'A', email: 'alice@example.test'},
		csrfToken: 'rotated-csrf',
		notificationToken: 'notification-token',
		passkeysAvailable: true
	};
	globalThis.jQuery = ajaxQueue([
		{ok: true, data: {authenticated: false, csrfToken: 'anonymous-csrf', passkeysAvailable: true}},
		{ok: true, data: {ceremonyId: 'a'.repeat(43), publicKey: {challenge: 'Y2hhbGxlbmdl'}}},
		{ok: true, data: sessionPayload},
		{ok: true, data: {...sessionPayload, csrfToken: 'confirmed-csrf'}}
	], requests);

	let manager = managerFixture();
	let result = await manager.loginWithPasskey();
	assert.deepEqual(result, {success: true, reason: ''});
	assert.equal(manager.getCurrentUser().userName, 'alice');
	assert.equal(manager.isBrowserSessionActive(), true);
	assert.equal(manager._browserSessionCSRFToken, 'confirmed-csrf');
	assert.deepEqual(requests.map((request) => [request.type, request.url]), [
		['GET', '/api/browser/session'],
		['POST', '/api/browser/session/passkey/options'],
		['POST', '/api/browser/session/passkey'],
		['GET', '/api/browser/session']
	]);
	assert.equal(requests[1].headers['X-Yenda-CSRF-Token'], 'anonymous-csrf');
	assert.equal(requests[2].headers['X-Yenda-CSRF-Token'], 'anonymous-csrf');
	assert.doesNotMatch(JSON.stringify(requests), /password|Authorization/i);
	assert.equal(JSON.parse(requests[2].data).credential.rawId, 'Y3JlZGVudGlhbC1pZA');
});

test('passkey management reauthenticates, names credentials, and rotates session credentials', async (context) => {
	installPasskeyBrowser(context, {attestationObject: 'YXR0ZXN0YXRpb24', clientDataJSON: 'Y2xpZW50'});
	let previousJQuery = globalThis.jQuery;
	context.after(() => {
		if ( previousJQuery === undefined ) delete globalThis.jQuery;
		else globalThis.jQuery = previousJQuery;
	});
	let requests = [];
	globalThis.jQuery = ajaxQueue([
		{ok: true, data: {ceremonyId: 'b'.repeat(43), publicKey: {challenge: 'Y2hhbGxlbmdl', user: {id: 'dXNlcg'}}}},
		{ok: true, data: {status: 'registered', session: {csrfToken: 'rotated-csrf', notificationToken: 'rotated-token'}}},
		{ok: true, data: {status: 'removed', session: {csrfToken: 'removed-csrf', notificationToken: 'removed-token'}}}
	], requests);
	let manager = managerFixture();
	manager._browserSessionActive = true;
	manager._browserSessionCSRFToken = 'original-csrf';
	manager._browserNotificationToken = 'original-token';

	await manager.registerBrowserPasskey('Office Mac', 'current-password');
	assert.equal(manager._browserSessionCSRFToken, 'rotated-csrf');
	await manager.removeBrowserPasskey('credential-public-id', 'current-password');
	assert.equal(manager._browserSessionCSRFToken, 'removed-csrf');
	assert.deepEqual(JSON.parse(requests[0].data), {name: 'Office Mac', password: 'current-password'});
	assert.equal(JSON.parse(requests[1].data).ceremonyId, 'b'.repeat(43));
	assert.deepEqual(JSON.parse(requests[2].data), {credentialId: 'credential-public-id', password: 'current-password'});
	for ( let request of requests ) assert.doesNotMatch(request.url, /current-password|credential-public-id/);
});

test('passkey UI, sysop reset, deployment persistence, and localization form one production workflow', () => {
	let client = readFileSync(repositoryRoot + 'public/js/util/PasskeyClient.js', 'utf8');
	let dialog = readFileSync(repositoryRoot + 'public/js/gui/BrowserPasskeyDialog.js', 'utf8');
	let login = readFileSync(repositoryRoot + 'public/js/gui/LoginDialog.js', 'utf8');
	let shell = readFileSync(repositoryRoot + 'public/js/gui/YLEditorGUI.js', 'utf8');
	let profile = readFileSync(repositoryRoot + 'public/js/gui/perspective/YLUserPerspective.js', 'utf8');
	let localization = readFileSync(repositoryRoot + 'public/js/util/Localization.js', 'utf8');
	let sysop = readFileSync(repositoryRoot + 'public/sysop/app.js', 'utf8');
	let environment = readFileSync(repositoryRoot + '.env', 'utf8');
	let sessionController = readFileSync(repositoryRoot + 'src/Controller/BrowserSessionController.php', 'utf8');
	let passkeyStore = readFileSync(repositoryRoot + 'src/Security/BrowserPasskeyStore.php', 'utf8');
	
	
	let composer = JSON.parse(readFileSync(repositoryRoot + 'composer.json', 'utf8'));

	assert.match(client, /window\.isSecureContext === true/);
	assert.match(client, /parseCreationOptionsFromJSON/);
	assert.match(client, /parseRequestOptionsFromJSON/);
	assert.match(dialog, /backdrop: 'static', keyboard: false/);
	assert.match(dialog, /autocomplete="current-password"/);
	assert.match(dialog, /credential\.backedUp/);
	assert.doesNotMatch(dialog, /localStorage|sessionStorage/);
	assert.match(login, /fa-fingerprint/);
	assert.match(login, /setPasskeyAvailable/);
	assert.match(shell, /loginWithPasskey/);
	assert.match(shell, /reauthenticateWithPasskey/);
	assert.match(sessionController, /verifyAndUpdateAuthentication/);
	assert.match(passkeyStore, /withLock\(\$user->getId\(\), LOCK_EX/);
	assert.match(profile, /new BrowserPasskeyDialog\(\)/);
	assert.match(profile, /user-mfa-status user-totp-status/);
	assert.match(profile, /find\('\.user-totp-status'\)/);
	assert.match(profile, /user-mfa-status user-passkey-status/);
	assert.match(sysop, /manager\.resetUserBrowserPasskeys/);
	assert.match(sysop, /form\.elements\.confirmation\.value !== String\(user\.userName\)/);
	for ( let key of ['login.passkey.submit', 'profile.passkeys.description', 'profile.passkeys.error.rateLimited'] ) {
		assert.equal(localization.split(`'${key}'`).length - 1, 2, `Missing bilingual key ${key}`);
	}
	assert.match(environment, /YENDA_PASSKEYS_ENABLED=0/);
	assert.match(environment, /YENDA_PASSKEY_ALLOWED_ORIGINS=/);
	
	
	assert.equal(composer.require['web-auth/webauthn-lib'], '^5.3');
});
