import YLSimpleTextFieldControl from './YLSimpleTextFieldControl.js';
import YLRichTextFieldControl from './YLRichTextFieldControl.js';
import MetadataHelper from '../util/MetadataHelper.js';

// A missing key and an empty form both display no text. This is a comparison
// only: never materialize absent keys or normalize stored rich-text bytes.
function metadataFieldChanged(before, after, richText=false) {
	let stored = String(before == null ? '' : before);
	let edited = String(after == null ? '' : after);
	return richText ? stored.trim() !== edited.trim() : stored !== edited;
}

/**
 * @author Jens-Martin Loebel
 */
export default class MetadataEditorControl {
	constructor(titleKey, titleName, sourceKey, sourceName, contentKey, contentName) {
		this._titleKey = titleKey;
		this._titleName = titleName;
		this._sourceKey = sourceKey;
		this._sourceName = sourceName;
		this._contentKey = contentKey;
		this._contentName = contentName;
	        this._titleMetadata = {};
	        this._sourceMetadata = {};
	        this._contentMetadata = {};

		this._ui = {};
		this._languageKeys = [];
		this._titleEnabled = (titleKey) ? true : false;
		this._sourceEnabled = (sourceKey) ? true : false;
		this._contentEnabled = (contentKey) ? true : false;
		this._baseID = 0;
		this._metadata = null;
		this._defLang = null;
		this._hasChanges = false;
		this._curLang = null;
		this._transcriptionHandler = null;
		this._transcriptionEnabled = false;
		this._editable = true;

		this.initComponents();
	}

	get ui() {
		return this._ui.element;
	}

	get baseID() {
		return this._baseID;
	}
	set baseID(baseID) {
		this._baseID = baseID;
	}

	updateLanguage(titleName, sourceName, contentName) {
		if ( titleName != null ) this._titleName = titleName;
		if ( sourceName != null ) this._sourceName = sourceName;
		if ( contentName != null ) this._contentName = contentName;
	        if (this._titleEnabled) this._titleField.updateTitle(this._titleName);
	        if (this._sourceEnabled) this._sourceField.updateTitle(this._sourceName);
	        if (this._contentEnabled) this._annotationRichTextControl.updateTitle(this._contentName);
		if (this._contentEnabled) this._annotationRichTextControl.updateLanguage();

		this.buildLanguages();
	}

	setTagCount() {}

	setMetadata(metadata, defLang) {
		this._metadata = metadata;
		this._defLang = defLang;
		this.buildLanguages();

		// buffer model metadata
		this._titleMetadata = {};
		this._sourceMetadata = {};
		this._contentMetadata = {};

		for ( let lang of this._languageKeys ) {
			if ( this._titleEnabled )
				this._titleMetadata[lang] = MetadataHelper.findValue("HIBase", this._titleKey, MetadataHelper.getDefaultMetadataRecord(metadata, lang));
			if ( this._sourceEnabled )
				this._sourceMetadata[lang] = MetadataHelper.findValue("HIBase", this._sourceKey, MetadataHelper.getDefaultMetadataRecord(metadata, lang));
			if ( this._contentEnabled )
				this._contentMetadata[lang] = MetadataHelper.findValue("HIBase", this._contentKey, MetadataHelper.getDefaultMetadataRecord(metadata, lang));
		}

		// set fields to project default language
		if ( metadata != null ) {
			this.setMetadataFields();
		}
		this._applyEditability();

		this._hasChanges = false;
	}

	getMetadata() {
		return this._metadata;
	}

	setEmptyText(emptyText) {
		this._titleField.setEmptyText(emptyText);
	}

	focusTitle({select=true}={}) {
		if (!this._titleEnabled || !this._titleField) return false;
		if (select && typeof this._titleField.focusAndSelect === 'function') return this._titleField.focusAndSelect();
		this._titleField.setFocus(true);
		return true;
	}

	hasChanges() {
		if ( this._metadata == null ) return false;

//		console.log("-->", this.entryModified());
//		this.syncToBuffer();
//		console.log("-->", this.entryModified());
//		console.log('-----');

		// check changes
		this.syncToBuffer();
		if ( !this._hasChanges && this.entryModified() ) this._hasChanges = true;

		return this._hasChanges;
	}

