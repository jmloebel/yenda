import YLEventData from '../events/YLEventData.js';
import YLComponent from './YLComponent.js';
import LayerListView from '../gui/views/LayerListView.js';
import LayerPolygonEditorView from '../gui/views/LayerPolygonEditorView.js';
import LayerPropertyEditorView from '../gui/views/LayerPropertyEditorView.js';
import UIButton from '../gui/UIButton.js';
import YLMessageTypes from '../events/YLMessageTypes.js';
import YLLayer from '../model/YLLayer.js';
import YLView from '../model/YLView.js';
import MetadataHelper from '../util/MetadataHelper.js';
import {prepareDefaultEntityTitle} from '../util/DefaultEntityTitle.js';
import {createMetadataSavepoint, restoreMetadataSavepoint} from '../util/MetadataSavepoint.js';
import {readLegacyTransfer} from '../util/LegacyTransfer.js';
import {t} from '../util/Localization.js';

export default class YLLayerEditor extends YLComponent {

	constructor(view, layerID, options={}) {
		// init component frame
		super('Layer Editor ('+view.uuid+')', 'Layer Editor','layereditor');

		// Object previews and other message receivers must not share mutable
		// Layer wrappers with this editor's unsaved appearance/geometry state.
		this._view = YLLayerEditor.detachView(view);
		this._base = this._view;
		this._layerID = layerID;
		this._workspaceRestoreSilent = options && options.silentRestore === true;
		this._assistanceConfiguration = {available: false, enabled: false};
		this._transcriptionConfiguration = {available: false, enabled: false};
		this._assistanceConfigurationListener = (event) => {
			let detail = event && event.detail;
			let project = YLEditor.manager.getProject();
			if (detail && project && Number(detail.projectID) === Number(project.id) && detail.configuration) {
				this._assistanceConfiguration = detail.configuration;
			}
		};
		if (typeof document !== 'undefined') document.addEventListener('yenda:research-assistance-configuration', this._assistanceConfigurationListener);
		this._transcriptionConfigurationListener = (event) => {
			let detail = event && event.detail;
			let project = YLEditor.manager.getProject();
			if (detail && project && Number(detail.projectID) === Number(project.id) && detail.configuration) {
				this._transcriptionConfiguration = detail.configuration;
				if (this._propertyEditorView) this._propertyEditorView.setTranscriptionEnabled(detail.configuration.available === true && detail.configuration.enabled === true);
			}
		};
		if (typeof document !== 'undefined') document.addEventListener('yenda:research-assistance-transcription-configuration', this._transcriptionConfigurationListener);

		this._layers = this._view.layers;


		this._sortLayers(); // sort layers

		// init views
		this._layerListView = new LayerListView(this._layers, YLEditor.manager.getProject().defLang.languageId);
		let polygons = (YLEditor.manager && typeof YLEditor.manager.getProjectPolygons === 'function')
			? YLEditor.manager.getProjectPolygons()
			: [];
		this._polygonEditorView = new LayerPolygonEditorView(this._layers, polygons, this._view.width, this._view.height, YLEditor.manager.getProject().defLang);
		let colors = (YLEditor.manager && typeof YLEditor.manager.getProjectColors === 'function')
			? YLEditor.manager.getProjectColors()
			: [];
		this._propertyEditorView = new LayerPropertyEditorView(colors, YLEditor.manager.getProject().defLang.languageId);

		if ( this._layers.length == 0 ) {
			this._propertyEditorView.setLayer(null);
			this._polygonEditorView.setUserSelectedLayer(null);
		} else {
			if ( layerID > 0 ) {
				// try to find user requested layer in list
				void this.displayLayerByID(layerID, {promptToSave: false});
			}
			if ( this._layers.length > 0 && !this._layerListView.getCurrentLayer() ) void this.displayLayerByID(this._layers[0].id, {promptToSave: false});

//			if ( layers.get(userLayerIndex).getModel().getLinkInfo() != null )
//				loadLinkPreviewImage(layers.get(userLayerIndex).getModel().getLinkInfo(), propertyEditorView.getLayerLinkPreview());
		}

		this._layer = this._layerListView.getCurrentLayer();
		if (this._layer) {
			this._polygonEditorView.setUserSelectedLayer(this._layer);
			this._propertyEditorView.setLayer(this._layer);
		}

		this.updateSortOrder(); // sync sort order with server

		// trigger loading preview image
		let le = this;
		this._previewLoadPromise = YLEditor.manager.getImage(this._view.id, 'HI_PREVIEW').then((blob)=>{
			le._polygonEditorView.setPreviewImage(blob);
		}).catch((error)=> {
			le._polygonEditorView.setPreviewImage(null);
			console.log("YLLayerEditor::Preview Image Fetch fail", error);
			if ( !le._workspaceRestoreSilent ) YLEditor.gui.reportError(error, le._view, le);
		 });


		// register views
		this._views.push(this._layerListView);
		this._views.push(this._polygonEditorView);
		this._views.push(this._propertyEditorView);
		this.initViews();
		this._layerListView.updateUI();
		this._polygonEditorView.updateUI();
		this.configureHelpTour('layereditor', [
			{id: 'layers', selector: '.frame-panel1', icon: 'fas fa-layer-group'},
			{id: 'tools', selector: '.yllayereditor-polygoneditortools', icon: 'fas fa-draw-polygon'},
			{id: 'canvas', selector: '.yllayereditor-polygoneditorview', icon: 'fas fa-mouse-pointer'},
			{id: 'properties', selector: '.frame-panel3', icon: 'fas fa-sliders-h'}
		]);
		if (this._propertyEditorView) this._propertyEditorView.updateLayerLink();
		if (this._propertyEditorView) this._propertyEditorView.updateUI();

		this._updateTitle();

		this._initLayerListDnD();
		void this._loadResearchAssistanceConfiguration();



		for (let layer of this._layers) {
			let layerUI = this._layerListView.getLayerUI(layer);
			if (!layerUI) continue;
			layerUI.on('click', new YLEventData(layer, this), this.layerListListener);
			layerUI.on('dblclick', new YLEventData(layer, this), this.layerListListener);
		}
	}

	_updateTitle() {
		if ( !this._view ) return;
		let item = ( this._layer ) ? this._layer : this._view;
		let title = MetadataHelper.findValue('HIBase', 'title', item.metadata, YLEditor.manager.getProject().defLang.languageId);
		let taskbarTitle;
		if ( title == null || title.length == 0 ) {
			title = item.uuid;
			taskbarTitle = title;
		} else {
			taskbarTitle = title;
			title = '"'+title+'"';
		}
		this.title = t('layers.titleWithName', {title});
		this.taskbarTitle = taskbarTitle;
	}

	updateLanguage() {
		super.updateLanguage();
		this._updateTitle();
	}

	get baseElement() {
		return this._view;
	}

	getWorkspaceType() {
		return 'layer-editor';
	}

