import YLEventData from '../events/YLEventData.js';
import YLMessageTypes from '../events/YLMessageTypes.js';
import YLObjectContent from '../model/YLObjectContent.js';
import YLInscription from '../model/YLInscription.js';
import YLView from '../model/YLView.js';
import YLComponent from './YLComponent.js';
import UIButton from '../gui/UIButton.js';
import MetadataHelper from '../util/MetadataHelper.js';
import {createMetadataSavepoint, restoreMetadataSavepoint} from '../util/MetadataSavepoint.js';
import {createLegacyTransferPayload, readLegacyTransfer, writeLegacyTransfer} from '../util/LegacyTransfer.js';
import ObjectContentsListView from '../gui/views/ObjectContentsListView.js';
import ObjectContentEditView from '../gui/views/ObjectContentEditView.js';
import FlexMetadataEditorView from '../gui/views/FlexMetadataEditorView.js';
import ViewSourceChoiceDialog from '../gui/ViewSourceChoiceDialog.js';
import {t} from '../util/Localization.js';

export default class YLObjectEditor extends YLComponent {

	constructor(base, contentID = -1, options={}) {
		// init component frame
		super('Objekt Editor ('+base.uuid+')', 'Objekt Editor','objecteditor');
		this._base = base;
		this._contentID = contentID;
		this._workspaceRestoreSilent = options && options.silentRestore === true;
		this._transcriptionConfiguration = {available:false,enabled:false};
		this._metadataAssistanceConfiguration = {available:false,enabled:false};
		this._lastImageViewID = null;
		this._viewSourceChoiceDialog = null;
		this._transcriptionConfigurationListener = (event) => {
			let detail=event&&event.detail, project=YLEditor.manager.getProject();
			if (detail&&project&&Number(detail.projectID)===Number(project.id)&&detail.configuration) {
				this._transcriptionConfiguration=detail.configuration;
				this._objectContentEditView.setTranscriptionEnabled(detail.configuration.available===true&&detail.configuration.enabled===true);
			}
		};
		if (typeof document!=='undefined') document.addEventListener('yenda:research-assistance-transcription-configuration',this._transcriptionConfigurationListener);
		this._metadataAssistanceConfigurationListener=(event)=>{
			let detail=event&&event.detail, project=YLEditor.manager.getProject();
			if (detail&&project&&Number(detail.projectID)===Number(project.id)&&detail.configuration) {
				this._metadataAssistanceConfiguration=detail.configuration;
				this._metadataEditorView?.setMetadataAssistanceEnabled(detail.configuration.available===true&&detail.configuration.enabled===true);
			}
		};
		if (typeof document!=='undefined') document.addEventListener('yenda:research-assistance-metadata-configuration',this._metadataAssistanceConfigurationListener);

		this._objectContentsListView = new ObjectContentsListView(YLEditor.manager.getProject().defLang.languageId, base);
		this._objectContentEditView = new ObjectContentEditView(YLEditor.manager.getProject().defLang.languageId);
		this._metadataEditorView = new FlexMetadataEditorView(YLEditor.manager.getProject().templates, this._base, YLEditor.manager.getProject().defLang.languageId);

			// sync sort order with server
			this.updateSortOrder();



			// register views
			this._views.push(this._objectContentsListView);
			this._views.push(this._objectContentEditView);
			this._views.push(this._metadataEditorView);
			this.initViews();
			this.configureHelpTour('objecteditor', [
				{id: 'views', selector: '.frame-panel1', icon: 'fas fa-list'},
				{id: 'preview', selector: '.frame-panel2 .frame-view-content', icon: 'fas fa-eye'},
				{id: 'actions', selector: '.frame-panel2 .frame-view-toolbar', icon: 'fas fa-draw-polygon'},
				{id: 'metadata', selector: '.frame-panel3', icon: 'fas fa-pen'}
			]);
			this._objectContentsListView.updateUI();
			this._metadataEditorView.updateUI();

			this._updateTitle();
			this._initObjectContentsListDnD();
			void this._loadTranscriptionConfiguration();
			void this._loadMetadataAssistanceConfiguration();



			let oe = this;
			this._objectContentEditView.editLayersButton.ui.off('click.ylobjecteditor').on('click.ylobjecteditor', function(ev){ ev.preventDefault(); ev.stopPropagation(); oe.openLayerEditor(); });
			this._initializeDisplayedContent();
			this._metadataEditorView.saveButton.ui.on('click', function() { oe.saveChanges(true); });


	}

	get baseElement() {
		return this._base;
	}

	getWorkspaceType() {
		return 'object-editor';
	}

	getWorkspaceState() {
		let content = this._objectContentsListView ? this._objectContentsListView.getCurrentContent() : this._content;
		return {
			baseID: this._base && Number.isFinite(this._base.id) ? this._base.id : null,
			contentID: content && Number.isFinite(content.id) ? content.id : null
		};
	}

	restoreWorkspaceState() {
		if ( this._previewLoadPromise ) this._previewLoadPromise.finally(() => { this._workspaceRestoreSilent = false; });
		else this._workspaceRestoreSilent = false;
		return Promise.resolve(true);
	}

	_applyMetadataRecords(baseElement, records) {
		if ( !baseElement || !(records instanceof Array) ) return;
		baseElement.model.metadata = records.map(record => record.model);
		baseElement.metadata = records;
	}

	_getDefaultLanguageID() {
		let project = YLEditor.manager.getProject();
		return project && project.defLang ? project.defLang.languageId : null;
	}

