import {
	XML_IMPORT_EXPECTED_FORMATS,
	getXMLImportFormatLabel,
	getXMLImportExpectedFormatLabel,
	inspectXMLImportFile
} from '../../util/XMLImportInspector.js';
import {buildPeTALProjectXMLExport} from '../../util/PeTALExportBuilder.js';
import {executePeTALImport} from '../../util/PeTALImportExecutor.js';
import {createProjectOperationScope, ProjectContextChangedError} from '../../util/ProjectOperationScope.js';
import {createRequestContext} from '../../util/RequestContext.js';
import {formatUILocaleDate, t} from '../../util/Localization.js';
import {
	getAsyncExportJobMessage,
	getAsyncExportJobPresentation,
	getAsyncExportJobTypeLabel,
	mergeAsyncExportJob,
	normalizeAsyncExportJobs,
	shouldPollAsyncExportJobs
} from '../../util/AsyncExportWorkflow.js';

export default class YLExportSettingsPanel {
	constructor() {
		this._project = null;
		this._busy = false;
		this._loading = false;
		this._stale = false;
		this._overviewLoaded = false;
		this._overview = {groups: [], texts: [], lightTables: []};
		this._selection = {groups: new Set(), texts: new Set(), lightTables: new Set()};
		this._publicationContentScope = 'selection';
		this._lastExportFileName = '';
		this._lastExportedAt = null;
		this._busyMessage = '';
		this._exportJobs = [];
		this._exportJobsLoading = false;
		this._exportJobActionBusy = false;
		this._exportJobNotice = '';
		this._exportJobNoticeKey = '';
		this._exportJobPollTimer = null;
		this._importBusy = false;
		this._importExpectedFormat = XML_IMPORT_EXPECTED_FORMATS.PETAL;
		this._importXMLFile = null;
		this._importCompanionFiles = [];
		this._importInspection = null;
		this._importExecution = null;
		this._importProjectState = null;
		this._importProgressMessage = '';
		this._importInspectionStale = false;
		this._importedInspection = null;
		this._initUI();
		this.updateLanguage();
	}

	get element() {
		return this._ui.element;
	}

	_getEditorRuntime() {
		return (typeof YLEditor !== 'undefined') ? YLEditor : null;
	}

	_requestContext() {
		const generation = this._projectGeneration;
		const projectId = this._project?.id;
		const userId = this._getEditorRuntime()?.manager?.getCurrentUser?.()?.id;
		return createRequestContext(() => generation === this._projectGeneration && projectId === this._project?.id
			&& userId === this._getEditorRuntime()?.manager?.getCurrentUser?.()?.id);
	}

	setProject(project) {
		let previousProjectID = this._project && Number.isFinite(this._project.id) ? this._project.id : null;
		let nextProjectID = project && Number.isFinite(project.id) ? project.id : null;
		this._project = project || null;

		if ( previousProjectID !== nextProjectID ) {
			this._projectGeneration = (this._projectGeneration || 0) + 1;
			this._importRun = null;
			this._clearExportJobPoll();
			this._overviewLoaded = false;
			this._loading = false;
			this._overview = {groups: [], texts: [], lightTables: []};
			this._selection = {groups: new Set(), texts: new Set(), lightTables: new Set()};
			this._publicationContentScope = 'selection';
			this._ui.element.find('.export-include-unselected').prop('checked', false);
			this._lastExportFileName = '';
			this._lastExportedAt = null;
			this._exportJobs = [];
			this._exportJobsLoading = false;
			this._exportJobActionBusy = false;
			this._exportJobNotice = '';
			this._exportJobNoticeKey = '';
			this._stale = !!this._project;
			this._resetImportState({clearFiles: true});
		}

		this._render();
		if ( this._project ) {
			void this.reloadOverview({preserveSelection: false});
			void this.refreshExportJobs();
		}
	}

	refreshRuntimeState() {
		this._renderSummary();
		this._renderExportJobs();
		this._renderImportState();
		this._updateButtons();
		if ( this._project && this._isVisible() && !this._loading && (this._stale || !this._overviewLoaded) ) void this.reloadOverview({preserveSelection: true});
	}

	focusImportSelection() {
		if ( !this._project || !this._canAdmin() ) return false;
		this._ui.importXMLInput.trigger('focus');
		this._ui.element.find('.export-settings-import-card').addClass('first-session-attention');
		window.setTimeout(() => this._ui.element.find('.export-settings-import-card').removeClass('first-session-attention'), 4000);
		return true;
	}

	updateLanguage() {
		this._ui.heroKicker.text(t('export.hero.kicker'));
		this._ui.heroTitle.text(t('export.hero.title'));
		this._ui.heroNote.text(t('export.hero.note'));
		this._ui.element.find('.export-settings-scope-label').text(t('export.scope.includeUnselected'));
		this._ui.element.find('.export-settings-scope-note').text(t('export.scope.note'));
		this._ui.refreshButton.text(t('export.actions.refresh'));
		this._ui.selectAllButton.text(t('export.actions.selectAll'));
		this._ui.clearAllButton.text(t('export.actions.clearAll'));
		this._ui.petalPackageButton.text(t('export.actions.directPeTALPackage'));
		this._ui.petalExportButton.text(t('export.actions.directPeTALXML'));
		this._ui.exportButton.text(t('export.actions.directPublication'));
		this._ui.element.find('.export-settings-list-card .settings-card-kicker').text(t('export.selection.kicker'));
		this._ui.element.find('.export-settings-groups-card .settings-card-title').text(t('export.selection.groups'));
		this._ui.element.find('.export-settings-texts-card .settings-card-title').text(t('export.selection.texts'));
		this._ui.element.find('.export-settings-lighttables-card .settings-card-title').text(t('export.selection.lightTables'));
		this._ui.element.find('.export-list-action[data-mode="all"]').text(t('export.selection.all'));
		this._ui.element.find('.export-list-action[data-mode="none"]').text(t('export.selection.none'));
		this._ui.jobsKicker.text(t('export.jobs.kicker'));
		this._ui.jobsTitle.text(t('export.jobs.title'));
		this._ui.jobsPill.text(t('export.jobs.resumable'));
		this._ui.jobsNote.text(t('export.jobs.note'));
		this._ui.exportJobsRefreshButton.find('span').text(t('export.jobs.refresh'));
		this._ui.asyncPublicationButton.find('span').text(t('export.jobs.startPublication'));
		this._ui.asyncPeTALButton.find('span').text(t('export.jobs.startPeTAL'));
		this._ui.importKicker.text(t('export.import.kicker'));
		this._ui.importTitle.text(t('export.import.title'));
		this._ui.importFormatLabel.text(t('export.import.expectedFormat'));
		this._ui.importXMLLabel.text(t('export.import.xmlFile'));
		this._ui.importAssetsLabel.text(t('export.import.assets'));
		this._ui.importClearButton.text(t('export.import.clear'));
		this._ui.importRunButton.text(t('export.import.inspect'));
		this._ui.importExecuteButton.text(t('export.import.execute'));
		this._ui.element.attr('aria-label', t('export.hero.title'));
		this._ui.element.find('.export-settings-actions').attr('role', 'group');
		this._ui.element.find('.export-settings-hero-card .export-settings-actions').attr('aria-label', t('export.actions.label'));
		this._ui.element.find('.export-settings-jobs-actions').attr('aria-label', t('export.jobs.actionsLabel'));
		this._ui.element.find('.export-settings-import-actions').attr('aria-label', t('export.import.actionsLabel'));
		this._populateImportFormatOptions();
		this._render();
	}

	markStale() {
		this._stale = !!this._project;
		this._importInspectionStale = !!this._importInspection;
		this._renderSummary();
		this._renderImportState();
		this._updateButtons();
	}

	async reloadIfVisible() {
		if ( !this._project || !this._stale || this._loading || !this._isVisible() ) return false;
		let result = await this.reloadOverview({preserveSelection: true});
		await this.refreshExportJobs();
		return result;
	}

	async reloadOverview({preserveSelection = true} = {}) {
		let editor = this._getEditorRuntime();
		if ( !this._project || !editor || !editor.manager || this._loading ) return false;

		this._setLoading(true);
		const context = this._requestContext();
		try {
			let overview = await context.run(() => editor.manager.getPublicationExportOverview(this._project));
			this._applyOverview(overview, {preserveSelection});
			this._stale = false;
			this._render();
			return true;
		} catch (error) {
			if (context.isCurrent()) this._handleError(error, t('export.dialog.title'), t('export.error.overview'));
			return false;
		} finally {
			if (context.isCurrent()) this._setLoading(false);
		}
	}

	async exportSelection() {
		let editor = this._getEditorRuntime();
		if ( !this._project || !editor || !editor.manager || !editor.gui || !this._canEdit() ) return false;
		if ( this._selection.groups.size === 0 ) {
			editor.gui.displayInfoDialog(t('export.dialog.title'), t('export.validation.groupRequired'));
			return false;
		}

		const project = this._project;
		const generation = this._projectGeneration || 0;
		const payload = this._buildExportPayload();
		let proceed = await editor.gui.saveAllOpenWork();
		if ( !proceed ) return false;

		this._setBusy(true, t('export.progress.directPublication'));
		try {
			const scope = createProjectOperationScope(editor.manager, project, {
				isCurrent: () => this._project?.id === project.id && (this._projectGeneration || 0) === generation
			});
			let download = await scope.manager.exportPublicationPackage(project, payload);
			if ( !download || !download.blob || !Number.isFinite(download.blob.size) || download.blob.size <= 0 ) {
				editor.gui.displayInfoDialog(t('export.dialog.title'), t('export.error.create'));
				return false;
			}

			this._downloadBlob(download.blob, download.filename || ('HI-Export-' + project.id + '.zip'));
			this._lastExportFileName = download.filename || ('HI-Export-' + project.id + '.zip');
			this._lastExportedAt = new Date();
			this._renderSummary();
			return true;
		} catch (error) {
			this._handleError(error, t('export.dialog.title'), t('export.error.create'));
			return false;
		} finally {
			this._setBusy(false);
		}
	}