	getWorkspaceState() {
		let layer = this._getCurrentLayer();
		return {
			viewID: this._view && Number.isFinite(this._view.id) ? this._view.id : null,
			layerID: layer && Number.isFinite(layer.id) ? layer.id : null
		};
	}

	restoreWorkspaceState() {
		if ( this._previewLoadPromise ) this._previewLoadPromise.finally(() => { this._workspaceRestoreSilent = false; });
		else this._workspaceRestoreSilent = false;
		return Promise.resolve(true);
	}

	handleViewIntent(intent, payload, sourceView) {
		switch (intent) {
		case 'layer-list:can-edit':
			return YLEditor.gui.checkEditAbility(payload ? payload.silent : true);
		case 'layer-list:action':
			if (!payload || !payload.action) return false;
			if (payload.action === 'add') {
				void this.addLayer();
				return true;
			}
			if (payload.action === 'remove') {
				void this.removeCurrentLayer(payload ? payload.layer : null);
				return true;
			}
			if (payload.action === 'setProjectStart') {
				return this.setProjectStartObject(payload ? payload.layer : null);
			}
			return false;
		case 'layer-list:select-layer':
			return this._handleLayerListSelection(payload ? payload.layer : null, payload ? payload.fitSelected === true : false);
		case 'layer-property:can-edit':
			return YLEditor.gui.checkEditAbility(payload ? payload.silent : true);
		case 'layer-property:has-polygon-changes':
			return !!(this._polygonEditorView && payload && payload.layer && this._polygonEditorView.hasPolygonChanges(payload.layer));
		case 'layer-property:save':
			return this.saveChanges();
		case 'layer-property:reset':
			this._resetLayerEditorChanges(payload ? payload.layer : null);
			return true;
		case 'layer-property:refresh-dependent-views':
			if (payload && payload.refreshLayerList && this._layerListView) this._layerListView.updateUI();
			if (payload && payload.repaintShapes && this._polygonEditorView) this._polygonEditorView.repaintShapes();
			return true;
		case 'layer-property:load-link-preview':
			if (payload && payload.infoUI) YLEditor.gui.loadPreview(payload.infoUI);
			return true;
		case 'layer-property:open-link-target':
			if (!payload || !payload.linkInfo) return false;
			YLEditor.gui.openContentEditor(payload.linkInfo, this);
			return true;
		case 'layer-property:set-link-target':
			return this.setLayerLinkTarget(payload ? payload.targetID : null, payload ? payload.layer : null);
		case 'layer-property:remove-link-target':
			return this.removeLayerLinkTarget(payload ? payload.layer : null);
		case 'layer-property:add-project-color':
			return this.addProjectColorToLibrary(payload ? payload.color : null, payload ? payload.layer : null);
		case 'layer-property:transcription-evidence':
			return this._getTranscriptionEvidence(payload ? payload.layer : null);
		case 'layer-property:request-transcription':
			return this._requestTranscription(payload);
		case 'layer-property:transcription-status':
			return YLEditor.manager.getTranscriptionSuggestionStatus(YLEditor.manager.getProject(), payload ? payload.suggestionId : '');
		case 'layer-property:adopt-transcription':
			return this._adoptTranscription(payload);
		case 'layer-property:cancel-transcription':
			return YLEditor.manager.cancelTranscriptionSuggestion(YLEditor.manager.getProject(), payload ? payload.suggestionId : '');
		case 'layer-property:confirm-transcription-replace':
			return YLEditor.gui.displayUserYesNoDialog(t('transcription.replaceTitle'), t('transcription.replaceConfirm')).then((answer) => answer === true);
		case 'layer-polygon:can-edit':
			return YLEditor.gui.checkEditAbility(payload ? payload.silent : true);
		case 'layer-polygon:assistance-enabled':
			return this._assistanceConfiguration.available === true && this._assistanceConfiguration.enabled === true;
		case 'layer-polygon:view-id':
			return this._view ? this._view.id : null;
		case 'layer-polygon:register-smart-suggestion':
			return this._registerSmartSuggestion(payload);
		case 'layer-polygon:adopt-smart-suggestion':
			return this._adoptSmartSuggestion(payload);
		case 'layer-polygon:reject-smart-suggestion':
			return this._rejectSmartSuggestion(payload);
		case 'layer-polygon:polygon-click':
			this.handlePolygonClick(payload ? payload.polygon : null, payload ? payload.latlng : null);
			return true;
		case 'layer-polygon:switch-to-layer':
			if (!(payload && payload.layer instanceof YLLayer)) return false;
			return this._handleLayerListSelection(payload.layer, payload.fitSelected === true);
		case 'layer-polygon:layer-action':
			if (!(payload && payload.action)) return false;
			if (payload.action === 'add') {
				return this.addLayer().then((success)=>{
					if (!success) return null;
					return this._layerListView ? this._layerListView.getCurrentLayer() : this._layer;
				});
			}
			return false;
		case 'layer-polygon:persist-project-polygon':
			return this.persistProjectPolygon(payload ? payload.polygonModel : null, payload ? payload.layer : null);
		case 'layer-polygon:ensure-drawing-layer':
			if (this._layerListView && this._layerListView.getCurrentLayer()) return this._layerListView.getCurrentLayer();
			return this.addLayer({focusTitle: false}).then((success)=>{
				if (!success) return null;
				return this._layerListView ? this._layerListView.getCurrentLayer() : this._layer;
			});
		case 'layer-polygon:load-hires-image':
			this.loadHiResImage();
			return true;
		case 'layer-polygon:pending-changes-updated':
			if (this._propertyEditorView) this._propertyEditorView.updateUI();
			return true;
		default:
			return super.handleViewIntent(intent, payload, sourceView);
		}
	}

	async _loadResearchAssistanceConfiguration() {
		if (!(typeof YLEditor !== 'undefined' && YLEditor.system && YLEditor.system.researchAssistanceEnabled === true)) return this._assistanceConfiguration;
		try {
			let results = await Promise.allSettled([
				YLEditor.manager.getResearchAssistanceConfiguration(YLEditor.manager.getProject()),
				YLEditor.manager.getTranscriptionAssistanceConfiguration(YLEditor.manager.getProject())
			]);
			if (results[0].status === 'fulfilled' && results[0].value) this._assistanceConfiguration = results[0].value;
			if (results[1].status === 'fulfilled' && results[1].value) this._transcriptionConfiguration = results[1].value;
		} catch (error) {
			// Fail back to the unchanged local convenience tool. Manual drawing
			// and existing Legacy persistence remain fully available.
			this._assistanceConfiguration = {available: false, enabled: false};
			this._transcriptionConfiguration = {available: false, enabled: false};
		}
		if (this._propertyEditorView) this._propertyEditorView.setTranscriptionEnabled(this._transcriptionConfiguration.available === true && this._transcriptionConfiguration.enabled === true);
		return this._assistanceConfiguration;
	}

