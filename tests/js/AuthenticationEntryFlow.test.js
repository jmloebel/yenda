import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import test from 'node:test';

import YLServiceManager from '../../public/js/YLServiceManager.js';
import AuthenticationRequestGuard, {isAuthenticationRejection} from '../../public/js/util/AuthenticationRequestGuard.js';
import {
	AUTHENTICATION_FAILURE_KINDS,
	getAuthenticationFailureMessage,
	normalizeAuthenticationFailure
} from '../../public/js/util/AuthenticationFeedback.js';
import {getDebugAutoLogin, isLoopbackHostname} from '../../public/js/util/DevelopmentEntry.js';

const repositoryRoot = fileURLToPath(new URL('../../', import.meta.url));

test('authentication failures produce actionable and non-sensitive login feedback', () => {
	let credentials = normalizeAuthenticationFailure({status: 401, responseText: 'internal details'});
	let rateLimited = normalizeAuthenticationFailure({status: 429, responseText: 'internal details'});
	let network = normalizeAuthenticationFailure({status: 0});
	let server = normalizeAuthenticationFailure({status: 503});

	assert.deepEqual(credentials, {kind: AUTHENTICATION_FAILURE_KINDS.CREDENTIALS, status: 401});
	assert.deepEqual(rateLimited, {kind: AUTHENTICATION_FAILURE_KINDS.RATE_LIMITED, status: 429});
	assert.equal(network.kind, AUTHENTICATION_FAILURE_KINDS.NETWORK);
	assert.equal(server.kind, AUTHENTICATION_FAILURE_KINDS.SERVER);
	assert.match(getAuthenticationFailureMessage(credentials), /Benutzername oder Passwort/);
	assert.match(getAuthenticationFailureMessage(rateLimited), /15 Minuten/);
	assert.match(getAuthenticationFailureMessage(network), /nicht erreichbar/);
	assert.doesNotMatch(getAuthenticationFailureMessage(server), /internal details/);
});

test('failed credentials are rate limited per client and identity without penalizing other users', () => {
	let command = spawnSync('php', ['tests/php/authentication_rate_limiter.php'], {
		cwd: repositoryRoot,
		encoding: 'utf8'
	});

	assert.equal(command.status, 0, command.stderr);
	assert.deepEqual(JSON.parse(command.stdout), {
		firstFiveAllowed: true,
		blocked: true,
		differentClientAllowed: true,
		differentIdentityAllowed: true,
		resetAfterSuccess: true,
		identicalCredentialBurstCoalesced: true
	});

	let listenerSource = readFileSync(repositoryRoot + 'src/EventListener/LegacyBasicAuthenticationListener.php', 'utf8');
	let notificationSource = readFileSync(repositoryRoot + 'src/Notification/LegacyNotificationService.php', 'utf8');
	assert.match(listenerSource, /LegacyCredentialAuthenticator/);
	assert.match(listenerSource, /HTTP_TOO_MANY_REQUESTS/);
	assert.match(listenerSource, /Retry-After/);
	assert.match(listenerSource, /X-Yenda-RateLimit-Policy/);
	assert.match(listenerSource, /invalid_credentials/);
	assert.doesNotMatch(listenerSource, /'password'\s*=>/);
	assert.match(notificationSource, /LegacyCredentialAuthenticator/);
});

test('one rejected Basic-auth request stops the parallel API fan-out and permits reauthentication', () => {
	let prefilter = null;
	let jqueryObject = {
		ajaxPrefilter(callback) {
			prefilter = callback;
		}
	};
	let recoveryFailures = [];
	let guard = new AuthenticationRequestGuard((failure) => recoveryFailures.push(failure));
	assert.equal(guard.install(jqueryObject), true);

	function createRequest(status=200, rateLimitPolicy='') {
		let request = {
			status,
			aborted: false,
			failHandlers: [],
			alwaysHandlers: [],
			fail(callback) {
				this.failHandlers.push(callback);
				return this;
			},
			always(callback) {
				this.alwaysHandlers.push(callback);
				return this;
			},
			abort() {
				this.aborted = true;
				for ( let callback of this.failHandlers ) callback(this);
				for ( let callback of this.alwaysHandlers ) callback(this);
			},
			getResponseHeader(name) {
				return name === 'X-Yenda-RateLimit-Policy' ? rateLimitPolicy : null;
			},
			reject(nextStatus) {
				this.status = nextStatus;
				for ( let callback of this.failHandlers ) callback(this);
				for ( let callback of this.alwaysHandlers ) callback(this);
			}
		};
		return request;
	}

	let protectedOptions = {
		url: '/api/legacy/getGroups/4',
		headers: {Authorization: 'Basic dGVzdDp0ZXN0'}
	};
	let first = createRequest();
	let second = createRequest();
	let third = createRequest();
	prefilter(protectedOptions, protectedOptions, first);
	prefilter(protectedOptions, protectedOptions, second);
	prefilter(protectedOptions, protectedOptions, third);
	first.reject(401);

	assert.equal(guard.blocked, true);
	assert.equal(recoveryFailures.length, 1);
	assert.equal(first.yendaAuthenticationFailure, true);
	assert.equal(second.aborted, true);
	assert.equal(third.aborted, true);
	assert.equal(second.yendaAuthenticationCancelled, true);

	let lateRequest = createRequest();
	prefilter(protectedOptions, protectedOptions, lateRequest);
	assert.equal(lateRequest.aborted, true);

	let loginRequest = createRequest();
	let loginOptions = {
		url: '/api/legacy/authenticate',
		headers: {Authorization: 'Basic dGVzdDp0ZXN0'}
	};
	prefilter(loginOptions, loginOptions, loginRequest);
	assert.equal(loginRequest.aborted, false);

	guard.reset();
	let scannerLimited = createRequest(429, 'suspicious-requests');
	prefilter(protectedOptions, protectedOptions, scannerLimited);
	scannerLimited.reject(429);
	assert.equal(guard.blocked, false);
	assert.equal(isAuthenticationRejection(scannerLimited), false);

	let authenticationLimited = createRequest(429, 'authentication');
	prefilter(protectedOptions, protectedOptions, authenticationLimited);
	authenticationLimited.reject(429);
	assert.equal(guard.blocked, true);
	assert.equal(isAuthenticationRejection(authenticationLimited), true);
});

