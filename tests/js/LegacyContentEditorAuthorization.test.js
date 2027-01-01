import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import test from 'node:test';

const repositoryRoot = fileURLToPath(new URL('../../', import.meta.url));

test('content editor mutations enforce roles and preserve legacy side effects', () => {
	let command = spawnSync('php', ['tests/php/legacy_content_editor_contract.php'], {
		cwd: repositoryRoot,
		encoding: 'utf8'
	});
	assert.equal(command.status, 0, command.stderr || command.stdout || 'Content-editor HTTP contract failed.');

	let audit = JSON.parse(command.stdout);
	assert.deepEqual(audit.attributeErrors, []);
	assert.equal(audit.routePolicyCount, 15);
	assert.equal(audit.readPolicyCount, 2);
	assert.equal(audit.payloadPolicyCount, 3);
	for ( let result of Object.values(audit.denied) ) {
		assert.equal(result.status, 403);
		assert.match(result.cacheControl, /no-store/);
	}
	assert.equal(audit.failClosed.missingObject.status, 404);
	assert.equal(audit.failClosed.missingDefaultContent.status, 404);
	assert.equal(audit.failClosed.missingLayer.status, 404);
	assert.equal(audit.failClosed.missingLinkTarget.status, 404);
	assert.equal(audit.failClosed.missingPayloadID.status, 400);
	assert.equal(audit.failClosed.malformedPayload.status, 400);
	assert.equal(audit.failClosed.missingURL.status, 404);
	assert.equal(audit.failClosed.missingURLID.status, 400);
	assert.equal(audit.failClosed.malformedURL.status, 400);
	assert.equal(audit.failClosed.invalidURLFields.status, 400);
	assert.equal(audit.failClosed.wrongURLType.status, 404);
	assert.equal(audit.failClosed.missingLightTable.status, 404);
	assert.equal(audit.failClosed.missingLightTableID.status, 400);
	assert.equal(audit.failClosed.malformedLightTable.status, 400);
	assert.equal(audit.failClosed.invalidLightTableFields.status, 400);
	assert.equal(audit.failClosed.wrongLightTableType.status, 404);
	assert.equal(audit.failClosed.invalidCreateURLFields.status, 400);
	assert.equal(audit.failClosed.invalidCreateLightTableFields.status, 400);
	for ( let result of Object.values(audit.failClosed) ) assert.match(result.cacheControl, /no-store/);

	assert.equal(audit.object.createdObject.status, 200);
	assert.equal(audit.object.createdObjectPersisted, true);
	assert.equal(audit.object.createdObjectInImport, true);
	assert.ok(audit.object.createdObject.body.metadata.length > 0);
	assert.equal(audit.object.adminObjectSort.status, 200);
	assert.equal(audit.object.objectSortPersisted, true);
	assert.equal(audit.object.foreignContentDefault.status, 409);
	assert.equal(audit.object.foreignContentDefault.body, false);
	assert.equal(audit.object.setDefault.status, 200);
	assert.equal(audit.object.setDefault.body, true);
	assert.equal(audit.object.defaultViewSet, true);
	assert.equal(audit.object.removeDefault.status, 200);
	assert.equal(audit.object.defaultViewRemoved, true);
	assert.equal(audit.object.crossProjectOwner.status, 403);
	assert.equal(audit.object.moveOwner.status, 200);
	assert.equal(audit.object.moveOwner.body, true);
	assert.equal(audit.object.contentOwnerMoved, true);
	assert.equal(audit.object.inscription.status, 200);
	assert.equal(audit.object.createdInscriptionPersisted, true);
	assert.ok(audit.object.inscription.body.metadata.length > 0);

	assert.equal(audit.layer.viewSort.status, 200);
	assert.equal(audit.layer.viewSortPersisted, true);
	assert.equal(audit.layer.createLayer.status, 200);
	assert.ok(audit.layer.createLayer.body.metadata.length > 0);
	assert.equal(audit.layer.updateLayer.status, 200);
	assert.equal(audit.layer.updateLayer.body, true);
	assert.equal(audit.layer.polygonPreserved, true);
	assert.equal(audit.layer.crossProjectTargetLink.status, 403);
	assert.equal(audit.layer.setLink.status, 200);
	assert.equal(audit.layer.linkSet, true);
	assert.equal(audit.layer.removeLink.status, 200);
	assert.equal(audit.layer.linkRemoved, true);
	assert.equal(audit.layer.removeLayer.status, 200);
	assert.equal(audit.layer.layerRemoved, true);
	assert.equal(audit.layer.sysopViewSort.status, 200);
	assert.equal(audit.layer.sysopSortPersisted, true);

	let content = audit.contentFamilies;
	assert.equal(content.createURL.status, 200);
	assert.equal(content.createdURLInImport, true);
	assert.equal(content.createText.status, 200);
	assert.ok(content.createText.body.metadata.length > 0);
	assert.equal(content.createdTextInImport, true);
	assert.equal(content.createLightTable.status, 200);
	assert.equal(content.createdLightTableInImport, true);
	assert.equal(content.createdLightTableUsesDirectFields, true);
	assert.equal(content.updateText.status, 200);
	assert.equal(content.updateText.body, true);
	assert.equal(content.updatedTextTitle, 'Updated text title');
	assert.equal(content.updatedTextContent, '<span class="bold">Legacy text</span>');
	assert.equal(content.updateURL.status, 200);
	assert.equal(content.updateURL.body, true);
	assert.equal(content.urlPersisted, true);
	assert.equal(content.updateLightTable.status, 200);
	assert.equal(content.updateLightTable.body, true);
	assert.equal(content.lightTablePersisted, true);
	assert.equal(content.guestTextList.status, 200);
	assert.ok(content.guestTextList.body.some(entry => entry.id === audit.ids.textOneId));
	assert.ok(content.guestTextList.body.some(entry => entry.id === audit.ids.createdTextId));
	assert.equal(content.guestLightTableList.status, 200);
	assert.ok(content.guestLightTableList.body.some(entry => entry.id === audit.ids.lightTableOneId));
	assert.ok(content.guestLightTableList.body.some(entry => entry.id === audit.ids.createdLightTableId));
	assert.equal(content.crossTextList.status, 403);
	assert.equal(content.crossLightTableList.status, 403);
	assert.equal(content.sysopOtherTextList.status, 200);
	assert.equal(content.sysopOtherTextList.body.length, 1);
	assert.equal(content.sysopOtherLightTableList.status, 200);
	assert.equal(content.sysopOtherLightTableList.body.length, 1);
	for ( let result of Object.values(content) ) {
		if ( result && typeof result === 'object' && 'status' in result ) assert.match(result.cacheControl, /no-store/);
	}

	assert.equal(audit.notifications.filter(message => message === 'create-element').length, 6);
	assert.equal(audit.notifications.filter(message => message === 'update-element').length, 11);
	assert.equal(audit.notifications.filter(message => message === 'add-content').length, 1);
	assert.equal(audit.notifications.filter(message => message === 'delete-element').length, 1);
	for ( let section of [audit.object, audit.layer] ) {
		for ( let result of Object.values(section) ) {
			if ( result && typeof result === 'object' && 'status' in result ) assert.match(result.cacheControl, /no-store/);
		}
	}
});

