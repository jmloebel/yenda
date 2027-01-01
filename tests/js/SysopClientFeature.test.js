import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import test from 'node:test';

import YLServiceManager from '../../public/js/YLServiceManager.js';

const originalJQuery = globalThis.jQuery;
const repositoryRoot = fileURLToPath(new URL('../../', import.meta.url));

test.afterEach(() => {
	if ( originalJQuery === undefined ) delete globalThis.jQuery;
	else globalThis.jQuery = originalJQuery;
});

function projectModel(id=9) {
	return {
		id,
		defLang: {id: id * 10, languageId: 'de'},
		languages: [{id: id * 10, languageId: 'de'}],
		metadata: [{lang: 'de', title: `Projekt ${id}`}],
		preferences: [], templates: [], startObjectInfo: null,
		quota: 0, used: 0, views: 0, lastChanged: 0
	};
}

function managerForRequests(responses) {
	let requests = [];
	globalThis.jQuery = {
		ajax(options) {
			requests.push(options);
			let response = responses.shift();
			let chain = {
				done(callback) {
					if ( !(response instanceof Error) ) callback(response);
					return chain;
				},
				fail(callback) {
					if ( response instanceof Error ) callback(response);
					return chain;
				}
			};
			return chain;
		}
	};

	let manager = Object.create(YLServiceManager.prototype);
	manager._state = 1;
	manager._serverURL = '/api/legacy/';
	manager._systemUsers = [];
	manager._projects = [];
	manager._project = null;
	manager._projectRoles = new Map();
	manager._projectUsers = new Map();
	manager._projectUserRoles = new Map();
	manager._curUser = null;
	manager._browserSessionActive = true;
	manager.requestHeaders = () => ({'X-Yenda-CSRF-Token': 'csrf-token'});
	return {manager, requests};
}

test('shared service manager owns the complete Sysop mutation contract with session headers and current verbs', async () => {
	let userModel = {id: 7, firstName: 'Ada', lastName: 'Admin', userName: 'ada', email: 'ada@example.test'};
	let {manager, requests} = managerForRequests([
		userModel,
		'true',
		[projectModel(9)],
		projectModel(10),
		null,
		'true'
	]);

	let user = await manager.createUser('Ada', 'Admin', 'ada', 'new-secret', 'ada@example.test');
	assert.equal(user.id, 7);
	assert.deepEqual(JSON.parse(requests[0].data), {
		firstName: 'Ada', lastName: 'Admin', userName: 'ada', password: 'new-secret', email: 'ada@example.test'
	});
	assert.equal('passwordHash' in JSON.parse(requests[0].data), false);
	assert.equal(await manager.deleteUser(user), true);

	let projects = await manager.getProjectsForUser(user);
	assert.deepEqual(projects.map((project) => project.id), [9]);
	let created = await manager.createProject(user, 'DE');
	assert.equal(created.id, 10);
	assert.equal(await manager.updateProjectQuota(10, 1048576), true);
	assert.equal(await manager.deleteProject(10), true);

	assert.deepEqual(requests.map((request) => [request.type, request.url]), [
		['POST', '/api/legacy/sysopCreateUser'],
		['DELETE', '/api/legacy/sysopDeleteUser/7'],
		['GET', '/api/legacy/sysopGetProjectsForUser/7'],
		['POST', '/api/legacy/sysopCreateProject/ada/language/de'],
		['POST', '/api/legacy/sysopUpdateProjectQuota/project/10/quota/1048576'],
		['DELETE', '/api/legacy/sysopDeleteProject/10']
	]);
	for ( let request of requests ) assert.deepEqual(request.headers, {'X-Yenda-CSRF-Token': 'csrf-token'});
});

test('shared service manager exposes Sysop recovery and operational contracts without project context', async () => {
	let {manager, requests} = managerForRequests([
		{available: true, evidenceAvailable: true, linkEvidenceAvailable: true, items: []},
		{status: 'delivered', expiresAt: '2026-08-11T12:30:00+00:00'},
		{schemaVersion: 1, scope: 'system'}
	]);
	manager._curUser = {id: 1, userName: 'sysop'};
	manager._username = '';
	manager._password = '';

	assert.equal((await manager.getAccountRecoveryStatuses()).available, true);
	assert.equal((await manager.requestUserAccountRecovery(7)).status, 'delivered');
	assert.equal((await manager.getOperationalStatus()).scope, 'system');
	assert.deepEqual(requests.map((request) => [request.type, request.url]), [
		['GET', '/api/legacy/account-security/recovery'],
		['POST', '/api/legacy/account-security/recovery/7'],
		['GET', '/api/legacy/operations/status']
	]);
	assert.equal(requests[1].data, '{}');
	for ( let request of requests ) assert.deepEqual(request.headers, {'X-Yenda-CSRF-Token': 'csrf-token'});
});