	syncChanges() {
		if ( this._metadata == null ) return;

		// sync changes back to model
		if ( this.hasChanges() ) {
			for ( let lang of this._languageKeys ) {
				if ( this._titleEnabled && this._fieldChanged(lang, this._titleKey, this._titleMetadata[lang]) ) MetadataHelper.setValue(
					"HIBase",
					this._titleKey,
					this._titleMetadata[lang],
					MetadataHelper.getDefaultMetadataRecord(this._metadata, lang)
				);

				if ( this._sourceEnabled && this._fieldChanged(lang, this._sourceKey, this._sourceMetadata[lang]) ) MetadataHelper.setValue(
					"HIBase",
					this._sourceKey,
					this._sourceMetadata[lang],
					MetadataHelper.getDefaultMetadataRecord(this._metadata, lang)
				);

				if ( this._contentEnabled && this._fieldChanged(lang, this._contentKey, this._contentMetadata[lang], true) ) MetadataHelper.setValue(
					"HIBase",
					this._contentKey,
					this._contentMetadata[lang],
					MetadataHelper.getDefaultMetadataRecord(this._metadata, lang)
				);
			};

			this._hasChanges = false;
		}
	}

	markChangesPending() {
		if ( this._metadata != null ) this._hasChanges = true;
	}

	resetChanges() {
		if ( this._metadata == null ) return;

		for ( let lang of this._languageKeys ) {
			if ( this._titleEnabled ) this._titleMetadata[lang] = MetadataHelper.findValue(
				"HIBase",
				this._titleKey,
				MetadataHelper.getDefaultMetadataRecord(this._metadata, lang)
			);

			if ( this._sourceEnabled ) this._sourceMetadata[lang] = MetadataHelper.findValue(
				"HIBase",
				this._sourceKey,
				MetadataHelper.getDefaultMetadataRecord(this._metadata, lang)
			);

			if ( this._contentEnabled ) this._contentMetadata[lang] = MetadataHelper.findValue(
				"HIBase",
				this._contentKey,
				MetadataHelper.getDefaultMetadataRecord(this._metadata, lang)
			);
		}

		this._hasChanges = false;
		this.setMetadataFields();
	}


	getTagsButton() {
		return this._ui.tagsButton;
	}

	setHeight(height) {
		this._height = height;
		this._annotationRichTextControl.height = height;
	}

	setTranscriptionAction(handler, enabled=true) {
		this._transcriptionHandler = typeof handler === 'function' ? handler : null;
		this._transcriptionEnabled = enabled === true;
		if (this._contentEnabled) this._annotationRichTextControl.setAssistanceAction(this._transcriptionHandler, this._transcriptionEnabled && ['de','en'].includes(this._curLang));
	}

	getTranscriptionContext() {
		if (!this._metadata || !this._contentEnabled || !this._curLang) return null;
		this.syncToBuffer();
		let record = MetadataHelper.getDefaultMetadataRecord(this._metadata, this._curLang);
		return {
			recordId: record && Number.isFinite(record.id) ? record.id : null,
			targetKey: 'HIBase.' + this._contentKey,
			targetLanguage: this._curLang,
			currentValue: this._contentMetadata[this._curLang] || ''
		};
	}

	async applyTranscription(value, mode, chunks=null) {
		if (!this._contentEnabled || !this._curLang) throw new Error('research_assistance_target_invalid');
		let result = await this._annotationRichTextControl.applyAssistanceText(value, mode, chunks);
		this._contentMetadata[this._curLang] = result.after;
		this._hasChanges = true;
		return result;
	}

	restoreTranscription(value) {
		if (!this._contentEnabled || !this._curLang) return;
		this._contentMetadata[this._curLang] = String(value == null ? '' : value);
		this._annotationRichTextControl.text = this._contentMetadata[this._curLang];
		this._hasChanges = this.entryModified();
	}

	isApplyingProgrammaticChanges() {
		return this._contentEnabled
			&& this._annotationRichTextControl
			&& this._annotationRichTextControl.isApplyingModel();
	}

	setMultiLanguage(enabled) {
		if ( !enabled ) this._ui.element.find('.language-widget').remove();
	}

	setMetadataFields() {
		if ( this._metadata == null ) return;

		if ( this._metadata.length > 0 ) {
                	if (this._contentEnabled) {
				this._annotationRichTextControl.text = this._contentMetadata[this._curLang];
				this._annotationRichTextControl.height = 'auto';
				if ( this._height ) this._annotationRichTextControl.height = this._height;
			}

                	if (this._sourceEnabled) this._sourceField.text = this._sourceMetadata[this._curLang];

			if (this._titleEnabled) {
				this._titleField.text = this._titleMetadata[this._curLang];
				this._titleField.setFocus(true);
				this._titleField.setFocus(false);
			}
		}
        }

	getLanguageUI(lang) {
		let langUI = $(this._ui.languageTemplate);
		langUI.attr('value', lang);
		langUI.text(lang.toUpperCase());
		return langUI;
	}

