import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import test from 'node:test';

import YLProjectUsersManagerController from '../../public/js/components/YLProjectUsersManagerController.js';
import ProjectUsersManagerView from '../../public/js/gui/views/ProjectUsersManagerView.js';
import YLServiceManager from '../../public/js/YLServiceManager.js';
import {getLocalizationCatalogKeys, initializeLocalization, setUILocale, t, tp} from '../../public/js/util/Localization.js';

const repositoryRoot = fileURLToPath(new URL('../../', import.meta.url));

test('project-access management has matching German and English catalogue coverage', () => {
	initializeLocalization({storage: null, navigatorObject: {languages: ['de']}, documentObject: null});
	assert.equal(t('projectUsers.column.person'), 'Person');
	assert.equal(t('projectUsers.self'), 'Sie');
	assert.equal(tp('projectUsers.status.ready', 3), '3 Konten haben Zugriff auf dieses Projekt.');

	setUILocale('en', {persist: false});
	assert.equal(t('projectUsers.column.person'), 'Person');
	assert.equal(t('projectUsers.self'), 'You');
	assert.equal(tp('projectUsers.status.ready', 1), 'One account has access to this project.');
	assert.deepEqual(getLocalizationCatalogKeys('en'), getLocalizationCatalogKeys('de'));
});

test('controller loads every current role, protects the active admin and uses bounded candidate search', async (context) => {
	initializeLocalization({storage: null, navigatorObject: {languages: ['en']}, documentObject: null});
	let project = {id: 12, defLang: {languageId: 'de'}, metadata: [{lang: 'de', title: 'Atlas'}]};
	let admin = {id: 1, userName: 'admin', firstName: 'Ada', lastName: 'Admin'};
	let editor = {id: 2, userName: 'editor', firstName: 'Edgar', lastName: 'Editor'};
	let guest = {id: 3, userName: 'guest', firstName: 'Greta', lastName: 'Guest'};
	let candidate = {id: 4, userName: 'curator', firstName: 'Clara', lastName: 'Curator'};
	let assignments = [
		{user: admin, role: 'ADMIN', currentUser: true},
		{user: editor, role: 'USER', currentUser: false},
		{user: guest, role: 'GUEST', currentUser: false}
	];
	let viewStates = [];
	let searchStates = [];
	let confirmations = [];
	let messages = [];
	let view = {
		setData(data) { viewStates.push(data); },
		setCandidateSearchState(data) { searchStates.push(data); },
		clearCandidateSearch() {}
	};
	let manager = {
		IN_PROJECT: 2,
		state: 2,
		getProject() { return project; },
		getCurrentUser() { return admin; },
		canAdministrateProject() { return true; },
		async getProjectMemberAssignments() { return assignments; },
		async searchProjectUserCandidates() { return [candidate]; },
		async setProjectRole(userID, role) {
			assignments = assignments.map((entry) => Number(entry.user.id) === Number(userID) ? {...entry, role} : entry);
			return true;
		},
		async addUserToProject(userID, role) {
			assignments.push({user: candidate, role, currentUser: false});
			return Number(userID) === candidate.id;
		},
		async removeUserFromProject() { throw new Error('confirmation should prevent removal'); }
	};
	let previousEditor = globalThis.YLEditor;
	globalThis.YLEditor = {
		manager,
		gui: {
			async displayUserYesNoDialog(title, message) { confirmations.push({title, message}); return false; },
			displayInfoDialog() {},
			reportError(error) { throw error; },
			sendMessage(message, base) { messages.push({message, base}); }
		}
	};
	context.after(() => {
		if ( previousEditor === undefined ) delete globalThis.YLEditor;
		else globalThis.YLEditor = previousEditor;
		initializeLocalization({storage: null, navigatorObject: {languages: ['de']}, documentObject: null});
	});

	let controller = new YLProjectUsersManagerController({view});
	assert.equal(await controller.reloadUsers(true), true);
	assert.equal(viewStates[0].busyMessageKey, 'projectUsers.status.loading');
	assert.deepEqual(viewStates.at(-1).members.map((entry) => [entry.user.id, entry.role, entry.currentUser]), [
		[1, 'ADMIN', true], [2, 'USER', false], [3, 'GUEST', false]
	]);
	assert.equal(await controller.changeRole(admin.id, 'GUEST'), false, 'active admin cannot demote themselves');
	assert.equal(await controller.changeRole(guest.id, 'USER'), true);
	assert.equal(viewStates.at(-1).members.find((entry) => entry.user.id === guest.id).role, 'USER');
	assert.deepEqual(await controller.searchCandidates('cur'), [candidate]);
	assert.deepEqual(searchStates.at(-1).candidates, [candidate]);
	assert.equal(await controller.addCandidate(candidate.id, 'GUEST'), true);
	assert.equal(viewStates.at(-1).members.find((entry) => entry.user.id === candidate.id).role, 'GUEST');
	assert.equal(await controller.removeMember(editor.id), false);
	assert.equal(confirmations.length, 1);
	assert.ok(messages.length >= 2);
});