	async createAsyncPublicationExport() {
		let editor = this._getEditorRuntime();
		if ( !this._project || !editor || !editor.manager || !editor.gui || !this._canEdit() || this._exportJobActionBusy ) return false;
		if ( this._selection.groups.size === 0 ) {
			editor.gui.displayInfoDialog(t('export.jobs.publicationTitle'), t('export.validation.publicationGroupRequired'));
			return false;
		}

		const project = this._project;
		const generation = this._projectGeneration || 0;
		const payload = this._buildExportPayload();
		let proceed = await editor.gui.saveAllOpenWork();
		if ( !proceed ) return false;

		this._setExportJobBusy(true, 'export.jobs.progress.creatingPublication');
		try {
			const scope = createProjectOperationScope(editor.manager, project, {
				isCurrent: () => this._project?.id === project.id && (this._projectGeneration || 0) === generation
			});
			let job = await scope.manager.createAsyncPublicationExportJob(project, payload);
			this._exportJobs = mergeAsyncExportJob(this._exportJobs, job);
			this._setExportJobNotice('export.jobs.notice.publicationStarted');
			this._renderExportJobs();
			this._scheduleExportJobPoll(300);
			return true;
		} catch (error) {
			this._handleError(error, t('export.jobs.publicationTitle'), t('export.jobs.error.startPublication'));
			return false;
		} finally {
			this._setExportJobBusy(false);
		}
	}

	async createAsyncPeTALExport() {
		let editor = this._getEditorRuntime();
		if ( !this._project || !editor || !editor.manager || !editor.gui || !this._canEdit() || this._exportJobActionBusy ) return false;

		const project = this._project;
		const generation = this._projectGeneration || 0;
		let proceed = await editor.gui.saveAllOpenWork();
		if ( !proceed ) return false;

		this._setExportJobBusy(true, 'export.progress.petalPreparing');
		try {
			const scope = createProjectOperationScope(editor.manager, project, {
				isCurrent: () => this._project?.id === project.id && (this._projectGeneration || 0) === generation
			});
			let execution = await buildPeTALProjectXMLExport({
				manager: scope.manager,
				project: project,
				onProgress: (message) => {
					scope.assertCurrent();
					this._exportJobNoticeKey = '';
					this._exportJobNotice = message || t('export.progress.petalPreparing');
					this._renderExportJobs();
				}
			});
			if ( !execution || typeof execution.xml !== 'string' || execution.xml.trim().length === 0 ) {
				editor.gui.displayInfoDialog(t('export.jobs.petalTitle'), t('export.jobs.error.preparePeTAL'));
				return false;
			}

			this._setExportJobNotice('export.jobs.progress.creatingPeTAL');
			this._renderExportJobs();
			let job = await scope.manager.createAsyncPeTALExportJob(project, {
				projectXML: execution.xml,
				images: execution.assets && Array.isArray(execution.assets.images) ? execution.assets.images : []
			});
			this._exportJobs = mergeAsyncExportJob(this._exportJobs, job);
			this._setExportJobNotice('export.jobs.notice.petalStarted');
			this._renderExportJobs();
			this._scheduleExportJobPoll(300);
			return true;
		} catch (error) {
			this._handleError(error, t('export.jobs.petalTitle'), t('export.jobs.error.startPeTAL'));
			return false;
		} finally {
			this._setExportJobBusy(false);
		}
	}

	async refreshExportJobs() {
		let editor = this._getEditorRuntime();
		if ( !this._project || !editor || !editor.manager || this._exportJobsLoading ) return false;

		this._exportJobsLoading = true;
		this._renderExportJobs();
		const context = this._requestContext();
		try {
			this._exportJobs = normalizeAsyncExportJobs(await context.run(() => editor.manager.getAsyncExportJobs(this._project)));
			return true;
		} catch (error) {
			if (context.isCurrent()) this._setExportJobNotice('export.jobs.error.refresh');
			return false;
		} finally {
			if (context.isCurrent()) {
				this._exportJobsLoading = false;
				this._renderExportJobs();
				this._scheduleExportJobPoll();
			}
		}
	}

	async cancelAsyncExportJob(jobID) {
		let editor = this._getEditorRuntime();
		let job = this._exportJobs.find((entry) => entry.id === jobID);
		if ( !job || !job.canCancel || !editor || !editor.manager || !editor.gui || this._exportJobActionBusy ) return false;

		const context = this._requestContext();
		let confirmed = await editor.gui.displayUserYesNoDialog(
			t('export.jobs.cancelTitle'),
			t('export.jobs.cancelQuestion', {type: getAsyncExportJobTypeLabel(job)})
		);
		if ( !confirmed || !context.isCurrent() ) return false;

		this._setExportJobBusy(true, 'export.jobs.progress.cancelling');
		try {
			this._exportJobs = mergeAsyncExportJob(this._exportJobs, await context.run(() => editor.manager.cancelAsyncExportJob(job.id)));
			this._setExportJobNotice('export.jobs.notice.cancelled');
			return true;
		} catch (error) {
			if (context.isCurrent()) this._handleError(error, t('export.jobs.cancelTitle'), t('export.jobs.error.cancel'));
			return false;
		} finally {
			if (context.isCurrent()) { this._setExportJobBusy(false); this._renderExportJobs(); }
		}
	}

	async downloadAsyncExportJob(jobID) {
		let editor = this._getEditorRuntime();
		let job = this._exportJobs.find((entry) => entry.id === jobID);
		if ( !job || !job.canDownload || !editor || !editor.manager || this._exportJobActionBusy ) return false;

		this._setExportJobBusy(true, 'export.jobs.progress.downloading');
		const context = this._requestContext();
		try {
			let download = await context.run(() => editor.manager.downloadAsyncExportJob(job.id, job.filename));
			if ( !download || !download.blob || !Number.isFinite(download.blob.size) || download.blob.size <= 0 ) return false;
			this._downloadBlob(download.blob, download.filename || job.filename);
			this._lastExportFileName = download.filename || job.filename;
			this._lastExportedAt = new Date();
			this._setExportJobNotice('export.jobs.notice.downloaded');
			this._renderSummary();
			return true;
		} catch (error) {
			if (context.isCurrent()) this._handleError(error, t('export.jobs.downloadTitle'), t('export.jobs.error.download'));
			return false;
		} finally {
			if (context.isCurrent()) this._setExportJobBusy(false);
		}
	}

	async _pollExportJobs() {
		this._clearExportJobPoll();
		let editor = this._getEditorRuntime();
		if ( !this._project || !editor || !editor.manager || this._exportJobsLoading ) return false;

		let activeJobs = this._exportJobs.filter((job) => job.canCancel);
		if ( activeJobs.length === 0 ) return this.refreshExportJobs();

		this._exportJobsLoading = true;
		const context = this._requestContext();
		try {
			let updates = await context.run(() => Promise.allSettled(activeJobs.slice(0, 2).map((job) => editor.manager.advanceAsyncExportJob(job.id))));
			for ( let update of updates ) {
				if ( update.status === 'fulfilled' ) this._exportJobs = mergeAsyncExportJob(this._exportJobs, update.value);
			}
			this._exportJobs = normalizeAsyncExportJobs(await context.run(() => editor.manager.getAsyncExportJobs(this._project)));
			return true;
		} catch (error) {
			if (context.isCurrent()) this._setExportJobNotice('export.jobs.error.poll');
			return false;
		} finally {
			if (context.isCurrent()) {
				this._exportJobsLoading = false;
				this._renderExportJobs();
				this._scheduleExportJobPoll();
			}
		}
	}

	async exportPeTALProjectXML() {
		let editor = this._getEditorRuntime();
		if ( !this._project || !editor || !editor.manager || !editor.gui || !this._canEdit() || this._busy ) return false;

		const project = this._project;
		const generation = this._projectGeneration || 0;
		let proceed = await editor.gui.saveAllOpenWork();
		if ( !proceed ) return false;

		this._setBusy(true, t('export.progress.petalXML'));
		try {
			const scope = createProjectOperationScope(editor.manager, project, {
				isCurrent: () => this._project?.id === project.id && (this._projectGeneration || 0) === generation
			});
			let execution = await buildPeTALProjectXMLExport({
				manager: scope.manager,
				project: project,
				onProgress: (message) => {
					scope.assertCurrent();
					this._busyMessage = message || t('export.progress.petalXML');
					this._renderSummary();
				}
			});

			if ( !execution || !execution.blob || !Number.isFinite(execution.blob.size) || execution.blob.size <= 0 ) {
				editor.gui.displayInfoDialog(t('export.petal.title'), t('export.error.petalXML'));
				return false;
			}

			this._downloadBlob(execution.blob, execution.filename || 'project.xml');
			this._lastExportFileName = execution.filename || 'project.xml';
			this._lastExportedAt = new Date();
			this._renderSummary();
			editor.gui.displayInfoDialog(t('export.petal.title'), this._buildPeTALExportDialogMessage(execution));
			return true;
		} catch (error) {
			this._handleError(error, t('export.petal.title'), t('export.error.petalXML'));
			return false;
		} finally {
			this._setBusy(false);
		}
	}

