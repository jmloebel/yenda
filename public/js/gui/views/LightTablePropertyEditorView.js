import GUIView from './GUIView.js';
import UIButton from '../UIButton.js';
import YLBaseTagsControl from '../YLBaseTagsControl.js';
import YLSimpleTextFieldControl from '../YLSimpleTextFieldControl.js';
import MetadataHelper from '../../util/MetadataHelper.js';
import {t} from '../../util/Localization.js';

export default class LightTablePropertyEditorView extends GUIView {
	constructor(defaultLanguage = 'de', projectLanguages = []) {
		super(t('lighttable.metadata'), '#90ADD8');
		this._defaultLanguage = defaultLanguage || 'de';
		this._projectLanguages = Array.isArray(projectLanguages) ? projectLanguages.slice() : [];
		this._lightTable = null;
		this._titleLanguageKeys = [];
		this._titleLanguage = this._defaultLanguage;
		this._selectionState = null;
		this._controlState = {
			canEdit: false,
			dirty: false
		};
		this.initComponents();
		this.updateLanguage();
		this.setDisplayPanel(this._ui.panel);
	}

	setDefaultLanguage(languageID) {
		this._defaultLanguage = languageID || 'de';
		this._buildLanguages();
		this.updateLanguage();
	}

	setProjectLanguages(projectLanguages = []) {
		this._projectLanguages = Array.isArray(projectLanguages) ? projectLanguages.slice() : [];
		this._buildLanguages();
		this.updateLanguage();
	}

	setLightTable(lightTable = null) {
		this._lightTable = lightTable;
		this._ui.tagsButton.setBase(lightTable);
		this._buildLanguages();
		this.updateUI();
	}

	setTimeLabel(info) {
		this._ui.toolbarLabel.text(info);
	}

	refreshTagCount() {
		return this._ui.tagsButton.refreshTagCount();
	}

	getTitleLanguage() {
		return this._titleLanguage || this._defaultLanguage;
	}

	setTitleLanguage(languageID, {silent = false} = {}) {
		let nextLanguage = String(languageID || '').trim();
		if ( this._titleLanguageKeys.length === 0 ) this._buildLanguages();
		if ( nextLanguage.length === 0 || this._titleLanguageKeys.indexOf(nextLanguage) < 0 ) {
			nextLanguage = this._titleLanguageKeys.indexOf(this._defaultLanguage) >= 0 ? this._defaultLanguage : (this._titleLanguageKeys[0] || this._defaultLanguage);
		}
		this._titleLanguage = nextLanguage;
		if ( this._ui.languages ) this._ui.languages.val(this._titleLanguage);
		if ( !silent ) this.emitIntent('lighttable-editor:title-language-change', {language: this._titleLanguage});
		return this._titleLanguage;
	}

	setTitleValue(value, languageID = null) {
		if ( languageID != null ) this.setTitleLanguage(languageID, {silent: true});
		this._ui.titleField.text = (value == null) ? '' : String(value);
	}

	setDebugXML(xml) {
		this._ui.debugTextarea.val((xml == null) ? '' : String(xml));
	}

	showDebugXML() {
		this._ui.debugDetails.prop('open', true);
		let textarea = this.getDebugTextarea();
		if ( textarea ) {
			textarea.focus();
			textarea.select();
		}
	}

	getDebugTextarea() {
		return this._ui.debugTextarea && this._ui.debugTextarea.length > 0 ? this._ui.debugTextarea.get(0) : null;
	}

	setDirtyState(isDirty) {
		this._controlState.dirty = isDirty === true;
		this.updateUI();
	}

	setSelectionState(selectionState = null) {
		this._selectionState = selectionState;
	}

	setControlState(state = {}) {
		this._controlState = Object.assign({}, this._controlState, state || {});
		let canEdit = this._controlState.canEdit === true;
		let hasBase = this._lightTable != null;
		this._ui.saveButton.setEnabled(canEdit && this._controlState.dirty === true);
		this._ui.resetButton.setEnabled(this._controlState.dirty === true);
		this._ui.tagsButton.setEnabled(hasBase);
		this._ui.languages.prop('disabled', !canEdit);
		this._ui.titleField.setEditable(canEdit);
	}

	updateLanguage() {
		this.title = t('lighttable.metadata');
		this._ui.titleField.updateTitle(t('metadata.title'));
		this._ui.debugSummary.text(t('lighttable.debug'));
		this._ui.debugCopyButton.text(t('lighttable.copyXML'));
		this._ui.debugShowButton.text(t('lighttable.selectXML'));
		this._ui.resetButton.ui.attr('title', t('lighttable.reset'));
		this._ui.saveButton.ui.attr('title', t('common.save'));
		this._ui.tagsButton.updateLanguage();
		this.updateUI();
	}

	updateUI() {
		if ( this._lightTable ) this.setTimeLabel(MetadataHelper.getFuzzyDate(this._lightTable.timestamp));
		else this.setTimeLabel('');
		this.setControlState(this._controlState);
	}

