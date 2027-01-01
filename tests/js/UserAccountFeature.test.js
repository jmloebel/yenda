import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import test from 'node:test';

import YLServiceManager from '../../public/js/YLServiceManager.js';
import YLUserPerspective from '../../public/js/gui/perspective/YLUserPerspective.js';
import YLUser from '../../public/js/model/YLUser.js';

const repositoryRoot = fileURLToPath(new URL('../../', import.meta.url));

function createProfileState({lastName = 'Researcher', password = '', confirmation = ''} = {}) {
	let perspective = Object.create(YLUserPerspective.prototype);
	perspective._user = {id: 1};
	perspective._saving = false;
	perspective._savedProfile = {firstName: 'Alice', lastName: 'Researcher', email: 'alice@example.test', userName: 'alice'};
	perspective._profileDraft = {firstName: 'Alice', lastName, email: 'alice@example.test', userName: 'alice'};
	perspective._newPassword = password;
	perspective._passwordConfirmation = confirmation;
	return perspective;
}

test('profile and sysop account operations enforce identity boundaries over real HTTP requests', () => {
	let command = spawnSync('php', ['tests/php/legacy_user_account_contract.php'], {
		cwd: repositoryRoot,
		encoding: 'utf8'
	});
	assert.equal(command.status, 0, command.stderr || command.stdout || 'User account HTTP contract failed.');

	let audit = JSON.parse(command.stdout);
	let {responses} = audit;
	assert.deepEqual(audit.policies, {
		missingSysopPolicies: [],
		selfPolicies: {
			updateUser: {routeParameter: null, payloadField: 'id'},
			updateUserPassword: {routeParameter: 'userID', payloadField: null}
		},
		storageUnavailable: {status: 503, cacheControl: 'no-store, private'}
	});

	assert.equal(responses.missingTarget.status, 406);
	assert.equal(responses.invalidTarget.status, 406);
	assert.equal(responses.foreignProfile.status, 403);
	assert.equal(responses.foreignPassword.status, 403);
	assert.equal(responses.unknownProfile.status, 404);
	assert.equal(responses.blankLastName.status, 406);
	assert.equal(responses.shortPassword.status, 406);
	assert.equal(responses.ownProfile.status, 200);
	assert.equal(responses.ownProfile.body, true);
	assert.equal(responses.ownPassword.status, 200);
	assert.equal(responses.ownPassword.body, true);
	assert.equal(responses.oldAlicePassword.status, 401);
	assert.equal(responses.newAlicePassword.status, 200);
	assert.equal(responses.newAlicePassword.body.user.firstName, 'Alicia');

	assert.equal(responses.sysopUpdatesBob.status, 200);
	assert.equal(responses.sysopUpdatesBobPassword.status, 200);
	assert.equal(responses.oldBobPassword.status, 401);
	assert.equal(responses.newBobPassword.status, 200);
	assert.equal(responses.adminCannotListAsSysop.status, 403);
	assert.equal(responses.adminCannotDeleteAsSysop.status, 403);
	assert.equal(responses.sysopUsers.status, 200);
	assert.equal(responses.sysopUsers.body.length, 3);
	assert.equal(JSON.stringify(responses.sysopUsers.body).includes('passwordHash'), false);
	assert.equal(JSON.stringify(responses.sysopUsers.body).includes('salt'), false);

	assert.equal(responses.sysopAddsBobToProject.status, 200);
	assert.deepEqual(responses.sysopProjectsForBob.body.map((project) => project.id), [audit.ids.projectId]);
	assert.deepEqual(
		responses.sysopProjectUsers.body.map((user) => user.id).sort((left, right) => left - right),
		[audit.ids.aliceId, audit.ids.bobId]
	);
	assert.equal(responses.sysopRemovesBobFromProject.status, 200);
	assert.equal(responses.sysopUpdatesQuota.status, 200);
	assert.equal(responses.sysopCreatesUser.body.id, audit.ids.charlieId);
	assert.equal(responses.sysopCreatesBrowserUser.status, 200);
	assert.equal(responses.sysopCreatesBrowserUser.body.id, audit.ids.danaId);
	assert.equal(JSON.stringify(responses.sysopCreatesBrowserUser.body).includes('password'), false);
	assert.equal(responses.browserUserCanAuthenticate.status, 200);
	assert.equal(responses.browserUserCanAuthenticate.body.user.userName, 'dana');
	assert.equal(responses.sysopDeletesBrowserUser.status, 200);
	assert.equal(responses.sysopDeletesUser.status, 200);
	assert.equal(responses.missingCredentials.status, 401);
	assert.equal(responses.missingCredentials.authentication, 'required');

	assert.deepEqual(audit.stored, {
		alice: {firstName: 'Alicia', lastName: 'Archaeologist', email: 'alicia@example.test'},
		bob: {firstName: 'Robert', lastName: 'Builder', email: 'robert@example.test'},
		projectQuota: 2097152,
		charlieExists: false,
		danaExists: false
	});
	for ( let response of Object.values(responses) ) assert.match(response.cacheControl, /no-store/);
});

