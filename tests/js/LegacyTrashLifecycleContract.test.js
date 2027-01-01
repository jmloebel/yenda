import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import test from 'node:test';

import YLGroupBrowser from '../../public/js/components/YLGroupBrowser.js';

const repositoryRoot = fileURLToPath(new URL('../../', import.meta.url));
const originalEditorRuntime = globalThis.YLEditor;

test.afterEach(() => {
	if ( originalEditorRuntime === undefined ) delete globalThis.YLEditor;
	else globalThis.YLEditor = originalEditorRuntime;
});

test('trash contents follow the Java client guard and cannot open an editor', () => {
	let dialogs = [];
	globalThis.YLEditor = {
		manager: {importGroup: null, trashGroup: null},
		gui: {displayInfoDialog: (...args) => dialogs.push(args)}
	};
	let browser = Object.create(YLGroupBrowser.prototype);
	browser._groupContentsView = {getCurrentGroup: () => ({id: 12, type: 'trash'})};
	assert.equal(browser.handleViewIntent('content-list-open', {content: {baseID: 20}}, null), true);
	assert.equal(dialogs.length, 1);

	browser._groupContentsView = {getCurrentGroup: () => ({id: 13, type: 'regular'})};
	assert.equal(browser.handleViewIntent('content-list-open', {content: {baseID: 20}}, null), false);
});

test('trash moves are complete, idempotent and atomic across their legacy cascade', () => {
	let command = spawnSync('php', ['tests/php/legacy_trash_lifecycle_contract.php'], {
		cwd: repositoryRoot,
		encoding: 'utf8'
	});
	assert.equal(command.status, 0, command.stderr || command.stdout || 'Trash lifecycle HTTP contract failed.');

	let audit = JSON.parse(command.stdout);
	let {responses, successfulState, rollbackState, ids} = audit;
	assert.equal(responses.guestDenied.status, 403);
	assert.equal(responses.objectMoved.status, 200);
	assert.equal(responses.objectMoved.body, true);
	assert.equal(responses.objectRepeated.status, 200);
	assert.equal(responses.objectRepeated.body, false);
	assert.equal(responses.viewMoved.status, 200);
	assert.equal(responses.viewMoved.body, true);
	assert.equal(responses.viewRepeated.status, 200);
	assert.equal(responses.viewRepeated.body, false);
	assert.equal(responses.damagedProject.status, 409);
	assert.equal(responses.damagedProject.body, false);
	assert.equal(responses.rolledBack.status, 409);
	assert.equal(responses.rolledBack.body, false);
	for (let response of Object.values(responses)) assert.match(response.cacheControl, /no-store/);

	assert.equal(successfulState.objectInTrash, 1);
	assert.equal(successfulState.objectInImport, 0);
	for (let memberships of Object.values(successfulState.affectedMemberships)) {
		assert.deepEqual(memberships, {regular: 0, tag: 0});
	}
	assert.equal(successfulState.projectStart, null);
	assert.deepEqual(
		successfulState.incomingLinks.map(({LINK_id}) => LINK_id),
		[null, null, null]
	);
	assert.notEqual(successfulState.wrapperId, ids.standaloneSource);
	assert.equal(successfulState.wrapperInTrash, 1);
	assert.equal(successfulState.viewDirectlyInTrash, 0);
	assert.equal(successfulState.standaloneRegular, 0);
	assert.equal(successfulState.standaloneTag, 0);
	assert.equal(successfulState.standaloneLayerRegular, 0);
	assert.equal(successfulState.standaloneLayerTag, 0);
	assert.deepEqual(successfulState.sourceObject, {DEFAULTVIEW_id: null, sortorder: ''});
	assert.equal(successfulState.wrapperMetadata, 1);
	assert.equal(successfulState.wrapperCount, 4);
	assert.equal(successfulState.damagedImportMembership, 1);

	assert.equal(rollbackState.import, 1);
	assert.equal(rollbackState.regular, 1);
	assert.equal(rollbackState.tag, 1);
	assert.equal(rollbackState.trash, 0);
	assert.equal(rollbackState.projectStart, ids.rollbackText);
	assert.equal(rollbackState.incomingLink, ids.rollbackText);
	assert.deepEqual(
		Object.values(rollbackState.sortOrders).sort(),
		['', String(ids.rollbackText), String(ids.rollbackText), String(ids.rollbackText)].sort()
	);
	assert.deepEqual(audit.notifications, ['add-trash', 'add-trash']);
	for (let data of audit.notificationData) {
		assert.equal(data._type, 'legacy-entity');
		assert.equal(data.schemaVersion, 1);
		assert.equal(data.projectID > 0, true);
		assert.equal(typeof data.label, 'string');
		assert.equal(data.label.length > 0, true);
	}
});