	_handleDefaultLanguageChanged() {
		let defaultLanguageID = this._getDefaultLanguageID();
		if ( this._objectContentsListView && typeof this._objectContentsListView.setDefaultLanguage === 'function' ) this._objectContentsListView.setDefaultLanguage(defaultLanguageID);
		if ( this._objectContentEditView && typeof this._objectContentEditView.setDefaultLanguage === 'function' ) this._objectContentEditView.setDefaultLanguage(defaultLanguageID);
		this._updateTitle();
	}

	_shouldPreserveContentDraft() {
		return !!(this._savePromise || this._objectContentEditView?.hasChanges()
			|| this._objectContentEditView?.hasPendingTranscription?.());
	}

	_syncObjectState(base) {
		if ( !base || base.id != this._base.id || base.base != this._base.base ) return false;
		let current = this._content;
		let preserveCurrent = !!(current && this._shouldPreserveContentDraft());
		let preserveObjectMetadata = !!(this._savePromise || this._metadataEditorView?.hasChanges());
		let localMetadata = this._base.metadata;
		let localMetadataModels = this._base.model && Array.isArray(this._base.model.metadata) ? this._base.model.metadata : [];
		let incomingViews = Array.isArray(base.views) ? base.views.slice() : [];
		if ( preserveCurrent ) {
			let currentIndex = incomingViews.findIndex((content) => content.id == current.id);
			if ( currentIndex >= 0 ) incomingViews[currentIndex] = current;
		}
		this._base.model = {...base.model};
		this._base.views = incomingViews;
		this._base.metadata = preserveObjectMetadata ? localMetadata : base.metadata;
		this._base.model.views = incomingViews.map((content) => content.model);
		if ( preserveObjectMetadata ) this._base.model.metadata = localMetadataModels;
		let defaultViewID = this._base.model.defaultView ? this._base.model.defaultView.id : null;
		this._base.defaultView = defaultViewID ? this._resolveContentByID(defaultViewID) : null;
		return true;
	}

	_syncContentState(base) {
		let contentIndex = this._base.views.findIndex(content => content.id == (base ? base.id : null));
		let content = contentIndex >= 0 ? this._base.views[contentIndex] : null;
		if ( !(content instanceof YLObjectContent) || !(base instanceof YLObjectContent) ) return null;
		const preserveMetadata = this._content?.id == content.id && this._shouldPreserveContentDraft();
		const metadata = content.metadata;
		content.model = {...base.model};
		content.metadata = preserveMetadata ? metadata : base.metadata;
		if ( preserveMetadata ) content.model.metadata = metadata.map(record => record.model);
		if ( content instanceof YLView && base instanceof YLView ) content.layers = base.layers;
		if ( this._base.model && Array.isArray(this._base.model.views) && contentIndex >= 0 ) this._base.model.views[contentIndex] = content.model;
		if ( this._base.defaultView && this._base.defaultView.id == content.id ) this._base.defaultView = content;
		return content;
	}

	_syncLayerState(base) {
		if ( !base || base.base != 'YLLayer' ) return null;
		for (let content of this._base.views) {
			if ( !(content instanceof YLView) ) continue;
			for (let index = 0; index < content.layers.length; index++) {
				let layer = content.layers[index];
				if ( layer.id != base.id ) continue;
				layer.model = base.model;
				layer.metadata = base.metadata;
				layer.linkInfo = base.linkInfo;
				if ( content.model && Array.isArray(content.model.layers) ) content.model.layers[index] = layer.model;
				return content;
			}
		}
		return null;
	}

	_resolveContentByID(id) {
		let numericID = Number(id);
		if ( !Number.isFinite(numericID) ) return null;
		return this._base.views.find((content) => content.id == numericID) || null;
	}

	_getInitialContent() {
		if ( Number.isFinite(this._contentID) && this._contentID > 0 ) {
			let requestedContent = this._resolveContentByID(this._contentID);
			if ( requestedContent ) return requestedContent;
		}
		return this._objectContentsListView.getCurrentContent();
	}

	_initializeDisplayedContent() {
		let initialContent = this._getInitialContent();
		if ( initialContent ) this.setContent(initialContent);
		else this.setContent(null);
	}

	async _removeViewerLayerLink(layer, view = this._content) {
		if ( !layer || !(view instanceof YLView) ) return false;
		if ( !YLEditor.gui.checkEditAbility(true) ) return false;
		if ( !YLEditor.manager.removeLayerLink ) {
			YLEditor.gui.displayNotImplementedDialog();
			return false;
		}
		try {
			let success = await YLEditor.manager.removeLayerLink(layer.id);
			if ( success === false ) return false;
			layer.linkInfo = null;
			if ( layer.model ) layer.model.linkInfo = null;
			layer.timestamp = Date.now();
			view.timestamp = Date.now();
			this._objectContentsListView.updateRendering(view);
			if ( this._content && this._content.id == view.id ) this._objectContentEditView.updateContent();
			YLEditor.gui.sendMessage(YLMessageTypes.ENTITY_CHANGED, layer, this);
			YLEditor.gui.sendMessage(YLMessageTypes.ENTITY_CHANGED, view, this);
			return true;
		} catch (error) {
			console.log('YLObjectEditor::_removeViewerLayerLink:fail', error);
			YLEditor.gui.reportError(error, layer, this);
			throw error;
		}
	}

	async _switchDisplayedContent(content, options = {}) {
		if ( !(content instanceof YLObjectContent) ) return false;
		let currentContent = this._objectContentsListView.getCurrentContent() || this._content;
		if ( currentContent && currentContent.id == content.id ) {
			this._objectContentsListView.scrollIntoView();
			return true;
		}
		if ( options.promptToSave !== false ) {
			let answer = await this.askToSaveOrCancelChanges(false);
			if ( !answer ) {
				this._objectContentsListView.scrollIntoView();
				return false;
			}
		}
		this.setContent(content);
		return true;
	}