	buildLanguages() {
		this._languageKeys = [];
		this._ui.languages.empty();
		let hasDefLang = false;
		if ( this._metadata != null ) {
			for ( let record of this._metadata ) {
				this._languageKeys.push(record.language);
				this._ui.languages.append(this.getLanguageUI(record.language));
				if ( this._defLang && record.language == this._defLang ) hasDefLang = true;
			};
			if ( this._defLang && hasDefLang && this._languageKeys.indexOf(this._defLang) >= 0 ) this._ui.languages.val(this._defLang);
			this._curLang = this._ui.languages.val();
		} else this._curLang = null;
	}

	setEditable(editable) {
		this._editable = editable === true;
		this._applyEditability();
	}

	_applyEditability() {
		let editable = this._editable === true && this._metadata != null;
		let readOnly = !editable && this._metadata != null;
		// Language selection is navigation, not a research-data mutation.
		this._ui.languages.prop('disabled', this._metadata == null);
		this._titleField.setEditable(editable, {readOnly});
		this._sourceField.setEditable(editable, {readOnly});
		this._annotationRichTextControl.setEditable(editable, {readOnly});
		if (this._contentEnabled) this._annotationRichTextControl.setAssistanceAction(this._transcriptionHandler, editable && this._transcriptionEnabled && ['de','en'].includes(this._curLang));
		// A read-only project still displays its metadata. Clearing is only
		// appropriate when no record is loaded at all.
		if ( !editable && this._metadata == null ) {
			this._ui.languages.empty();
			this._titleField.text = '';
			this._sourceField.text = '';
			this._annotationRichTextControl.text = '';
		}
	}

	_fieldChanged(language, key, value, richText=false) {
		let stored = MetadataHelper.findValue('HIBase', key, MetadataHelper.getDefaultMetadataRecord(this._metadata, language));
		return metadataFieldChanged(stored, value, richText);
	}

	entryModified() {
		if ( this._metadata == null ) return false;

		for ( let lang of this._languageKeys ) {
			if ( this._titleEnabled && this._fieldChanged(lang, this._titleKey, this._titleMetadata[lang]) ) return true;
			if ( this._sourceEnabled && this._fieldChanged(lang, this._sourceKey, this._sourceMetadata[lang]) ) return true;
			if ( this._contentEnabled && this._fieldChanged(lang, this._contentKey, this._contentMetadata[lang], true) ) return true;
		}
		return false;
	}


	syncToBuffer() {
		if ( this._metadata != null ) {
			// sync current entry to the metadata buffer
			if ( this._titleEnabled )
				this._titleMetadata[this._curLang] = this._titleField.text;
			if ( this._sourceEnabled )
				this._sourceMetadata[this._curLang] = this._sourceField.text;
			if ( this._contentEnabled )
				this._contentMetadata[this._curLang] = this._annotationRichTextControl.text;
		}
	}

	initComponents() {
		this._ui.template = '<div class="ylmetadatacontrol"><div class="d-flex justify-content-end ms-2 me-2 mt-2 language-widget"><div class="input-group input-group-sm"><label class="input-group-text"><i class="fas fa-globe"></i></label><select class="form-select language-value"></select></div></div></div>';
		this._ui.languageTemplate = '<option></option>';
		this._ui.element = $(this._ui.template);
		this._ui.languages = this._ui.element.find('.language-value');

		this._titleField = new YLSimpleTextFieldControl(this._titleName);
		this._sourceField = new YLSimpleTextFieldControl(this._sourceName);
		this._annotationRichTextControl = new YLRichTextFieldControl(this._contentName);
		this._annotationRichTextControl.height = 'auto';

		if ( this._titleEnabled ) this._ui.element.append(this._titleField.ui);
		if ( this._sourceEnabled ) this._ui.element.append(this._sourceField.ui);
		if ( this._contentEnabled ) this._ui.element.append(this._annotationRichTextControl.ui);

		// events
		this._ui.languages.on('change', this, this._languageSelected);
	}

	_languageSelected(event) {
		let control = event.data;
		if ( !(control instanceof MetadataEditorControl) ) return;
		if ( control._metadata == null ) return

		control._ui.element.trigger('yenda:metadata-language-changing', [{from: control._curLang, to: control._ui.languages.val()}]);
		// trigger change state update
		control.hasChanges();
		// save changes to buffer
		control.syncToBuffer();
		control._curLang = control._ui.languages.val();
		control.setMetadataFields();
		control.setTranscriptionAction(control._transcriptionHandler, control._transcriptionEnabled);
		control._ui.element.trigger('yenda:metadata-language-changed', [{language: control._curLang}]);
	}
}