	initComponents() {
		this._preferredWidth = 360;
		this._preferredHeight = 760;
		this._preferredGutter = '3fr';
		this._ui.element.addClass('yl-lighttable-properties-view');
		this._ui.panel = $(
			'<div class="yl-lighttable-properties-panel">'
			+ '<section class="yl-lighttable-properties-section yl-lighttable-properties-section-primary">'
			+ '<div class="ylmetadatacontrol yl-lighttable-title-metadata">'
			+ '<div class="d-flex justify-content-end ms-2 me-2 mt-2 language-widget"><div class="input-group input-group-sm"><label class="input-group-text"><i class="fas fa-globe"></i></label><select class="form-select language-value"></select></div></div>'
			+ '<div class="yl-lighttable-title-field-host"></div>'
			+ '</div>'
			+ '</section>'
			+ '<details class="yl-lighttable-debug">'
			+ '<summary></summary>'
			+ '<textarea class="form-control form-control-sm yl-lighttable-debug-xml" readonly spellcheck="false"></textarea>'
			+ '<div class="yl-lighttable-debug-actions"></div>'
			+ '</details>'
			+ '</div>'
		);

		this._ui.languageTemplate = '<option></option>';
		this._ui.languages = this._ui.panel.find('.language-value');
		this._ui.titleFieldHost = this._ui.panel.find('.yl-lighttable-title-field-host');
		this._ui.titleField = new YLSimpleTextFieldControl('Titel');
		this._ui.titleFieldHost.append(this._ui.titleField.ui);
		this._ui.titleInput = this._ui.titleField.ui.find('.field-value');
		this._ui.debugDetails = this._ui.panel.find('.yl-lighttable-debug');
		this._ui.debugSummary = this._ui.panel.find('.yl-lighttable-debug summary');
		this._ui.debugTextarea = this._ui.panel.find('.yl-lighttable-debug-xml');

		this._ui.toolbarTemplate = '<div class="ylobjecteditor-metadata-info yltoolbar-info">&nbsp;<i class="far fa-clock text-secondary"></i> <span class="info-label text-secondary"></span></div>';
		this._ui.toolbarInfo = $(this._ui.toolbarTemplate);
		this._ui.toolbarLabel = this._ui.toolbarInfo.find('.info-label');
		this._ui.resetButton = new UIButton('reset');
		this._ui.saveButton = new UIButton('save');
		this._ui.tagsButton = new YLBaseTagsControl();
		this._ui.resetButton.ui.attr('title', 'Zuruecksetzen');
		this._ui.saveButton.ui.attr('title', 'Speichern');
		this._ui.toolbar.append(this._ui.resetButton.ui);
		this._ui.toolbar.append(this._ui.saveButton.ui);
		this._ui.toolbar.append(this._ui.tagsButton.ui);
		this._ui.toolbar.append(this._ui.toolbarInfo);

		this._ui.debugCopyButton = $('<button type="button" class="btn btn-sm btn-outline-secondary"></button>');
		this._ui.debugShowButton = $('<button type="button" class="btn btn-sm btn-outline-secondary"></button>');
		this._ui.panel.find('.yl-lighttable-debug-actions').append(this._ui.debugCopyButton, this._ui.debugShowButton);

		this._ui.languages.on('change.yllighttableproperties', this, this._languageSelected);
		this._ui.titleInput.on('input.yllighttableproperties', () => {
			this.emitIntent('lighttable-editor:title-change', {value: this._ui.titleInput.val(), language: this.getTitleLanguage()});
		});
		this._ui.saveButton.ui.on('click.yllighttableproperties', () => { void Promise.resolve(this.emitIntent('lighttable-editor:action', {action: 'save'})); });
		this._ui.resetButton.ui.on('click.yllighttableproperties', () => { void Promise.resolve(this.emitIntent('lighttable-editor:action', {action: 'reset'})); });
		this._ui.debugCopyButton.on('click.yllighttableproperties', () => { void Promise.resolve(this.emitIntent('lighttable-editor:action', {action: 'copy-xml'})); });
		this._ui.debugShowButton.on('click.yllighttableproperties', () => { void Promise.resolve(this.emitIntent('lighttable-editor:action', {action: 'show-xml'})); });

		this._buildLanguages();
		this.setDirtyState(false);
	}

	_buildLanguages() {
		this._titleLanguageKeys = this._getProjectLanguageIDs();
		if ( !this._ui.languages ) return;
		this._ui.languages.empty();
		for ( let languageID of this._titleLanguageKeys ) {
			let option = $(this._ui.languageTemplate);
			option.attr('value', languageID);
			option.text(languageID.toUpperCase());
			this._ui.languages.append(option);
		}
		if ( this._titleLanguageKeys.indexOf(this._titleLanguage) < 0 ) {
			this._titleLanguage = this._titleLanguageKeys.indexOf(this._defaultLanguage) >= 0 ? this._defaultLanguage : (this._titleLanguageKeys[0] || this._defaultLanguage);
		}
		this._ui.languages.val(this._titleLanguage);
	}

	_getProjectLanguageIDs() {
		let ids = this._projectLanguages
			.map((language) => String(language && (language.languageId || language.id || language) || '').trim())
			.filter((languageID) => languageID.length > 0);
		if ( ids.length === 0 ) ids.push(this._defaultLanguage);
		return Array.from(new Set(ids));
	}

	_languageSelected(event) {
		let view = event.data;
		if ( !(view instanceof LightTablePropertyEditorView) ) return;
		view.setTitleLanguage(view._ui.languages.val());
	}
}