	async _getTranscriptionEvidence(layer) {
		if (!layer || !this._polygonEditorView) return null;
		let evidence = this._polygonEditorView.getTranscriptionRegion(layer);
		if (!evidence) return null;
		evidence.sourceUrl = await YLEditor.manager.getImage(this._view.id, 'HI_FULL', true);
		evidence.viewId = this._view.id;
		evidence.layerId = layer.id;
		return evidence;
	}

	_requestTranscription(payload) {
		if (!(payload && this._transcriptionConfiguration.available === true && this._transcriptionConfiguration.enabled === true)) return Promise.reject(new Error('research_assistance_disabled'));
		return YLEditor.manager.requestTranscriptionSuggestion(YLEditor.manager.getProject(), {
			viewId:this._view.id, layerId:payload.layer.id, recordId:payload.recordId,
			targetKey:payload.targetKey, targetLanguage:payload.targetLanguage,
			ocrLanguage:payload.targetLanguage, region:payload.region
		});
	}

	_adoptTranscription(payload) {
		if (!payload) return Promise.reject(new Error('research_assistance_adoption_failed'));
		return YLEditor.manager.adoptTranscriptionSuggestion(YLEditor.manager.getProject(), payload.suggestionId, payload.reviewedText, payload.finalValue, payload.mode, payload.adoptionToken || null);
	}

	async _registerSmartSuggestion(payload) {
		if (!(payload && payload.layer && this._assistanceConfiguration.enabled)) return null;
		return YLEditor.manager.registerPolygonSuggestion(YLEditor.manager.getProject(), {
			viewId: this._view.id,
			layerId: payload.layer.id,
			seedX: payload.seedX,
			seedY: payload.seedY,
			proposal: payload.proposal,
			generatorProfile: payload.generatorProfile
		});
	}

	async _adoptSmartSuggestion(payload) {
		if (!(payload && payload.layer && typeof payload.suggestionID === 'string' && typeof payload.finalValue === 'string')) return null;
		return YLEditor.manager.adoptPolygonSuggestion(YLEditor.manager.getProject(), payload.suggestionID, payload.finalValue, payload.adoptionToken || null);
	}

	async _rejectSmartSuggestion(payload) {
		if (!(payload && typeof payload.suggestionID === 'string')) return false;
		await YLEditor.manager.rejectPolygonSuggestion(YLEditor.manager.getProject(), payload.suggestionID, payload.reason || 'user_rejected');
		return true;
	}

	_syncSelectedLayerViews() {
		let currentLayer = this._layerListView ? this._layerListView.getCurrentLayer() : null;
		this._layer = currentLayer || null;
		if (this._polygonEditorView) this._polygonEditorView.setUserSelectedLayer(this._layer);
		if (this._propertyEditorView) this._propertyEditorView.setLayer(this._layer);
		this._updateTitle();
		this.notifyWorkspaceStateChanged();
	}

	_getDefaultLanguageID() {
		let project = YLEditor.manager.getProject();
		return project && project.defLang ? project.defLang.languageId : null;
	}

	_applyMetadataRecords(baseElement, records) {
		if ( !baseElement || !baseElement.model ) return;
		baseElement.model.metadata = Array.isArray(records) ? records.map(record => record.model) : [];
		baseElement.metadata = Array.isArray(records) ? records : [];
	}

	async _reloadLayerMetadataLanguages() {
		try {
			for ( let layer of this._view.layers ) {
				let records = await YLEditor.manager.getFlexMetadataRecords(layer);
				this._applyMetadataRecords(layer, records);
			}
			if (this._propertyEditorView) this._propertyEditorView.updateMetadataLanguages();
			if (this._layerListView) this._layerListView.updateUI();
			this._updateTitle();
		} catch (error) {
			YLEditor.gui.reportError(error, this._view, this);
		}
	}

	async _reloadLayerLinkInfos() {
		try {
			for ( let layer of this._layers ) {
				if ( !(layer && layer.linkInfo && Number.isFinite(layer.linkInfo.baseID)) ) continue;
				let info = await YLEditor.manager.getBaseQuickInfo(layer.linkInfo.baseID);
				layer.linkInfo = info;
				if ( layer.model ) layer.model.linkInfo = info ? info.model : null;
			}
			if (this._propertyEditorView) {
				this._propertyEditorView.updateLayerLink();
				this._propertyEditorView.updateContent();
				this._propertyEditorView.updateUI();
			}
		} catch (error) {
			YLEditor.gui.reportError(error, this._view, this);
		}
	}

	_handleDefaultLanguageChanged() {
		let defaultLanguageID = this._getDefaultLanguageID();
		if (this._layerListView && typeof this._layerListView.setDefaultLanguage === 'function') this._layerListView.setDefaultLanguage(defaultLanguageID);
		if (this._polygonEditorView && typeof this._polygonEditorView.setDefaultLanguage === 'function') this._polygonEditorView.setDefaultLanguage(defaultLanguageID);
		if (this._propertyEditorView && typeof this._propertyEditorView.setDefaultLanguage === 'function') this._propertyEditorView.setDefaultLanguage(defaultLanguageID);
		void this._reloadLayerLinkInfos();
		this._updateTitle();
	}

	async _handleLayerListSelection(layer, fitSelected=false) {
		if ( !(layer instanceof YLLayer) ) return false;
		if ( fitSelected && this._polygonEditorView ) this._polygonEditorView.fitUserSelectedLayer();
		if ( this._layerListView.getCurrentLayer() == layer ) return true;
		let previousLayer = this._getCurrentLayer();
		let answer = await this.askToSaveOrCancelChanges();
		if ( !answer ) return false;
		if (previousLayer && this._polygonEditorView && typeof this._polygonEditorView.discardAssistance === 'function') {
			await this._polygonEditorView.discardAssistance(previousLayer, 'target_switched');
		}
		this._layerListView.setSelectedLayer(layer);
		if ( this._layerListView.getCurrentLayer() == layer ) this._syncSelectedLayerViews();
		return this._layerListView.getCurrentLayer() == layer;
	}

	_getCurrentLayer() {
		return this._layerListView ? this._layerListView.getCurrentLayer() : this._layer;
	}

	static detachView(view) {
		if ( !(view instanceof YLView) ) throw new TypeError('A typed View is required.');
		const model = {...view.model, metadata: view.metadata.map(record => record.model),
			layers: view.layers.map(layer => ({...layer.model, metadata: layer.metadata.map(record => record.model),
				linkInfo: layer.linkInfo ? layer.linkInfo.model : null}))};
		return new YLView(JSON.parse(JSON.stringify(model)));
	}

	_shouldPreserveLayerDraft(layer=this._getCurrentLayer()) {
		if ( !layer ) return false;
		const state = this._getCurrentLayerChangeState(layer);
		return !!(state.hasMetadataChanges || state.hasPropertyChanges || state.hasPolygonChanges || this._savePromise
			|| this._polygonEditorView?.hasPendingAssistance?.(layer)
			|| this._propertyEditorView?.hasPendingTranscription?.());
	}

