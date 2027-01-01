import GUIView from './GUIView.js';
import MetadataEditorControl from '../MetadataEditorControl.js';
import YLBaseTagsControl from '../YLBaseTagsControl.js';
import UIButton from '../UIButton.js';
import YLInscription from '../../model/YLInscription.js';
import YLView from '../../model/YLView.js';
import YLText from '../../model/YLText.js';
import YLURL from '../../model/YLURL.js';
import YLFlexMetadataRecord from '../../model/YLFlexMetadataRecord.js';
import MetadataHelper from '../../util/MetadataHelper.js';
import {t} from '../../util/Localization.js';

/**
 * @author Jens-Martin Loebel
 */
export default class GenericMetadataEditorView extends GUIView {
	constructor(base, defLang) {
		if ( base instanceof YLText ) super('Text bearbeiten', '#6189CA');
		if ( base instanceof YLURL ) super('URL bearbeiten', '#6189CA');
		if ( base instanceof YLInscription ) super('Inschrift bearbeiten', '#6189CA');
		if ( base instanceof YLView ) super('Ansicht bearbeiten', '#6189CA');

		this._defLang = defLang;
		this._base = base;
		
		this.initComponents();
		this.updateLanguage();
		
		this.setDisplayPanel(this._ui.panel);
		this._ui.tagsButton.setBase(this._base);
		void this.refreshTagCount();
	}
	
	get resetButton() {
		return this._ui.resetButton;
	}

	get saveButton() {
		return this._ui.saveButton;
	}

	setBase(base) {
		if ( !(base instanceof YLText) && !(base instanceof YLURL) && !(base instanceof YLInscription) && !(base instanceof YLView) ) return false;
		this._base = base;
		if ( base instanceof YLURL ) {
			this._record = new YLFlexMetadataRecord({
				language: this._defLang,
				contents: [
					{key: 'HIBase.url', value: base.url},
					{key: 'HIBase.title', value: base.title},
					{key: 'HIBase.lastaccess', value: base.lastAccess}
				]
			});
			this._metadataEditorControl.setMetadata([this._record], this._defLang);
		} else this._metadataEditorControl.setMetadata(base.metadata, this._defLang);
		this._metadataEditorControl.setHeight(200);
		this._ui.tagsButton.setBase(base);
		void this.refreshTagCount();
		this.updateLanguage();
		this.updateUI();
		return true;
	}

	setTimeLabel(info) {
		this._ui.toolbarLabel.text(info);
	}

	refreshTagCount() {
		return this._ui.tagsButton.refreshTagCount();
	}
	
	getMetadata() {
		return this._metadataEditorControl.getMetadata();
	}
	
	hasChanges() {
		return this._metadataEditorControl.hasChanges();
	}

	syncChanges() {
		this._metadataEditorControl.syncChanges();
	        if (this._base instanceof YLURL) {
			// sync changes back to url from dummy metadata record
			this._base.url = MetadataHelper.findValue("HIBase", "url", this._metadataEditorControl.getMetadata()[0]);
			this._base.title = MetadataHelper.findValue("HIBase", "title", this._metadataEditorControl.getMetadata()[0]);
			this._base.lastAccess = MetadataHelper.findValue("HIBase", "lastaccess", this._metadataEditorControl.getMetadata()[0]);
	        }
	}

	markChangesPending() {
		this._metadataEditorControl.markChangesPending();
	}

	resetChanges() {
		this._metadataEditorControl.resetChanges();
		this._metadataEditorControl.setHeight(200);
	}