test('object and layer editor affordances are visibly read-only for Guests', () => {
	let objectEditor = readFileSync(repositoryRoot + 'public/js/components/YLObjectEditor.js', 'utf8');
	let layerEditor = readFileSync(repositoryRoot + 'public/js/components/YLLayerEditor.js', 'utf8');
	let objectList = readFileSync(repositoryRoot + 'public/js/gui/views/ObjectContentsListView.js', 'utf8');
	let layerList = readFileSync(repositoryRoot + 'public/js/gui/views/LayerListView.js', 'utf8');

	assert.match(objectEditor, /async updateSortOrder\(\) \{[\s\S]*?if \( !YLEditor\.gui\.checkEditAbility\(true\) \) return false;/);
	assert.match(objectEditor, /_addInscription\(\) \{\s*if \( !YLEditor\.gui\.checkEditAbility\(true\) \) return Promise\.resolve\(false\);/);
	assert.match(objectEditor, /_toggleDefaultView\(content = this\._content\) \{\s*if \( !content \|\| !YLEditor\.gui\.checkEditAbility\(true\) \) return Promise\.resolve\(false\);/);
	assert.match(objectList, /setItemEnabled\(this\._ui\.contextMenuItems\.newInscription, canEdit === true\)/);
	assert.match(objectList, /this\._ui\.optionsButton\.setEnabled\(canEdit === true\)/);

	assert.match(layerEditor, /async addLayer\([^)]*\) \{\s*if \( !YLEditor\.gui\.checkEditAbility\(false\) \) return false;/);
	assert.match(layerEditor, /async removeCurrentLayer\([\s\S]*?if \( !layer \|\| !YLEditor\.gui\.checkEditAbility\(false\) \) return false;/);
	assert.match(layerEditor, /async savePropertyChanges\(\) \{[\s\S]*?if \( !YLEditor\.gui\.checkEditAbility\(true\) \) return false;/);
	assert.match(layerEditor, /async updateSortOrder\(\) \{[\s\S]*?if \( !YLEditor\.gui\.checkEditAbility\(true\) \) return false;/);
	assert.match(layerList, /this\._ui\.addButton\.setEnabled\(canEdit\);/);
	assert.match(layerList, /this\._ui\.removeButton\.setEnabled\(canEdit && this\._layers\.length > 0\);/);
	assert.match(layerList, /this\._ui\.listitems\.get\(layer\)\.attr\('draggable', canEdit\);/);
	assert.match(layerList, /setItemEnabled\(this\._ui\.contextMenuItems\.createLayer, canEdit\)/);
	assert.match(layerList, /setItemEnabled\(this\._ui\.contextMenuItems\.removeLayer, canEdit && hasLayer\)/);
});

test('text, URL and light-table editors expose a useful read-only mode for Guests', () => {
	let metadataEditor = readFileSync(repositoryRoot + 'public/js/gui/views/GenericMetadataEditorView.js', 'utf8');
	let metadataControl = readFileSync(repositoryRoot + 'public/js/gui/MetadataEditorControl.js', 'utf8');
	let lightTable = readFileSync(repositoryRoot + 'public/js/gui/views/LightTableEditorView.js', 'utf8');
	let lightTableProperties = readFileSync(repositoryRoot + 'public/js/gui/views/LightTablePropertyEditorView.js', 'utf8');
	let groupContents = readFileSync(repositoryRoot + 'public/js/gui/views/GroupContentsView.js', 'utf8');
	let stylesheet = readFileSync(repositoryRoot + 'public/css/yleditor.css', 'utf8');

	assert.match(metadataEditor, /let canEdit = this\.emitIntent\('metadata-editor:can-edit', \{silent: true\}\) === true;/);
	assert.match(metadataEditor, /this\._metadataEditorControl\.setEditable\(canEdit\);/);
	assert.match(metadataEditor, /this\._ui\.saveButton\.setEnabled\(canEdit\);/);
	assert.match(metadataEditor, /this\._ui\.resetButton\.setEnabled\(canEdit\);/);
	assert.match(metadataControl, /if \( !editable && this\._metadata == null \) \{/);

	assert.match(lightTable, /let canEdit = this\._canEdit\(true\);/);
	assert.match(lightTable, /toggleClass\('yl-lighttable-readonly', !canEdit\)/);
	assert.match(lightTable, /binding\.editor\.attr\('contenteditable', canEdit \? 'true' : 'false'\)/);
	assert.match(lightTable, /find\('\.ui-resizable-handle'\)[\s\S]*?\.toggle\(canEdit\)/);
	assert.match(lightTable, /start: \(\) => \{\s*if \( !this\._canEdit\(false\) \) return false;/);
	assert.match(lightTable, /_bringFrameToFront\(frameID\) \{\s*if \( !this\._canEdit\(true\) \) return;/);
	assert.match(lightTable, /_syncAnnotationFromEditor\(\) \{\s*if \( !this\._canEdit\(true\) \) return;/);
	assert.match(stylesheet, /\.yl-lighttable-viewport-wrapper\.yl-lighttable-readonly \.yl-lighttable-frame-header \{[^}]*cursor: default/s);
	assert.match(lightTableProperties, /this\._ui\.languages\.prop\('disabled', !canEdit\);/);
	assert.match(lightTableProperties, /this\._ui\.titleField\.setEditable\(canEdit\);/);
	assert.match(groupContents, /setItemEnabled\(this\._ui\.contextMenuItems\.newText, canCreate\)/);
	assert.match(groupContents, /setItemEnabled\(this\._ui\.contextMenuItems\.newURL, canCreate\)/);
	assert.match(groupContents, /setItemEnabled\(this\._ui\.contextMenuItems\.newLightTable, canCreate\)/);
});