test('service manager forgets rejected credentials while preserving failure context', async () => {
	let previousJQuery = globalThis.jQuery;
	let authorizationHeader = '';
	globalThis.jQuery = {
		ajax(options) {
			authorizationHeader = options.headers.Authorization;
			return {
				done() {
					return this;
				},
				fail(callback) {
					callback({status: 401});
					return this;
				}
			};
		}
	};

	try {
		let manager = Object.create(YLServiceManager.prototype);
		manager._serverURL = '/api/legacy/';
		manager._username = '';
		manager._password = '';
		manager._lastAuthenticationFailure = null;
		manager._role = null;
		manager._curUser = null;

		assert.equal(await manager.login('test-user', 'wrong-password'), false);
		assert.match(authorizationHeader, /^Basic /);
		assert.equal(manager._username, '');
		assert.equal(manager._password, '');
		assert.deepEqual(manager.getLastAuthenticationFailure(), {
			kind: AUTHENTICATION_FAILURE_KINDS.CREDENTIALS,
			status: 401
		});
	} finally {
		globalThis.jQuery = previousJQuery;
	}
});

test('development auto-login requires system debug, loopback and server-supplied credentials', () => {
	let runtimeConfig = {
		debugAutoLogin: {username: 'local-user', password: 'local-password'}
	};

	assert.equal(isLoopbackHostname('LOCALHOST'), true);
	assert.equal(isLoopbackHostname('127.0.0.1'), true);
	assert.equal(isLoopbackHostname('::1'), false);
	assert.deepEqual(getDebugAutoLogin({debug: true}, runtimeConfig, 'localhost'), {
		username: 'local-user',
		password: 'local-password'
	});
	assert.equal(getDebugAutoLogin({debug: false}, runtimeConfig, 'localhost'), null);
	assert.equal(getDebugAutoLogin({debug: true}, runtimeConfig, 'yenda.example.org'), null);
	assert.equal(getDebugAutoLogin({debug: true}, {}, 'localhost'), null);
});

test('Symfony exposes debug credentials only for local dev and test requests', () => {
	let command = spawnSync('php', ['tests/php/development_entry_config.php'], {
		cwd: repositoryRoot,
		encoding: 'utf8'
	});

	assert.equal(command.status, 0, command.stderr);
	assert.deepEqual(JSON.parse(command.stdout), {
		devLocalhost: true,
		testLoopback: true,
		prodLocalhost: false,
		devPublicHost: false,
		devRemoteClient: false,
		devMissingCredentials: false,
		devNoStore: true,
		productionLeaksCredentials: false
	});
});

test('production bootstrap keeps the manual login and project-selection path', () => {
	let startupSource = readFileSync(repositoryRoot + 'public/js/YLEditor.js', 'utf8');
	let guiSource = readFileSync(repositoryRoot + 'public/js/gui/YLEditorGUI.js', 'utf8');
	let loginSource = readFileSync(repositoryRoot + 'public/js/gui/LoginDialog.js', 'utf8');

	assert.match(startupSource, /editor\.gui\.promptLogin\(false\)/);
	assert.match(startupSource, /getDebugAutoLogin/);
	assert.match(startupSource, /if \( debugAutoLogin \)/);
	assert.match(startupSource, /startDevelopmentSession/);
	assert.doesNotMatch(startupSource, /sysop|secret|activateProject/);
	assert.doesNotMatch(guiSource, /startDebugSession/);
	assert.match(guiSource, /startDevelopmentSession/);
	assert.match(guiSource, /setProjectSelectionHandler\(\(project\)=>this\.activateProject/);
	assert.match(loginSource, /class="login-form"/);
	assert.match(loginSource, /autocomplete="username"/);
	assert.match(loginSource, /autocomplete="current-password"/);
	assert.match(loginSource, /type="submit"/);
	assert.match(loginSource, /reauthentication/);
	assert.match(guiSource, /requestReauthentication/);
	assert.match(guiSource, /resumeSession/);
});