	_getCurrentLayerChangeState(layer=this._getCurrentLayer()) {
		return {
			layer,
			hasMetadataChanges: !!(layer && this._propertyEditorView && typeof this._propertyEditorView.hasMetadataChanges === 'function' && this._propertyEditorView.hasMetadataChanges()),
			hasPropertyChanges: !!(layer && this._propertyEditorView && typeof this._propertyEditorView.hasPropertyChanges === 'function' && this._propertyEditorView.hasPropertyChanges()),
			hasPolygonChanges: !!(layer && this._polygonEditorView && typeof this._polygonEditorView.hasPolygonChanges === 'function' && this._polygonEditorView.hasPolygonChanges(layer))
		};
	}

	_resetLayerEditorChanges(layer=this._getCurrentLayer()) {
		if (!layer) return;
		if (this._propertyEditorView && typeof this._propertyEditorView.discardTranscription === 'function') void this._propertyEditorView.discardTranscription('draft_reset');
		if (this._propertyEditorView) this._propertyEditorView.resetChanges();
		if (this._polygonEditorView) {
			this._polygonEditorView.resetPolygonChanges(layer);
			this._polygonEditorView.repaintShapes();
		}
		if (this._propertyEditorView) this._propertyEditorView.setLayer(layer);
		if (this._layerListView) this._layerListView.updateUI();
		this._updateTitle();
	}

	async addLayer({focusTitle=true}={}) {
		if ( !YLEditor.gui.checkEditAbility(false) ) return false;
		if ( !await this.askToSaveOrCancelChanges() ) return false;
		let newLayer = null;
		let cleanupRequired = false;
		let inserted = false;
		try {
			newLayer = await YLEditor.manager.createLayer(this._view.id, 0, 156, 215, 0.5);
			cleanupRequired = true;
			let defaultTitle = prepareDefaultEntityTitle(newLayer, 'layer', this._layers, this._getDefaultLanguageID());
			if (!defaultTitle) throw new Error('New layer has no writable default-language title record.');
			if (await YLEditor.manager.updateFlexMetadataRecords([defaultTitle.record]) === false) {
				throw new Error('New layer title could not be stored.');
			}
			this._layers.push(newLayer);
			inserted = true;
			if (!await this.updateSortOrder()) throw new Error('New layer sort order could not be stored.');
			cleanupRequired = false;
			this._updateLayerGUI();
			if (!await this.displayLayerByID(newLayer.id, {promptToSave: false})) throw new Error('New layer could not be selected.');
			if (focusTitle && this._propertyEditorView && typeof this._propertyEditorView.focusTitle === 'function') this._propertyEditorView.focusTitle();
			YLEditor.gui.sendMessage(YLMessageTypes.ENTITY_CHANGED, this._view, this);
			YLEditor.gui.sendMessage(YLMessageTypes.CHILD_ADDED, this._view, this);
			YLEditor.gui.sendMessage(YLMessageTypes.ENTITY_ADDED, newLayer, this);
			return true;
		} catch (error) {
			if (cleanupRequired && newLayer) {
				if (inserted) {
					let index = this._layers.indexOf(newLayer);
					if (index >= 0) this._layers.splice(index, 1);
				}
				if (typeof YLEditor.manager.removeLayer === 'function') {
					try { await YLEditor.manager.removeLayer(newLayer.id); } catch (cleanupError) {}
				}
				if (inserted) this._updateLayerGUI();
			}
			console.log('YLLayerEditor::createLayer:fail', error);
			YLEditor.gui.reportError(error, this._view, this);
			return false;
		}
	}

	async removeCurrentLayer(layer = this._layerListView ? this._layerListView.getCurrentLayer() : null) {
		if ( !layer || !YLEditor.gui.checkEditAbility(false) ) return false;
		if ( !YLEditor.manager.removeLayer ) {
			YLEditor.gui.displayNotImplementedDialog();
			return false;
		}
		let confirmed = await YLEditor.gui.displayUserYesNoDialog(t('layers.delete'), t('layers.deleteQuestion'));
		if ( !confirmed ) return false;
		try {
			let success = await YLEditor.manager.removeLayer(layer.id);
			if ( success === false ) return false;
			let layerIndex = this._layers.findIndex((currentLayer) => currentLayer.id == layer.id);
			if ( layerIndex >= 0 ) this._layers.splice(layerIndex, 1);
			this._view.timestamp = Date.now();
			this.updateSortOrder();
			this._updateLayerGUI();
			YLEditor.gui.sendMessage(YLMessageTypes.CHILD_REMOVED, this._view, this);
			YLEditor.gui.sendMessage(YLMessageTypes.ENTITY_REMOVED, layer, this);
			YLEditor.gui.sendMessage(YLMessageTypes.ENTITY_CHANGED, this._view, this);
			return true;
		} catch (error) {
			console.log('YLLayerEditor::removeLayer:fail', error);
			YLEditor.gui.reportError(error, layer, this);
			throw error;
		}
	}

	setLayerLinkTarget(targetID, layer = this._layerListView ? this._layerListView.getCurrentLayer() : null) {
		if (!layer || !targetID) return Promise.resolve(false);
		return this._mutateLayerLink(layer, targetID);
	}

	removeLayerLinkTarget(layer = this._layerListView ? this._layerListView.getCurrentLayer() : null) {
		if (!layer || !layer.linkInfo) return Promise.resolve(false);
		return this._mutateLayerLink(layer, null);
	}

	_mutateLayerLink(layer, targetID) {
		const manager = YLEditor.manager, gui = YLEditor.gui, view = this._view;
		if (this._disposed || !gui.checkEditAbility(true)) return Promise.resolve(false);
		const method = targetID === null ? 'removeLayerLink' : 'setLayerLink';
		if (typeof manager[method] !== 'function') {
			gui.displayNotImplementedDialog();
			return Promise.resolve(false);
		}
		// Do not queue or race contradictory immediate-persistence link operations.
		this._linkOperations ??= new Map();
		if (this._linkOperations.has(layer.id)) return Promise.resolve(false);
		const context = gui._captureProjectContextToken?.();
		const current = () => !this._disposed && this._view === view && YLEditor.manager === manager
			&& YLEditor.gui === gui && (!context || gui._isProjectContextTokenCurrent(context))
			&& (this._layers ? this._layers.includes(layer) : this._layerListView?.getCurrentLayer() === layer);
		const operation = Promise.resolve().then(async () => {
			if (!current() || !gui.checkEditAbility(true)) return false;
			const success = await manager[method](layer.id, ...(targetID === null ? [] : [targetID]));
			if (!success || !current()) return false;
			const info = targetID === null ? null : await manager.getBaseQuickInfo(targetID);
			if (!current()) return false;
			if (targetID !== null && (!info || Number(info.baseID) !== Number(targetID))) {
				throw new Error('Layer link target metadata is unavailable.');
			}
			layer.linkInfo = info;
			if (layer.model) layer.model.linkInfo = info ? info.model : null;
			layer.timestamp = Date.now();
			if (this._propertyEditorView) {
				this._propertyEditorView.updateLayerLink();
				this._propertyEditorView.updateUI();
			}
			if (this._layerListView) this._layerListView.updateUI();
			gui.sendMessage(YLMessageTypes.ENTITY_CHANGED, layer, this);
			gui.sendMessage(YLMessageTypes.ENTITY_CHANGED, view, this);
			return true;
		}).catch(error => {
			if (current()) gui.reportError(error, layer, this);
			return false;
		}).finally(() => {
			if (this._linkOperations.get(layer.id) === operation) this._linkOperations.delete(layer.id);
		});
		this._linkOperations.set(layer.id, operation);
		return operation;
	}