	async exportPeTALProjectPackage() {
		let editor = this._getEditorRuntime();
		if ( !this._project || !editor || !editor.manager || !editor.gui || !this._canEdit() || this._busy ) return false;

		const project = this._project;
		const generation = this._projectGeneration || 0;
		let proceed = await editor.gui.saveAllOpenWork();
		if ( !proceed ) return false;

		this._setBusy(true, t('export.progress.petalPackage'));
		try {
			const scope = createProjectOperationScope(editor.manager, project, {
				isCurrent: () => this._project?.id === project.id && (this._projectGeneration || 0) === generation
			});
			let execution = await buildPeTALProjectXMLExport({
				manager: scope.manager,
				project: project,
				onProgress: (message) => {
					scope.assertCurrent();
					this._busyMessage = message || t('export.progress.petalPackage');
					this._renderSummary();
				}
			});

			if ( !execution || typeof execution.xml !== 'string' || execution.xml.trim().length === 0 ) {
				editor.gui.displayInfoDialog(t('export.petal.title'), t('export.error.preparePeTALPackage'));
				return false;
			}

			this._busyMessage = t('export.progress.bundlingPeTAL');
			this._renderSummary();

			let download = await scope.manager.exportPeTALProjectPackage(project, {
				projectXML: execution.xml,
				images: execution.assets && Array.isArray(execution.assets.images) ? execution.assets.images : []
			});

			if ( !download || !download.blob || !Number.isFinite(download.blob.size) || download.blob.size <= 0 ) {
				editor.gui.displayInfoDialog(t('export.petal.title'), t('export.error.petalPackage'));
				return false;
			}

			this._downloadBlob(download.blob, download.filename || ('HI-PeTAL-' + project.id + '.zip'));
			this._lastExportFileName = download.filename || ('HI-PeTAL-' + project.id + '.zip');
			this._lastExportedAt = new Date();
			this._renderSummary();
			editor.gui.displayInfoDialog(t('export.petal.title'), this._buildPeTALPackageDialogMessage(execution));
			return true;
		} catch (error) {
			this._handleError(error, t('export.petal.title'), t('export.error.petalPackage'));
			return false;
		} finally {
			this._setBusy(false);
		}
	}

	async analyzeImportSelection() {
		let editor = this._getEditorRuntime();
		if ( !this._project || !editor || !editor.manager || this._importBusy ) return false;
		if ( !(this._importXMLFile instanceof File) ) {
			if ( editor.gui ) editor.gui.displayInfoDialog(t('export.import.title'), t('export.import.validation.xmlRequired'));
			return false;
		}
		if ( !this._canAdmin() ) {
			if ( editor.gui ) editor.gui.displayInfoDialog(t('export.import.title'), t('export.import.validation.adminRequiredLegacy'));
			return false;
		}

		this._setImportBusy(true, t('export.import.progress.inspecting'));
		try {
			let xmlText = await this._readSelectedXMLFile(this._importXMLFile);
			let inspection = inspectXMLImportFile({
				xmlText: xmlText,
				expectedFormat: this._importExpectedFormat,
				companionFiles: this._importCompanionFiles
			});
			let projectState = await this._inspectProjectImportState();
			this._importProjectState = projectState;
			if ( !projectState.available ) {
				inspection.warnings = inspection.warnings.concat([t('export.import.issue.projectStateUnavailable')]);
				inspection.warningDetails = (inspection.warningDetails || []).concat([{code: 'projectStateUnavailable', parameters: {}}]);
			}

			this._importInspection = inspection;
			this._importInspectionStale = false;
			this._renderImportState();
			return inspection.isValid;
		} catch (error) {
			this._importInspection = {
				isValid: false,
				detectedFormatLabel: t('export.import.format.unknown'),
				expectedFormatLabel: getXMLImportExpectedFormatLabel(this._importExpectedFormat),
				summaryCounts: [],
				languageIDs: [],
				localAssetReferences: [],
				remoteAssetReferences: [],
				missingLocalAssets: [],
				providedCompanionFiles: [],
				warnings: [],
				warningDetails: [],
				blockingIssues: [t('export.import.issue.localReadFailed')],
				blockingIssueDetails: [{code: 'localReadFailed', parameters: {}}]
			};
			this._importProjectState = null;
			this._renderImportState();
			this._handleError(error, t('export.import.title'), t('export.import.error.inspect'));
			return false;
		} finally {
			this._setImportBusy(false);
		}
	}

	async executeImportSelection() {
		let editor = this._getEditorRuntime();
		if ( !this._project || !editor || !editor.manager || !editor.gui || this._importBusy || this._importRun ) return false;
		if ( !(this._importXMLFile instanceof File) ) {
			editor.gui.displayInfoDialog(t('export.import.title'), t('export.import.validation.xmlRequired'));
			return false;
		}
		if ( !this._canAdmin() ) {
			editor.gui.displayInfoDialog(t('export.import.title'), t('export.import.validation.adminRequired'));
			return false;
		}

		// Capture before the first await: file reads and save dialogs must not retarget the run.
		const project = this._project;
		const file = this._importXMLFile;
		const companions = this._importCompanionFiles.slice();
		const generation = this._projectGeneration || 0;
		const contextToken = typeof editor.gui._captureProjectContextToken === 'function' ? editor.gui._captureProjectContextToken() : null;
		const lease = typeof editor.gui.beginProjectOperation === 'function' ? editor.gui.beginProjectOperation() : {release() {}};
		if ( !lease ) return false;
		const run = {};
		this._importRun = run;
		const isCurrent = () => this._project?.id === project.id && (this._projectGeneration || 0) === generation
			&& this._importXMLFile === file && this._importCompanionFiles.length === companions.length
			&& companions.every((companion, index) => companion === this._importCompanionFiles[index])
			&& (!contextToken || editor.gui._isProjectContextTokenCurrent(contextToken));
		try {
			this._updateButtons();
			const scope = createProjectOperationScope(editor.manager, project, {isCurrent});
			if ( !this._importInspection || this._importInspectionStale ) {
				let analyzed = await this.analyzeImportSelection();
				scope.assertCurrent();
				if ( !analyzed && !this._canExecuteImport() ) return false;
			}
			if ( !this._canExecuteImport() ) {
				editor.gui.displayInfoDialog(t('export.import.title'), t('export.import.validation.notReady'));
				return false;
			}
			const inspection = this._importInspection;
			let proceed = await editor.gui.saveAllOpenWork();
			scope.assertCurrent();
			if ( !proceed ) return false;

			this._setImportBusy(true, t('export.import.progress.preparing'));
			let xmlText = await this._readSelectedXMLFile(file);
			scope.assertCurrent();
			let execution = await executePeTALImport({
				manager: scope.manager, project, xmlText, xmlFileName: file.name,
				companionFiles: companions, inspection,
				onProgress: (message) => {
					scope.assertCurrent();
					this._importProgressMessage = message || t('export.import.progress.running');
					this._renderImportState();
				}
			});
			scope.assertCurrent();
			this._importExecution = execution;
			this._importedInspection = inspection;
			const projectState = await this._inspectProjectImportState();
			scope.assertCurrent();
			this._importProjectState = projectState;
			this._importInspectionStale = true;
			this._stale = true;
			this._project = scope.manager.getProject() || project;
			await this.reloadOverview({preserveSelection: false});
			scope.assertCurrent();
			this._renderImportState();
			editor.gui.displayInfoDialog(t('export.import.title'), this._buildImportExecutionDialogMessage(execution));
			return true;
		} catch (error) {
			if ( error instanceof ProjectContextChangedError ) editor.gui.displayInfoDialog(t('export.operation.title'), error.message);
			else this._handleError(error, t('export.import.title'), t('export.import.error.execute'));
			return false;
		} finally {
			lease.release();
			if ( this._importRun === run ) {
				this._importRun = null;
				this._setImportBusy(false);
			}
		}
	}