	handleViewIntent(intent, payload, sourceView) {
		switch (intent) {
		case 'object-contents-can-edit':
		case 'object-metadata-can-edit':
			return YLEditor.gui.checkEditAbility(true);
		case 'object-content:can-edit':
			return YLEditor.gui.checkEditAbility(payload ? payload.silent : true);
		case 'object-content:transcription-evidence':
			return this._getInscriptionTranscriptionEvidence(payload ? payload.inscription : null);
		case 'object-content:request-transcription':
			return this._requestInscriptionTranscription(payload);
		case 'object-content:transcription-status':
			return YLEditor.manager.getTranscriptionSuggestionStatus(YLEditor.manager.getProject(),payload?payload.suggestionId:'');
		case 'object-content:adopt-transcription':
			return this._adoptInscriptionTranscription(payload);
		case 'object-content:cancel-transcription':
			return YLEditor.manager.cancelTranscriptionSuggestion(YLEditor.manager.getProject(),payload?payload.suggestionId:'');
		case 'object-content:confirm-transcription-replace':
			return YLEditor.gui.displayUserYesNoDialog(t('transcription.inscriptionReplaceTitle'),t('transcription.inscriptionReplaceConfirm')).then((answer)=>answer===true);
		case 'object-metadata:request-assistance':
			return this._requestMetadataAssistance(payload);
		case 'object-metadata:adopt-assistance':
			return this._adoptMetadataAssistance(payload);
		case 'object-metadata:reject-assistance':
			return YLEditor.manager.rejectMetadataValueSuggestion(YLEditor.manager.getProject(),payload?.suggestionId||'',payload?.reason||'user_rejected');
		case 'object-metadata:confirm-replace':
			return YLEditor.gui.displayUserYesNoDialog(t('metadataAssistance.replaceTitle'),t('metadataAssistance.replaceConfirm')).then((answer)=>answer===true);
		case 'object-metadata:no-evidence':
			YLEditor.gui.displayInfoDialog(t('metadataAssistance.noEvidenceTitle'),t('metadataAssistance.noEvidenceDescription')); return true;
		case 'layer-viewer:can-edit':
			return YLEditor.gui.checkEditAbility(payload ? payload.silent : true);
		case 'layer-viewer:open-link-target':
			if ( !payload || !payload.linkInfo ) return false;
			YLEditor.gui.openContentEditor(payload.linkInfo, this);
			return true;
		case 'layer-viewer:edit-layer':
			if ( !payload || !(payload.view instanceof YLView) ) return false;
			YLEditor.gui.openLayerEditor(payload.view, payload.layer ? payload.layer.id : -1);
			return true;
		case 'layer-viewer:remove-link-target':
			return this._removeViewerLayerLink(payload ? payload.layer : null, payload ? payload.view : null);
		case 'object-contents-load-preview':
			if ( payload && payload.infoUI ) YLEditor.gui.loadPreview(payload.infoUI);
			return true;
		case 'object-contents-menu-action':
			return this._handleObjectContentsMenuAction(payload ? payload.action : null, payload ? payload.content : null);
		default:
			return super.handleViewIntent(intent, payload, sourceView);
		}
	}

	setContent(content) {
		if ( !content ) {
			this._content = null;
			this._objectContentsListView.setSelectedContent(null);
			this._objectContentEditView.setContentView(null);
			this._bindContentListListeners();
			this.notifyWorkspaceStateChanged();
			return;
		}
		if ( content == this._content ) return;
		this._content = content;
		if (content instanceof YLView) this._lastImageViewID=content.id;
		this._objectContentsListView.setSelectedContent(content);
		if (this._objectContentsListView.getCurrentContent() == content ) {
			this._objectContentEditView.setContentView(content);
			this._loadContentPreview();
		}
		this._bindContentListListeners();
		this.notifyWorkspaceStateChanged();
	}

	async displayContentByID(id, options = {}) {
		let requestedContent = this._resolveContentByID(id);
		if ( !requestedContent ) return false;
		return this._switchDisplayedContent(requestedContent, options);
	}

	async _loadTranscriptionConfiguration() {
		if (!(typeof YLEditor!=='undefined'&&YLEditor.system&&YLEditor.system.researchAssistanceEnabled===true)) return this._transcriptionConfiguration;
		try {
			let configuration=await YLEditor.manager.getTranscriptionAssistanceConfiguration(YLEditor.manager.getProject());
			if (configuration) this._transcriptionConfiguration=configuration;
		} catch (error) {
			this._transcriptionConfiguration={available:false,enabled:false};
		}
		this._objectContentEditView.setTranscriptionEnabled(this._transcriptionConfiguration.available===true&&this._transcriptionConfiguration.enabled===true);
		return this._transcriptionConfiguration;
	}

	async _loadMetadataAssistanceConfiguration() {
		if (!(typeof YLEditor!=='undefined'&&YLEditor.system&&YLEditor.system.researchAssistanceEnabled===true)) return this._metadataAssistanceConfiguration;
		try {
			let configuration=await YLEditor.manager.getMetadataAssistanceConfiguration(YLEditor.manager.getProject());
			if (configuration) this._metadataAssistanceConfiguration=configuration;
		} catch(error) { this._metadataAssistanceConfiguration={available:false,enabled:false}; }
		this._metadataEditorView.setMetadataAssistanceEnabled(this._metadataAssistanceConfiguration.available===true&&this._metadataAssistanceConfiguration.enabled===true);
		return this._metadataAssistanceConfiguration;
	}