test('profile validation treats every typed password and invalid last name as an unsaved draft', () => {
	let shortPassword = createProfileState({password: 'short'});
	assert.equal(shortPassword.hasPasswordDraft(), true);
	assert.equal(shortPassword.hasPasswordChanges(), false);
	assert.equal(shortPassword.hasUnsavedChanges(), true);
	assert.equal(shortPassword._getPasswordValidationKey(), 'profile.passwordRule');
	assert.equal(shortPassword._canSaveChanges(), false);

	let mismatch = createProfileState({password: 'new-secret', confirmation: 'different'});
	assert.equal(mismatch._getPasswordValidationKey(), 'profile.passwordMismatch');
	assert.equal(mismatch.hasUnsavedChanges(), true);
	assert.equal(mismatch._canSaveChanges(), false);

	let valid = createProfileState({password: 'new-secret', confirmation: 'new-secret'});
	assert.equal(valid.hasPasswordChanges(), true);
	assert.equal(valid._canSaveChanges(), true);

	let invalidMetadata = createProfileState({lastName: '   '});
	assert.equal(invalidMetadata.hasMetadataChanges(), true);
	assert.equal(invalidMetadata._isMetadataDraftValid(), false);
	assert.equal(invalidMetadata.hasUnsavedChanges(), true);
	assert.equal(invalidMetadata._canSaveChanges(), false);
});

test('profile form adds accessible confirmation, reveal, Enter-submit and responsive layout without changing the API payload', () => {
	let source = readFileSync(repositoryRoot + 'public/js/gui/perspective/YLUserPerspective.js', 'utf8');
	let stylesheet = readFileSync(repositoryRoot + 'public/css/yleditor.css', 'utf8');
	assert.match(source, /<form class="user-account-form"[^>]*novalidate>/);
	assert.match(source, /class="form-control user-profile-password-confirmation"/);
	assert.match(source, /class="btn btn-outline-light user-password-toggle"[^>]*aria-pressed="false"/);
	assert.match(source, /class="btn btn-sm btn-light user-update-button"[^>]*type="submit"|type="submit" class="btn btn-sm btn-light user-update-button"/);
	assert.match(source, /this\._ui\.accountForm\.on\('submit'/);
	assert.match(source, /updateUserPassword\(this\._user, password\)/);
	assert.match(stylesheet, /\.user-password-grid[^}]*grid-template-columns: repeat\(2,/s);
	assert.match(stylesheet, /\.user-password-input-group \.user-password-toggle/);
	assert.match(stylesheet, /\.user-form-grid,\s*\.yleditor \.yleditor-userpane \.user-password-grid \{\s*grid-template-columns: 1fr;/s);
});

test('successful password updates rotate the service credentials used by subsequent requests', async (context) => {
	let manager = Object.create(YLServiceManager.prototype);
	manager._state = 1;
	manager._username = 'alice';
	manager._password = 'old-secret';
	manager._curUser = new YLUser({id: 1, userName: 'alice'});
	let requestAuthorization = null;
	let previousJQuery = globalThis.jQuery;
	context.after(() => {
		if ( previousJQuery === undefined ) delete globalThis.jQuery;
		else globalThis.jQuery = previousJQuery;
	});
	globalThis.jQuery = {
		ajax(options) {
			requestAuthorization = options.headers.Authorization;
			let request = {
				done(callback) {
					queueMicrotask(() => callback('true'));
					return request;
				},
				fail() { return request; }
			};
			return request;
		}
	};

	assert.equal(await manager.updateUserPassword(manager._curUser, 'new-secret'), true);
	assert.equal(requestAuthorization, 'Basic ' + btoa('alice:old-secret'));
	assert.equal(manager.credentials, btoa('alice:new-secret'));
});