	_initUI() {
		this._ui = {};
		this._ui.element = $(
			'<section class="settings-section-panel export-settings-panel">'
				+'<div class="export-settings-grid">'
					+'<section class="settings-card export-settings-hero-card">'
						+'<div class="settings-card-kicker export-settings-hero-kicker"></div>'
						+'<h2 class="settings-card-title export-settings-hero-title"></h2>'
						+'<p class="export-settings-note export-settings-hero-note"></p>'
						+'<div class="export-settings-summary"></div>'
						+'<div class="export-settings-status"></div>'
						+'<div class="export-settings-last-export"></div>'
						+'<label class="export-settings-scope"><input type="checkbox" class="export-include-unselected" /> <span class="export-settings-scope-label"></span></label>'
						+'<p class="export-settings-note export-settings-scope-note"></p>'
						+'<div class="export-settings-actions">'
							+'<button type="button" class="btn btn-sm btn-outline-light export-refresh"></button>'
							+'<button type="button" class="btn btn-sm btn-outline-light export-select-all"></button>'
							+'<button type="button" class="btn btn-sm btn-outline-light export-clear-all"></button>'
							+'<button type="button" class="btn btn-sm btn-outline-light export-petal-package-run"></button>'
							+'<button type="button" class="btn btn-sm btn-outline-light export-petal-run"></button>'
							+'<button type="button" class="btn btn-sm btn-light export-run"></button>'
						+'</div>'
					+'</section>'
					+'<section class="settings-card export-settings-list-card export-settings-groups-card">'
						+'<div class="export-settings-list-header">'
							+'<div>'
								+'<div class="settings-card-kicker"></div>'
								+'<h3 class="settings-card-title"></h3>'
							+'</div>'
							+'<div class="export-settings-count export-settings-count-groups"></div>'
						+'</div>'
						+'<div class="export-settings-list-toolbar">'
							+'<button type="button" class="btn btn-sm btn-outline-light export-list-action" data-target="groups" data-mode="all"></button>'
							+'<button type="button" class="btn btn-sm btn-outline-light export-list-action" data-target="groups" data-mode="none"></button>'
						+'</div>'
						+'<div class="export-settings-list export-settings-list-groups"></div>'
					+'</section>'
					+'<section class="settings-card export-settings-list-card export-settings-texts-card">'
						+'<div class="export-settings-list-header">'
							+'<div>'
								+'<div class="settings-card-kicker"></div>'
								+'<h3 class="settings-card-title"></h3>'
							+'</div>'
							+'<div class="export-settings-count export-settings-count-texts"></div>'
						+'</div>'
						+'<div class="export-settings-list-toolbar">'
							+'<button type="button" class="btn btn-sm btn-outline-light export-list-action" data-target="texts" data-mode="all"></button>'
							+'<button type="button" class="btn btn-sm btn-outline-light export-list-action" data-target="texts" data-mode="none"></button>'
						+'</div>'
						+'<div class="export-settings-list export-settings-list-texts"></div>'
					+'</section>'
					+'<section class="settings-card export-settings-list-card export-settings-lighttables-card">'
						+'<div class="export-settings-list-header">'
							+'<div>'
								+'<div class="settings-card-kicker"></div>'
								+'<h3 class="settings-card-title"></h3>'
							+'</div>'
							+'<div class="export-settings-count export-settings-count-lighttables"></div>'
						+'</div>'
						+'<div class="export-settings-list-toolbar">'
							+'<button type="button" class="btn btn-sm btn-outline-light export-list-action" data-target="lightTables" data-mode="all"></button>'
							+'<button type="button" class="btn btn-sm btn-outline-light export-list-action" data-target="lightTables" data-mode="none"></button>'
						+'</div>'
						+'<div class="export-settings-list export-settings-list-lightTables"></div>'
					+'</section>'
					+'<section class="settings-card export-settings-jobs-card">'
						+'<div class="export-settings-list-header">'
							+'<div>'
								+'<div class="settings-card-kicker export-settings-jobs-kicker"></div>'
								+'<h3 class="settings-card-title export-settings-jobs-title"></h3>'
							+'</div>'
							+'<div class="export-settings-jobs-pill"></div>'
						+'</div>'
						+'<p class="export-settings-jobs-note"></p>'
						+'<div class="export-settings-actions export-settings-jobs-actions">'
							+'<button type="button" class="btn btn-sm btn-outline-light export-jobs-refresh"><i class="fas fa-sync-alt" aria-hidden="true"></i> <span></span></button>'
							+'<button type="button" class="btn btn-sm btn-light export-job-publication-run"><i class="fas fa-box-open" aria-hidden="true"></i> <span></span></button>'
							+'<button type="button" class="btn btn-sm btn-light export-job-petal-run"><i class="fas fa-project-diagram" aria-hidden="true"></i> <span></span></button>'
						+'</div>'
						+'<div class="export-settings-jobs-notice" role="status" aria-live="polite"></div>'
						+'<div class="export-settings-jobs-list"></div>'
					+'</section>'
					+'<section class="settings-card export-settings-import-card">'
						+'<div class="export-settings-list-header">'
							+'<div>'
								+'<div class="settings-card-kicker export-settings-import-kicker"></div>'
								+'<h3 class="settings-card-title export-settings-import-title"></h3>'
							+'</div>'
							+'<div class="export-settings-import-pill"></div>'
						+'</div>'
						+'<div class="export-settings-import-form">'
							+'<label class="export-settings-import-field">'
								+'<span class="export-settings-import-label export-settings-import-format-label"></span>'
								+'<select class="form-control form-control-sm export-import-format"></select>'
							+'</label>'
							+'<label class="export-settings-import-field">'
								+'<span class="export-settings-import-label export-settings-import-xml-label"></span>'
								+'<input type="file" class="export-settings-file-input export-import-xml" accept=".xml,text/xml,application/xml" />'
							+'</label>'
							+'<label class="export-settings-import-field">'
								+'<span class="export-settings-import-label export-settings-import-assets-label"></span>'
								+'<input type="file" class="export-settings-file-input export-import-assets" multiple />'
							+'</label>'
						+'</div>'
						+'<div class="export-settings-import-selection"></div>'
						+'<div class="export-settings-actions export-settings-import-actions">'
							+'<button type="button" class="btn btn-sm btn-outline-light export-import-clear"></button>'
							+'<button type="button" class="btn btn-sm btn-light export-import-run"></button>'
							+'<button type="button" class="btn btn-sm btn-light export-import-execute"></button>'
						+'</div>'
						+'<div class="export-settings-import-status"></div>'
						+'<div class="export-settings-import-results"></div>'
					+'</section>'
				+'</div>'
			+'</section>'
		);

		this._ui.element.on('change', '.export-include-unselected', (event) => {
			this._publicationContentScope = event.target.checked ? 'project' : 'selection';
		});
		this._ui.summary = this._ui.element.find('.export-settings-summary');
		this._ui.heroKicker = this._ui.element.find('.export-settings-hero-kicker');
		this._ui.heroTitle = this._ui.element.find('.export-settings-hero-title');
		this._ui.heroNote = this._ui.element.find('.export-settings-hero-note');
		this._ui.status = this._ui.element.find('.export-settings-status');
		this._ui.lastExport = this._ui.element.find('.export-settings-last-export');
		this._ui.refreshButton = this._ui.element.find('.export-refresh');
		this._ui.selectAllButton = this._ui.element.find('.export-select-all');
		this._ui.clearAllButton = this._ui.element.find('.export-clear-all');
		this._ui.petalPackageButton = this._ui.element.find('.export-petal-package-run');
		this._ui.petalExportButton = this._ui.element.find('.export-petal-run');
		this._ui.exportButton = this._ui.element.find('.export-run');
		this._ui.exportJobsRefreshButton = this._ui.element.find('.export-jobs-refresh');
		this._ui.asyncPublicationButton = this._ui.element.find('.export-job-publication-run');
		this._ui.asyncPeTALButton = this._ui.element.find('.export-job-petal-run');
		this._ui.exportJobsNotice = this._ui.element.find('.export-settings-jobs-notice');
		this._ui.exportJobsList = this._ui.element.find('.export-settings-jobs-list');
		this._ui.jobsKicker = this._ui.element.find('.export-settings-jobs-kicker');
		this._ui.jobsTitle = this._ui.element.find('.export-settings-jobs-title');
		this._ui.jobsPill = this._ui.element.find('.export-settings-jobs-pill');
		this._ui.jobsNote = this._ui.element.find('.export-settings-jobs-note');
		this._ui.importFormat = this._ui.element.find('.export-import-format');
		this._ui.importXMLInput = this._ui.element.find('.export-import-xml');
		this._ui.importAssetsInput = this._ui.element.find('.export-import-assets');
		this._ui.importClearButton = this._ui.element.find('.export-import-clear');
		this._ui.importRunButton = this._ui.element.find('.export-import-run');
		this._ui.importExecuteButton = this._ui.element.find('.export-import-execute');
		this._ui.importSelection = this._ui.element.find('.export-settings-import-selection');
		this._ui.importStatus = this._ui.element.find('.export-settings-import-status');
		this._ui.importResults = this._ui.element.find('.export-settings-import-results');
		this._ui.importPermissionPill = this._ui.element.find('.export-settings-import-pill');
		this._ui.importKicker = this._ui.element.find('.export-settings-import-kicker');
		this._ui.importTitle = this._ui.element.find('.export-settings-import-title');
		this._ui.importFormatLabel = this._ui.element.find('.export-settings-import-format-label');
		this._ui.importXMLLabel = this._ui.element.find('.export-settings-import-xml-label');
		this._ui.importAssetsLabel = this._ui.element.find('.export-settings-import-assets-label');
		this._ui.importAssetsInput.attr('webkitdirectory', 'webkitdirectory');
		this._ui.importAssetsInput.attr('directory', 'directory');
		this._ui.lists = {
			groups: {
				host: this._ui.element.find('.export-settings-list-groups'),
				count: this._ui.element.find('.export-settings-count-groups')
			},
			texts: {
				host: this._ui.element.find('.export-settings-list-texts'),
				count: this._ui.element.find('.export-settings-count-texts')
			},
			lightTables: {
				host: this._ui.element.find('.export-settings-list-lightTables'),
				count: this._ui.element.find('.export-settings-count-lighttables')
			}
		};

		this._populateImportFormatOptions();

		this._ui.refreshButton.on('click', () => {
			void this.reloadOverview({preserveSelection: true});
		});
		this._ui.selectAllButton.on('click', () => {
			this._selectAll();
		});
		this._ui.clearAllButton.on('click', () => {
			this._clearAll();
		});
		this._ui.petalPackageButton.on('click', () => {
			void this.exportPeTALProjectPackage();
		});
		this._ui.petalExportButton.on('click', () => {
			void this.exportPeTALProjectXML();
		});
		this._ui.exportButton.on('click', () => {
			void this.exportSelection();
		});
		this._ui.exportJobsRefreshButton.on('click', () => {
			void this.refreshExportJobs();
		});
		this._ui.asyncPublicationButton.on('click', () => {
			void this.createAsyncPublicationExport();
		});
		this._ui.asyncPeTALButton.on('click', () => {
			void this.createAsyncPeTALExport();
		});
		this._ui.exportJobsList.on('click', '.export-job-download', (event) => {
			void this.downloadAsyncExportJob($(event.currentTarget).data('job-id'));
		});
		this._ui.exportJobsList.on('click', '.export-job-cancel', (event) => {
			void this.cancelAsyncExportJob($(event.currentTarget).data('job-id'));
		});
		this._ui.importFormat.on('change', (event) => {
			this._importExpectedFormat = $(event.currentTarget).val() || XML_IMPORT_EXPECTED_FORMATS.PETAL;
			this._clearImportInspection();
			this._renderImportState();
			this._updateButtons();
		});
		this._ui.importXMLInput.on('change', (event) => {
			let files = Array.from(event.currentTarget.files || []);
			this._importXMLFile = files.length > 0 ? files[0] : null;
			this._clearImportInspection();
			this._renderImportState();
			this._updateButtons();
		});
		this._ui.importAssetsInput.on('change', (event) => {
			this._applyCompanionSelection(Array.from(event.currentTarget.files || []));
			this._clearImportInspection();
			this._renderImportState();
			this._updateButtons();
		});
		this._ui.importClearButton.on('click', () => {
			this._resetImportState({clearFiles: true});
			this._renderImportState();
			this._updateButtons();
		});
		this._ui.importRunButton.on('click', () => {
			void this.analyzeImportSelection();
		});
		this._ui.importExecuteButton.on('click', () => {
			void this.executeImportSelection();
		});

		this._ui.element.on('click', '.export-list-action', (event) => {
			let button = $(event.currentTarget);
			let listKey = button.data('target');
			let mode = button.data('mode');
			if ( mode === 'all' ) this._setAllSelected(listKey, true);
			if ( mode === 'none' ) this._setAllSelected(listKey, false);
		});

		this._ui.element.on('change', '.export-settings-item-toggle', (event) => {
			let input = $(event.currentTarget);
			let listKey = input.data('target');
			let uuid = input.data('uuid');
			this._setEntrySelected(listKey, uuid, input.is(':checked'));
		});
	}