test('service manager uses project-scoped member and autocomplete endpoints without loading the global directory', async (context) => {
	let manager = Object.create(YLServiceManager.prototype);
	manager._state = 2;
	manager._serverURL = '/api/legacy/';
	manager.requestHeaders = () => ({'X-Test': 'yes'});
	let requests = [];
	let responses = [
		{members: [{id: 1, firstName: 'Ada', lastName: 'Admin', userName: 'ada', role: 'ADMIN', currentUser: true}]},
		{candidates: [{id: 2, firstName: 'Clara', lastName: 'Curator', userName: 'curator'}]}
	];
	let previousJQuery = globalThis.jQuery;
	globalThis.jQuery = {
		ajax(options) {
			requests.push(options);
			let response = responses.shift();
			let request = {
				done(callback) { queueMicrotask(() => callback(response)); return request; },
				fail() { return request; }
			};
			return request;
		}
	};
	context.after(() => {
		if ( previousJQuery === undefined ) delete globalThis.jQuery;
		else globalThis.jQuery = previousJQuery;
	});

	let assignments = await manager.getProjectMemberAssignments({id: 7});
	let candidates = await manager.searchProjectUserCandidates('cur', {id: 7});
	assert.deepEqual(assignments.map((entry) => [entry.user.id, entry.role, entry.currentUser]), [[1, 'ADMIN', true]]);
	assert.deepEqual(candidates.map((user) => user.id), [2]);
	assert.equal(requests[0].url, '/api/legacy/project-users/7');
	assert.equal(requests[1].url, '/api/legacy/project-users/7/candidates');
	assert.deepEqual(requests[1].data, {q: 'cur'});
	assert.equal(requests.some((request) => request.url.includes('adminGetUsers')), false);
});

