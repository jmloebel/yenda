import assert from 'node:assert/strict';
import test from 'node:test';

import YLRichTextFieldControl, {
	getLegacyRichTextDropItem,
	LEGACY_RICH_TEXT_PRESENTATION_MODES
} from '../../public/js/gui/YLRichTextFieldControl.js';

test('legacy rich text remains stable while its browser editor initializes', () => {
	let control = Object.create(YLRichTextFieldControl.prototype);
	let model = '{#}regular{#}Legacy text';
	let calls = [];
	control._text = '';
	control._editorInitialized = false;
	control._applyingModel = false;
	control._dirty = false;
	control._ui = {
		value: {
			summernote(...args) { calls.push(args); }
		}
	};

	control.text = model;

	assert.equal(control.text, model);
	assert.deepEqual(calls, []);

	control._editorInitialized = true;
	let applyingDuringWrite = false;
	control._ui.value.summernote = (...args) => {
		applyingDuringWrite = control.isApplyingModel();
		calls.push(args);
	};
	control._applyTextModel();

	assert.equal(calls.length, 1);
	assert.equal(calls[0][0], 'code');
	assert.match(calls[0][1], /Legacy text/);
	assert.equal(applyingDuringWrite, true);
	assert.equal(control.isApplyingModel(), false);
});

test('untouched legacy models are returned byte-for-byte without browser reserialization', () => {
	let control = Object.create(YLRichTextFieldControl.prototype);
	control._text = '{#}literal{#}<b><i>combined</i></b>';
	control._editorInitialized = true;
	control._dirty = false;
	control._ui = {
		value: {
			summernote() { throw new Error('untouched content must not be read back from Summernote'); }
		}
	};

	assert.equal(control.text, '{#}literal{#}<b><i>combined</i></b>');
});

test('legacy toolbar exposes all six mutually exclusive Java presentation modes', () => {
	assert.deepEqual(LEGACY_RICH_TEXT_PRESENTATION_MODES, [
		'bold', 'italic', 'underline', 'superscript', 'subscript', 'literal'
	]);
});

test('Summernote context is resolved without obsolete button factory arguments', () => {
	let context = {modules: {editor: {}}};
	let control = Object.create(YLRichTextFieldControl.prototype);
	control._summernoteContext = null;
	control._ui = {value: {data(key) { return key === 'summernote' ? context : null; }}};

	assert.equal(control._createLegacyModeButton('bold').length, 0);
	assert.equal(control._createUnlinkButton().length, 0);
	assert.equal(control._getSummernoteContext(), context);
});

test('a single internal drag item becomes a UUID-first legacy link target', () => {
	let payload = JSON.stringify({
		items: [{baseID: 42, uuid: '123e4567-e89b-12d3-a456-426614174000', type: 'HIView', title: 'Detail'}]
	});
	let dataTransfer = {
		getData(type) { return type === 'application/x-yltransfer' ? payload : ''; }
	};

	assert.deepEqual(getLegacyRichTextDropItem(dataTransfer), {
		target: '123e4567-e89b-12d3-a456-426614174000',
		title: 'Detail',
		type: 'HIView'
	});
});

test('ambiguous or malformed internal drags do not create metadata links', () => {
	let transfer = (payload) => ({
		getData(type) { return type === 'application/x-yltransfer' ? payload : ''; }
	});

	assert.equal(getLegacyRichTextDropItem(transfer('{broken')), null);
	assert.equal(getLegacyRichTextDropItem(transfer(JSON.stringify({items: [{baseID: 1}, {baseID: 2}]}))), null);
	assert.equal(getLegacyRichTextDropItem(transfer(JSON.stringify({items: [{}]}))), null);
});