	_populateImportFormatOptions() {
		this._ui.importFormat.empty();
		this._ui.importFormat.append($('<option></option>').val(XML_IMPORT_EXPECTED_FORMATS.PETAL).text(getXMLImportExpectedFormatLabel(XML_IMPORT_EXPECTED_FORMATS.PETAL)));
		this._ui.importFormat.val(this._importExpectedFormat);
	}

	_applyOverview(overview, {preserveSelection = true} = {}) {
		let previousEntries = {
			groups: new Set((this._overview.groups || []).map((entry) => entry.uuid)),
			texts: new Set((this._overview.texts || []).map((entry) => entry.uuid)),
			lightTables: new Set((this._overview.lightTables || []).map((entry) => entry.uuid))
		};
		let previousSelection = {
			groups: new Set(this._selection.groups),
			texts: new Set(this._selection.texts),
			lightTables: new Set(this._selection.lightTables)
		};

		this._overview = {
			groups: this._normalizeEntries(overview && overview.groups),
			texts: this._normalizeEntries(overview && overview.texts),
			lightTables: this._normalizeEntries(overview && overview.lightTables)
		};
		this._overviewLoaded = true;
		this._selection = {
			groups: this._restoreSelection('groups', preserveSelection, previousSelection, previousEntries),
			texts: this._restoreSelection('texts', preserveSelection, previousSelection, previousEntries),
			lightTables: this._restoreSelection('lightTables', preserveSelection, previousSelection, previousEntries)
		};
	}

	_normalizeEntries(entries) {
		if ( !Array.isArray(entries) ) return [];
		return entries.filter((entry) => entry && typeof entry.uuid === 'string' && entry.uuid.length > 0);
	}

	_restoreSelection(listKey, preserveSelection, previousSelection, previousEntries) {
		let selected = new Set();
		for ( let entry of (this._overview[listKey] || []) ) {
			let seenBefore = previousEntries[listKey].has(entry.uuid);
			let shouldSelect = !preserveSelection || !seenBefore || previousSelection[listKey].has(entry.uuid);
			if ( shouldSelect ) selected.add(entry.uuid);
		}
		return selected;
	}

	_render() {
		this._renderList('groups', t('export.selection.emptyGroups'));
		this._renderList('texts', t('export.selection.emptyTexts'));
		this._renderList('lightTables', t('export.selection.emptyLightTables'));
		this._renderSummary();
		this._renderExportJobs();
		this._renderImportState();
		this._updateButtons();
	}

	_renderList(listKey, emptyText) {
		let listUI = this._ui.lists[listKey];
		let entries = this._overview[listKey] || [];
		let selectedCount = this._selection[listKey].size;
		listUI.host.empty();
		listUI.count.text(selectedCount + ' / ' + entries.length);

		if ( !this._project ) {
			listUI.host.append($('<div class="export-settings-empty"></div>').text(t('common.noActiveProject') + '.'));
			return;
		}

		if ( this._loading && !this._overviewLoaded ) {
			listUI.host.append($('<div class="export-settings-empty"></div>').text(t('export.selection.loading')));
			return;
		}

		if ( entries.length === 0 ) {
			listUI.host.append($('<div class="export-settings-empty"></div>').text(emptyText));
			return;
		}

		for ( let entry of entries ) {
			let isSelected = this._selection[listKey].has(entry.uuid);
			let row = $('<label class="export-settings-item"></label>');
			if ( isSelected ) row.addClass('selected');
			let checkbox = $('<input type="checkbox" class="export-settings-item-toggle" />');
			checkbox.attr('data-target', listKey);
			checkbox.attr('data-uuid', entry.uuid);
			checkbox.prop('checked', isSelected);
			row.append(checkbox);
			let copy = $('<span class="export-settings-item-copy"></span>');
			copy.append($('<span class="export-settings-item-title"></span>').text(entry.label || entry.uuid));
			copy.append($('<span class="export-settings-item-detail"></span>').text(entry.detail || entry.uuid));
			row.append(copy);
			listUI.host.append(row);
		}
	}

	_renderSummary() {
		if ( !this._project ) {
			this._ui.summary.text(t('common.noActiveProject') + '.');
			this._ui.status.text(t('export.status.chooseProject'));
			this._ui.lastExport.text('');
			return;
		}

		if ( this._loading && !this._overviewLoaded ) {
			this._ui.summary.text(t('export.status.loadingOverview'));
			this._ui.status.text('');
			this._ui.lastExport.text('');
			return;
		}

		this._ui.summary.text(t('export.status.selectionSummary', {
			selectedGroups: this._selection.groups.size,
			totalGroups: this._overview.groups.length,
			selectedTexts: this._selection.texts.size,
			totalTexts: this._overview.texts.length,
			selectedLightTables: this._selection.lightTables.size,
			totalLightTables: this._overview.lightTables.length
		}));

		let status = this._busyMessage
			? this._busyMessage
			: (this._canEdit()
				? ' '
				: t('export.status.readOnly'));
		if ( this._stale && !this._busyMessage ) status += ' ' + t('export.status.stale');
		this._ui.status.text(status);

		if ( this._lastExportedAt instanceof Date ) {
			this._ui.lastExport.text(t('export.status.lastExport', {file: this._lastExportFileName, date: formatUILocaleDate(this._lastExportedAt, {dateStyle: 'medium', timeStyle: 'short'})}));
		} else {
			this._ui.lastExport.text('');
		}
	}

	_renderExportJobs() {
		this._ui.exportJobsList.empty();
		let notice = this._exportJobNoticeKey ? t(this._exportJobNoticeKey) : this._exportJobNotice;
		if ( this._exportJobActionBusy && notice.length === 0 ) notice = t('export.jobs.progress.preparing');
		else if ( this._exportJobsLoading && notice.length === 0 ) notice = t('export.jobs.progress.refreshing');
		this._ui.exportJobsNotice.text(notice);

		if ( !this._project ) {
			this._ui.exportJobsList.append($('<div class="export-settings-jobs-empty"></div>').text(t('export.jobs.chooseProject')));
			return;
		}
		if ( this._exportJobs.length === 0 ) {
			let message = this._exportJobsLoading
				? t('export.jobs.loading')
				: t('export.jobs.empty');
			this._ui.exportJobsList.append($('<div class="export-settings-jobs-empty"></div>').text(message));
			return;
		}

		for ( let job of this._exportJobs.slice(0, 8) ) {
			let presentation = getAsyncExportJobPresentation(job);
			let card = $('<article class="export-settings-job"></article>').addClass('tone-' + presentation.tone);
			let header = $('<div class="export-settings-job-header"></div>');
			let title = $('<div class="export-settings-job-title"></div>');
			title.append($('<i aria-hidden="true"></i>').addClass(presentation.icon));
			let typeLabel = getAsyncExportJobTypeLabel(job);
			title.append($('<span></span>').text(typeLabel));
			header.append(title);
			header.append($('<span class="export-settings-job-state"></span>').text(presentation.label));
			card.append(header);

			let progress = $('<div class="export-settings-job-progress" role="progressbar"></div>');
			progress.attr('aria-label', t('export.jobs.progressLabel', {type: typeLabel, state: presentation.label}));
			progress.attr('aria-valuemin', '0');
			progress.attr('aria-valuemax', '100');
			progress.attr('aria-valuenow', String(job.progress));
			progress.append($('<span></span>').css('width', job.progress + '%'));
			card.append(progress);
			card.append($('<div class="export-settings-job-message"></div>').text(getAsyncExportJobMessage(job)));

			let meta = $('<div class="export-settings-job-meta"></div>');
			meta.append($('<span></span>').text(job.progress + ' %'));
			meta.append($('<span></span>').text(t('export.jobs.steps', {processed: job.processedItems, total: job.totalItems})));
			if ( job.createdAt instanceof Date ) meta.append($('<span></span>').text(t('export.jobs.started', {date: formatUILocaleDate(job.createdAt, {dateStyle: 'medium', timeStyle: 'short'})})));
			if ( job.canDownload && job.expiresAt instanceof Date ) meta.append($('<span></span>').text(t('export.jobs.availableUntil', {date: formatUILocaleDate(job.expiresAt, {dateStyle: 'medium', timeStyle: 'short'})})));
			card.append(meta);

			let actions = $('<div class="export-settings-job-actions"></div>');
			if ( job.canDownload ) {
				let downloadButton = $('<button type="button" class="btn btn-sm btn-light export-job-download"><i class="fas fa-download" aria-hidden="true"></i> <span></span></button>');
				downloadButton.find('span').text(t('export.jobs.download'));
				downloadButton.attr('data-job-id', job.id).prop('disabled', this._exportJobActionBusy);
				actions.append(downloadButton);
			}
			if ( job.canCancel ) {
				let cancelButton = $('<button type="button" class="btn btn-sm btn-outline-light export-job-cancel"><i class="fas fa-times" aria-hidden="true"></i> <span></span></button>');
				cancelButton.find('span').text(t('common.cancel'));
				cancelButton.attr('data-job-id', job.id).prop('disabled', this._exportJobActionBusy);
				actions.append(cancelButton);
			}
			if ( actions.children().length > 0 ) card.append(actions);
			this._ui.exportJobsList.append(card);
		}
	}