	persistProjectPolygon(polygonModel = null, layer = this._layerListView ? this._layerListView.getCurrentLayer() : null) {
		if ( typeof polygonModel !== 'string' || polygonModel.length === 0 ) return Promise.resolve(false);
		if (!YLEditor.manager || typeof YLEditor.manager.addProjectPolygon !== 'function') {
			YLEditor.gui.displayNotImplementedDialog();
			return Promise.resolve(false);
		}
		let le = this;
		return YLEditor.manager.addProjectPolygon(polygonModel).then((changed)=>{
			if (changed && le._polygonEditorView) le._polygonEditorView.regenerateNewPolygonMenu();
			if (changed) YLEditor.gui.sendMessage(YLMessageTypes.PREFERENCE_MODIFIED, null, le);
			return changed === true;
		}).catch((error)=>{
			console.log('YLLayerEditor::persistProjectPolygon:fail', error);
			YLEditor.gui.reportError(error, layer || le._view, le);
			throw error;
		});
	}

	addProjectColorToLibrary(color = null, layer = this._layerListView ? this._layerListView.getCurrentLayer() : null) {
		if (!color && layer) color = {red: layer.red, green: layer.green, blue: layer.blue};
		if (!color || !YLEditor.manager || typeof YLEditor.manager.addProjectColor !== 'function') {
			YLEditor.gui.displayNotImplementedDialog();
			return Promise.resolve(false);
		}
		let le = this;
		return YLEditor.manager.addProjectColor(color).then((changed)=>{
			if (le._propertyEditorView) {
				le._propertyEditorView.regenerateProjectColors();
				le._propertyEditorView.updateUI();
			}
			if (changed) YLEditor.gui.sendMessage(YLMessageTypes.PREFERENCE_MODIFIED, null, le);
			return changed === true;
		}).catch((error)=>{
			console.log('YLLayerEditor::addProjectColorToLibrary:fail', error);
			YLEditor.gui.reportError(error, layer || le._view, le);
			throw error;
		});
	}

	receiveMessage(message, base) {
		switch (message) {
		case YLMessageTypes.ENTITY_REMOVED:
		case YLMessageTypes.MOVED_TO_TRASH:
			if ( base && this._view && base.id === this._view.id ) void YLEditor.gui.deregisterComponent(this, true);
			return;
		case YLMessageTypes.PREFERENCE_MODIFIED:
			if (this._polygonEditorView) {
				this._polygonEditorView.regenerateNewPolygonMenu();
				this._polygonEditorView.updateMenuOptions();
			}
			if (this._propertyEditorView) {
				this._propertyEditorView.regenerateProjectColors();
				this._propertyEditorView.updateUI();
			}
			return;
		case YLMessageTypes.DEFAULT_LANGUAGE_CHANGED:
			this._handleDefaultLanguageChanged();
			return;
		case YLMessageTypes.LANGUAGE_ADDED:
		case YLMessageTypes.LANGUAGE_REMOVED:
			void this._reloadLayerMetadataLanguages();
			return;
		case YLMessageTypes.TAG_ADDED:
		case YLMessageTypes.TAG_MODIFIED:
		case YLMessageTypes.TAG_REMOVED:
			if ( this._propertyEditorView && typeof this._propertyEditorView.refreshTagCount === 'function' ) void this._propertyEditorView.refreshTagCount();
			return;
		case YLMessageTypes.ENTITY_CHANGED:
			if ( base instanceof YLView && this._view && base.id == this._view.id ) {
				this._synchronizeRemoteView(base);
				return;
			}
			if ( base instanceof YLLayer ) {
				let index = this._layers.findIndex((candidate) => candidate.id == base.id);
				if ( index < 0 ) return;
				let layer = this._layers[index];
				let current = this._getCurrentLayer();
				let hasLocalChanges = current && current.id == base.id && this._shouldPreserveLayerDraft(current);
				const previousPolygons = new Map(this._layers.map(layer => [layer, layer.polygons]));
				if ( hasLocalChanges ) {
					current.linkInfo = base.linkInfo;
					if ( current.model ) current.model.linkInfo = base.linkInfo ? base.linkInfo.model : null;
				} else {
					// Keep the wrapper identity used by list/polygon selections while replacing
					// the server-owned state. Unsaved local state was handled above.
					const incoming = new YLLayer(JSON.parse(JSON.stringify({...base.model,
						metadata: base.metadata.map(record => record.model), linkInfo: base.linkInfo?.model || null})));
					layer.model = incoming.model;
					layer.metadata = incoming.metadata;
					layer.linkInfo = incoming.linkInfo;
				}
				if ( this._view ) {
					this._view.layers = this._layers;
					this._view.model.layers = this._layers.map(layer => layer.model);
				}
				this._polygonEditorView?.synchronizeLayers?.(previousPolygons, hasLocalChanges ? current : null);
				if ( this._layerListView && typeof this._layerListView.updateUI === 'function' ) this._layerListView.updateUI();
				if ( current && current.id == layer.id && this._propertyEditorView ) {
					if ( typeof this._propertyEditorView.updateLayerLink === 'function' ) this._propertyEditorView.updateLayerLink();
					if ( !hasLocalChanges && typeof this._propertyEditorView.setLayer === 'function' ) this._propertyEditorView.setLayer(layer);
					else if ( typeof this._propertyEditorView.updateContent === 'function' ) this._propertyEditorView.updateContent();
					if ( typeof this._propertyEditorView.updateUI === 'function' ) this._propertyEditorView.updateUI();
				}
				if ( !hasLocalChanges && current && current.id == layer.id && this._polygonEditorView ) {
					if ( typeof this._polygonEditorView.repaintShapes === 'function' ) this._polygonEditorView.repaintShapes();
				}
				this._updateTitle();
				return;
			}
			if ( base && Number.isFinite(base.id) && this._layers.some((layer) => layer.linkInfo && layer.linkInfo.baseID == base.id) ) {
				void this._reloadLayerLinkInfos();
			}
			return;
		default:
			return;
		}
	}

