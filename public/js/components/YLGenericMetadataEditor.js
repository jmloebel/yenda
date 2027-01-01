import YLEventData from '../events/YLEventData.js';
import YLMessageTypes from '../events/YLMessageTypes.js';
import YLText from '../model/YLText.js';
import YLURL from '../model/YLURL.js';
import YLComponent from './YLComponent.js';
import GenericMetadataEditorView from '../gui/views/GenericMetadataEditorView.js';
import UIButton from '../gui/UIButton.js';
import MetadataHelper from '../util/MetadataHelper.js';
import {createMetadataSavepoint, restoreMetadataSavepoint} from '../util/MetadataSavepoint.js';
import {t} from '../util/Localization.js';

export default class YLGenericMetadataEditor extends YLComponent {
	
	constructor(base) {
		// init component frame
		let urlEditor = base instanceof YLURL;
		super((urlEditor ? 'URL Editor (' : 'Text Editor (')+base.uuid+')', urlEditor ? 'URL Editor' : 'Text Editor', 'metadataeditor');
		this._editorView = new GenericMetadataEditorView(base, YLEditor.manager.getProject().defLang.languageId);
		this._base = base;
		this._savePromise = null;

	        // attach listeners
		this._editorView.saveButton.ui.on('click', new YLEventData(this._editorView.saveButton, this), this.buttonListener);
		this._editorView.resetButton.ui.on('click', new YLEventData(this._editorView.resetButton, this), this.buttonListener);
		
		// register views
		this._views.push(this._editorView);
		this.initViews();
		this._editorView.updateUI();
		this.configureHelpTour('metadataeditor', [
			{id: 'language', selector: '.language-widget', icon: 'fas fa-language'},
			{id: 'fields', selector: '.ylmetadatacontrol', icon: 'fas fa-pen'},
			{id: 'actions', selector: '.frame-view-toolbar', icon: 'fas fa-save'}
		]);
		this._updateTitle();
	}
	
	async requestClose() {
		if ( this._savePromise ) {
			let saved = await this._savePromise;
			if ( !saved ) return false;
		}
		if ( this._editorView.hasChanges() && YLEditor.gui.checkEditAbility(false) ) {
			let decision = await YLEditor.gui.displayUserChoiceDialog(t('metadata.changedData'), t('objects.saveChanges'));
			if ( decision < 0 ) return false;
			if ( decision == 1 ) return this.saveChanges();
			this.discardChanges();
		}
		return true;
	}

	get baseElement() {
		return this._base;
	}

	getWorkspaceType() {
		return 'metadata-editor';
	}

	getWorkspaceState() {
		return {baseID: this._base && Number.isFinite(this._base.id) ? this._base.id : null};
	}

	handleViewIntent(intent, payload, sourceView) {
		if ( intent === 'metadata-editor:can-edit' ) return YLEditor.gui.checkEditAbility(payload ? payload.silent !== false : true);
		return super.handleViewIntent(intent, payload, sourceView);
	}
	
	saveChanges() {
		if ( this._savePromise ) return this._savePromise;
		let operation = this._performSaveChanges();
		let guardedOperation = operation.finally(() => {
			if ( this._savePromise === guardedOperation ) this._savePromise = null;
		});
		this._savePromise = guardedOperation;
		return guardedOperation;
	}