	_requestMetadataAssistance(payload) {
		let target=payload?.target, source=payload?.source;
		if (!(target&&source&&this._metadataAssistanceConfiguration.available===true&&this._metadataAssistanceConfiguration.enabled===true)) return Promise.reject(new Error('research_assistance_disabled'));
		return YLEditor.manager.requestMetadataValueSuggestion(YLEditor.manager.getProject(),{
			targetId:this._base.id,targetRecordId:target.recordId,targetKey:target.key,targetLanguage:target.language,templateId:target.template.id,setId:target.entry.id,
			sourceId:source.ownerId,sourceRecordId:source.recordId,sourceKey:source.key,sourceLanguage:source.language,selectionStart:payload.selectionStart,selectionEnd:payload.selectionEnd
		});
	}

	_adoptMetadataAssistance(payload) {
		if (!payload) return Promise.reject(new Error('research_assistance_adoption_failed'));
		return YLEditor.manager.adoptMetadataValueSuggestion(YLEditor.manager.getProject(),payload.suggestionId,payload.reviewedValue,payload.finalValue,payload.mode,payload.adoptionToken||null);
	}

	_viewTitle(view) {
		let language=this._getDefaultLanguageID();
		let title=MetadataHelper.findValue('HIBase','title',view.metadata,language);
		if (typeof title==='string'&&title.trim()) return title.trim();
		if (typeof view.filename==='string'&&view.filename.trim()) return view.filename.trim();
		return t('transcription.untitledSource',{id:view.id});
	}

	async _chooseInscriptionSourceView() {
		let views=this._base.views.filter((content)=>content instanceof YLView&&Number(content.width)>7&&Number(content.height)>7);
		if (views.length===0) return null;
		if (views.length===1) return views[0];
		let preferred=views.some((view)=>Number(view.id)===Number(this._lastImageViewID))
			? this._lastImageViewID
			: (this._base.defaultView instanceof YLView ? this._base.defaultView.id : null);
		if (!this._viewSourceChoiceDialog) this._viewSourceChoiceDialog=new ViewSourceChoiceDialog();
		let selected=await this._viewSourceChoiceDialog.choose(views.map((view)=>({id:view.id,title:this._viewTitle(view)})),preferred);
		return views.find((view)=>Number(view.id)===Number(selected))||null;
	}

	async _getInscriptionTranscriptionEvidence(inscription) {
		if (!(inscription instanceof YLInscription)) return null;
		let view=await this._chooseInscriptionSourceView();
		if (!view) {
			if (!this._base.views.some((content)=>content instanceof YLView&&Number(content.width)>7&&Number(content.height)>7)) YLEditor.gui.displayInfoDialog(t('transcription.noSourceTitle'),t('transcription.noSourceDescription'));
			return null;
		}
		let sourceUrl=await YLEditor.manager.getImage(view.id,'HI_FULL',true);
		if (!sourceUrl) throw new Error('research_assistance_crop_invalid');
		this._lastImageViewID=view.id;
		return {viewId:view.id,sourceUrl,sourceTitle:this._viewTitle(view),sourceType:'view',imageWidth:view.width,imageHeight:view.height,region:{x:0,y:0,width:view.width,height:view.height,rotation:0}};
	}

	_requestInscriptionTranscription(payload) {
		if (!(payload&&payload.inscription instanceof YLInscription&&this._transcriptionConfiguration.available===true&&this._transcriptionConfiguration.enabled===true)) return Promise.reject(new Error('research_assistance_disabled'));
		return YLEditor.manager.requestTranscriptionSuggestion(YLEditor.manager.getProject(),{
			viewId:payload.viewId,targetType:'INSCRIPTION',targetId:payload.inscription.id,recordId:payload.recordId,
			targetKey:payload.targetKey,targetLanguage:payload.targetLanguage,ocrLanguage:payload.targetLanguage,region:payload.region
		});
	}

	_adoptInscriptionTranscription(payload) {
		if (!payload) return Promise.reject(new Error('research_assistance_adoption_failed'));
		return YLEditor.manager.adoptTranscriptionSuggestion(YLEditor.manager.getProject(),payload.suggestionId,payload.reviewedText,payload.finalValue,payload.mode,payload.adoptionToken||null);
	}


	async updateSortOrder() {
		let sortOrder = this._objectContentsListView.getSortOrder();
		// check user role
		if ( !YLEditor.gui.checkEditAbility(true) ) return false;

		if ( this._base.sortOrder != sortOrder ) {
			try {
				let result = await YLEditor.manager.updateObjectSortOrder(this._base.id, sortOrder);
				if ( result === false ) return false;
				this._base.sortOrder = sortOrder;
			} catch (error) {
				console.log("YLObjectEditor::updateObjectSortOrder:fail", error);
				YLEditor.gui.reportError(error, this._base, this);
				return false;
			}
		}
		return true;
	}

	openLayerEditor(layer=null) {
		if ( this._base.views.length > 0 ) {
			if ( layer == null ) {
				let content = this._objectContentsListView.getCurrentContent();
				if ( content instanceof YLView ) YLEditor.gui.openLayerEditor(content);
			} else {
				let content = this._objectContentsListView.getCurrentContent();
				if ( content instanceof YLView ) YLEditor.gui.openLayerEditor(content, layer.id);
			}
		}
	}

	/**
	 * respond to GUI close request, prompt user to save metadata or cancel operation
	 */
	requestClose() {
		return this.askToSaveOrCancelChanges(true);
	}

