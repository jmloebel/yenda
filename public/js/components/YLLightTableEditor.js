import YLMessageTypes from '../events/YLMessageTypes.js';
import YLComponent from './YLComponent.js';
import YLLightTable from '../model/YLLightTable.js';
import LightTableEditorView from '../gui/views/LightTableEditorView.js';
import LightTablePropertyEditorView from '../gui/views/LightTablePropertyEditorView.js';
import {t} from '../util/Localization.js';

export default class YLLightTableEditor extends YLComponent {
	
	constructor(lightTable=null) {
		// init component frame
		super(t('lighttable.editor'), t('lighttable.editor'),'lighttableeditor');
		this._lightTable = lightTable;
		this._savePromise = null;
		let project = YLEditor.manager ? YLEditor.manager.getProject() : null;
		let defaultLanguage = project && project.defLang ? project.defLang.languageId : 'de';
		let projectLanguages = project && Array.isArray(project.languages) ? project.languages : [];
		this._propertyEditorView = new LightTablePropertyEditorView(defaultLanguage, projectLanguages);
		this._editorView = new LightTableEditorView(null, defaultLanguage, projectLanguages);
		this._editorView.bindPropertiesView(this._propertyEditorView);
		this._views.push(this._editorView);
		this._views.push(this._propertyEditorView);
		this.initViews();
		this._editorView.setLightTable(lightTable);
		this.configureHelpTour('lighttableeditor', [
			{id: 'canvas', selector: '.yl-lighttable-viewport-wrapper', icon: 'fas fa-images'},
			{id: 'actions', selector: '.frame-panel1 .frame-view-toolbar', icon: 'fas fa-cog'},
			{id: 'properties', selector: '.yl-lighttable-properties-panel', icon: 'fas fa-pen'}
		]);
		this._updateTitle();
	}

	get baseElement() {
		return this._lightTable;
	}

	dispose() {
		this._disposed = true;
		this._editorView.dispose();
	}

	getWorkspaceType() {
		return 'light-table-editor';
	}

	getWorkspaceState() {
		return {lightTableID: this._lightTable && Number.isFinite(this._lightTable.id) ? this._lightTable.id : null};
	}

	getMetadataViewIndex() {
		return 1;
	}

	handleViewIntent(intent, payload, sourceView) {
		switch (intent) {
		case 'lighttable-editor:can-edit':
			return YLEditor.gui.checkEditAbility(payload ? payload.silent !== false : true);
		case 'lighttable-editor:get-base':
			if (!payload || payload.reference == null) return Promise.resolve(null);
			return YLEditor.manager.getBaseElement(payload.reference);
		case 'lighttable-editor:get-quick-info':
			if (!payload || payload.reference == null) return Promise.resolve(null);
			return YLEditor.manager.getBaseQuickInfo(payload.reference);
		case 'lighttable-editor:get-image':
			if (!payload || !Number.isFinite(payload.baseID)) return Promise.resolve(null);
			return YLEditor.manager.getImage(payload.baseID, payload.size || 'HI_PREVIEW');
		case 'lighttable-editor:open-content':
			if (!payload || !payload.quickInfo) return false;
			YLEditor.gui.openContentEditor(payload.quickInfo, this);
			return true;
		case 'lighttable-editor:show-info':
			if (!payload) return false;
			YLEditor.gui.displayInfoDialog(String(payload.title || ''), String(payload.message || ''));
			return true;
		case 'lighttable-editor:save':
			return this.saveChanges();
		case 'lighttable-editor:reset':
			this.discardChanges();
			return true;
		case 'lighttable-editor:title-change':
			this._editorView.applyPrimaryTitle(payload ? payload.value : '', payload ? payload.language : null);
			return true;
		case 'lighttable-editor:title-language-change':
			this._editorView.setTitleLanguage(payload ? payload.language : null);
			return true;
		case 'lighttable-editor:field-change':
			this._editorView.applyInspectorFieldChange(payload ? payload.field : null, payload ? payload.value : null);
			return true;
		case 'lighttable-editor:action':
			return this._handleEditorAction(payload ? payload.action : null);
		case 'lighttable-editor:changed':
			this._updateTitle();
			return true;
		default:
			return super.handleViewIntent(intent, payload, sourceView);
		}
	}

	_handleEditorAction(action) {
		switch (action) {
		case 'save':
			return this.saveChanges();
		case 'reset':
			this.discardChanges();
			return true;
		case 'toggle-annotation':
			this._editorView.toggleAnnotation();
			return true;
		case 'insert-annotation-link':
			this._editorView.insertAnnotationLink();
			return true;
		case 'open-selected-frame':
			return this._editorView.openSelectedFrame();
		case 'duplicate-selected-frame':
			this._editorView.duplicateSelectedFrame();
			return true;
		case 'remove-selected':
			this._editorView.removeSelectedEntity();
			return true;
		case 'fit-selected-frame':
			this._editorView.fitSelectedFrame();
			return true;
		case 'fit-selected-frame-thumb':
			this._editorView.fitSelectedFrameToThumb();
			return true;
		case 'zoom-in':
			this._editorView.scaleSelectedFrame(1.15);
			return true;
		case 'zoom-out':
			this._editorView.scaleSelectedFrame(1 / 1.15);
			return true;
		case 'copy-xml':
			return this._editorView.copyXMLToClipboard();
		case 'show-xml':
			this._editorView.showXMLPreview();
			return true;
		default:
			return false;
		}
	}