test('Sysop app is a same-origin, session-based module without runtime CDN compilation or credential persistence', async () => {
	let html = await readFile(new URL('../../public/sysop/index.html', import.meta.url), 'utf8');
	let source = await readFile(new URL('../../public/sysop/app.js', import.meta.url), 'utf8');
	let stylesheet = await readFile(new URL('../../public/sysop/style.css', import.meta.url), 'utf8');

	assert.match(html, /<script src="\/libs\/jquery\.min\.js"><\/script>/);
	assert.match(html, /<script type="module" src="\/sysop\/app\.js"><\/script>/);
	assert.doesNotMatch(html, /https?:\/\/|unpkg|jsdelivr|babel|react/i);
	assert.match(html, /Content-Security-Policy/);
	assert.match(html, /default-src 'self'/);
	assert.match(source, /import YLServiceManager from '\.\.\/js\/YLServiceManager\.js'/);
	assert.match(source, /restoreBrowserSession\(\)/);
	assert.match(source, /manager\.login\(form\.elements\.username\.value\.trim\(\), form\.elements\.password\.value\)/);
	assert.match(source, /manager\.completeMfaChallenge\(form\.elements\.mfa\.value\)/);
	assert.match(source, /manager\.hasPendingMfaChallenge\(\)/);
	assert.match(source, /manager\.logout\(\)/);
	assert.doesNotMatch(source, /localStorage|sessionStorage|Authorization|Basic\s|passwordHash|class YendaAPIService/);
	assert.match(source, /manager\.createUser\(/);
	assert.match(source, /manager\.createProject\(/);
	assert.match(source, /manager\.setProjectRole\(/);
	assert.match(source, /manager\.updateProjectQuota\(/);
	assert.match(source, /manager\.deleteProject\(/);
	assert.match(source, /data-tab="operations"/);
	assert.match(source, /manager\.getOperationalStatus\(\)/);
	assert.match(source, /manager\.requestUserAccountRecovery\(user\.id\)/);
	assert.match(source, /Passwortwiederherstellung/);
	assert.match(source, /Reset-Link senden/);
	assert.match(source, /viewCount >= 0/);
	assert.match(source, /createElement\('dialog'/);
	assert.match(source, /autocomplete="current-password"/);
	assert.match(source, /Diese Aktion kann nicht rückgängig gemacht werden/);
	assert.match(stylesheet, /:focus-visible/);
	assert.match(stylesheet, /@media \(prefers-reduced-motion: reduce\)/);
});

test('Sysop presentation helpers tolerate repaired legacy records and format project storage deterministically', async () => {
	let previousWindow = globalThis.window;
	let previousDocument = globalThis.document;
	globalThis.window = {addEventListener() {}};
	globalThis.document = {};
	try {
		let module = await import(`../../public/sysop/app.js?helpers=${Date.now()}`);
		assert.equal(module.projectTitle({id: 12, metadata: [], defLang: null}), 'Projekt 12');
		assert.equal(module.projectTitle({id: 12, defLang: {languageId: 'de'}, metadata: [
			{lang: 'en', title: 'Archive'}, {lang: 'de', title: 'Archiv'}
		]}), 'Archiv');
		assert.equal(module.formatBytes(1048576), '1 MiB');
		assert.equal(module.authenticationMessage({status: 429}).includes('warten'), true);
	} finally {
		if ( previousWindow === undefined ) delete globalThis.window;
		else globalThis.window = previousWindow;
		if ( previousDocument === undefined ) delete globalThis.document;
		else globalThis.document = previousDocument;
	}
});

test('slashless Sysop URL has a permanent application redirect and production deployment smoke', async () => {
	let controller = await readFile(new URL('../../src/Controller/YendaLegacyClientController.php', import.meta.url), 'utf8');
	let routes = await readFile(new URL('../../config/routes.yaml', import.meta.url), 'utf8');
	
	
	let match = spawnSync('php', ['bin/console', 'router:match', '/sysop', '--method=GET', '--env=test', '--no-debug'], {
		cwd: repositoryRoot,
		encoding: 'utf8'
	});
	let response = spawnSync('php', ['-r', [
		'require "vendor/autoload.php";',
		'$controller = new App\\Controller\\YendaLegacyClientController("prod", "", "");',
		'$response = $controller->redirectSysop();',
		'printf("%d %s", $response->getStatusCode(), $response->headers->get("Location"));'
	].join(' ')], {cwd: repositoryRoot, encoding: 'utf8'});

	assert.equal(match.status, 0, match.stderr || match.stdout);
	assert.match(match.stdout, /app_sysop_redirect/);
	assert.equal(response.status, 0, response.stderr || response.stdout);
	assert.equal(response.stdout, '308 /sysop/');
	assert.match(routes, /path: \/sysop[\s\S]*YendaLegacyClientController::redirectSysop/);
	assert.match(controller, /new RedirectResponse\('\/sysop\/', Response::HTTP_PERMANENTLY_REDIRECT\)/);
	
	
});