	async askToSaveOrCancelChanges(includeObjectMetadata=false) {
		if ( this._savePromise ) {
			let saved = await this._savePromise;
			if ( !saved ) return false;
		}
		if ( ( this._objectContentEditView.hasChanges() || (includeObjectMetadata && this._metadataEditorView.hasChanges()) ) && YLEditor.gui.checkEditAbility(true) ) {
			let decision = await YLEditor.gui.displayUserChoiceDialog(t('objects.changedMetadata'), t('objects.saveChanges'));
			if ( decision == -1 ) return false;
			if ( decision == 1 ) return this.saveChanges(includeObjectMetadata);
		}
		return true;
	}

	async saveChanges(includeObjectMetadata=false) {
		if ( this._savePromise ) {
			let saved = await this._savePromise;
			if ( !saved ) return false;
			if ( !includeObjectMetadata || !this._metadataEditorView.hasChanges() ) return true;
		}
		let operation = this._performSaveChanges(includeObjectMetadata);
		let guardedOperation = operation.finally(() => {
			if ( this._savePromise === guardedOperation ) this._savePromise = null;
		});
		this._savePromise = guardedOperation;
		return guardedOperation;
	}

	async _performSaveChanges(includeObjectMetadata=false) {
		let updateMetadata = this._objectContentEditView.hasChanges();
		let updateObjectMetadata = this._metadataEditorView.hasChanges() && includeObjectMetadata;
		if ( !updateMetadata && !updateObjectMetadata ) return true;
		if ( !YLEditor.gui.checkEditAbility(true) ) return false;

		let content = this._content;
		let operations = [];
		if ( updateMetadata ) {
			if ( !content ) return false;
			let records = content.metadata;
			let savepoint = createMetadataSavepoint(records);
			this._objectContentEditView.syncChanges();
			operations.push((async () => {
				try {
					let adoptionToken=typeof this._objectContentEditView.prepareTranscriptionAdoption==='function' ? await this._objectContentEditView.prepareTranscriptionAdoption() : null;
					let saved = await YLEditor.manager.updateFlexMetadataRecords(records,{adoptionToken});
					if ( saved === false ) {
						restoreMetadataSavepoint(records, savepoint);
						this._objectContentEditView.markChangesPending();
						return false;
					}
					if (typeof this._objectContentEditView.markTranscriptionApplied==='function') this._objectContentEditView.markTranscriptionApplied();
					content.timestamp = Date.now();
					if ( this._objectContentEditView.hasChanges() ) this._objectContentsListView.updateRendering(content);
					else this._refreshEditedContent(content);
					YLEditor.gui.sendMessage(YLMessageTypes.ENTITY_CHANGED, content, this);
					return true;
				} catch (error) {
					restoreMetadataSavepoint(records, savepoint);
					this._objectContentEditView.markChangesPending();
					YLEditor.gui.reportError(error, content, this);
					return false;
				}
			})());
		}

		if ( updateObjectMetadata ) {
			let records = this._base.metadata;
			let savepoint = createMetadataSavepoint(records);
			this._metadataEditorView.syncChanges();
			operations.push((async () => {
				try {
					let adoptionToken=typeof this._metadataEditorView.prepareMetadataAssistanceAdoption==='function' ? await this._metadataEditorView.prepareMetadataAssistanceAdoption() : null;
					let saved = await YLEditor.manager.updateFlexMetadataRecords(records,{adoptionToken});
					if ( saved === false ) {
						restoreMetadataSavepoint(records, savepoint);
						this._metadataEditorView.markChangesPending();
						return false;
					}
					if (typeof this._metadataEditorView.markMetadataAssistanceApplied==='function') this._metadataEditorView.markMetadataAssistanceApplied();
					this._base.timestamp = Date.now();
					YLEditor.gui.sendMessage(YLMessageTypes.ENTITY_CHANGED, this._base, this);
					this._metadataEditorView.updateUI();
					this._updateTitle();
					return true;
				} catch (error) {
					restoreMetadataSavepoint(records, savepoint);
					this._metadataEditorView.markChangesPending();
					YLEditor.gui.reportError(error, this._base, this);
					return false;
				}
			})());
		}

		let results = await Promise.all(operations);
		return results.every((saved) => saved === true);
	}


	isDefaultView() {
		if ( this._content && this._base.defaultView && this._content.id == this._base.defaultView.id ) return true;
		return false;
	}

	_bindContentListListeners() {
		let oe = this;
		let canEdit = YLEditor.gui.checkEditAbility(true);
		for (let content of this._base.views) {
			let contentUI = this._objectContentsListView.getContentUI(content);
			if ( !contentUI || !contentUI.ui ) continue;
			if ( contentUI.needsPreview ) YLEditor.gui.loadPreview(contentUI);
			contentUI.ui.attr('draggable', !!canEdit);
			contentUI.ui.off('.ylobjecteditor');
			contentUI.ui.on('click.ylobjecteditor', new YLEventData(content, this), this.contentListListener);
			contentUI.ui.on('dblclick.ylobjecteditor', function(ev){ ev.preventDefault(); ev.stopPropagation(); oe.openLayerEditor(); });
			contentUI.ui.on('dragstart.ylobjecteditor', new YLEventData(content, this), this.contentListDragStartListener);
		}
		this._objectContentsListView.updateUI();
	}