	_synchronizeRemoteView(remoteView) {
		if ( !(remoteView instanceof YLView) || !this._view || remoteView.id != this._view.id ) return false;
		let current = this._getCurrentLayer();
		let preserveCurrent = this._shouldPreserveLayerDraft(current);
		// Keep a deleted target's draft available for copying/explicit navigation.
		// Do not reinsert it into a remotely updated persisted membership graph.
		if ( preserveCurrent && !remoteView.layers.some(layer => layer.id == current.id) ) return false;
		const incoming = YLLayerEditor.detachView(remoteView);
		const previousPolygons = new Map(this._layers.map(layer => [layer, layer.polygons]));
		const existing = new Map(this._layers.map(layer => [Number(layer.id), layer]));
		const incomingLayers = incoming.layers.map(layer => {
			const previous = existing.get(Number(layer.id));
			if ( !previous ) return layer;
			if ( !(preserveCurrent && previous === current) ) {
				previous.model = layer.model;
				previous.metadata = layer.metadata;
				previous.linkInfo = layer.linkInfo;
			}
			return previous;
		});
		this._view.model = incoming.model;
		this._view.metadata = incoming.metadata;
		this._layers.splice(0, this._layers.length, ...incomingLayers);
		this._view.layers = this._layers;
		this._sortLayers();
		this._view.model.layers = this._layers.map(layer => layer.model);
		this._polygonEditorView?.synchronizeLayers?.(previousPolygons, preserveCurrent ? current : null);
		this._updateLayerGUI({preserveLayer: preserveCurrent ? current : null});
		this._layer = this._layerListView.getCurrentLayer();
		this._updateTitle();
		return true;
	}

	loadHiResImage() {
		let le = this;
		YLEditor.manager.getImage(this._view.id, 'HI_FULL', false).then((blob)=>{
			le._polygonEditorView.setHiResImage(blob);
		}).catch((error)=> {
			le._objectContentEditView.setPreviewImage(null);
			console.log("YLLayerEditor::HiRes Image Fetch fail", error);
			YLEditor.gui.reportError(error, le._view, le);
		 });
	}



	async displayLayerByID(id, options={}) {
		let layer = this._layers.find((candidate) => candidate.id == id);
		if ( !layer ) return false;
		if ( this._getCurrentLayer() == layer ) return true;
		let previousLayer = this._getCurrentLayer();
		if ( options.promptToSave !== false ) {
			let answer = await this.askToSaveOrCancelChanges();
			if ( !answer ) return false;
		}
		if (previousLayer && this._polygonEditorView && typeof this._polygonEditorView.discardAssistance === 'function') {
			await this._polygonEditorView.discardAssistance(previousLayer, 'target_switched');
		}
		this._layerListView.setSelectedLayer(layer);
		if ( this._layerListView.getCurrentLayer() == layer ) this._syncSelectedLayerViews();
		return this._layerListView.getCurrentLayer() == layer;
	}

	handlePolygonClick(polygon, latlng) {
		if (!polygon) return;
		let targetLayer = polygon._ylLayer || polygon.model;
		if (!targetLayer) return;
		let current = this._layerListView.getCurrentLayer();
		if (current && current.id === targetLayer.id) {
			if (this._polygonEditorView) this._polygonEditorView.selectPolygonAtLatLng(targetLayer, latlng);
			return;
		}
		let le = this;
		void this.displayLayerByID(targetLayer.id).then((changed)=>{
			if (!changed) return;
			if (le._polygonEditorView) le._polygonEditorView.selectPolygonAtLatLng(targetLayer, latlng);
		});
	}

	async requestClose() {
		return this.askToSaveOrCancelChanges();
	}

	hasUnsavedChanges() {
		let state = this._getCurrentLayerChangeState();
		return super.hasUnsavedChanges() || state.hasMetadataChanges || state.hasPropertyChanges || state.hasPolygonChanges;
	}


	async askToSaveOrCancelChanges() {
		if (this._layers.length == 0) return true;
		if ( this._savePromise && !await this._savePromise ) return false;

		let changeState = this._getCurrentLayerChangeState();
		if ( !changeState.layer ) return true;

		if ( (changeState.hasMetadataChanges || changeState.hasPropertyChanges || changeState.hasPolygonChanges) && YLEditor.gui.checkEditAbility(true) ) {
			let decision = await YLEditor.gui.displayUserChoiceDialog(t('layers.changedProperties'), t('objects.saveChanges'));
			if ( decision == -1 ) return false;
			if ( decision == 1 ) {
				if (!await this.saveChanges()) return false;
				let remaining = this._getCurrentLayerChangeState();
				return !(remaining.hasMetadataChanges || remaining.hasPropertyChanges || remaining.hasPolygonChanges);
			}
			else {
				this._resetLayerEditorChanges(changeState.layer);
			}
		}
		return true;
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
		let changeState = this._getCurrentLayerChangeState();
		if ( !changeState.layer ) return true;
		let operations = [];
		if ( changeState.hasMetadataChanges ) operations.push(this.saveMetadataChanges());
		if ( changeState.hasPropertyChanges || changeState.hasPolygonChanges ) operations.push(this.savePropertyChanges());
		if ( operations.length === 0 ) return true;
		let results = await Promise.all(operations);
		return results.every((saved) => saved === true);
	}

	async savePropertyChanges() {
		if ( this._layers.length == 0 ) return true;
		if ( !YLEditor.gui.checkEditAbility(true) ) return false;
		let layer = this._getCurrentLayer();
		if ( !layer ) return true;
		let hasPropertyChanges = !!(this._propertyEditorView && typeof this._propertyEditorView.hasPropertyChanges === 'function' && this._propertyEditorView.hasPropertyChanges());
		let hasPolygonChanges = !!(this._polygonEditorView && this._polygonEditorView.hasPolygonChanges(layer));
		if ( !hasPropertyChanges && !hasPolygonChanges ) return true;

		if ( hasPolygonChanges ) {
			this._polygonEditorView.cleanupPolygons();
		}
		let polygonModel = hasPolygonChanges && typeof this._polygonEditorView.getPolygonModelForSave === 'function'
			? this._polygonEditorView.getPolygonModelForSave(layer)
			: layer.polygons;
		let properties = {red: layer.red, green: layer.green, blue: layer.blue, opacity: layer.opacity};

		try {
			let adoptionToken = hasPolygonChanges && typeof this._polygonEditorView.prepareAssistanceAdoption === 'function'
				? await this._polygonEditorView.prepareAssistanceAdoption(layer, polygonModel)
				: null;
			let saved = await YLEditor.manager.updateLayerProperties(layer.id, properties.red, properties.green, properties.blue, properties.opacity, polygonModel, {adoptionToken});
			if ( saved === false ) return false;
			if ( hasPolygonChanges ) {
				this._polygonEditorView.markPolygonChangesSaved(layer, polygonModel);
				if (typeof this._polygonEditorView.markAssistanceApplied === 'function') this._polygonEditorView.markAssistanceApplied(layer);
			}
			if ( this._propertyEditorView && typeof this._propertyEditorView.syncPropertyChanges === 'function' ) this._propertyEditorView.syncPropertyChanges(properties);
			layer.timestamp = Date.now();
			if (this._propertyEditorView) this._propertyEditorView.updateContent();
			if (this._propertyEditorView) this._propertyEditorView.updateUI();
			if (this._layerListView) this._layerListView.updateUI();
			if (this._polygonEditorView) this._polygonEditorView.updateUI();
			this._updateTitle();
			YLEditor.gui.sendMessage(YLMessageTypes.ENTITY_CHANGED, layer, this);
			return true;
		} catch (error) {
			console.log("YLLayerEditor::updateLayerProperties:fail", error);
			YLEditor.gui.reportError(error, layer, this);
			return false;
		}
	}

