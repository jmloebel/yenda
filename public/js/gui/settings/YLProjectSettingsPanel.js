import YLMessageTypes from '../../events/YLMessageTypes.js';
import YLQuickInfoUI from '../YLQuickInfoUI.js';
import {getUILocale, t} from '../../util/Localization.js';

const SUPPORTED_LANGUAGE_IDS = [
	'ar', 'be', 'bg', 'bn', 'bs', 'ca', 'cs', 'cy', 'da', 'de', 'el', 'en', 'es', 'et', 'eu', 'fa', 'fi', 'fr', 'ga',
	'gl', 'he', 'hi', 'hr', 'hu', 'hy', 'id', 'is', 'it', 'ja', 'ka', 'ko', 'lt', 'lv', 'mk', 'ms', 'mt', 'nl', 'no',
	'pl', 'pt', 'ro', 'ru', 'sk', 'sl', 'sq', 'sr', 'sv', 'ta', 'th', 'tr', 'uk', 'ur', 'vi', 'zh'
];

export default class YLProjectSettingsPanel {
	constructor({projectUpdatedHandler=null}={}) {
		this._project = null;
		this._projectUpdatedHandler = projectUpdatedHandler;
		this._languageIDs = [];
		this._currentLanguageID = null;
		this._selectedAvailableLanguageID = null;
		this._selectedProjectLanguageID = null;
		this._titleBuffer = new Map();
		this._baselineTitles = new Map();
		this._startObjectInfoUI = null;
		this._busy = false;
		this._savePromise = null;
		this._initUI();
		this.updateLanguage();
	}

	get element() {
		return this._ui.element;
	}

	_getEditorRuntime() {
		return (typeof YLEditor !== 'undefined') ? YLEditor : null;
	}

	setProject(project) {
		let nextProject = project || null;
		let sameProject = !!(this._project && nextProject && this._project.id === nextProject.id);
		let preserveDraft = sameProject && this.hasChanges();
		this._project = nextProject;
		this._rebuildBuffers({preserveExisting: preserveDraft});
		this._render();
	}

	refreshRuntimeState() {
		this._renderOverview();
		this._renderDefaultLanguageAndStartObject();
		this._updateButtons();
	}

	async handleMessage(message, base) {
		if ( !this._project ) return;
		switch (message) {
		case YLMessageTypes.ENTITY_CHANGED:
		case YLMessageTypes.CHILD_ADDED:
		case YLMessageTypes.CHILD_REMOVED:
			await this._refreshStartObjectInfoIfNeeded(base);
			this.refreshRuntimeState();
			return;
		case YLMessageTypes.CONTENT_MOVED_TO_TRASH:
			this.refreshRuntimeState();
			return;
		default:
			return;
		}
	}

	hasChanges() {
		this._syncCurrentInput();
		return this._languageIDs.some((languageID) => (this._titleBuffer.get(languageID) || '') !== (this._baselineTitles.get(languageID) || ''));
	}

	async confirmProjectSwitch() {
		if ( !this._project || !this.hasChanges() ) return true;
		let editor = this._getEditorRuntime();
		if ( !editor || !editor.gui ) return false;
		let choice = await editor.gui.displayUserChoiceDialog(
			t('projectSettings.metadata'),
			t('projectSettings.unsaved')
		);
		if ( choice === 1 ) return this.saveChanges();
		if ( choice === 0 ) {
			this.resetChanges();
			return true;
		}
		return false;
	}

	resetChanges() {
		this._titleBuffer = new Map(this._baselineTitles);
		this._currentLanguageID = this._resolvePreferredLanguageID();
		this._render();
	}

	waitForPendingChanges() {
		return this._savePromise || Promise.resolve(true);
	}

	hasPendingChanges() { return !!this._savePromise; }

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
		if ( !this._project || !this._canEdit() ) return false;
		let editor = this._getEditorRuntime();
		if ( !editor || !editor.manager || !editor.gui ) return false;
		this._syncCurrentInput();
		let changedLanguages = this._languageIDs.filter((languageID) => (this._titleBuffer.get(languageID) || '') !== (this._baselineTitles.get(languageID) || ''));
		if ( changedLanguages.length === 0 ) return true;