	_renderImportState() {
		let canAdmin = this._canAdmin();
		this._ui.importFormat.val(this._importExpectedFormat);
		this._ui.importPermissionPill
			.text(canAdmin ? t('export.import.adminActive') : t('export.import.adminOnly'))
			.toggleClass('locked', !canAdmin);

		let selectionParts = [];
		if ( this._importXMLFile instanceof File ) selectionParts.push(t('export.import.selection.xml', {file: this._importXMLFile.name}));
		else selectionParts.push(t('export.import.selection.noXML'));

		if ( this._importCompanionFiles.length > 0 ) {
			let fileNames = this._importCompanionFiles.slice(0, 3).map((file) => file.webkitRelativePath || file.name);
			let moreCount = this._importCompanionFiles.length - fileNames.length;
			let fileSummary = fileNames.join(', ');
			if ( moreCount > 0 ) fileSummary += ' ' + t('export.import.selection.more', {count: moreCount});
			selectionParts.push(t('export.import.selection.assets', {files: fileSummary}));
		} else {
			selectionParts.push(t('export.import.selection.noAssets'));
		}
		this._ui.importSelection.text(selectionParts.join(' '));

		this._ui.importResults.empty();

		if ( !this._project ) {
			this._setImportStatus(t('export.import.status.chooseProject'), 'warning');
			return;
		}
		if ( !canAdmin ) {
			this._setImportStatus(t('export.import.status.adminRequired'), 'warning');
			return;
		}
		if ( this._importBusy ) {
			this._setImportStatus(this._importProgressMessage || t('export.import.progress.inspecting'), '');
			return;
		}
		if ( !(this._importXMLFile instanceof File) ) {
			this._setImportStatus(t('export.import.status.guidance'), '');
			return;
		}
		if ( this._importExecution ) {
			let executionHasWarnings = Array.isArray(this._importExecution.warnings) && this._importExecution.warnings.length > 0;
			this._setImportStatus(t('export.import.status.completed'), executionHasWarnings ? 'warning' : 'success');
			this._ui.importResults.append(this._buildImportExecutionCard(this._importExecution));
			if ( executionHasWarnings ) this._ui.importResults.append(this._buildImportExecutionWarningsCard(this._importExecution));
		}
		if ( !this._importInspection ) {
			let message = this._importInspectionStale
				? t('export.import.status.stale')
				: t('export.import.status.ready');
			this._setImportStatus(message, this._importInspectionStale ? 'warning' : '');
			return;
		}

		let inspection = this._importInspection;
		let hasBlockers = Array.isArray(inspection.blockingIssues) && inspection.blockingIssues.length > 0;
		let hasWarnings = Array.isArray(inspection.warnings) && inspection.warnings.length > 0;
		if ( !this._importExecution ) {
			if ( inspection.isValid && !hasBlockers && !this._importInspectionStale ) this._setImportStatus(t('export.import.status.valid'), hasWarnings ? 'warning' : 'success');
			else if ( hasBlockers ) this._setImportStatus(t('export.import.status.blocked'), 'danger');
			else this._setImportStatus(t('export.import.status.review'), hasWarnings || this._importInspectionStale ? 'warning' : '');
		}

		this._ui.importResults.append(this._buildImportOverviewCard(inspection));
		this._ui.importResults.append(this._buildImportProjectStateCard(this._importProjectState, inspection));
		if ( Array.isArray(inspection.summaryCounts) && inspection.summaryCounts.length > 0 ) this._ui.importResults.append(this._buildImportCountsCard(inspection.summaryCounts));
		if ( this._shouldRenderAssetCard(inspection) ) this._ui.importResults.append(this._buildImportAssetsCard(inspection));
		if ( hasBlockers || hasWarnings || this._shouldAskForNewCheck() ) this._ui.importResults.append(this._buildImportIssuesCard(inspection));
	}

	_buildImportExecutionCard(execution) {
		let stats = execution && execution.stats ? execution.stats : {};
		return this._buildImportMetricCard(t('export.import.results.execution'), [
			{label: t('export.import.metric.format'), value: getXMLImportFormatLabel(execution.detectedFormat) || execution.detectedFormat || 'PeTAL'},
			{label: t('export.import.metric.languages'), value: String(stats.languagesAdded || 0), tone: (stats.languagesAdded || 0) > 0 ? 'ok' : ''},
			{label: t('export.import.metric.templates'), value: String((stats.templatesAdded || 0) + (stats.customFieldsAdded || 0)), tone: ((stats.templatesAdded || 0) + (stats.customFieldsAdded || 0)) > 0 ? 'ok' : ''},
			{label: t('export.import.metric.groups'), value: String((stats.groupsCreated || 0) + (stats.groupsUpdated || 0)), tone: ((stats.groupsCreated || 0) + (stats.groupsUpdated || 0)) > 0 ? 'ok' : ''},
			{label: t('export.import.metric.tagGroups'), value: String((stats.tagsCreated || 0) + (stats.tagsUpdated || 0)), tone: ((stats.tagsCreated || 0) + (stats.tagsUpdated || 0)) > 0 ? 'ok' : ''},
			{label: t('export.import.metric.texts'), value: String((stats.textsCreated || 0) + (stats.textsUpdated || 0)), tone: ((stats.textsCreated || 0) + (stats.textsUpdated || 0)) > 0 ? 'ok' : ''},
			{label: t('export.import.metric.urls'), value: String((stats.urlsCreated || 0) + (stats.urlsUpdated || 0)), tone: ((stats.urlsCreated || 0) + (stats.urlsUpdated || 0)) > 0 ? 'ok' : ''},
			{label: t('export.import.metric.objects'), value: String((stats.objectsCreated || 0) + (stats.objectsUpdated || 0)), tone: ((stats.objectsCreated || 0) + (stats.objectsUpdated || 0)) > 0 ? 'ok' : ''},
			{label: t('export.import.metric.views'), value: String((stats.viewsCreated || 0) + (stats.viewsUpdated || 0)), tone: ((stats.viewsCreated || 0) + (stats.viewsUpdated || 0)) > 0 ? 'ok' : ''},
			{label: t('export.import.metric.layers'), value: String((stats.layersCreated || 0) + (stats.layersUpdated || 0)), tone: ((stats.layersCreated || 0) + (stats.layersUpdated || 0)) > 0 ? 'ok' : ''},
			{label: t('export.import.metric.inscriptions'), value: String((stats.inscriptionsCreated || 0) + (stats.inscriptionsUpdated || 0)), tone: ((stats.inscriptionsCreated || 0) + (stats.inscriptionsUpdated || 0)) > 0 ? 'ok' : ''},
			{label: t('export.import.metric.lightTables'), value: String((stats.lightTablesCreated || 0) + (stats.lightTablesUpdated || 0)), tone: ((stats.lightTablesCreated || 0) + (stats.lightTablesUpdated || 0)) > 0 ? 'ok' : ''},
			{label: t('export.import.metric.memberships'), value: String(stats.membershipsAdded || 0), tone: (stats.membershipsAdded || 0) > 0 ? 'ok' : ''},
			{label: t('export.import.metric.layerLinks'), value: String(stats.layerLinksSet || 0), tone: (stats.layerLinksSet || 0) > 0 ? 'ok' : ''},
			{label: t('export.import.metric.metadataUpdates'), value: String(stats.metadataRecordsUpdated || 0), tone: (stats.metadataRecordsUpdated || 0) > 0 ? 'ok' : ''}
		]);
	}

	_buildImportExecutionWarningsCard(execution) {
		return this._buildImportMetricCard(t('export.import.results.skipped'), [
			{label: t('export.import.metric.tagGroups'), value: String((execution.skipped && execution.skipped.tags) || 0), tone: ((execution.skipped && execution.skipped.tags) || 0) > 0 ? 'warning' : ''},
			{label: t('export.import.metric.layers'), value: String((execution.skipped && execution.skipped.layers) || 0), tone: ((execution.skipped && execution.skipped.layers) || 0) > 0 ? 'warning' : ''},
			{label: t('export.import.metric.lightTables'), value: String((execution.skipped && execution.skipped.lightTables) || 0), tone: ((execution.skipped && execution.skipped.lightTables) || 0) > 0 ? 'warning' : ''},
			{label: t('export.import.metric.viewsWithoutFile'), value: String((execution.skipped && execution.skipped.viewsWithoutAsset) || 0), tone: ((execution.skipped && execution.skipped.viewsWithoutAsset) || 0) > 0 ? 'warning' : ''},
			{label: t('export.import.metric.httpViews'), value: String((execution.skipped && execution.skipped.remoteViews) || 0), tone: ((execution.skipped && execution.skipped.remoteViews) || 0) > 0 ? 'warning' : ''}
		]);
	}

	_buildImportOverviewCard(inspection) {
		let entries = [
			{label: t('export.import.metric.detected'), value: getXMLImportFormatLabel(inspection.detectedFormat), tone: inspection.isValid ? (inspection.expectedFormatMatches ? 'ok' : 'warning') : 'danger'},
			{label: t('export.import.metric.expected'), value: getXMLImportExpectedFormatLabel(this._importExpectedFormat)},
			{label: t('export.import.metric.root'), value: inspection.effectiveRootName || inspection.rootName || '-'}
		];
		if ( inspection.startRef ) entries.push({label: 'startRef', value: inspection.startRef});
		if ( inspection.namespaceURI ) entries.push({label: 'Namespace', value: inspection.namespaceURI});
		if ( Array.isArray(inspection.languageIDs) && inspection.languageIDs.length > 0 ) entries.push({label: t('export.import.metric.languages'), value: inspection.languageIDs.join(', ')});

		return this._buildImportMetricCard(t('export.import.results.overview'), entries);
	}