	dispose() {
		this._disposed = true;
		if (typeof document !== 'undefined' && this._assistanceConfigurationListener) {
			document.removeEventListener('yenda:research-assistance-configuration', this._assistanceConfigurationListener);
		}
		if (typeof document !== 'undefined' && this._transcriptionConfigurationListener) document.removeEventListener('yenda:research-assistance-transcription-configuration', this._transcriptionConfigurationListener);
		if (this._propertyEditorView && typeof this._propertyEditorView.discardTranscription === 'function') void this._propertyEditorView.discardTranscription('editor_closed');
		if (this._polygonEditorView && typeof this._polygonEditorView.dispose === 'function') this._polygonEditorView.dispose();
	}

	async saveMetadataChanges() {
		if ( this._layers.length == 0 ) return true;
		if ( !YLEditor.gui.checkEditAbility(true) ) return false;
		let layer = this._getCurrentLayer();
		if ( !layer ) return true;
		if ( !this._propertyEditorView || !this._propertyEditorView.hasMetadataChanges() ) return true;

		let records = layer.metadata;
		let savepoint = createMetadataSavepoint(records);
		this._propertyEditorView.syncMetadataChanges();
		try {
			let adoptionToken = typeof this._propertyEditorView.prepareTranscriptionAdoption === 'function' ? await this._propertyEditorView.prepareTranscriptionAdoption() : null;
			let saved = await YLEditor.manager.updateFlexMetadataRecords(records, {adoptionToken});
			if ( saved === false ) {
				restoreMetadataSavepoint(records, savepoint);
				this._propertyEditorView.markMetadataChangesPending();
				return false;
			}
			if (typeof this._propertyEditorView.markTranscriptionApplied === 'function') this._propertyEditorView.markTranscriptionApplied();
			layer.timestamp = Date.now();
			if (this._propertyEditorView) this._propertyEditorView.updateContent();
			if (this._propertyEditorView) this._propertyEditorView.updateUI();
			if (this._layerListView) this._layerListView.updateUI();
			this._updateTitle();
			YLEditor.gui.sendMessage(YLMessageTypes.ENTITY_CHANGED, layer, this);
			return true;
		} catch (error) {
			restoreMetadataSavepoint(records, savepoint);
			this._propertyEditorView.markMetadataChangesPending();
			console.log("YLLayerEditor::updateLayerMetadata:fail", error);
			YLEditor.gui.reportError(error, layer, this);
			return false;
		}
	}

	async updateSortOrder() {
		let sortOrder = this._layerListView.getSortOrder();
		// check user role
		if ( !YLEditor.gui.checkEditAbility(true) ) return false;

		if ( this._view.sortOrder != sortOrder ) {
			try {
				let result = await YLEditor.manager.updateViewSortOrder(this._view.id, sortOrder);
				if ( result === false ) return false;
				this._view.sortOrder = sortOrder;
			} catch (error) {
				console.log("YLLayerEditor::updateViewSortOrder:fail", error);
				YLEditor.gui.reportError(error, this._view, this);
				return false;
			}
		}
		return true;
	}

	_sortLayers() {
		if ( !this._view ) return;
		let sortOrder = this._view.sortOrder.split(',').map(Number);
		if ( sortOrder.length == 1 && sortOrder[0] === 0 ) sortOrder = [];
		this._layers.sort(function ( a, b ) {
			if ( sortOrder.indexOf(a.model.id) < sortOrder.indexOf(b.model.id) ) return -1;
			if ( sortOrder.indexOf(a.model.id) > sortOrder.indexOf(b.model.id) ) return 1;
			return 0;
		});
	}

	_initLayerListDnD() {
		if (!this._layerListView || !this._layerListView._ui || !this._layerListView._ui.list) return;
		let le = this;
		let list = this._layerListView._ui.list;
		this._layerDropTarget = null;
		list.on('dragover.layerlistdnd', function(e) {
			let payload = le._extractLayerDragPayload(e);
			if (!payload || !payload.layerID) return;
			if (!YLEditor.gui.checkEditAbility(true)) return;
			if (e && e.preventDefault) e.preventDefault();
			let dt = e.originalEvent ? e.originalEvent.dataTransfer : null;
			if (dt) {
				let belongsToList = le._findLayerIndex(payload.layerID) >= 0;
				dt.dropEffect = belongsToList ? 'move' : 'copy';
			}
			le._updateLayerDropTarget(e);
		});
		list.on('dragleave.layerlistdnd', function(e) {
			let related = e.relatedTarget ? $(e.relatedTarget) : null;
			if (!related || !related.closest(list).length) le._clearLayerDropTarget();
		});
		list.on('drop.layerlistdnd', function(e) {
			if (e && e.preventDefault) e.preventDefault();
			le._clearLayerDropTarget();
			le._handleLayerDrop(e);
		});
		$(document).on('dragend.layerlistdnd', function() { le._clearLayerDropTarget(); });
	}

	_extractLayerDragPayload(e) {
		let payload = readLegacyTransfer(e, {
			expectedProjectID: this._view ? this._view.projectID : null,
			requireSource: true,
			allowedSources: ['LayerListView', 'YLContentList'],
			allowedTypes: ['HILayer'],
			exactItems: 1
		});
		if ( !payload ) return null;
		let item = payload.items[0];
		return {layerID: item.baseID, uuid: item.uuid || null, title: item.title || null, payload: payload};
	}

	_getLayerDropIndex(e) {
		let list = this._layerListView._ui.list;
		if (!list) return -1;
		let target = $(e.target).closest('li');
		if (target.length) return target.index();
		return this._layers.length > 0 ? this._layers.length - 1 : 0;
	}

	_updateLayerDropTarget(e) {
		let list = this._layerListView._ui.list;
		if (!list) return;
		let target = $(e.target).closest('li');
		if (!target.length) return;
		if (this._layerDropTarget && this._layerDropTarget[0] === target[0]) return;
		this._clearLayerDropTarget();
		this._layerDropTarget = target;
		this._layerDropTarget.addClass('yl-layer-drop-target');
	}

