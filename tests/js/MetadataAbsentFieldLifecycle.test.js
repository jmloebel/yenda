import test from 'node:test';
import assert from 'node:assert/strict';
import MetadataEditorControl from '../../public/js/gui/MetadataEditorControl.js';
import MetadataHelper from '../../public/js/util/MetadataHelper.js';
import YLFlexMetadataRecord from '../../public/js/model/YLFlexMetadataRecord.js';
import {createMetadataSavepoint, restoreMetadataSavepoint} from '../../public/js/util/MetadataSavepoint.js';

function control(records) {
    const editor = Object.create(MetadataEditorControl.prototype);
    Object.assign(editor, {_metadata: records, _curLang: 'de', _languageKeys: records.map(r => r.language), _hasChanges: false,
        _titleEnabled: true, _sourceEnabled: true, _contentEnabled: true, _titleKey: 'title', _sourceKey: 'source', _contentKey: 'comment',
        _titleMetadata: {}, _sourceMetadata: {}, _contentMetadata: {}});
    for (const [key, buffer, field] of [['title', '_titleMetadata', '_titleField'], ['source', '_sourceMetadata', '_sourceField'], ['comment', '_contentMetadata', '_annotationRichTextControl']]) {
        for (const record of records) editor[buffer][record.language] = MetadataHelper.findValue('HIBase', key, record);
        editor[field] = {text: editor[buffer].de ?? ''}; // Native empty input / untouched Summernote getter.
    }
    return editor;
}
const record = (language, values) => new YLFlexMetadataRecord({id: language === 'de' ? 1 : 2, language,
    contents: Object.entries(values).map(([key, value], i) => ({id: i + 1, key, value}))});
const bytes = records => JSON.stringify(records.map(r => r.model));

test('absent title, source and annotation fields never dirty an untouched generic metadata editor', () => {
    for (const values of [{}, {'dc.title': 'Unrelated legacy field'}, {'HIBase.title': null, 'HIBase.source': '', 'HIBase.comment': null}]) {
        const records = [record('de', values)], before = bytes(records), editor = control(records);
        assert.equal(editor.hasChanges(), false);
        editor.syncChanges();
        assert.equal(bytes(records), before, 'No empty keys may be introduced merely by reading/syncing a clean form.');
    }
});

test('saving a real field edit preserves missing keys, other languages and literal rich-text bytes', () => {
    const literal = ' {#}literal{#}<p><b>original</b> &amp; text</p>\n';
    const records = [record('de', {'HIBase.title': 'Before', 'HIBase.comment': literal}), record('en', {'HIBase.title': 'English', 'custom.field': ' raw '})];
    const foreign = JSON.stringify(records[1].model), editor = control(records);
    editor._titleField.text = 'After';
    assert.equal(editor.hasChanges(), true); editor.syncChanges();
    assert.equal(MetadataHelper.findValue('HIBase', 'title', records[0]), 'After');
    assert.equal(MetadataHelper.findValue('HIBase', 'comment', records[0]), literal);
    assert.equal(MetadataHelper.findValue('HIBase', 'source', records[0]), null);
    assert.equal(JSON.stringify(records[1].model), foreign);
    assert.equal(editor.hasChanges(), false);
});

test('explicit deletion and new text still dirty the editor and a failed write remains retryable', () => {
    const records = [record('de', {'HIBase.title': 'Delete me', 'HIBase.comment': ''})], editor = control(records);
    editor._titleField.text = '';
    assert.equal(editor.hasChanges(), true); editor.syncChanges();
    assert.equal(MetadataHelper.findValue('HIBase', 'title', records[0]), '');
    editor._annotationRichTextControl.text = '{#}regular{#}New text';
    assert.equal(editor.hasChanges(), true);
    editor.markChangesPending();
    assert.equal(editor.hasChanges(), true);
    editor.syncChanges();
    assert.equal(MetadataHelper.findValue('HIBase', 'comment', records[0]), '{#}regular{#}New text');
    assert.equal(editor.hasChanges(), false);
});

test('repeated failed saves restore typed contents and a retry submits the edited wire values', () => {
    const literal = '{#}literal{#}<p><strong>English baseline</strong></p>';
    const records = [record('de', {'HIBase.title': 'Before', 'HIBase.comment': ''}), record('en', {'HIBase.comment': literal})];
    const before = bytes(records), modelReference = records[0].model, editor = control(records);
    editor._titleField.text = 'After';
    editor._annotationRichTextControl.text = '{#}regular{#}Review_A-B\nSecond line';
    for (let failure = 0; failure < 2; failure++) {
        const savepoint = createMetadataSavepoint(records);
        editor.syncChanges();
        assert.equal(records[0].model.contents[0].value, 'After');
        assert.equal(restoreMetadataSavepoint(records, savepoint), true);
        assert.equal(bytes(records), before);
        assert.equal(records[0].model, modelReference);
        assert.equal(MetadataHelper.findValue('HIBase', 'title', records[0]), 'Before');
        assert.equal(records[0].contents[0].model, records[0].model.contents[0]);
        editor.markChangesPending();
        assert.equal(editor.hasChanges(), true);
    }
    editor.syncChanges();
    const wire = JSON.parse(bytes(records));
    assert.equal(wire[0].contents[0].value, 'After');
    assert.equal(wire[0].contents[1].value, '{#}regular{#}Review_A-B\nSecond line');
    assert.equal(wire[1].contents[0].value, literal);
    assert.equal(editor.hasChanges(), false);
});

test('an invalid typed rollback snapshot refuses before mutating any record', () => {
    const records = [record('de', {'HIBase.title': 'Before'}), record('en', {'HIBase.title': 'English'})];
    const savepoint = createMetadataSavepoint(records);
    MetadataHelper.setValue('HIBase', 'title', 'Draft', records[0]);
    const before = bytes(records);
    savepoint[1].contents = null;
    assert.equal(restoreMetadataSavepoint(records, savepoint), false);
    assert.equal(bytes(records), before);
});