		this._setBusy(true);
		try {
			for ( let languageID of changedLanguages ) {
				let title = this._titleBuffer.get(languageID) || '';
				let success = await editor.manager.updateProjectMetadata(this._project.id, languageID, title);
				if ( !success ) throw new Error(t('projectSettings.saveFailed'));
				this._baselineTitles.set(languageID, title);
			}
			if ( typeof this._projectUpdatedHandler === 'function' ) this._projectUpdatedHandler(this._project);
			editor.gui.updateProjectTitle(this._project);
			void editor.gui.loadProjectsOverview(false);
			this._render();
			return true;
		} catch (error) {
			editor.gui.reportError(error, this._project, null);
			return false;
		} finally {
			this._setBusy(false);
		}
	}

	async addSelectedLanguage() {
		if ( !this._project || !this._selectedAvailableLanguageID || !this._canAdmin() ) return false;
		let editor = this._getEditorRuntime();
		if ( !editor || !editor.gui || !editor.manager ) return false;

		let proceed = await editor.gui.displayUserYesNoDialog(
			t('projectSettings.addLanguage'),
			t('projectSettings.addQuestion')
		);
		if ( !proceed ) return false;

		proceed = await editor.gui.saveAllOpenWork();
		if ( !proceed ) return false;

		this._setBusy(true);
		try {
			let languageID = this._selectedAvailableLanguageID;
			let success = await editor.manager.addLanguageToProject(this._project.id, languageID);
			if ( !success ) {
				editor.gui.displayInfoDialog(t('projectSettings.addLanguage'), t('projectSettings.addFailed'));
				return false;
			}

			this._rebuildBuffers({preserveExisting: true});
			this._selectedProjectLanguageID = languageID;
			let availableLanguageIDs = this._collectAvailableLanguageIDs();
			this._selectedAvailableLanguageID = availableLanguageIDs[0] || null;
			this._render();
			if ( typeof this._projectUpdatedHandler === 'function' ) this._projectUpdatedHandler(this._project);
			void editor.gui.loadProjectsOverview(false);
			editor.gui.sendMessage(YLMessageTypes.LANGUAGE_ADDED, null, this);
			return true;
		} catch (error) {
			editor.gui.reportError(error, this._project, null);
			return false;
		} finally {
			this._setBusy(false);
		}
	}

	async removeSelectedLanguage() {
		if ( !this._project || !this._selectedProjectLanguageID || !this._canAdmin() ) return false;
		let editor = this._getEditorRuntime();
		if ( !editor || !editor.gui || !editor.manager ) return false;

		let languageID = this._selectedProjectLanguageID;
		if ( languageID === this._getDefaultLanguageID() ) {
			editor.gui.displayInfoDialog(t('projectSettings.removeLanguage'), t('projectSettings.defaultCannotRemove'));
			return false;
		}
		if ( this._languageIDs.length <= 1 ) {
			editor.gui.displayInfoDialog(t('projectSettings.removeLanguage'), t('projectSettings.oneLanguageRequired'));
			return false;
		}

		let proceed = await editor.gui.displayUserYesNoDialog(
			t('projectSettings.removeLanguage'),
			t('projectSettings.removeQuestion')
		);
		if ( !proceed ) return false;

		proceed = await editor.gui.saveAllOpenWork();
		if ( !proceed ) return false;

		this._setBusy(true);
		try {
			let success = await editor.manager.removeLanguageFromProject(this._project.id, languageID);
			if ( !success ) {
				editor.gui.displayInfoDialog(t('projectSettings.removeLanguage'), t('projectSettings.removeFailed'));
				return false;
			}

			this._rebuildBuffers({preserveExisting: true});
			this._selectedProjectLanguageID = this._getDefaultLanguageID() || (this._languageIDs[0] || null);
			this._render();
			if ( typeof this._projectUpdatedHandler === 'function' ) this._projectUpdatedHandler(this._project);
			void editor.gui.loadProjectsOverview(false);
			editor.gui.sendMessage(YLMessageTypes.LANGUAGE_REMOVED, null, this);
			return true;
		} catch (error) {
			editor.gui.reportError(error, this._project, null);
			return false;
		} finally {
			this._setBusy(false);
		}
	}

	async changeDefaultLanguage() {
		if ( !this._project || !this._canEdit() ) return false;
		let editor = this._getEditorRuntime();
		if ( !editor || !editor.gui || !editor.manager ) return false;

		let currentLanguageID = this._getDefaultLanguageID();
		let newLanguageID = this._ui.defaultLanguageSelect.val() || currentLanguageID;
		if ( !newLanguageID || newLanguageID === currentLanguageID ) return true;

		let proceed = await editor.gui.displayUserYesNoDialog(
			t('projectSettings.changeDefault'),
			t('projectSettings.changeDefaultQuestion')
		);
		if ( !proceed ) {
			this._renderDefaultLanguageAndStartObject();
			this._updateButtons();
			return false;
		}

		this._setBusy(true);
		try {
			let success = await editor.manager.updateProjectDefaultLanguage(this._project.id, newLanguageID);
			if ( !success ) {
				editor.gui.displayInfoDialog(t('projectSettings.changeDefault'), t('projectSettings.changeDefaultFailed'));
				this._renderDefaultLanguageAndStartObject();
				return false;
			}

			if ( this._project.startObjectInfo && Number.isFinite(this._project.startObjectInfo.baseID) ) {
				try {
					let refreshedInfo = await editor.manager.getBaseQuickInfo(this._project.startObjectInfo.baseID);
					if ( refreshedInfo ) {
						this._project.startObjectInfo = refreshedInfo;
						if ( this._project.model ) this._project.model.startObjectInfo = refreshedInfo.model;
					}
				} catch (refreshError) {
					editor.gui.reportError(refreshError, this._project, null);
				}
			}

			if ( typeof this._projectUpdatedHandler === 'function' ) this._projectUpdatedHandler(this._project);
			editor.gui.updateProjectTitle(this._project);
			void editor.gui.loadProjectsOverview(false);
			editor.gui.sendMessage(YLMessageTypes.DEFAULT_LANGUAGE_CHANGED, null, this);
			this._render();
			return true;
		} catch (error) {
			editor.gui.reportError(error, this._project, null);
			this._renderDefaultLanguageAndStartObject();
			return false;
		} finally {
			this._setBusy(false);
		}
	}

	openStartObject() {
		let editor = this._getEditorRuntime();
		if ( !this._project || !this._project.startObjectInfo || !editor || !editor.gui ) return false;
		editor.gui.openContentEditor(this._project.startObjectInfo, this);
		return true;
	}

	_initUI() {
		this._ui = {};
		this._ui.element = $(
			'<section class="settings-section-panel project-settings-panel">'
				+'<div class="project-settings-grid">'
					+'<section class="settings-card project-settings-overview">'
						+'<div class="project-settings-startobject">'
							+'<div class="project-settings-language-column-title" data-i18n="projectSettings.startObject">Startobjekt</div>'
							+'<div class="project-settings-startobject-frame">'
								+'<div class="project-settings-startobject-preview"></div>'
								+'<div class="project-settings-startobject-empty"></div>'
							+'</div>'
							+'<div class="project-settings-startobject-note"></div>'
						+'</div>'
						+'<dl class="project-settings-stats project-settings-overview-meta invisible">'
							+'<div><dt data-i18n="projectSettings.projectID">Projekt-ID</dt><dd class="project-settings-id"></dd></div>'
						+'</dl>'
						+'<div class="project-settings-storage">'
							+'<div class="project-settings-storage-label"></div>'
							+'<div class="project-settings-storage-bar"><div class="project-settings-storage-fill"></div></div>'
						+'</div>'
					+'</section>'
					+'<section class="settings-card project-settings-metadata">'
						+'<h2 class="settings-card-title" data-i18n="projectSettings.metadata">Projektmetadaten</h2>'
						+'<div class="project-settings-mode invisible"></div>'
						+'<div class="project-settings-field">'
							+'<label for="project-settings-language" data-i18n="projectSettings.language">Sprache</label>'
							+'<select id="project-settings-language" class="form-control form-control-sm project-settings-language"></select>'
						+'</div>'
						+'<div class="project-settings-field">'
							+'<label for="project-settings-title" data-i18n="projectSettings.title">Titel</label>'
							+'<input id="project-settings-title" type="text" class="form-control form-control-sm project-settings-title-input" />'
						+'</div>'
						+'<div class="project-settings-actions">'
							+'<button type="button" class="btn btn-sm btn-outline-light project-settings-reset" data-i18n="lighttable.reset">Zurücksetzen</button>'
							+'<button type="button" class="btn btn-sm btn-light project-settings-save" data-i18n="common.save">Speichern</button>'
						+'</div>'
					+'</section>'
					+'<section class="settings-card project-settings-languages-card">'
						+'<h2 class="settings-card-title" data-i18n="projectSettings.languages">Sprachen</h2>'
						+'<div class="project-settings-language-manager">'
							+'<div class="project-settings-language-column">'
								+'<div class="project-settings-language-column-title" data-i18n="projectSettings.availableLanguages">Verfügbare Sprachen</div>'
								+'<select size="8" class="form-control project-settings-language-list project-settings-language-list-available"></select>'
							+'</div>'
							+'<div class="project-settings-language-controls">'
								+'<button type="button" class="btn btn-sm btn-light project-settings-language-add" data-i18n="projectSettings.add">Hinzufügen</button>'
								+'<button type="button" class="btn btn-sm btn-outline-light project-settings-language-remove" data-i18n="projectSettings.remove">Entfernen</button>'
							+'</div>'
							+'<div class="project-settings-language-column">'
								+'<div class="project-settings-language-column-title" data-i18n="projectSettings.projectLanguages">Projektsprachen</div>'
								+'<select size="8" class="form-control project-settings-language-list project-settings-language-list-project"></select>'
							+'</div>'
						+'</div>'
						+'<div class="project-settings-language-note"></div>'
					+'</section>'
					+'<section class="settings-card project-settings-entry-card">'
						+'<h2 class="settings-card-title" data-i18n="projectSettings.defaultLanguage">Standardsprache</h2>'
						+'<div class="project-settings-field">'
							+'<label for="project-settings-default-language-select" data-i18n="projectSettings.defaultLanguage">Standardsprache</label>'
							+'<select id="project-settings-default-language-select" class="form-control form-control-sm project-settings-default-language-select"></select>'
						+'</div>'
					+'</section>'
				+'</div>'
			+'</section>'
		);

		this._ui.projectMeta = this._ui.element.find('.project-settings-overview-meta');
		this._ui.projectID = this._ui.element.find('.project-settings-id');
		this._ui.storageLabel = this._ui.element.find('.project-settings-storage-label');
		this._ui.storageFill = this._ui.element.find('.project-settings-storage-fill');
		this._ui.storageBar = this._ui.element.find('.project-settings-storage-bar');
		this._ui.mode = this._ui.element.find('.project-settings-mode');
		this._ui.language = this._ui.element.find('.project-settings-language');
		this._ui.titleInput = this._ui.element.find('.project-settings-title-input');
		this._ui.resetButton = this._ui.element.find('.project-settings-reset');
		this._ui.saveButton = this._ui.element.find('.project-settings-save');
		this._ui.availableLanguages = this._ui.element.find('.project-settings-language-list-available');
		this._ui.projectLanguages = this._ui.element.find('.project-settings-language-list-project');
		this._ui.addLanguageButton = this._ui.element.find('.project-settings-language-add');
		this._ui.removeLanguageButton = this._ui.element.find('.project-settings-language-remove');
		this._ui.languagesNote = this._ui.element.find('.project-settings-language-note');
		this._ui.defaultLanguageSelect = this._ui.element.find('.project-settings-default-language-select');
		this._ui.startObjectPreview = this._ui.element.find('.project-settings-startobject-preview');
		this._ui.startObjectEmpty = this._ui.element.find('.project-settings-startobject-empty');
		this._ui.startObjectNote = this._ui.element.find('.project-settings-startobject-note');
		this._ui.localizedElements = this._ui.element.find('[data-i18n]');

		this._ui.language.on('change', () => {
			this._syncCurrentInput();
			this._currentLanguageID = this._ui.language.val() || this._resolvePreferredLanguageID();
			this._renderMetadataEditor();
			this._updateButtons();
		});
		this._ui.titleInput.on('input', () => {
			if ( this._currentLanguageID ) this._titleBuffer.set(this._currentLanguageID, this._ui.titleInput.val());
			this._updateButtons();
		});
		this._ui.resetButton.on('click', () => {
			this.resetChanges();
		});
		this._ui.saveButton.on('click', () => {
			void this.saveChanges();
		});
		this._ui.availableLanguages.on('change', () => {
			this._selectedAvailableLanguageID = this._ui.availableLanguages.val() || null;
			this._updateButtons();
		});
		this._ui.projectLanguages.on('change', () => {
			this._selectedProjectLanguageID = this._ui.projectLanguages.val() || null;
			this._updateButtons();
		});
		this._ui.addLanguageButton.on('click', () => {
			void this.addSelectedLanguage();
		});
		this._ui.removeLanguageButton.on('click', () => {
			void this.removeSelectedLanguage();
		});
		this._ui.defaultLanguageSelect.on('change', () => {
			void this.changeDefaultLanguage();
		});
		this._ui.startObjectPreview.on('dblclick', () => {
			this.openStartObject();
		});
	}

	updateLanguage() {
		if ( !this._ui || !this._ui.element ) return;
		this._syncCurrentInput();
		this._ui.localizedElements.each(function() {
			let key = $(this).attr('data-i18n');
			$(this).text(t(key));
		});
		this._render();
	}

	_rebuildBuffers({preserveExisting=false}={}) {
		let previousTitles = preserveExisting ? new Map(this._titleBuffer) : new Map();
		this._languageIDs = this._collectLanguageIDs();
		this._titleBuffer = new Map();
		this._baselineTitles = new Map();
		for ( let languageID of this._languageIDs ) {
			let storedTitle = this._readStoredTitle(languageID);
			this._baselineTitles.set(languageID, storedTitle);
			this._titleBuffer.set(languageID, preserveExisting && previousTitles.has(languageID) ? previousTitles.get(languageID) : storedTitle);
		}
		this._currentLanguageID = this._resolvePreferredLanguageID();
		if ( this._languageIDs.indexOf(this._selectedProjectLanguageID) < 0 ) this._selectedProjectLanguageID = this._getDefaultLanguageID() || (this._languageIDs[0] || null);
		let availableLanguageIDs = this._collectAvailableLanguageIDs();
		if ( availableLanguageIDs.indexOf(this._selectedAvailableLanguageID) < 0 ) this._selectedAvailableLanguageID = availableLanguageIDs[0] || null;
	}

	_collectLanguageIDs() {
		let languageIDs = [];
		if ( this._project && Array.isArray(this._project.languages) ) {
			for ( let language of this._project.languages ) {
				if ( language && typeof language.languageId === 'string' && language.languageId.length > 0 && languageIDs.indexOf(language.languageId) < 0 ) languageIDs.push(language.languageId);
			}
		}
		if ( this._project && Array.isArray(this._project.metadata) ) {
			for ( let metadata of this._project.metadata ) {
				if ( metadata && typeof metadata.lang === 'string' && metadata.lang.length > 0 && languageIDs.indexOf(metadata.lang) < 0 ) languageIDs.push(metadata.lang);
			}
		}
		let defaultLanguageID = this._getDefaultLanguageID();
		if ( defaultLanguageID && languageIDs.indexOf(defaultLanguageID) < 0 ) languageIDs.unshift(defaultLanguageID);
		return languageIDs;
	}

	_collectAvailableLanguageIDs() {
		let projectLanguages = new Set(this._languageIDs.map((languageID) => languageID.toLowerCase()));
		return SUPPORTED_LANGUAGE_IDS.filter((languageID) => !projectLanguages.has(languageID.toLowerCase())).sort((left, right) => this._getLanguageLabel(left).localeCompare(this._getLanguageLabel(right), getUILocale()));
	}

	_readStoredTitle(languageID) {
		if ( !this._project || !Array.isArray(this._project.metadata) ) return '';
		let metadata = this._project.metadata.find((entry) => entry && entry.lang === languageID);
		return metadata && typeof metadata.title === 'string' ? metadata.title : '';
	}

	_resolvePreferredLanguageID() {
		if ( this._currentLanguageID && this._languageIDs.indexOf(this._currentLanguageID) >= 0 ) return this._currentLanguageID;
		let defaultLanguageID = this._getDefaultLanguageID();
		if ( defaultLanguageID && this._languageIDs.indexOf(defaultLanguageID) >= 0 ) return defaultLanguageID;
		return this._languageIDs.length > 0 ? this._languageIDs[0] : null;
	}

	_syncCurrentInput() {
		if ( this._currentLanguageID ) this._titleBuffer.set(this._currentLanguageID, this._ui.titleInput.val() || '');
	}

	_setBusy(busy) {
		this._busy = !!busy;
		this._ui.element.toggleClass('busy', this._busy);
		this._updateButtons();
	}

	_render() {
		this._renderOverview();
		this._renderLanguageOptions();
		this._renderMetadataEditor();
		this._renderLanguageManager();
		this._renderDefaultLanguageAndStartObject();
		this._renderMode();
		this._updateButtons();
	}

	_renderOverview() {
		if ( !this._project ) {
			this._ui.projectMeta.addClass('invisible');
			this._ui.projectID.text('');
			this._ui.storageLabel.text('');
			this._ui.storageBar.addClass('invisible');
			return;
		}

		this._ui.projectMeta.removeClass('invisible');
		this._ui.projectID.text('P'+this._project.id);
		this._ui.storageLabel.text(this._getStorageLabel());
		let usagePercent = this._getQuotaUsagePercent();
		this._ui.storageBar.toggleClass('invisible', usagePercent == null);
		this._ui.storageFill.css('width', usagePercent == null ? '0%' : usagePercent+'%');
	}

	_renderLanguageOptions() {
		this._ui.language.empty();
		if ( this._languageIDs.length === 0 ) {
			this._ui.language.append($('<option></option>').text('-').prop('disabled', true));
			this._ui.language.prop('disabled', true);
			return;
		}

		for ( let languageID of this._languageIDs ) {
			this._ui.language.append($('<option></option>').val(languageID).text(this._getLanguageLabel(languageID)));
		}
		this._ui.language.prop('disabled', this._busy || !this._project);
		if ( this._currentLanguageID ) this._ui.language.val(this._currentLanguageID);
	}

	_renderMetadataEditor() {
		let hasProject = !!this._project;
		let currentTitle = this._currentLanguageID ? (this._titleBuffer.get(this._currentLanguageID) || '') : '';
		this._ui.titleInput.val(currentTitle);
		this._ui.titleInput.prop('disabled', this._busy || !hasProject || !this._canEdit() || !this._currentLanguageID);
	}

	_renderLanguageManager() {
		let availableLanguageIDs = this._collectAvailableLanguageIDs();
		this._ui.availableLanguages.empty();
		if ( availableLanguageIDs.length === 0 ) {
			this._ui.availableLanguages.append($('<option></option>').text('-').prop('disabled', true));
		} else {
			for ( let languageID of availableLanguageIDs ) {
				this._ui.availableLanguages.append($('<option></option>').val(languageID).text(this._getLanguageLabel(languageID)));
			}
			if ( this._selectedAvailableLanguageID ) this._ui.availableLanguages.val(this._selectedAvailableLanguageID);
		}

		this._ui.projectLanguages.empty();
		if ( this._languageIDs.length === 0 ) {
			this._ui.projectLanguages.append($('<option></option>').text('-').prop('disabled', true));
		} else {
			for ( let languageID of this._languageIDs ) {
				this._ui.projectLanguages.append($('<option></option>').val(languageID).text(this._getProjectLanguageLabel(languageID)));
			}
			if ( this._selectedProjectLanguageID ) this._ui.projectLanguages.val(this._selectedProjectLanguageID);
		}

		if ( !this._ui.availableLanguages.val() && availableLanguageIDs.length > 0 ) {
			this._selectedAvailableLanguageID = availableLanguageIDs[0];
			this._ui.availableLanguages.val(this._selectedAvailableLanguageID);
		}
		if ( !this._ui.projectLanguages.val() && this._languageIDs.length > 0 ) {
			this._selectedProjectLanguageID = this._getDefaultLanguageID() || this._languageIDs[0];
			this._ui.projectLanguages.val(this._selectedProjectLanguageID);
		}

		let note = t('projectSettings.languageNote');
		if ( this._project && !this._canAdmin() ) note = t('projectSettings.languageAdminNote');
		this._ui.languagesNote.text(this._project ? note : '');
	}

	_renderDefaultLanguageAndStartObject() {
		let hasProject = !!this._project;
		let defaultLanguageID = this._getDefaultLanguageID();
		let startObjectAdminNote = this._canAdmin()
			? t('projectSettings.startObjectAdmin')
			: t('projectSettings.startObjectRestricted');

		this._ui.defaultLanguageSelect.empty();
		if ( !hasProject || this._languageIDs.length === 0 ) {
			this._ui.defaultLanguageSelect.append($('<option></option>').text('-').prop('disabled', true));
		} else {
			for ( let languageID of this._languageIDs ) {
				this._ui.defaultLanguageSelect.append($('<option></option>').val(languageID).text(this._getLanguageLabel(languageID)));
			}
			this._ui.defaultLanguageSelect.val(defaultLanguageID || this._languageIDs[0]);
		}

		this._ui.startObjectPreview.empty();
		this._startObjectInfoUI = null;
		let startObjectInfo = hasProject ? this._project.startObjectInfo : null;
		let hasStartObject = !!startObjectInfo;
		this._ui.startObjectPreview.toggle(hasStartObject);
		this._ui.startObjectEmpty.toggle(!hasStartObject);
		if ( hasStartObject ) {
			let infoUI = new YLQuickInfoUI(startObjectInfo, false);
			this._startObjectInfoUI = infoUI;
			this._ui.startObjectPreview.append(infoUI.ui);
			let editor = this._getEditorRuntime();
			if ( editor && editor.gui ) editor.gui.loadPreview(infoUI);
		}

		let emptyText = hasProject
			? t('projectSettings.noStartObject') + '<br><br>' + startObjectAdminNote
			: '';
		this._ui.startObjectEmpty.html(emptyText);

		let note = '';
		if ( hasProject && hasStartObject ) {
			note = t('projectSettings.openStartObject') + ' ' + startObjectAdminNote;
		} else if ( hasProject ) {
			note = '';
		}
		this._ui.startObjectNote.text(note);
	}

	_renderMode() {
		let readOnly = !!this._project && !this._canEdit();
		this._ui.mode.toggleClass('invisible', !readOnly);
		this._ui.mode.text(readOnly ? t('projectSettings.readOnly') : '');
	}

	_updateButtons() {
		let canEdit = this._canEdit();
		let canAdmin = this._canAdmin();
		let hasChanges = this.hasChanges();
		let canRemoveSelectedLanguage = !!this._selectedProjectLanguageID && this._selectedProjectLanguageID !== this._getDefaultLanguageID() && this._languageIDs.length > 1;
		this._ui.resetButton.prop('disabled', this._busy || !hasChanges);
		this._ui.saveButton.prop('disabled', this._busy || !canEdit || !hasChanges);
		this._ui.language.prop('disabled', this._busy || !this._project || this._languageIDs.length === 0);
		this._ui.availableLanguages.prop('disabled', this._busy || !this._project || !canAdmin || this._collectAvailableLanguageIDs().length === 0);
		this._ui.projectLanguages.prop('disabled', this._busy || !this._project || !canAdmin || this._languageIDs.length === 0);
		this._ui.addLanguageButton.prop('disabled', this._busy || !this._project || !canAdmin || !this._selectedAvailableLanguageID);
		this._ui.removeLanguageButton.prop('disabled', this._busy || !this._project || !canAdmin || !canRemoveSelectedLanguage);
		this._ui.defaultLanguageSelect.prop('disabled', this._busy || !this._project || !canEdit || this._languageIDs.length === 0);
	}

	_canEdit() {
		let editor = this._getEditorRuntime();
		return !!(editor && editor.manager && typeof editor.manager.canEditProject === 'function' && editor.manager.canEditProject());
	}

	_canAdmin() {
		let editor = this._getEditorRuntime();
		return !!(editor && editor.manager && typeof editor.manager.canAdministrateProject === 'function' && editor.manager.canAdministrateProject());
	}

	_getDefaultLanguageID() {
		return this._project && this._project.defLang ? this._project.defLang.languageId : null;
	}

	_getMessageBaseID(base) {
		if ( !base || typeof base !== 'object' ) return null;
		if ( Number.isFinite(base.baseID) ) return Number(base.baseID);
		if ( Number.isFinite(base.id) ) return Number(base.id);
		return null;
	}

	async _refreshStartObjectInfoIfNeeded(base) {
		if ( !this._project || !this._project.startObjectInfo || !Number.isFinite(this._project.startObjectInfo.baseID) ) return false;
		let baseID = this._getMessageBaseID(base);
		if ( !Number.isFinite(baseID) || this._project.startObjectInfo.baseID !== baseID ) return false;

		let editor = this._getEditorRuntime();
		if ( !editor || !editor.manager || typeof editor.manager.getBaseQuickInfo !== 'function' ) return false;

		try {
			let refreshedInfo = await editor.manager.getBaseQuickInfo(baseID);
			if ( !refreshedInfo ) return false;
			this._project.startObjectInfo = refreshedInfo;
			if ( this._project.model ) this._project.model.startObjectInfo = refreshedInfo.model;
			return true;
		} catch (error) {
			if ( editor.gui && typeof editor.gui.reportError === 'function' ) editor.gui.reportError(error, this._project, null);
			return false;
		}
	}

	_getLanguageLabel(languageID) {
		try {
			let displayNames = new Intl.DisplayNames([getUILocale()], {type: 'language'});
			let label = displayNames.of(languageID);
			if ( label ) return label.charAt(0).toUpperCase() + label.slice(1) + ' (' + languageID + ')';
		} catch (error) {
		}
		return languageID;
	}

	_getProjectLanguageLabel(languageID) {
		let label = this._getLanguageLabel(languageID);
		if ( languageID === this._getDefaultLanguageID() ) return label + ' - ' + t('projectSettings.defaultSuffix');
		return label;
	}

	_getStartTargetLabel(target) {
		let title = typeof target.title === 'string' ? target.title.trim() : '';
		if ( title.length > 0 ) return title;
		if ( typeof target.uuid === 'string' && target.uuid.length > 0 ) return target.uuid;
		let typeLabel = this._getStartTargetTypeLabel(target);
		let baseID = Number.isFinite(target.baseID) ? target.baseID : (Number.isFinite(target.id) ? target.id : null);
		return baseID ? typeLabel + ' ' + baseID : typeLabel;
	}

	_getStartTargetTypeLabel(target) {
		switch (target.type || target.base) {
		case 'HIObject':
		case 'YLObject':
			return t('projectSettings.type.object');
		case 'HIGroup':
		case 'YLGroup':
			return t('projectSettings.type.group');
		case 'HIView':
		case 'YLView':
			return t('projectSettings.type.view');
		case 'HIInscription':
		case 'YLInscription':
			return t('projectSettings.type.inscription');
		case 'HILayer':
		case 'YLLayer':
			return t('projectSettings.type.layer');
		case 'HIText':
		case 'YLText':
			return t('projectSettings.type.text');
		case 'HIURL':
		case 'YLURL':
			return t('projectSettings.type.url');
		case 'HILightTable':
		case 'YLLightTable':
			return t('projectSettings.type.lightTable');
		default:
			return t('projectSettings.type.element');
		}
	}

	_getStorageLabel() {
		if ( !this._project ) return '';
		let used = this._formatStorage(this._project.used);
		if ( !Number.isFinite(this._project.quota) || this._project.quota <= 0 ) return t('projects.storage', {used: used});
		return t('projects.storageQuota', {used: used, quota: this._formatStorage(this._project.quota)});
	}

	_getQuotaUsagePercent() {
		if ( !this._project || !Number.isFinite(this._project.quota) || this._project.quota <= 0 || !Number.isFinite(this._project.used) || this._project.used < 0 ) return null;
		let percent = (this._project.used / this._project.quota) * 100;
		return Math.max(0, Math.min(100, percent));
	}

	_formatStorage(value) {
		if ( !Number.isFinite(value) || value < 0 ) return t('common.unknown');
		let units = ['B', 'KB', 'MB', 'GB', 'TB'];
		let size = value;
		let unit = units[0];
		for ( let nextUnit of units ) {
			unit = nextUnit;
			if ( size < 1024 || unit === units[units.length - 1] ) break;
			size = size / 1024;
		}
		let decimals = size >= 10 || unit === 'B' ? 0 : 1;
		return size.toFixed(decimals) + ' ' + unit;
	}
}
