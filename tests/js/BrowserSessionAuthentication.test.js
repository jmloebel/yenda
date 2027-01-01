import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import test from 'node:test';

import YLServiceManager from '../../public/js/YLServiceManager.js';
import YLUser from '../../public/js/model/YLUser.js';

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
	manager._browserSessionActive = false;
	manager._browserSessionCSRFToken = '';
	manager._browserNotificationToken = '';
	manager._browserSessionHeartbeatTimer = null;
	manager._browserSessionRefreshPromise = null;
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
	manager._importGroup = null;
	manager._trashGroup = null;
	manager._thumbnailCache = new Map();
	manager._notificationQueue = [];
	manager._notificationSocket = null;
	return manager;
}

test('active browser sessions recover from a stale protected response without logging out', async (context) => {
	let previousJQuery = globalThis.jQuery;
	context.after(() => {
		if ( previousJQuery === undefined ) delete globalThis.jQuery;
		else globalThis.jQuery = previousJQuery;
	});
	let requests = [];
	globalThis.jQuery = ajaxQueue([{ok: true, data: {
		authenticated: true,
		user: {id: 7, userName: 'alice', firstName: 'Alice', lastName: 'A', email: 'alice@example.test'},
		csrfToken: 'renewed-csrf',
		notificationToken: 'renewed-notification'
	}}], requests);

	let manager = managerFixture();
	manager._browserSessionActive = true;
	manager._browserSessionCSRFToken = 'old-csrf';
	manager._browserNotificationToken = 'old-notification';
	manager._username = 'alice';
	manager._curUser = new YLUser({id: 7, userName: 'alice'});
	let guardResets = 0;
	manager._authenticationRequestGuard = {reset() { guardResets++; }};

	assert.equal(await manager._refreshBrowserSession({status: 401}), true);
	assert.equal(manager.isBrowserSessionActive(), true);
	assert.equal(manager.requiresReauthentication(), false);
	assert.equal(manager._browserSessionCSRFToken, 'renewed-csrf');
	assert.equal(manager._browserNotificationToken, 'renewed-notification');
	assert.equal(guardResets, 1);
	assert.equal(requests[0].url, '/api/browser/session');
});

test('a transient session-status outage preserves an active local session', async (context) => {
	let previousJQuery = globalThis.jQuery;
	context.after(() => {
		if ( previousJQuery === undefined ) delete globalThis.jQuery;
		else globalThis.jQuery = previousJQuery;
	});
	globalThis.jQuery = ajaxQueue([{ok: false, error: {status: 503}}], []);
	let manager = managerFixture();
	manager._browserSessionActive = true;
	manager._browserSessionCSRFToken = 'valid-csrf';
	manager._browserNotificationToken = 'valid-notification';
	manager._curUser = new YLUser({id: 7, userName: 'alice'});
	let guardResets = 0;
	manager._authenticationRequestGuard = {reset() { guardResets++; }};

	assert.equal(await manager._refreshBrowserSession({status: 401}), false);
	assert.equal(manager.isBrowserSessionActive(), true);
	assert.equal(manager.requiresReauthentication(), false);
	assert.equal(guardResets, 1);
});

test('browser session endpoint enforces CSRF, rotates IDs and preserves legacy Basic authentication', () => {
	let command = spawnSync('php', ['tests/php/browser_session_contract.php'], {
		cwd: repositoryRoot,
		encoding: 'utf8'
	});
	assert.equal(command.status, 0, command.stderr || command.stdout);
	let result = JSON.parse(command.stdout);

	assert.equal(result.bootstrap.status, 200);
	assert.equal(result.bootstrap.authenticated, false);
	assert.equal(result.bootstrap.csrfLength, 64);
	assert.match(result.bootstrap.cacheControl, /no-store/);
	assert.deepEqual(result.bootstrap.cookie, {name: 'MOCKSESSID', secure: false, httpOnly: true, sameSite: 'strict'});
	assert.deepEqual(result.missingCsrf, {status: 403, header: 'invalid'});
	assert.deepEqual(result.wrongPassword, {status: 401, authentication: 'required'});
	assert.deepEqual(result.rateLimitedLogin, {
		firstFiveStatuses: [401, 401, 401, 401, 401],
		status: 429,
		authentication: 'required',
		policy: 'authentication',
		hasRetryAfter: true
	});
	assert.deepEqual(result.login, {
		status: 200,
		authenticated: true,
		username: 'alice',
		passwordHash: '#',
		csrfLength: 64,
		notificationTokenLength: 43,
		authMode: 'session',
		rotatedCookie: true
	});
	assert.deepEqual(result.sessionStatus, {status: 200, authenticated: true});
	assert.deepEqual(result.projectsViaSession, {status: 200, count: 1});
	assert.deepEqual(result.projectsViaSessionWithStaleBasic, {status: 200, count: 1});
	assert.deepEqual(result.mutationCsrf, {missingStatus: 403, missingHeader: 'invalid', acceptedStatus: 406});
	assert.equal(result.basicStillWorks, 200);
	assert.deepEqual(result.notificationToken, {beforeLogout: 'alice', afterLogout: null});
	assert.equal(result.logout, 204);
	assert.deepEqual(result.legacyAfterLogout, {status: 401, wwwAuthenticate: null});
});