	_initObjectContentsListDnD() {
		if (!this._objectContentsListView || !this._objectContentsListView._ui || !this._objectContentsListView._ui.list) return;
		let oe = this;
		let list = this._objectContentsListView._ui.list;
		let namespace = '.ylobjectcontentsdnd' + this._base.id;
		list.off(namespace);
		$(document).off('dragend' + namespace);
		list.on('dragover' + namespace, function(e) {
			let payload = oe._extractObjectContentDragPayload(e);
			if (!payload || !payload.contentID || payload.objectID !== oe._base.id) return;
			if (!YLEditor.gui.checkEditAbility(true)) return;
			if (e && e.preventDefault) e.preventDefault();
			let dt = e.originalEvent ? e.originalEvent.dataTransfer : null;
			if (dt) dt.dropEffect = 'move';
			let dropInfo = oe._objectContentsListView.getDropInfo(e);
			oe._objectContentsListView.setDropTarget(dropInfo.target);
		});
		list.on('dragleave' + namespace, function(e) {
			let related = e.relatedTarget ? $(e.relatedTarget) : null;
			if (!related || !related.closest(list).length) oe._objectContentsListView.clearDropTarget();
		});
		list.on('drop' + namespace, function(e) {
			if (e && e.preventDefault) e.preventDefault();
			oe._objectContentsListView.clearDropTarget();
			void oe._handleObjectContentDrop(e);
		});
		$(document).on('dragend' + namespace, function() { oe._objectContentsListView.clearDropTarget(); });
	}

	_extractObjectContentDragPayload(event) {
		let payload = readLegacyTransfer(event, {
			expectedProjectID: this._base ? this._base.projectID : null,
			requireSource: true,
			allowedSources: ['YLObjectEditorContentList'],
			allowedTypes: ['HIView', 'HIInscription'],
			exactItems: 1
		});
		if ( !payload ) return null;
		let contentID = payload.items[0].baseID;
		let objectID = payload.objectID || payload.sourceObjectID || null;
		if (!Number.isSafeInteger(contentID) || !Number.isSafeInteger(objectID)) return null;
		return {contentID: contentID, objectID: objectID, payload: payload};
	}

	_findObjectContentIndex(contentID) {
		for (let index = 0; index < this._base.views.length; index++) {
			if (this._base.views[index].id === contentID) return index;
		}
		return -1;
	}

	async _handleObjectContentDrop(event) {
		if (!YLEditor.gui.checkEditAbility(true)) return false;
		let payload = this._extractObjectContentDragPayload(event);
		if (!payload || payload.objectID !== this._base.id) return false;
		let dropInfo = this._objectContentsListView.getDropInfo(event);
		let listIndex = this._findObjectContentIndex(payload.contentID);
		if (listIndex < 0) return false;
		let previousContents = this._base.views.slice();
		let previousSortOrder = this._base.sortOrder;
		let targetIndex = dropInfo.index;
		if (dropInfo.insertAfter) targetIndex += 1;
		let moved = this._base.views[listIndex];
		if (!moved) return false;
		if (targetIndex > listIndex) targetIndex = targetIndex - 1;
		targetIndex = Math.max(0, Math.min(targetIndex, this._base.views.length - 1));
		if (targetIndex === listIndex) {
			this._objectContentsListView.scrollIntoView();
			return true;
		}
		this._base.views.splice(listIndex, 1);
		this._base.views.splice(targetIndex, 0, moved);
		this._syncBaseModel();
		this._refreshContentList(moved.id, true);
		if ( !await this.updateSortOrder() ) {
			this._base.views.splice(0, this._base.views.length, ...previousContents);
			this._base.sortOrder = previousSortOrder;
			this._syncBaseModel();
			this._refreshContentList(moved.id, true);
			return false;
		}
		this._base.timestamp = Date.now();
		YLEditor.gui.sendMessage(YLMessageTypes.ENTITY_CHANGED, this._base, this);
		return true;
	}

	_syncBaseModel() {
		if ( !this._base || !this._base.model ) return;
		this._base.model.views = this._base.views.map(content => content.model);
		this._base.model.defaultView = this._base.defaultView ? this._base.defaultView.model : null;
	}

	_syncDisplayedContent(force = false) {
		let selectedContent = this._objectContentsListView.getCurrentContent();
		if ( !force && this._content && selectedContent && this._content.id == selectedContent.id ) {
			this._content = selectedContent;
			this._objectContentEditView.updateUI();
			return;
		}
		this._content = selectedContent;
		this._objectContentEditView.setContentView(this._content);
		this._loadContentPreview();
	}

	_refreshContentList(preferredContentID = null, preserveCurrentOrder = false) {
		let previousContent = this._content;
		this._objectContentsListView.refreshList(preferredContentID, preserveCurrentOrder);
		this._bindContentListListeners();
		let selectedContent = this._objectContentsListView.getCurrentContent();
		if ( previousContent && selectedContent && previousContent.id == selectedContent.id ) {
			this._content = selectedContent;
			this._objectContentEditView.updateUI();
			return;
		}
		this._content = selectedContent;
		this._objectContentEditView.setContentView(this._content);
		this._loadContentPreview();
	}

	_refreshEditedContent(content) {
		if ( !(content instanceof YLObjectContent) ) return;
		this._objectContentsListView.updateRendering(content);
		if ( this._content && this._content.id == content.id ) this._objectContentEditView.updateContent();
	}

	async _reloadMetadataLanguages() {
		let selectedContentID = this._content ? this._content.id : null;
		try {
			let objectRecords = await YLEditor.manager.getFlexMetadataRecords(this._base);
			this._applyMetadataRecords(this._base, objectRecords);
			for (let content of this._base.views) {
				let records = await YLEditor.manager.getFlexMetadataRecords(content);
				this._applyMetadataRecords(content, records);
			}
			this._objectContentsListView.refreshList(selectedContentID, true);
			this._bindContentListListeners();
			this._content = this._objectContentsListView.getCurrentContent();
			this._metadataEditorView.updateMetadataLanguages();
			if ( this._content ) this._objectContentEditView.setContentView(this._content);
			else this._objectContentEditView.setContentView(null);
			this._updateTitle();
		} catch (error) {
			YLEditor.gui.reportError(error, this._base, this);
		}
	}

