import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import test from 'node:test';

const repositoryRoot = fileURLToPath(new URL('../../', import.meta.url));

test('Tag Explorer roles, persistence and membership invariants hold over real HTTP requests', () => {
	let command = spawnSync('php', ['tests/php/legacy_tag_explorer_contract.php'], {
		cwd: repositoryRoot,
		encoding: 'utf8'
	});
	assert.equal(command.status, 0, command.stderr || command.stdout || 'Tag Explorer HTTP contract failed.');

	let audit = JSON.parse(command.stdout);
	assert.equal(audit.read.guestRead.status, 200);
	assert.equal(audit.read.guestRead.body.length, 2);
	assert.equal(audit.read.crossProjectRead.status, 403);

	assert.equal(audit.create.guestCreate.status, 403);
	assert.equal(audit.create.crossProjectCreate.status, 403);
	assert.equal(audit.create.editorCreate.status, 200);
	assert.equal(audit.create.createdTagExists, true);

	assert.equal(audit.delete.guestDelete.status, 403);
	assert.equal(audit.delete.crossProjectDelete.status, 403);
	assert.equal(audit.delete.editorDelete.status, 200);
	assert.equal(audit.delete.tagOneRemoved, true);
	assert.equal(audit.delete.adminDeleteCreatedTag.status, 200);
	assert.equal(audit.delete.createdTagRemoved, true);
	assert.equal(audit.delete.sysopDeleteOtherProject.status, 200);
	assert.equal(audit.delete.otherTagRemoved, true);

	assert.equal(audit.membership.nestedTagCopy.status, 409);
	assert.equal(audit.membership.nestedTagCopy.body, false);
	assert.equal(audit.membership.nestedTagMove.status, 409);
	assert.equal(audit.membership.nestedTagMove.body, false);
	assert.equal(audit.membership.regularGroupTagCopy.status, 200);
	assert.deepEqual(audit.membership.tagMembership.body, [{id: audit.ids.tagTwoId}]);
	assert.equal(audit.membership.removeMembership.status, 200);
	assert.equal(audit.membership.regularMembershipRemoved, true);

	assert.equal(audit.notifications.filter(message => message === 'create-element').length, 1);
	assert.equal(audit.notifications.filter(message => message === 'delete-element').length, 3);
	for ( let section of [audit.read, audit.create, audit.delete, audit.membership] ) {
		for ( let result of Object.values(section) ) {
			if ( result && typeof result === 'object' && 'status' in result ) assert.match(result.cacheControl, /no-store/);
		}
	}
});

test('Tag Explorer keeps Guest browsing visible and gates every mutation affordance', () => {
	let tagExplorer = readFileSync(repositoryRoot + 'public/js/components/YLTagExplorer.js', 'utf8');
	assert.match(tagExplorer, /_loadGroups\(\) \{\s*return YLEditor\.manager\.getTagGroups\(\);/);
	assert.match(tagExplorer, /async _createGroup\(\) \{\s*if \( !YLEditor\.gui\.checkEditAbility\(false\) \) return false;/);
	assert.match(tagExplorer, /async _removeCurrentGroup\(\) \{\s*if \( !YLEditor\.gui\.checkEditAbility\(false\) \) return false;/);
	assert.match(tagExplorer, /_getTagListDropEffect\(targetTag, event\) \{\s*if \( !YLEditor\.gui\.checkEditAbility\(true\)/);
	assert.match(tagExplorer, /_getTagContentsDropEffect\(targetTag, event\) \{\s*if \( !YLEditor\.gui\.checkEditAbility\(true\)/);
	assert.match(tagExplorer, /async _transferItemsToTag\(targetTag, payload, options=\{\}\) \{\s*if \( !\(targetTag instanceof YLGroup\) \|\| targetTag\.type !== 'tag' \|\| !YLEditor\.gui\.checkEditAbility\(false\) \) return false;/);
});