	_clearLayerDropTarget() {
		if (this._layerDropTarget) this._layerDropTarget.removeClass('yl-layer-drop-target');
		this._layerDropTarget = null;
	}

	_findLayerIndex(layerID) {
		for (let i = 0; i < this._layers.length; i++) {
			if (this._layers[i].id === layerID) return i;
		}
		return -1;
	}

	async _handleLayerDrop(e) {
		if (!YLEditor.gui.checkEditAbility(true)) return;
		let payload = this._extractLayerDragPayload(e);
		if (!payload || !payload.layerID) return;
		let index = this._getLayerDropIndex(e);
		index = Math.max(0, Math.min(index, Math.max(this._layers.length - 1, 0)));
		let listIndex = this._findLayerIndex(payload.layerID);
		if (listIndex >= 0) {
			let previousLayers = this._layers.slice();
			let previousSortOrder = this._view.sortOrder;
			let moved = this._layers.splice(listIndex, 1)[0];
			if (index > listIndex) index = index - 1;
			index = Math.max(0, Math.min(index, this._layers.length));
			this._layers.splice(index, 0, moved);
			this._updateLayerGUI();
			await this.displayLayerByID(moved.id, {promptToSave: false});
			if (this._polygonEditorView) this._polygonEditorView.repaintShapes();
			if ( !await this.updateSortOrder() ) {
				this._layers.splice(0, this._layers.length, ...previousLayers);
				this._view.sortOrder = previousSortOrder;
				this._updateLayerGUI();
				await this.displayLayerByID(moved.id, {promptToSave: false});
				if (this._polygonEditorView) this._polygonEditorView.repaintShapes();
				return false;
			}
			YLEditor.gui.sendMessage(YLMessageTypes.ENTITY_CHANGED, this._view, this);
			return true;
		}

		// copy layer from another list
		let newLayer = null;
		try {
			let base = await YLEditor.manager.getBaseElement(payload.layerID);
			if (!(base instanceof YLLayer)) return false;
			newLayer = await YLEditor.manager.createLayer(this._view.id, base.red, base.green, base.blue, base.opacity);
			if ( !(newLayer instanceof YLLayer) ) return false;

			// set title
			let defLang = YLEditor.manager.getProject().defLang.languageId;
			let record = MetadataHelper.getDefaultMetadataRecord(base, defLang);
			let title = MetadataHelper.findValue('HIBase', 'title', record);
			if (!title || title.length === 0) title = t('layers.copyUntitled', {id: base.id});
			else title = t('layers.copy', {title});
			let newRecord = MetadataHelper.getDefaultMetadataRecord(newLayer, defLang);
			MetadataHelper.setValue('HIBase', 'title', title, newRecord);
			if ( await YLEditor.manager.updateFlexMetadataRecords(newLayer.metadata) === false ) throw new Error('Layer copy metadata persistence failed.');

			// copy polygons
			newLayer.polygons = base.polygons;
			if ( await YLEditor.manager.updateLayerProperties(newLayer.id, newLayer.red, newLayer.green, newLayer.blue, newLayer.opacity, newLayer.polygons) === false ) throw new Error('Layer copy property persistence failed.');

			index = Math.max(0, Math.min(index, this._layers.length));
			this._layers.splice(index, 0, newLayer);
			await this.updateSortOrder();
			this._updateLayerGUI();
			await this.displayLayerByID(newLayer.id, {promptToSave: false});
			if (this._polygonEditorView) {
				this._polygonEditorView.updateScale();
				this._polygonEditorView.repaintShapes();
			}

			YLEditor.gui.sendMessage(YLMessageTypes.CHILD_ADDED, this._view, this);
			YLEditor.gui.sendMessage(YLMessageTypes.ENTITY_ADDED, newLayer, this);
			YLEditor.gui.sendMessage(YLMessageTypes.ENTITY_CHANGED, this._view, this);
			return true;
		} catch (error) {
			console.log('LayerListView DnD copy failed', error);
			if ( newLayer instanceof YLLayer && this._findLayerIndex(newLayer.id) < 0 && YLEditor.manager.removeLayer ) {
				try { await YLEditor.manager.removeLayer(newLayer.id); } catch (cleanupError) {}
			}
			YLEditor.gui.reportError(error, this._view, this);
			return false;
		}
	}

	_updateLayerGUI({preserveLayer=null}={}) {
		this._layerListView.updateLayerList();
		for (let layer of this._layers) {
			let layerUI = this._layerListView.getLayerUI(layer);
			if (!layerUI) continue;
			layerUI.on('click', new YLEventData(layer, this), this.layerListListener);
			layerUI.on('dblclick', new YLEventData(layer, this), this.layerListListener);
		}
		if ( preserveLayer && this._layerListView.getCurrentLayer() === preserveLayer ) {
			this._layer = preserveLayer;
			this._propertyEditorView?.updateUI();
			this._polygonEditorView?.updateUI();
			this._updateTitle();
		} else this._syncSelectedLayerViews();
	}


	/**
	 * Handler for view buttons
	 */
	buttonListener(event) {
		event.preventDefault();
		event.stopPropagation();
		let evdata = event.data;
		if ( !(evdata instanceof YLEventData) ) return;
		if ( !(evdata.data instanceof UIButton) || !(evdata.caller instanceof YLLayerEditor) ) return;
		let button = evdata.data, le = evdata.caller;



		// Create a new layer and check user role
		if ( button.action == "add" && YLEditor.gui.checkEditAbility(false) ) {
			// add a new layer (service request)
			YLEditor.manager.createLayer(le._view.id, 0, 156, 215, 0.5).then((newLayer)=>{
				let newYLLayer = new YLLayer(newLayer);
				le._view.layers.push(newYLLayer); // update model

				// propagate changes
				YLEditor.gui.sendMessage("CHILD_ADDED", le._view, le);
				YLEditor.gui.sendMessage("ENTITY_ADDED", newLayer, le);
				// update sort order
				le.updateSortOrder();
				// update GUI
				le._updateLayerGUI();
				// select new layer
				if (le._layerListView.getLayerUI(newYLLayer)) le._layerListView.getLayerUI(newYLLayer).click();
				// propagate changes
				YLEditor.gui.sendMessage("ENTITY_ADDED", newLayer, le);

			}).catch((error)=>{
				// report error
				console.log('CREATE LAYER::ERROR:', error);
				YLEditor.gui.reportError(error, null, le);
			});
		}

	}

	/**
	 * Handler for layer list selection changes
	 */
	layerListListener(event) {
		event.preventDefault();
		event.stopPropagation();
		let evdata = event.data;
		if ( !(evdata instanceof YLEventData) ) return;
		if ( !(evdata.data instanceof YLLayer) || !(evdata.caller instanceof YLLayerEditor) ) return;
		let layer = evdata.data, le = evdata.caller;
		if ( event.type == 'dblclick' ) le._polygonEditorView.fitUserSelectedLayer();
		void le._handleLayerListSelection(layer);
	}

}