	_buildImportProjectStateCard(projectState, inspection) {
		if ( !projectState || !projectState.available ) {
			return this._buildImportMetricCard(t('export.import.results.projectState'), [
				{label: t('export.import.metric.serverState'), value: t('export.import.value.unavailable'), tone: 'warning'},
				{label: t('export.import.metric.note'), value: t('export.import.issue.projectStateUnavailable')}
			]);
		}

		let entries = [
			{label: t('export.import.metric.targetProject'), value: t('export.import.value.existingProject'), tone: 'ok'},
			{label: t('export.import.metric.regularGroups'), value: String(projectState.regularGroupCount)},
			{label: t('export.import.metric.importContents'), value: String(projectState.importContentCount)},
			{label: t('export.import.metric.trashContents'), value: String(projectState.trashContentCount)}
		];
		if ( inspection && inspection.detectedFormat !== 'PETAL_3_0_XML' ) entries.push({label: t('export.import.metric.formatState'), value: t('export.import.value.notImportable'), tone: 'danger'});

		return this._buildImportMetricCard(t('export.import.results.projectState'), entries);
	}

	_buildImportCountsCard(entries) {
		return this._buildImportMetricCard(t('export.import.results.xmlContents'), entries.map((entry) => ({label: t('export.import.count.' + entry.key), value: String(entry.value)})));
	}

	_shouldRenderAssetCard(inspection) {
		return (inspection.localAssetReferences && inspection.localAssetReferences.length > 0)
			|| (inspection.remoteAssetReferences && inspection.remoteAssetReferences.length > 0)
			|| (inspection.providedCompanionFiles && inspection.providedCompanionFiles.length > 0);
	}

	_buildImportAssetsCard(inspection) {
		let card = $('<section class="export-settings-import-result-card"></section>');
		card.append($('<div class="export-settings-import-result-title"></div>').text(t('export.import.results.assets')));
		let body = $('<div class="export-settings-import-asset-sections"></div>');

		body.append(this._buildImportAssetList(t('export.import.assets.local'), inspection.localAssetReferences, inspection.missingLocalAssets));
		if ( Array.isArray(inspection.remoteAssetReferences) && inspection.remoteAssetReferences.length > 0 ) {
			body.append(this._buildImportAssetList(t('export.import.assets.remote'), inspection.remoteAssetReferences, []));
		}
		if ( Array.isArray(inspection.providedCompanionFiles) && inspection.providedCompanionFiles.length > 0 ) {
			let provided = inspection.providedCompanionFiles.slice(0, 6).map((fileEntry) => fileEntry.relativePath || fileEntry.name);
			if ( inspection.providedCompanionFiles.length > 6 ) provided.push(t('export.import.selection.more', {count: inspection.providedCompanionFiles.length - 6}));
			body.append(this._buildSimpleImportList(t('export.import.assets.selected'), provided));
		}

		card.append(body);
		return card;
	}

	_buildImportAssetList(title, references, missingReferences) {
		let missingPaths = new Set((missingReferences || []).map((reference) => reference.path));
		let items = (references || []).map((reference) => ({
			text: reference.path,
			tone: missingPaths.has(reference.path) ? 'danger' : 'ok'
		}));
		if ( items.length === 0 ) items.push({text: t('export.import.emptyEntries'), tone: 'muted'});
		return this._buildSimpleImportList(title, items);
	}

	// A finished import always outdates its own check, so only later checks ask to be repeated.
	_shouldAskForNewCheck() {
		return !!this._importInspectionStale && this._importInspection !== this._importedInspection;
	}

	_buildImportIssuesCard(inspection) {
		let card = $('<section class="export-settings-import-result-card"></section>');
		card.append($('<div class="export-settings-import-result-title"></div>').text(t('export.import.results.issues')));
		let sections = $('<div class="export-settings-import-issue-sections"></div>');

		if ( this._shouldAskForNewCheck() ) {
			sections.append(this._buildSimpleImportList(t('export.import.issues.projectChanged'), [{text: t('export.import.issue.projectChanged'), tone: 'warning'}]));
		}
		if ( Array.isArray(inspection.blockingIssues) && inspection.blockingIssues.length > 0 ) sections.append(this._buildSimpleImportList(t('export.import.issues.blockers'), this._localizeInspectionMessages(inspection.blockingIssueDetails, inspection.blockingIssues, 'danger')));
		if ( Array.isArray(inspection.warnings) && inspection.warnings.length > 0 ) sections.append(this._buildSimpleImportList(t('export.import.issues.warnings'), this._localizeInspectionMessages(inspection.warningDetails, inspection.warnings, 'warning')));

		card.append(sections);
		return card;
	}

	_localizeInspectionMessages(details, fallbackMessages, tone) {
		if ( Array.isArray(details) && details.length > 0 ) {
			return details.map((detail) => ({text: t('export.import.issue.' + detail.code, detail.parameters || {}), tone: tone}));
		}
		return (fallbackMessages || []).map((message) => ({text: message, tone: tone}));
	}

	_buildImportMetricCard(title, entries) {
		let card = $('<section class="export-settings-import-result-card"></section>');
		card.append($('<div class="export-settings-import-result-title"></div>').text(title));
		let metrics = $('<div class="export-settings-import-metrics"></div>');
		for ( let entry of entries ) metrics.append(this._buildImportMetric(entry.label, entry.value, entry.tone));
		card.append(metrics);
		return card;
	}

	_buildImportMetric(label, value, tone = '') {
		let metric = $('<div class="export-settings-import-metric"></div>');
		if ( tone ) metric.addClass('tone-' + tone);
		metric.append($('<span class="export-settings-import-metric-label"></span>').text(label));
		metric.append($('<span class="export-settings-import-metric-value"></span>').text(value == null ? '-' : String(value)));
		return metric;
	}

	_buildSimpleImportList(title, items) {
		let block = $('<div class="export-settings-import-list-block"></div>');
		block.append($('<div class="export-settings-import-subtitle"></div>').text(title));
		let list = $('<ul class="export-settings-import-list"></ul>');
		for ( let item of items ) {
			let descriptor = (typeof item === 'string') ? {text: item, tone: ''} : item;
			let element = $('<li></li>').text(descriptor.text || '');
			if ( descriptor.tone ) element.addClass('tone-' + descriptor.tone);
			list.append(element);
		}
		block.append(list);
		return block;
	}

	_setImportStatus(message, tone = '') {
		this._ui.importStatus
			.text(message || '')
			.removeClass('tone-success tone-warning tone-danger')
			.addClass(tone ? ('tone-' + tone) : '');
	}

	_updateButtons() {
		let locked = this._busy || this._loading || this._importBusy || this._importRun || this._exportJobActionBusy;
		let canEdit = this._canEdit();
		let canAdmin = this._canAdmin();
		let hasProject = !!this._project;
		let hasLoadedOverview = this._overviewLoaded;
		let hasSelectableEntries = (this._overview.groups.length + this._overview.texts.length + this._overview.lightTables.length) > 0;

		this._ui.element.toggleClass('busy', locked);
		this._ui.element.attr('aria-busy', locked ? 'true' : 'false');
		this._ui.refreshButton.prop('disabled', !hasProject || locked);
		this._ui.selectAllButton.prop('disabled', !hasProject || !hasLoadedOverview || !canEdit || locked || !hasSelectableEntries);
		this._ui.clearAllButton.prop('disabled', !hasProject || !hasLoadedOverview || !canEdit || locked || !hasSelectableEntries);
		this._ui.petalPackageButton.prop('disabled', !hasProject || !canEdit || locked);
		this._ui.petalExportButton.prop('disabled', !hasProject || !canEdit || locked);
		this._ui.exportButton.prop('disabled', !hasProject || !hasLoadedOverview || !canEdit || locked || this._selection.groups.size === 0);
		this._ui.exportJobsRefreshButton.prop('disabled', !hasProject || this._exportJobsLoading || this._exportJobActionBusy);
		this._ui.asyncPublicationButton.prop('disabled', !hasProject || !hasLoadedOverview || !canEdit || locked || this._exportJobActionBusy || this._selection.groups.size === 0);
		this._ui.asyncPeTALButton.prop('disabled', !hasProject || !canEdit || locked || this._exportJobActionBusy);
		this._ui.importFormat.prop('disabled', !hasProject || !canAdmin || locked);
		this._ui.importXMLInput.prop('disabled', !hasProject || !canAdmin || locked);
		this._ui.importAssetsInput.prop('disabled', !hasProject || !canAdmin || locked);
		this._ui.importRunButton.prop('disabled', !hasProject || !canAdmin || locked || !(this._importXMLFile instanceof File));
		this._ui.importExecuteButton.prop('disabled', !hasProject || !canAdmin || locked || !this._canExecuteImport());
		this._ui.importClearButton.prop('disabled', locked || (!(this._importXMLFile instanceof File) && this._importCompanionFiles.length === 0 && !this._importInspection));

		this._ui.element.find('.export-list-action').each((index, button) => {
			let entry = $(button);
			let listKey = entry.data('target');
			let entries = this._overview[listKey] || [];
			entry.prop('disabled', !hasProject || !hasLoadedOverview || !canEdit || locked || entries.length === 0);
		});

		this._ui.element.find('.export-settings-item-toggle').prop('disabled', !hasProject || !hasLoadedOverview || !canEdit || locked);
		this._ui.element.find('.export-include-unselected').prop('disabled', !hasProject || !hasLoadedOverview || !canEdit || locked);
	}