	async requestClose() {
		if ( this._savePromise ) {
			let saved = await this._savePromise;
			if ( !saved ) return false;
		}
		if ( this._editorView.hasChanges() && YLEditor.gui.checkEditAbility(false) ) {
			let decision = await YLEditor.gui.displayUserChoiceDialog(t('lighttable.changed'), t('lighttable.saveChanges'));
			if ( decision < 0 ) return false;
			if ( decision === 1 ) {
				let saved = await this.saveChanges();
				if ( !saved || this._editorView.hasChanges() ) return false;
			} else this.discardChanges();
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
		if ( this._disposed ) return false;
		if ( !this._lightTable || !this._editorView.hasChanges() ) {
			this._updateTitle();
			return true;
		}
		if ( !YLEditor.gui.checkEditAbility(false) ) return false;

		const runtime = YLEditor, manager = runtime.manager, gui = runtime.gui;
		const context = gui._captureProjectContextToken();
		const lightTable = this._lightTable, view = this._editorView;
		const isCurrent = () => !this._disposed && typeof YLEditor !== 'undefined'
			&& YLEditor === runtime && runtime.manager === manager && this._lightTable === lightTable
			&& this._editorView === view && gui._isProjectContextTokenCurrent(context);
		if ( !isCurrent() || !(lightTable instanceof YLLightTable) ) return false;

		try {
			const savedState = view.captureSaveState(), timestamp = Date.now();
			// Do not change the canonical model until the server accepts this
			// snapshot. Editing can continue independently while it is in flight.
			const submitted = new YLLightTable({...lightTable.model,
				title: view.getPrimaryTitle(), timestamp,
				xml: view.getSerializedXML({rootID: lightTable.uuid, timestamp})});
			const success = await manager.updateLightTable(submitted);
			if ( success === false || !isCurrent() ) return false;
			lightTable.title = submitted.title;
			lightTable.xml = submitted.xml;
			lightTable.timestamp = submitted.timestamp;
			view.markSaved(lightTable, savedState);
			this._updateTitle();
			gui.sendMessage(YLMessageTypes.ENTITY_CHANGED, lightTable, this);
			return true;
		} catch (error) {
			if ( isCurrent() ) gui.reportError(error, lightTable, this);
			return false;
		}
	}

	discardChanges() {
		this._editorView.resetChanges();
		this._updateTitle();
	}

	receiveMessage(message, base) {
		switch (message) {
		case YLMessageTypes.DEFAULT_LANGUAGE_CHANGED:
			this._editorView.setDefaultLanguage(this._getDefaultLanguageID());
			this._updateTitle();
			break;
		case YLMessageTypes.LANGUAGE_ADDED:
		case YLMessageTypes.LANGUAGE_REMOVED:
			this._editorView.setProjectLanguages(this._getProjectLanguages());
			break;
		case YLMessageTypes.ENTITY_CHANGED:
			if ( base && this._lightTable && base.id === this._lightTable.id && !this._savePromise && !this._editorView.hasChanges() ) {
				this._lightTable = base;
				this._editorView.setLightTable(base);
				this._updateTitle();
			}
			break;
		case YLMessageTypes.ENTITY_REMOVED:
		case YLMessageTypes.MOVED_TO_TRASH:
			if ( base && this._lightTable && base.id === this._lightTable.id ) void YLEditor.gui.deregisterComponent(this, true);
			break;
		case YLMessageTypes.TAG_ADDED:
		case YLMessageTypes.TAG_MODIFIED:
		case YLMessageTypes.TAG_REMOVED:
			if ( this._propertyEditorView && typeof this._propertyEditorView.refreshTagCount === 'function' ) void this._propertyEditorView.refreshTagCount();
			break;
		}
	}

	_getDefaultLanguageID() {
		let project = YLEditor.manager ? YLEditor.manager.getProject() : null;
		return project && project.defLang ? project.defLang.languageId : 'de';
	}

	_getProjectLanguages() {
		let project = YLEditor.manager ? YLEditor.manager.getProject() : null;
		return project && Array.isArray(project.languages) ? project.languages : [];
	}

	_updateTitle() {
		if ( !this._lightTable ) return;
		let title = this._editorView ? this._editorView.getPrimaryTitle() : this._lightTable.title;
		let displayTitle = (title && title.trim().length > 0) ? title.trim() : (this._lightTable.uuid || ('X' + this._lightTable.id));
		let dirtyMarker = (this._editorView && this._editorView.hasChanges()) ? ' *' : '';
		this.title = t('lighttable.titleWithName', {title: displayTitle}) + dirtyMarker;
		this.taskbarTitle = displayTitle + dirtyMarker;
	}

	updateLanguage() {
		super.updateLanguage();
		this._updateTitle();
	}
}