	updateLanguage() {
		this._ui.tagsButton.updateLanguage();
		if ( this._base ) this.setTimeLabel(MetadataHelper.getFuzzyDate(this._base.timestamp));
		if ( this._base instanceof YLText ) {
			this.title = t('metadata.textEdit');
			this._metadataEditorControl.updateLanguage(t('metadata.title'), null, t('metadata.textContent'));
		}
		if ( this._base instanceof YLURL ) {
			this.title = t('metadata.urlEdit');
			this._metadataEditorControl.updateLanguage(t('metadata.url'), t('metadata.title'), t('metadata.lastAccess'));
		}
		if ( this._base instanceof YLInscription ) {
			this.title = t('metadata.inscriptionEdit');
			this._metadataEditorControl.updateLanguage(t('metadata.title'), null, t('metadata.content'));
		}
		if ( this._base instanceof YLView ) {
			this.title = t('metadata.viewEdit');
			this._metadataEditorControl.updateLanguage(t('metadata.title'), t('metadata.source'), t('metadata.annotation'));
		}
	}
	
	updateUI() {
		if ( this._base ) this.setTimeLabel(MetadataHelper.getFuzzyDate(this._base.timestamp));
		let canEdit = this.emitIntent('metadata-editor:can-edit', {silent: true}) === true;
		this._metadataEditorControl.setEditable(canEdit);
		this._ui.saveButton.setEnabled(canEdit);
		this._ui.resetButton.setEnabled(canEdit);
		this._ui.tagsButton.setEnabled(this._base != null);
	}
	
	initComponents() {
		this._preferredWidth = 500;
		this._preferredHeight = 470;
		// panel
		this._ui.panelTemplate = '<div></div>';
		this._ui.panel = $(this._ui.panelTemplate);

		if ( this._base instanceof YLView ) {
			this._metadataEditorControl = new MetadataEditorControl("title", 'Titel', 'source', 'Bildnachweis', "comment", 'Anmerkung');
			this._metadataEditorControl.setMetadata(this._base.metadata, this._defLang);
		}
		if ( this._base instanceof YLInscription ) {
			this._metadataEditorControl = new MetadataEditorControl("title", 'Titel', null, null, "content", 'Inschrift');
			this._metadataEditorControl.setMetadata(this._base.metadata, this._defLang);
		}

		if ( this._base instanceof YLText ) {
			this._metadataEditorControl = new MetadataEditorControl("title", 'Titel', null, null, "content", 'Inhalt');
			this._metadataEditorControl.setMetadata(this._base.metadata, this._defLang);
		}
		
		if ( this._base instanceof YLURL ) {
			this._metadataEditorControl = new MetadataEditorControl("url", 'URL', 'title', 'Titel', "lastaccess", 'Letzter Zugriff / Beschreibung');

			// create dummy record for URLs
			this._record = new YLFlexMetadataRecord({
				language: this._defLang,
				contents: [
					{key:'HIBase.url', value: this._base.url},
					{key:'HIBase.title', value: this._base.title},
					{key:'HIBase.lastaccess', value: this._base.lastAccess},
				]
			});
			this._metadataEditorControl.setMetadata([this._record], this._defLang);
			this._metadataEditorControl.setMultiLanguage(false);
		}
		
		if ( this._metadataEditorControl ) {
			this._ui.panel.append(this._metadataEditorControl.ui);
			this._metadataEditorControl.setHeight(200);
		}

		// toolbar buttons
		this._ui.toolbarTemplate = '<div class="ylbmetadataeditor-info yltoolbar-info">&nbsp;<i class="far fa-clock text-secondary"></i> <span class="info-label text-secondary"></span></div>';
		this._ui.toolbarInfo = $(this._ui.toolbarTemplate);
		this._ui.toolbarLabel = this._ui.toolbarInfo.find('.info-label');
		this._ui.resetButton = new UIButton('reset');
		this._ui.saveButton = new UIButton('save');
		this._ui.tagsButton = new YLBaseTagsControl();
		this._ui.toolbar.append(this._ui.resetButton.ui);
		this._ui.toolbar.append(this._ui.saveButton.ui);
		this._ui.toolbar.append(this._ui.tagsButton.ui);
		this._ui.toolbar.append(this._ui.toolbarInfo);
		
		this.updateUI();		
	}
	
	
	
}