	async _performSaveChanges() {
		let updateMetadata = this._editorView.hasChanges();
		if ( !updateMetadata ) {
			this._updateTitle();
			return true;
		}
		if ( !YLEditor.gui.checkEditAbility(false) ) return false;

		let records = this._editorView.getMetadata();
		let metadataSavepoint = createMetadataSavepoint(records);
		let baseSavepoint = {
			timestamp: this._base.timestamp,
			title: this._base instanceof YLURL ? this._base.title : null,
			url: this._base instanceof YLURL ? this._base.url : null,
			lastAccess: this._base instanceof YLURL ? this._base.lastAccess : null
		};
		this._editorView.syncChanges();

		try {
			let saved = this._base instanceof YLURL
				? await YLEditor.manager.updateURL(this._base)
				: await YLEditor.manager.updateFlexMetadataRecords(records);
			if ( saved === false ) {
				this._restoreFailedSave(records, metadataSavepoint, baseSavepoint);
				return false;
			}
			this._base.timestamp = Date.now();
			YLEditor.gui.sendMessage(YLMessageTypes.ENTITY_CHANGED, this._base, this);
			this._editorView.updateUI();
			this._updateTitle();
			return true;
		} catch (error) {
			this._restoreFailedSave(records, metadataSavepoint, baseSavepoint);
			YLEditor.gui.reportError(error, this._base, this);
			return false;
		}
	}

	_restoreFailedSave(records, metadataSavepoint, baseSavepoint) {
		restoreMetadataSavepoint(records, metadataSavepoint);
		this._base.timestamp = baseSavepoint.timestamp;
		if ( this._base instanceof YLURL ) {
			this._base.title = baseSavepoint.title;
			this._base.url = baseSavepoint.url;
			this._base.lastAccess = baseSavepoint.lastAccess;
		}
		this._editorView.markChangesPending();
		this._editorView.updateUI();
		this._updateTitle();
	}
	
	discardChanges() {
		if ( this._editorView.hasChanges() ) this._editorView.resetChanges();
	}

	updateLanguage() {
		super.updateLanguage();
		this._updateTitle();
	}
	
	_updateTitle() {
		if ( !this._base ) return;
		let title;
		if ( this._base instanceof YLURL ) title = (this._base.title.length > 0) ? this._base.title : this._base.url;
		else title = MetadataHelper.findValue("HIBase", "title", MetadataHelper.getDefaultMetadataRecord(this._base, YLEditor.manager.getProject().defLang));
		let taskbarTitle;
		if ( title == null || title.length == 0 ) {
			title = this._base.uuid;
			taskbarTitle = title;
		} else {
			taskbarTitle = title;
			title = '"'+title+'"';
		}
		
		let editorTitle = t(this._base instanceof YLURL ? 'metadata.editor.url' : 'metadata.editor.text');
		this.title = t('metadata.editor.title', {editor: editorTitle, title});
		
		this.taskbarTitle = taskbarTitle;
	}
	
	
	buttonListener(event) {
		let evdata = event.data;
		if ( !(evdata instanceof YLEventData) ) return;
		if ( !(evdata.data instanceof UIButton) || !(evdata.caller instanceof YLGenericMetadataEditor) ) return;
		let button = evdata.data, editor = evdata.caller;
		
		// save metadata and property changes
		if ( button.action == 'save' && editor._editorView.hasChanges() ) {
			// check user role
			if ( !YLEditor.gui.checkEditAbility(false) ) return;
			void editor.saveChanges();
		}

		// discard metadata and property changes
		if ( button.action == 'reset' ) editor.discardChanges();
	}

	receiveMessage(message, base) {
		switch (message) {
		case YLMessageTypes.ENTITY_CHANGED:
			if ( base && this._base && base.id === this._base.id && !this._savePromise && !this._editorView.hasChanges() ) {
				this._base = base;
				this._editorView.setBase(base);
				this._updateTitle();
			}
			return;
		case YLMessageTypes.ENTITY_REMOVED:
		case YLMessageTypes.MOVED_TO_TRASH:
			if ( base && this._base && base.id === this._base.id ) void YLEditor.gui.deregisterComponent(this, true);
			return;
		case YLMessageTypes.TAG_ADDED:
		case YLMessageTypes.TAG_MODIFIED:
		case YLMessageTypes.TAG_REMOVED:
			if ( this._editorView && typeof this._editorView.refreshTagCount === 'function' ) void this._editorView.refreshTagCount();
			return;
		default:
			return;
		}
	}
}