	_buildExportPayload() {
		return {
			contentScope: this._publicationContentScope || 'selection',
			metadata: [],
			groups: Array.from(this._selection.groups),
			texts: Array.from(this._selection.texts),
			lightTables: Array.from(this._selection.lightTables)
		};
	}

	_selectAll() {
		this._setAllSelected('groups', true);
		this._setAllSelected('texts', true);
		this._setAllSelected('lightTables', true);
	}

	_clearAll() {
		this._setAllSelected('groups', false);
		this._setAllSelected('texts', false);
		this._setAllSelected('lightTables', false);
	}

	_setAllSelected(listKey, selected) {
		if ( !this._selection[listKey] || !Array.isArray(this._overview[listKey]) ) return;
		this._selection[listKey] = selected
			? new Set(this._overview[listKey].map((entry) => entry.uuid))
			: new Set();
		this._renderList(listKey, '');
		this._renderSummary();
		this._updateButtons();
	}

	_setEntrySelected(listKey, uuid, selected) {
		if ( !this._selection[listKey] || typeof uuid !== 'string' || uuid.length === 0 ) return;
		if ( selected ) this._selection[listKey].add(uuid);
		else this._selection[listKey].delete(uuid);
		let checkbox = this._ui.element.find('.export-settings-item-toggle[data-target="' + listKey + '"][data-uuid="' + uuid + '"]');
		checkbox.closest('.export-settings-item').toggleClass('selected', selected);
		this._ui.lists[listKey].count.text(this._selection[listKey].size + ' / ' + this._overview[listKey].length);
		this._renderSummary();
		this._updateButtons();
	}

	_downloadBlob(blob, filename) {
		let url = window.URL || window.webkitURL;
		if ( !url || !blob ) return;
		let blobURL = url.createObjectURL(blob);
		let link = document.createElement('a');
		link.href = blobURL;
		link.download = filename;
		document.body.appendChild(link);
		link.click();
		link.remove();
		window.setTimeout(() => url.revokeObjectURL(blobURL), 0);
	}

	_handleError(error, title, fallbackMessage) {
		let editor = this._getEditorRuntime();
		if ( editor && editor.gui ) {
			if ( error && typeof error.status !== 'undefined' ) editor.gui.reportError(error, this._project, null);
			else editor.gui.displayInfoDialog(title, fallbackMessage);
		}
	}

	_isVisible() {
		return this._ui.element.is(':visible');
	}

	_setLoading(loading) {
		this._loading = !!loading;
		this._renderSummary();
		this._updateButtons();
	}

	_setBusy(busy, message = '') {
		this._busy = !!busy;
		this._busyMessage = this._busy ? (message || '') : '';
		this._renderSummary();
		this._updateButtons();
	}

	_setExportJobBusy(busy, noticeKey = '') {
		this._exportJobActionBusy = !!busy;
		if ( noticeKey ) this._setExportJobNotice(noticeKey);
		this._renderExportJobs();
		this._updateButtons();
	}

	_setExportJobNotice(key) {
		this._exportJobNoticeKey = key || '';
		this._exportJobNotice = '';
	}

	_scheduleExportJobPoll(delay = 1200) {
		this._clearExportJobPoll();
		if ( !this._project || !shouldPollAsyncExportJobs(this._exportJobs) ) return;
		this._exportJobPollTimer = window.setTimeout(() => {
			this._exportJobPollTimer = null;
			void this._pollExportJobs();
		}, Math.max(250, Number(delay) || 1200));
	}

	_clearExportJobPoll() {
		if ( this._exportJobPollTimer !== null ) window.clearTimeout(this._exportJobPollTimer);
		this._exportJobPollTimer = null;
	}

	_setImportBusy(busy, progressMessage = '') {
		this._importBusy = !!busy;
		this._importProgressMessage = this._importBusy ? (progressMessage || '') : '';
		this._renderImportState();
		this._updateButtons();
	}

	_clearImportInspection() {
		this._importInspection = null;
		this._importExecution = null;
		this._importProjectState = null;
		this._importProgressMessage = '';
		this._importInspectionStale = false;
	}

	_resetImportState({clearFiles = false} = {}) {
		this._importBusy = false;
		this._clearImportInspection();
		this._importXMLFile = null;
		this._importCompanionFiles = [];
		if ( clearFiles && this._ui ) {
			this._ui.importXMLInput.val('');
			this._ui.importAssetsInput.val('');
		}
	}

	_applyCompanionSelection(files) {
		let selection = Array.isArray(files) ? files.filter((file) => file instanceof File) : [];
		let xmlCandidates = selection.filter((file) => this._isXMLFile(file));
		if ( !(this._importXMLFile instanceof File) && xmlCandidates.length === 1 ) this._importXMLFile = xmlCandidates[0];
		this._importCompanionFiles = selection.filter((file) => file !== this._importXMLFile);
	}

	_isXMLFile(file) {
		if ( !(file instanceof File) ) return false;
		let name = String(file.name || '').toLowerCase();
		let type = String(file.type || '').toLowerCase();
		return name.endsWith('.xml') || type === 'text/xml' || type === 'application/xml';
	}

	_canExecuteImport() {
		if ( !(this._importXMLFile instanceof File) ) return false;
		if ( !this._importInspection || this._importInspectionStale ) return false;
		if ( !this._importInspection.isValid ) return false;
		if ( Array.isArray(this._importInspection.blockingIssues) && this._importInspection.blockingIssues.length > 0 ) return false;
		if ( this._importInspection.detectedFormat !== 'PETAL_3_0_XML' ) return false;
		if ( Array.isArray(this._importInspection.remoteAssetReferences) && this._importInspection.remoteAssetReferences.length > 0 ) return false;
		if ( Array.isArray(this._importInspection.missingLocalAssets) && this._importInspection.missingLocalAssets.length > 0 ) return false;
		return true;
	}

	_buildImportExecutionDialogMessage(execution) {
		let stats = execution && execution.stats ? execution.stats : {};
		let message = t('export.import.dialog.completed', {
			groups: (stats.groupsCreated || 0) + (stats.groupsUpdated || 0),
			tags: (stats.tagsCreated || 0) + (stats.tagsUpdated || 0),
			texts: (stats.textsCreated || 0) + (stats.textsUpdated || 0),
			urls: (stats.urlsCreated || 0) + (stats.urlsUpdated || 0),
			objects: (stats.objectsCreated || 0) + (stats.objectsUpdated || 0),
			views: (stats.viewsCreated || 0) + (stats.viewsUpdated || 0),
			layers: (stats.layersCreated || 0) + (stats.layersUpdated || 0),
			lightTables: (stats.lightTablesCreated || 0) + (stats.lightTablesUpdated || 0)
		});
		if ( Array.isArray(execution.warnings) && execution.warnings.length > 0 ) message += ' ' + t('export.import.dialog.warningCount', {count: execution.warnings.length});
		return message;
	}

	_buildPeTALExportDialogMessage(execution) {
		let stats = execution && execution.stats ? execution.stats : {};
		return t('export.petal.dialog.xmlCompleted', {
			groups: stats.regularGroups || 0,
			tags: stats.tagGroups || 0,
			texts: stats.texts || 0,
			objects: stats.objects || 0,
			views: stats.views || 0,
			layers: stats.layers || 0,
			lightTables: stats.lightTables || 0,
			urls: stats.urls || 0
		});
	}

	_buildPeTALPackageDialogMessage(execution) {
		let stats = execution && execution.stats ? execution.stats : {};
		return t('export.petal.dialog.packageCompleted', {
			images: stats.imageAssets || 0,
			groups: stats.regularGroups || 0,
			tags: stats.tagGroups || 0,
			texts: stats.texts || 0,
			objects: stats.objects || 0,
			views: stats.views || 0,
			layers: stats.layers || 0,
			lightTables: stats.lightTables || 0,
			urls: stats.urls || 0
		});
	}

	async _readSelectedXMLFile(file) {
		if ( !file ) return '';
		if ( typeof file.text === 'function' ) return file.text();
		return new Promise((resolve, reject) => {
			let reader = new FileReader();
			reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
			reader.onerror = () => reject(reader.error || new Error(t('export.import.error.readFile')));
			reader.readAsText(file);
		});
	}

	async _inspectProjectImportState() {
		let editor = this._getEditorRuntime();
		if ( !this._project || !editor || !editor.manager ) return {available: false, isEmpty: false, regularGroupCount: 0, importContentCount: 0, trashContentCount: 0};

		try {
			let manager = editor.manager;
			let groups = await manager.getGroups();
			let importGroup = await manager.getImportGroup();
			let trashGroup = await manager.getTrashGroup();
			let importContents = importGroup ? await manager.getGroupContents(importGroup.id) : [];
			let trashContents = trashGroup ? await manager.getGroupContents(trashGroup.id) : [];

			let regularGroupCount = Array.isArray(groups) ? groups.length : 0;
			let importContentCount = Array.isArray(importContents) ? importContents.length : 0;
			let trashContentCount = Array.isArray(trashContents) ? trashContents.length : 0;

			return {
				available: true,
				isEmpty: regularGroupCount === 0 && importContentCount === 0 && trashContentCount === 0,
				regularGroupCount: regularGroupCount,
				importContentCount: importContentCount,
				trashContentCount: trashContentCount
			};
		} catch (error) {
			return {
				available: false,
				isEmpty: false,
				regularGroupCount: 0,
				importContentCount: 0,
				trashContentCount: 0,
				error: error
			};
		}
	}

	_canEdit() {
		let editor = this._getEditorRuntime();
		return !!(editor && editor.manager && typeof editor.manager.canEditProject === 'function' && editor.manager.canEditProject());
	}

	_canAdmin() {
		let editor = this._getEditorRuntime();
		return !!(editor && editor.manager && typeof editor.manager.canAdministrateProject === 'function' && editor.manager.canAdministrateProject());
	}
}