	receiveMessage(message, base) {
		switch (message) {
		case YLMessageTypes.ENTITY_REMOVED:
		case YLMessageTypes.MOVED_TO_TRASH:
			if ( base && this._base && base.id === this._base.id ) void YLEditor.gui.deregisterComponent(this, true);
			return;
		case YLMessageTypes.ENTITY_CHANGED:
			if ( this._syncObjectState(base) ) {
				let selectedContentID = this._content ? this._content.id : null;
				this._refreshContentList(selectedContentID);
				if ( !this._savePromise && !this._metadataEditorView.hasChanges() ) this._metadataEditorView.updateContent();
				this._objectContentsListView.updateDefaultViewState();
				this._updateTitle();
				return;
			}
			if ( base instanceof YLObjectContent ) {
				let content = this._syncContentState(base);
				if ( !content ) return;
				this._objectContentsListView.updateRendering(content);
				if ( this._content && this._content.id == content.id ) this._objectContentEditView.updateContent({preserveDraft: this._shouldPreserveContentDraft()});
				return;
			}
			if ( base && base.base == 'YLLayer' ) {
				let content = this._syncLayerState(base);
				if ( content && this._content && this._content.id == content.id ) this._objectContentEditView.updateContent({preserveDraft: this._shouldPreserveContentDraft()});
			}
			return;
		case YLMessageTypes.CHILD_ADDED:
		case YLMessageTypes.CHILD_REMOVED:
			if ( base instanceof YLView ) {
				let content = this._syncContentState(base);
				if ( !content ) return;
				this._objectContentsListView.updateRendering(content);
				if ( this._content && this._content.id == content.id ) this._objectContentEditView.updateContent({preserveDraft: this._shouldPreserveContentDraft()});
			}
			return;
		case YLMessageTypes.LANGUAGE_ADDED:
		case YLMessageTypes.LANGUAGE_REMOVED:
			void this._reloadMetadataLanguages();
			return;
		case YLMessageTypes.DEFAULT_LANGUAGE_CHANGED:
			this._handleDefaultLanguageChanged();
			return;
		case YLMessageTypes.TAG_ADDED:
		case YLMessageTypes.TAG_MODIFIED:
		case YLMessageTypes.TAG_REMOVED:
			if ( this._metadataEditorView && typeof this._metadataEditorView.refreshTagCount === 'function' ) void this._metadataEditorView.refreshTagCount();
			if ( this._objectContentEditView && typeof this._objectContentEditView.refreshTagCount === 'function' ) void this._objectContentEditView.refreshTagCount();
			return;
		case YLMessageTypes.TEMPLATE_CHANGED:
			if ( this._metadataEditorView && typeof this._metadataEditorView.setTemplates === 'function' ) this._metadataEditorView.setTemplates(YLEditor.manager.getProject().templates);
			return;
		default:
			return;
		}
	}

	_handleObjectContentsMenuAction(action, content) {
		switch (action) {
		case 'defaultView':
			return this._toggleDefaultView(content);
		case 'newInscription':
			return this._addInscription();
		case 'moveToTrash':
			return this._moveContentToTrash(content);
		case 'setProjectStart':
			return this.setProjectStartObject(content);
		default:
			return false;
		}
	}

	_addInscription() {
		if ( !YLEditor.gui.checkEditAbility(true) ) return Promise.resolve(false);
		let oe = this;
		let selectedContent = this._objectContentsListView.getCurrentContent();
		let selectedContentID = selectedContent ? selectedContent.id : null;
		return YLEditor.manager.createInscription(this._base.id).then((inscription) => {
			oe._base.views.push(inscription);
			oe._base.timestamp = Date.now();
			oe._syncBaseModel();
			oe._refreshContentList(selectedContentID);
			oe.updateSortOrder();
			YLEditor.gui.sendMessage(YLMessageTypes.ENTITY_CHANGED, oe._base, oe);
			YLEditor.gui.sendMessage(YLMessageTypes.CHILD_ADDED, oe._base, oe);
			YLEditor.gui.sendMessage(YLMessageTypes.ENTITY_ADDED, inscription, oe);
			return inscription;
		}).catch((error) => {
			console.log('YLObjectEditor::_addInscription:fail', error);
			YLEditor.gui.reportError(error, oe._base, oe);
			throw error;
		});
	}

	_toggleDefaultView(content = this._content) {
		if ( !content || !YLEditor.gui.checkEditAbility(true) ) return Promise.resolve(false);
		let oe = this;
		let makeDefault = !(this._base.defaultView && this._base.defaultView.id == content.id);
		let request = makeDefault
			? YLEditor.manager.setDefaultView(this._base.id, content.id)
			: YLEditor.manager.removeDefaultView(this._base.id);
		return request.then((success) => {
			if ( success === false ) return false;
			oe._base.defaultView = makeDefault ? content : null;
			oe._base.timestamp = Date.now();
			oe._syncBaseModel();
			oe._objectContentsListView.updateDefaultViewState();
			YLEditor.gui.sendMessage(YLMessageTypes.ENTITY_CHANGED, oe._base, oe);
			return true;
		}).catch((error) => {
			console.log('YLObjectEditor::_toggleDefaultView:fail', error);
			YLEditor.gui.reportError(error, oe._base, oe);
			throw error;
		});
	}

