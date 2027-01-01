import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import test from 'node:test';

const repositoryRoot = fileURLToPath(new URL('../../', import.meta.url));
const allowed = {status: null, cacheControl: null};

test('group browsing, media and metadata enforce project read and edit roles', () => {
	let command = spawnSync('php', ['tests/php/legacy_group_browser_authorization.php'], {
		cwd: repositoryRoot,
		encoding: 'utf8'
	});
	assert.equal(command.status, 0, command.stderr || command.stdout || 'Group-browser authorization audit failed.');

	let audit = JSON.parse(command.stdout);
	assert.deepEqual(audit.attributeErrors, []);
	assert.equal(audit.routePolicyCount, 29);
	assert.equal(audit.payloadPolicyCount, 2);

	assert.deepEqual(audit.directRead.guest, allowed);
	assert.equal(audit.directRead.crossProjectAdmin.status, 403);
	assert.deepEqual(audit.resourceRead.guest, allowed);
	assert.equal(audit.resourceRead.crossProjectAdmin.status, 403);
	assert.deepEqual(audit.resourceRead.ownProjectAdmin, allowed);
	assert.equal(audit.resourceRead.missing.status, 404);

	assert.equal(audit.directEdit.guest.status, 403);
	assert.deepEqual(audit.directEdit.user, allowed);
	assert.deepEqual(audit.directEdit.admin, allowed);
	assert.equal(audit.directEdit.crossProjectAdmin.status, 403);
	assert.equal(audit.resourceEdit.guest.status, 403);
	assert.deepEqual(audit.resourceEdit.user, allowed);
	assert.deepEqual(audit.resourceEdit.admin, allowed);
	assert.equal(audit.resourceEdit.crossProjectAdmin.status, 403);

	assert.equal(audit.payloadEdit.guest.status, 403);
	assert.deepEqual(audit.payloadEdit.user, allowed);
	assert.deepEqual(audit.payloadEdit.admin, allowed);
	assert.equal(audit.payloadEdit.crossProjectAdmin.status, 403);
	assert.deepEqual(audit.payloadEdit.ownProjectAdmin, allowed);
	assert.equal(audit.payloadEdit.mixedProjects.status, 403);
	assert.equal(audit.payloadEdit.mixedProjectsWithBothRoles.status, 403);
	assert.deepEqual(audit.payloadEdit.duplicateOwnRecord, allowed);
	assert.equal(audit.payloadEdit.missingRecord.status, 404);
	assert.equal(audit.payloadEdit.missingID.status, 400);
	assert.equal(audit.payloadEdit.wrongShape.status, 400);
	assert.equal(audit.payloadEdit.emptyCollection.status, 400);
	assert.equal(audit.payloadEdit.malformedJSON.status, 400);

	assert.equal(audit.failure.missingIdentity.status, 401);
	assert.equal(audit.failure.unavailableRouteStorage.status, 503);
	assert.equal(audit.failure.unavailablePayloadStorage.status, 503);
	assert.deepEqual(audit.failure.sysopRoute, allowed);
	assert.deepEqual(audit.failure.sysopPayload, allowed);

	for ( let group of [audit.directRead, audit.resourceRead, audit.directEdit, audit.resourceEdit, audit.payloadEdit, audit.failure] ) {
		for ( let result of Object.values(group) ) {
			if ( result.status !== null ) assert.match(result.cacheControl, /no-store/);
		}
	}
});

test('group-browser mutation affordances remain role-gated while Guest browsing stays available', () => {
	let groupBrowser = readFileSync(repositoryRoot + 'public/js/components/YLGroupBrowser.js', 'utf8');
	assert.match(groupBrowser, /async _createGroup\(\) \{\s*if \( !YLEditor\.gui\.checkEditAbility\(false\) \) return false;/);
	assert.match(groupBrowser, /async _removeCurrentGroup\(\) \{\s*if \( !YLEditor\.gui\.checkEditAbility\(false\) \) return false;/);
	assert.match(groupBrowser, /_getGroupListDropEffect\(targetGroup, event\) \{\s*if \( !YLEditor\.gui\.checkEditAbility\(true\)/);
	assert.match(groupBrowser, /_getGroupContentsDropEffect\(targetGroup, event\) \{\s*if \( !YLEditor\.gui\.checkEditAbility\(true\)/);
	assert.match(groupBrowser, /async _transferItemsToGroup\(targetGroup, payload, options=\{\}\) \{\s*if \( !\(targetGroup instanceof YLGroup\) \|\| !YLEditor\.gui\.checkEditAbility\(false\) \) return false;/);
});

test('multi-resource mutations reject cross-project IDs before preserving valid legacy side effects', () => {
	let command = spawnSync('php', ['tests/php/legacy_multi_resource_mutation_contract.php'], {
		cwd: repositoryRoot,
		encoding: 'utf8'
	});
	assert.equal(command.status, 0, command.stderr || command.stdout || 'Multi-resource mutation HTTP contract failed.');

	let audit = JSON.parse(command.stdout);
	for ( let result of Object.values(audit.denied) ) {
		assert.equal(result.status, 403);
		assert.match(result.cacheControl, /no-store/);
	}
	assert.equal(audit.missingTarget.status, 404);
	assert.match(audit.missingTarget.cacheControl, /no-store/);

	for ( let result of Object.values(audit.valid) ) {
		assert.equal(result.status, 200);
		assert.equal(result.body, true);
	}
	assert.deepEqual(audit.state, {
		movableInGroupOne: true,
		movableRemovedFromGroupTwo: true,
		movableRemovedFromImport: true,
		crossProjectGroupUntouched: true,
		startObjectPersisted: true,
		trashElementDeleted: true,
		otherElementPreserved: true
	});
	assert.equal(audit.notifications.filter(message => message === 'remove-group').length, 2);
	assert.equal(audit.notifications.filter(message => message === 'add-group').length, 2);
	assert.equal(audit.notifications.filter(message => message === 'update-project-start').length, 1);
	assert.equal(audit.notifications.filter(message => message === 'delete-element').length, 1);
});