test('browser login keeps the password out of manager state and API request headers', async (context) => {
	let previousJQuery = globalThis.jQuery;
	context.after(() => {
		if ( previousJQuery === undefined ) delete globalThis.jQuery;
		else globalThis.jQuery = previousJQuery;
	});
	let requests = [];
	globalThis.jQuery = ajaxQueue([
		{ok: true, data: {authenticated: false, csrfToken: 'bootstrap-csrf'}},
		{ok: true, data: {
			authenticated: true,
			user: {id: 7, userName: 'alice', firstName: 'Alice', lastName: 'A', email: 'alice@example.test'},
			csrfToken: 'session-csrf',
			notificationToken: 'notification-token'
		}},
		{ok: true, data: {
			authenticated: true,
			user: {id: 7, userName: 'alice', firstName: 'Alice', lastName: 'A', email: 'alice@example.test'},
			csrfToken: 'confirmed-session-csrf',
			notificationToken: 'confirmed-notification-token'
		}},
		{ok: true, data: []}
	], requests);

	let manager = managerFixture();
	assert.equal(await manager.login('alice', 'one-use-password'), true);
	assert.equal(manager.isBrowserSessionActive(), true);
	assert.equal(manager._password, '');
	assert.equal(manager.credentials, btoa('alice:'));
	assert.deepEqual(manager.requestHeaders(), {'X-Yenda-CSRF-Token': 'confirmed-session-csrf'});
	assert.equal(manager.notificationCredentials, 'session:confirmed-notification-token');
	assert.equal(requests[1].headers['X-Yenda-CSRF-Token'], 'bootstrap-csrf');
	assert.equal(requests[2].type, 'GET');
	assert.equal(requests[2].url, '/api/browser/session');
	await manager.getProjects(true);
	assert.doesNotMatch(JSON.stringify(requests[3].headers || {}), /Authorization|one-use-password/);
});

test('browser login fails inside the application when its rotated session cannot be confirmed', async (context) => {
	let previousJQuery = globalThis.jQuery;
	context.after(() => {
		if ( previousJQuery === undefined ) delete globalThis.jQuery;
		else globalThis.jQuery = previousJQuery;
	});
	let requests = [];
	globalThis.jQuery = ajaxQueue([
		{ok: true, data: {authenticated: false, csrfToken: 'bootstrap-csrf'}},
		{ok: true, data: {
			authenticated: true,
			user: {id: 7, userName: 'alice', firstName: 'Alice', lastName: 'A', email: 'alice@example.test'},
			csrfToken: 'session-csrf',
			notificationToken: 'notification-token'
		}},
		{ok: true, data: {authenticated: false, csrfToken: 'replacement-csrf'}}
	], requests);

	let manager = managerFixture();
	assert.equal(await manager.login('alice', 'one-use-password'), false);
	assert.equal(manager.isBrowserSessionActive(), false);
	assert.equal(manager._password, '');
	assert.equal(manager.getCurrentUser(), null);
	assert.equal(requests.length, 3);
	assert.deepEqual(manager.getLastAuthenticationFailure(), {kind: 'server', status: 500});
});

test('an authenticated cookie session resumes without showing or retaining credentials', async (context) => {
	let previousJQuery = globalThis.jQuery;
	context.after(() => {
		if ( previousJQuery === undefined ) delete globalThis.jQuery;
		else globalThis.jQuery = previousJQuery;
	});
	let requests = [];
	globalThis.jQuery = ajaxQueue([{
		ok: true,
		data: {
			authenticated: true,
			user: {id: 9, userName: 'curator', firstName: 'C', lastName: 'U', email: 'c@example.test'},
			csrfToken: 'restored-csrf',
			notificationToken: 'restored-notification'
		}
	}], requests);

	let manager = managerFixture();
	assert.equal(await manager.restoreBrowserSession(), true);
	assert.ok(manager.getCurrentUser() instanceof YLUser);
	assert.equal(manager.getCurrentUser().userName, 'curator');
	assert.equal(manager.state, 1);
	assert.equal(manager._password, '');
	assert.equal(requests[0].type, 'GET');
	assert.equal(requests[0].cache, false);
});