	async _moveContentToTrash(content = this._content) {
		if ( !content || !YLEditor.gui.checkEditAbility(true) ) return false;
		let title = t('objects.deleteContent');
		let message = (content instanceof YLInscription)
			? t('objects.trashInscription')
			: t('objects.trashView');
		if ( !await YLEditor.gui.displayUserYesNoDialog(title, message) ) return false;
		try {
			let success = await YLEditor.manager.moveToTrash(content.id);
			if ( success === false ) return false;
			let selectedContentID = content ? content.id : null;
			this._base.views = this._base.views.filter(item => item.id != content.id);
			if ( this._base.defaultView && this._base.defaultView.id == content.id ) this._base.defaultView = null;
			this._base.timestamp = Date.now();
			this._syncBaseModel();
			this._refreshContentList(selectedContentID);
			YLEditor.gui.sendMessage(YLMessageTypes.MOVED_TO_TRASH, content, this);
			YLEditor.gui.sendMessage(YLMessageTypes.CONTENT_MOVED_TO_TRASH, content, this);
			YLEditor.gui.sendMessage(YLMessageTypes.CHILD_REMOVED, this._base, this);
			YLEditor.gui.sendMessage(YLMessageTypes.ENTITY_CHANGED, this._base, this);
			return true;
		} catch (error) {
			console.log('YLObjectEditor::_moveContentToTrash:fail', error);
			YLEditor.gui.reportError(error, content, this);
			throw error;
		}
	}



	_loadContentPreview() {
		if ( !(this._content instanceof YLView) ) return;
		let oe = this;
		let view = this._content;
		if ( this._objectContentEditView.needsPreview() ) {
			this._previewLoadPromise = YLEditor.manager.getImage(this._content.id, 'HI_PREVIEW').then((blob)=>{
				oe._objectContentEditView.setPreviewImage(view, blob);
			}).catch((error)=> {
				console.log("YLObjectEditor::Preview Image Fetch fail", error);
				if ( !oe._workspaceRestoreSilent ) YLEditor.gui.reportError(error, view, oe);
			 });
			return this._previewLoadPromise;
		}
	}

	dispose() {
		if (typeof document!=='undefined'&&this._transcriptionConfigurationListener) document.removeEventListener('yenda:research-assistance-transcription-configuration',this._transcriptionConfigurationListener);
		if (typeof document!=='undefined'&&this._metadataAssistanceConfigurationListener) document.removeEventListener('yenda:research-assistance-metadata-configuration',this._metadataAssistanceConfigurationListener);
		if (this._objectContentEditView&&typeof this._objectContentEditView.discardTranscription==='function') void this._objectContentEditView.discardTranscription('editor_closed');
		if (this._metadataEditorView&&typeof this._metadataEditorView.dispose==='function') this._metadataEditorView.dispose();
		if (this._viewSourceChoiceDialog) this._viewSourceChoiceDialog.dispose();
	}

	updateLanguage() {
		super.updateLanguage();
		this._updateTitle();
	}

	_updateTitle() {
		if ( !this._base ) return;
		let title = MetadataHelper.getObjectTitle(YLEditor.manager.getProject(), this._base, YLEditor.manager.getProject().defLang);
		let taskbarTitle;
		if ( title == null || title.length == 0 ) {
			title = this._base.uuid;
			taskbarTitle = title;
		} else {
			taskbarTitle = title;
			title = '"'+title+'"';
		}
		this.title = t('objects.titleWithName', {title});
		this.taskbarTitle = taskbarTitle;
	}


	/**
	 * Handler for content list selection changes
	 */
	contentListListener(event) {
		event.preventDefault();
		let evdata = event.data;
		if ( !(evdata instanceof YLEventData) ) return;
		if ( !(evdata.data instanceof YLObjectContent) || !(evdata.caller instanceof YLObjectEditor) ) return;
		let content = evdata.data, oe = evdata.caller;
		if ( oe._objectContentsListView.getCurrentContent() == content ) return;
		void oe.displayContentByID(content.id);
	}

	contentListDragStartListener(event) {
		let evdata = event.data;
		if ( !(evdata instanceof YLEventData) ) return;
		if ( !(evdata.data instanceof YLObjectContent) || !(evdata.caller instanceof YLObjectEditor) ) return;
		let content = evdata.data;
		let oe = evdata.caller;
		let selectedContent = oe._objectContentsListView.getCurrentContent();
		let dt = event.originalEvent ? event.originalEvent.dataTransfer : null;
		if ( !dt || !YLEditor.gui.checkEditAbility(true) ) {
			event.preventDefault();
			return false;
		}
		if ( !selectedContent || selectedContent.id != content.id ) {
			if ( oe._objectContentEditView.hasChanges() && YLEditor.gui.checkEditAbility(true) ) {
				event.preventDefault();
				return false;
			}
			oe.setContent(content);
		}
		let payload = createLegacyTransferPayload('YLObjectEditorContentList', [{
				baseID: content.id,
				type: content.base,
				uuid: content.uuid,
				title: MetadataHelper.findValue('HIBase', 'title', content.metadata, YLEditor.manager.getProject().defLang.languageId) || ''
			}], {projectID: content.projectID, objectID: oe._base.id});
		// The same item supports reordering (move), Light Table references
		// (copy), and Layer links (link). Native browsers reject a target effect
		// excluded here, even when that target cancels dragover.
		if ( !writeLegacyTransfer(dt, payload, {effectAllowed: 'all'}) ) {
			event.preventDefault();
			return false;
		}
		return true;
	}

}