test('project-access UI is a responsive, accessible member table with an ARIA autocomplete', () => {
	let viewSource = readFileSync(repositoryRoot + 'public/js/gui/views/ProjectUsersManagerView.js', 'utf8');
	let controllerSource = readFileSync(repositoryRoot + 'public/js/components/YLProjectUsersManagerController.js', 'utf8');
	let settingsSource = readFileSync(repositoryRoot + 'public/js/gui/settings/YLProjectUsersSettingsPanel.js', 'utf8');
	let stylesheet = readFileSync(repositoryRoot + 'public/css/yleditor.css', 'utf8');

	assert.match(viewSource, /role="combobox"/);
	assert.match(viewSource, /aria-autocomplete="list"/);
	assert.match(viewSource, /role="listbox"/);
	assert.match(viewSource, /role: 'option'/);
	assert.match(viewSource, /<table class="project-users-table">/);
	assert.match(viewSource, /project-users-member-person-layout/);
	assert.match(viewSource, /data-project-role/);
	assert.match(viewSource, /project-users-member-role-layout/);
	assert.match(viewSource, /project-users-role-select/);
	assert.match(viewSource, /project-users-remove-button/);
	assert.match(viewSource, /isCurrentUser[\s\S]*roleSelect\.prop\('disabled'/);
	assert.match(viewSource, /\['ArrowDown', 'ArrowUp', 'Enter'\]/);
	assert.match(controllerSource, /member\.currentUser/);
	assert.match(controllerSource, /displayUserYesNoDialog/);
	assert.match(settingsSource, /this\._view\.updateLanguage\(\)/);
	assert.match(stylesheet, /@media \(max-width: 720px\)/);
	assert.match(stylesheet, /project-users-member-avatar\.role-admin/);
	assert.match(stylesheet, /project-users-member-avatar\.role-guest/);
	assert.doesNotMatch(viewSource, /projectUsers\.toolbar\.privacy|projectUsers\.search\.hint|projectUsers\.role\.description|project-users-role-description/);
	assert.doesNotMatch(stylesheet, /\.project-users-member-person\s*\{[\s\S]{0,120}display:\s*flex/);
	assert.doesNotMatch(viewSource, /LegacyTransfer|dragstart|Systemnutzer|User pool/);
});

test('member role cues use redundant icon shapes and colors without replacing role text', () => {
	let visualForRole = ProjectUsersManagerView.prototype._getMemberRoleVisual;
	assert.deepEqual(visualForRole('ADMIN'), {role: 'ADMIN', avatarClass: 'role-admin', iconClass: 'fa-user-shield'});
	assert.deepEqual(visualForRole('USER'), {role: 'USER', avatarClass: 'role-user', iconClass: 'fa-user'});
	assert.deepEqual(visualForRole('GUEST'), {role: 'GUEST', avatarClass: 'role-guest', iconClass: 'fa-user-tag'});
	assert.deepEqual(visualForRole('unexpected'), {role: 'UNKNOWN', avatarClass: 'role-unknown', iconClass: 'fa-user'});

	let viewSource = readFileSync(repositoryRoot + 'public/js/gui/views/ProjectUsersManagerView.js', 'utf8');
	let iconStylesheet = readFileSync(repositoryRoot + 'public/libs/fontawesome/css/all.min.css', 'utf8');
	assert.match(viewSource, /roleVisual\.avatarClass/);
	assert.match(viewSource, /roleVisual\.iconClass/);
	assert.match(viewSource, /roleSelect[\s\S]*projectUsers\.role\./);
	assert.ok(iconStylesheet.includes('fa-user-shield'));
	assert.ok(iconStylesheet.includes('fa-user-tag'));
});

test('server contract limits discovery, protects the active admin and preserves old Java API endpoints', () => {
	let command = spawnSync('php', ['tests/php/project_user_management_contract.php'], {
		cwd: repositoryRoot,
		encoding: 'utf8'
	});
	assert.equal(command.status, 0, command.stderr || command.stdout);
	let result = JSON.parse(command.stdout);
	assert.equal(result.members.status, 200);
	assert.equal(result.members.noStore, true);
	assert.deepEqual(Object.values(result.members.roles).sort(), ['ADMIN', 'GUEST', 'USER']);
	assert.equal(result.members.currentUsers.length, 1);
	assert.equal(result.members.containsSensitiveData, false);
	assert.deepEqual(result.search.short, {minimumLength: 3, candidates: []});
	assert.equal(result.search.candidateStatus, 200);
	assert.equal(result.search.candidateIDs.length, 1);
	assert.deepEqual(result.search.emailCandidateIDs, result.search.candidateIDs);
	assert.deepEqual(result.search.wildcardIDs, []);
	assert.deepEqual(result.search.memberIDs, []);
	assert.equal(result.search.containsSensitiveData, false);
	assert.deepEqual(result.search.limitedStatuses, [200, 200, 429]);
	assert.ok(Number(result.search.limitedRetryAfter) > 0);
	assert.deepEqual(result.authorization, {editor: 403, crossProject: 403, legacyDirectory: 200, legacyDirectoryCount: 6});
	assert.deepEqual(result.selfProtection, [403, 403, 403]);
	assert.equal(result.mutation.changeGuest, 200);
	assert.equal(result.mutation.addCandidate, 200);
	assert.deepEqual(result.mutation.candidateIDsAfter, []);
});