test('older servers retain the complete Basic-auth fallback contract', async (context) => {
	let previousJQuery = globalThis.jQuery;
	context.after(() => {
		if ( previousJQuery === undefined ) delete globalThis.jQuery;
		else globalThis.jQuery = previousJQuery;
	});
	let requests = [];
	globalThis.jQuery = ajaxQueue([
		{ok: false, error: {status: 404}},
		{ok: true, data: {user: {id: 5, userName: 'legacy', firstName: 'L', lastName: 'U', email: 'l@example.test'}}}
	], requests);

	let manager = managerFixture();
	assert.equal(await manager.login('legacy', 'legacy-secret'), true);
	assert.equal(manager.isBrowserSessionActive(), false);
	assert.equal(manager._password, 'legacy-secret');
	assert.match(requests[1].headers.Authorization, /^Basic /);
	assert.deepEqual(manager.requestHeaders(), {Authorization: 'Basic ' + btoa('legacy:legacy-secret')});
});

test('session authentication is wired through every browser API request and the protected-request guard', () => {
	let managerSource = readFileSync(repositoryRoot + 'public/js/YLServiceManager.js', 'utf8');
	let guardSource = readFileSync(repositoryRoot + 'public/js/util/AuthenticationRequestGuard.js', 'utf8');
	let listenerSource = readFileSync(repositoryRoot + 'src/EventListener/LegacyBasicAuthenticationListener.php', 'utf8');
	let frameworkConfig = readFileSync(repositoryRoot + 'config/packages/framework.yaml', 'utf8');
	
	let startupSource = readFileSync(repositoryRoot + 'public/js/YLEditor.js', 'utf8');
	let guiSource = readFileSync(repositoryRoot + 'public/js/gui/YLEditorGUI.js', 'utf8');
	assert.doesNotMatch(managerSource, /Authorization["']?:\s*["']Basic ["']\s*\+\s*manager\.credentials/);
	assert.ok((managerSource.match(/headers: manager\.requestHeaders\(\)/g) || []).length >= 70);
	assert.match(guardSource, /X-Yenda-CSRF-Token/);
	assert.match(listenerSource, /resolveUser\(\$request\)/);
	assert.match(listenerSource, /hasSessionCookie\(\$request\)[\s\S]*headers->has\(BrowserSessionManager::CSRF_HEADER\)/);
	assert.match(listenerSource, /stale ambient Basic header must never[\s\S]*resolveUser\(\$request\)/);
	assert.match(listenerSource, /historical GET mutations[\s\S]*isCsrfTokenValid/);
	assert.match(listenerSource, /isCsrfTokenValid[\s\S]*browserSessions->release\(\$request\)/);
	assert.match(frameworkConfig, /name: YENDASESSID/);
	assert.match(frameworkConfig, /cookie_secure: auto/);
	assert.match(frameworkConfig, /cookie_httponly: true/);
	assert.match(frameworkConfig, /cookie_samesite: strict/);
	assert.match(frameworkConfig, /gc_maxlifetime: 2592000/);
	let sessionManager = readFileSync(repositoryRoot + 'src/Security/BrowserSessionManager.php', 'utf8');
	assert.match(sessionManager, /IDLE_TIMEOUT_SECONDS = 604800/);
	assert.match(sessionManager, /RENEWABLE_LIFETIME_SECONDS = 2592000/);
	assert.match(sessionManager, /RENEW_AFTER_SECONDS = 86400/);
	assert.match(sessionManager, /resolveUser\(Request \$request, bool \$renewCredentials = false\)/);
	assert.match(readFileSync(repositoryRoot + 'src/Controller/BrowserSessionController.php', 'utf8'), /resolveUser\(\$request, true\)/);
	assert.match(managerSource, /BROWSER_SESSION_HEARTBEAT_MS = 10 \* 60 \* 1000/);
	assert.match(managerSource, /_handleProtectedAuthenticationFailure/);
	
	
	assert.match(startupSource, /if \( recoveryToken \)[\s\S]*else if \( debugAutoLogin \)[\s\S]*else if \( !\(await editor\.gui\.restoreBrowserSession\(\)\) \) editor\.gui\.promptLogin\(false\)/);
	assert.match(guiSource, /async restoreBrowserSession\(\)[\s\S]*loadProjectsOverview\(true\)[\s\S]*showPerspective\('projects'\)/);
	assert.ok((guiSource.match(/await YLEditor\.manager\.logout\(\)/g) || []).length >= 2);
});
