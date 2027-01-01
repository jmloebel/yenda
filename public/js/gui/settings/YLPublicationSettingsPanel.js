import {formatUILocaleDate, t} from '../../util/Localization.js';
import {createRequestContext} from '../../util/RequestContext.js';
import PublicationFormDrafts from '../../util/PublicationFormDrafts.js';
import {
	PUBLICATION_EDITOR_STAGES,
	publicationConflict,
	publicationLabel,
	rightsConfigurationFromForm,
	safeReasonCode
} from '../../util/PublicationEditorWorkflow.js';

const DEFAULT_PAGE_SIZE = 30;

/** Private, three-step Publication workflow backed by immutable Revisions. */
export default class YLPublicationSettingsPanel {
	constructor() {
		this._project = null;
		this._items = [];
		this._publication = null;
		this._stage = 'content';
		this._stageData = {};
		this._previewJob = null;
		this._previewPollTimer = null;
		this._authorityMappings = null;
		this._busy = false;
		this._includeDiscarded = false;
		this._conflict = null;
		this._generation = 0;
		this._drafts = new PublicationFormDrafts();
		this._busyTasks = new Map();
		this._initUI();
		this.updateLanguage();
	}

	get element() { return this._ui.element; }

	_getEditorRuntime() { return typeof YLEditor !== 'undefined' ? YLEditor : null; }

	_context() {
		const generation = this._generation;
		const uuid = this._publication?.publicationUuid;
		const projectId = this._project?.id;
		const userId = this._getEditorRuntime()?.manager?.getCurrentUser?.()?.id;
		return createRequestContext(() => generation === this._generation
			&& uuid === this._publication?.publicationUuid && projectId === this._project?.id
			&& userId === this._getEditorRuntime()?.manager?.getCurrentUser?.()?.id);
	}

	_resetContext() {
		this._generation = (this._generation || 0) + 1;
		this._stopPreviewPolling();
		this._previewJob = null;
		this._previewRefresh = null;
		this._stageLoading = false;
		this._stageData = {};
		this._authorityMappings = null;
		this._rightsTarget = null;
		this._conflict = null;
		this._drafts.clear();
		for (const resolve of this._busyTasks.values()) resolve();
		this._busyTasks.clear();
		this._setBusy(false);
		this._clearError();
		this._announce('');
	}

	_beginBusy(message) {
		const tasks = this._busyTasks ||= new Map();
		let resolve;
		const task = new Promise(done => { resolve = done; });
		tasks.set(task, resolve);
		this._setBusy(true, message);
		return () => {
			if (!tasks.delete(task)) return;
			resolve();
			this._setBusy(tasks.size > 0);
		};
	}

	hasChanges() { return this._drafts.dirty.length > 0; }
	hasPendingChanges() { return this._busyTasks.size > 0; }
	async waitForPendingChanges() {
		while (this._busyTasks.size) await Promise.all([...this._busyTasks.keys()]);
	}
	async confirmPendingChanges() {
		const context = this._context();
		await this.waitForPendingChanges();
		if (!context.isCurrent()) return false;
		if (!this.hasChanges()) return true;
		const choice = await this._getEditorRuntime()?.gui?.displayUserChoiceDialog(t('publication.unsaved.title'), t('publication.unsaved.question'));
		if (!context.isCurrent()) return false;
		if (choice === 1) return this.saveChanges();
		if (choice === 0) { this.resetChanges(); return true; }
		return false;
	}
	async saveChanges() {
		if (this._busy || this._conflict) return false;
		for (const entry of this._drafts.dirty) {
			if (!await this._saveDraft(entry.key)) return false;
		}
		return !this.hasChanges();
	}
	resetChanges() {
		this._drafts.clear();
		if (this._publication) this._renderEditor();
	}
	_bindDraft(form, key, save) {
		const context = this._context();
		this._drafts.bind(form[0], key, {save, isCurrent: context.isCurrent, changed: () => this._renderDraftStatus()});
		form.on('submit', event => { event.preventDefault(); void this._saveDraft(key); });
	}
	async _saveDraft(key) {
		if (this._busy || this._conflict) return false;
		const context = this._context();
		const result = await this._drafts.save(key);
		if (!context.isCurrent()) return false;
		if (result) this._renderEditor();
		else this._showError(null, t('publication.unsaved.saveFailed'));
		this._renderDraftStatus();
		return result;
	}
	_renderDraftStatus() {
		const count = this._drafts.dirty.length;
		this._ui.drafts.prop('hidden', !count);
		this._ui.drafts.find('span').text(t('publication.unsaved.count', {count}));
		this._ui.drafts.find('button').text(t('publication.unsaved.saveAll'));
	}

	setProject(project) {
		let changed = !this._project || !project || this._project.id !== project.id;
		this._project = project || null;
		if ( changed ) {
			this._resetContext();
			this._items = [];
			this._publication = null;
			this._stage = 'content';
			this._stageData = {};
			this._authorityMappings = null;
			this._conflict = null;
		}
		this._render();
		if ( changed && this._project && this._isAvailable() ) void this.reloadIndex();
	}

	refreshRuntimeState() {
		this._render();
		if ( !this._publication && this._project && this._isAvailable() && this._isVisible() && this._items.length === 0 && !this._busy ) void this.reloadIndex();
	}

	updateLanguage() {
		this._ui.title.text(t('publication.title'));
		this._ui.intro.text(t('publication.intro'));
		this._ui.back.find('span').text(t('publication.back'));
		this._ui.refresh.find('span').text(t('publication.refresh'));
		this._ui.createLabel.attr({'placeholder': t('publication.create.placeholder'), 'aria-label': t('publication.create.placeholder')});
		this._ui.createLabelText.text(t('publication.create.label'));
		this._ui.create.find('span').text(t('publication.create.action'));
		this._ui.showDiscardedLabel.text(t('publication.showDiscarded'));
		this._ui.stages.attr('aria-label', t('publication.navigation'));
		this._ui.element.attr('aria-label', t('publication.title'));
		this._render();
	}

	async reloadIndex() {
		let editor = this._getEditorRuntime();
		if ( !editor || !editor.manager || !this._project || this._busy ) return false;
		const context = this._context();
		const release = this._beginBusy(t('publication.loading'));
		try {
			let payload = await context.run(() => editor.manager.listPublicationDrafts(this._project, this._includeDiscarded));
			this._clearError();
			this._items = Array.isArray(payload.items) ? payload.items : [];
			this._renderIndex();
			return true;
		} catch (error) {
			this._showError(error, t('publication.error.load'));
			return false;
		} finally {
			release();
		}
	}

	async createPublication() {
		let label = this._ui.createLabel.val().trim();
		let editor = this._getEditorRuntime();
		if ( !label || !editor || !editor.manager || this._busy ) return false;
		const context = this._context();
		const release = this._beginBusy(t('publication.create.progress'));
		try {
			let payload = await context.run(() => editor.manager.createPublicationDraft(this._project, label));
			this._clearError();
			this._ui.createLabel.val('');
			this._publication = payload.publication;
			this._drafts.clear();
			this._previewJob = null;
			this._stage = 'content';
			this._stageData = {};
			this._conflict = null;
			this._renderEditor();
			await this._loadStage();
			return true;
		} catch (error) {
			this._showError(error, t('publication.error.create'));
			return false;
		} finally {
			release();
		}
	}

	async openPublication(uuid) {
		let editor = this._getEditorRuntime();
		if ( !editor || !editor.manager || !this._project || this._busy ) return false;
		if (!await this.confirmPendingChanges()) return false;
		this._resetContext();
		const context = this._context();
		const release = this._beginBusy(t('publication.loading'));
		try {
			this._publication = await context.run(() => editor.manager.getPublicationDraft(this._project, uuid));
			this._clearError();
			this._stage = 'content';
			this._stageData = {};
			this._conflict = null;
			this._renderEditor();
			await this._loadStage();
			return true;
		} catch (error) {
			this._showError(error, t('publication.error.open'));
			return false;
		} finally {
			release();
		}
	}

	async showStage(stage) {
		if ( this._busy || !PUBLICATION_EDITOR_STAGES.some(entry => entry.id === stage) || !this._publication ) return;
		this._stage = stage;
		if (stage !== 'publish') this._stopPreviewPolling();
		this._renderEditor();
		await this._loadStage();
	}

	async _loadStage(options={}) {
		if ( !this._publication || !this._project || this._stageLoading ) return;
		let query = options.query || null;
		const context = this._context();
		const release = this._beginBusy(t('publication.loading'));
		this._setStageLoading(true);
		try {
			if ( this._stage === 'content' ) {
				this._stageData.content = await this._request('/selection', {query});
				let dependencies = this._conflict ? await this._request('/dependencies') : await this._request('/dependencies/analyze', {
					method: 'POST', payload: {expectedDraftVersion: this._publication.draftVersion}
				});
				this._stageData.relationships = dependencies;
				if ( !this._conflict && Number.isInteger(dependencies.draftVersion) ) this._publication.draftVersion = dependencies.draftVersion;
			} else if ( this._stage === 'rights' ) {
				[this._stageData.rights, this._authorityMappings] = await Promise.all([
					this._request('/rights'), context.run(() => this._getEditorRuntime().manager.getPublicationAuthorityMappings(this._project))
				]);
			} else if ( this._stage === 'publish' ) {
				[this._stageData.review, this._stageData.revisions] = await Promise.all([
					this._request('/review'), this._request('/revisions')
				]);
				if ( !this._previewJob ) {
					let active = await this._request('/preview-job');
					this._previewJob = active.job || null;
				}
				if ( this._previewJob?.id && ['queued', 'running', 'ready'].includes(this._previewJob.status) ) {
					await this._refreshPreviewJob(false);
					context.assertCurrent();
				}
				let history = this._stageData.revisions?.items || [];
				let latest = history.length ? history[history.length - 1] : null;
				if ( !['queued', 'running', 'ready'].includes(this._previewJob?.status) && latest?.openable ) {
					this._stageData.revisionSummary = await this._request('/revisions/' + encodeURIComponent(latest.revisionUuid));
				}
			}
			this._clearError();
			this._renderStage();
		} catch (error) {
			this._showError(error, t('publication.error.stage'));
		} finally {
			if (context.isCurrent()) this._setStageLoading(false);
			release();
		}
	}

	async _request(suffix, options={}, context=this._context()) {
		let editor = this._getEditorRuntime();
		return context.run(() => editor.manager.publicationEditorRequest(
			this._project,
			'/' + encodeURIComponent(this._publication.publicationUuid) + suffix,
			options
		));
	}

	async _mutation(suffix, method, payload, after=null) {
		if ( this._busy || !this._publication || this._conflict ) return null;
		let submittedVersion = this._publication.draftVersion;
		const release = this._beginBusy(t('publication.saving'));
		try {
			let response = await this._request(suffix, {
				method,
				payload: {expectedDraftVersion: submittedVersion, ...payload}
			});
			if ( Number.isInteger(response.draftVersion) ) this._publication.draftVersion = response.draftVersion;
			delete this._stageData.reseedPreview;
			this._clearError();
			this._conflict = null;
			this._announce(t('publication.saved'));
			if ( typeof after === 'function' ) await after(response);
			return response;
		} catch (error) {
			if (error?.code === 'YENDA_REQUEST_CONTEXT_CHANGED') return null;
			this._conflict = publicationConflict(error);
			if ( this._conflict ) this._renderConflict();
			else this._showError(error, t('publication.error.save'));
			return null;
		} finally {
			release();
		}
	}

	_initUI() {
		this._ui = {};
		this._ui.element = $('<section class="settings-section-panel publication-editor-panel"></section>');
		this._ui.element.append(
			'<div class="publication-editor-hero">'
			+'<div><div class="settings-card-kicker">IIIF / FAIR</div><h2 class="settings-card-title publication-editor-title"></h2><p class="publication-editor-intro"></p></div>'
			+'<div class="publication-editor-main-actions">'
			+'<button type="button" class="btn btn-sm btn-outline-light publication-editor-back"><i class="fas fa-arrow-left"></i> <span></span></button>'
			+'<button type="button" class="btn btn-sm btn-light publication-editor-refresh"><i class="fas fa-rotate"></i> <span></span></button>'
			+'</div></div>'
			+'<div class="publication-editor-alert" role="alert" hidden></div>'
			+'<div class="publication-editor-conflict" role="alert" hidden></div>'
			+'<div class="publication-editor-status" role="status" aria-live="polite"></div>'
			+'<div class="publication-editor-drafts publication-editor-form-actions" hidden><span role="status"></span><button type="button" class="btn btn-sm btn-primary"></button></div>'
			+'<section class="publication-editor-index">'
			+'<form class="publication-editor-create"><label class="visually-hidden publication-editor-create-label-text" for="publication-create-label"></label><input id="publication-create-label" class="form-control publication-editor-create-label" maxlength="4096" required><button type="submit" class="btn btn-primary publication-editor-create-action"><i class="fas fa-plus"></i> <span></span></button></form>'
			+'<label class="publication-editor-filter"><input type="checkbox" class="publication-editor-show-discarded"> <span></span></label>'
			+'<div class="publication-editor-list"></div></section>'
			+'<section class="publication-editor-workspace" hidden><div class="publication-editor-identity"></div><nav class="publication-editor-stages"></nav><div class="publication-editor-stage"></div></section>'
		);
		this._ui.title = this._ui.element.find('.publication-editor-title');
		this._ui.intro = this._ui.element.find('.publication-editor-intro');
		this._ui.back = this._ui.element.find('.publication-editor-back').hide();
		this._ui.refresh = this._ui.element.find('.publication-editor-refresh');
		this._ui.alert = this._ui.element.find('.publication-editor-alert');
		this._ui.conflict = this._ui.element.find('.publication-editor-conflict');
		this._ui.status = this._ui.element.find('.publication-editor-status');
		this._ui.drafts = this._ui.element.find('.publication-editor-drafts');
		this._ui.drafts.find('button').on('click', () => void this.saveChanges());
		this._ui.index = this._ui.element.find('.publication-editor-index');
		this._ui.workspace = this._ui.element.find('.publication-editor-workspace');
		this._ui.identity = this._ui.element.find('.publication-editor-identity');
		this._ui.stages = this._ui.element.find('.publication-editor-stages');
		this._ui.stage = this._ui.element.find('.publication-editor-stage');
		this._ui.list = this._ui.element.find('.publication-editor-list');
		this._ui.createLabel = this._ui.element.find('.publication-editor-create-label');
		this._ui.createLabelText = this._ui.element.find('.publication-editor-create-label-text');
		this._ui.create = this._ui.element.find('.publication-editor-create-action');
		this._ui.showDiscarded = this._ui.element.find('.publication-editor-show-discarded');
		this._ui.showDiscardedLabel = this._ui.element.find('.publication-editor-filter span');
		this._ui.element.find('.publication-editor-create').on('submit', event => { event.preventDefault(); void this.createPublication(); });
		this._ui.createLabel.on('input', () => this._ui.create.prop('disabled', this._busy || !this._ui.createLabel.val().trim()));
		this._ui.showDiscarded.on('change', () => { this._includeDiscarded = this._ui.showDiscarded.prop('checked'); void this.reloadIndex(); });
		this._ui.refresh.on('click', () => this._publication ? void this._refreshPublication() : void this.reloadIndex());
		this._ui.back.on('click', () => void this._backToIndex());
	}

	async _backToIndex() {
		if (!await this.confirmPendingChanges()) return false;
		this._resetContext();
		this._publication = null;
		this._render();
		await this.reloadIndex();
		return true;
	}

	_render() {
		this._renderDraftStatus();
		this._ui.workspace.prop('hidden', !this._project || !this._isAvailable() || !this._publication);
		let available = this._isAvailable();
		this._ui.createLabel.prop('disabled', !available || this._busy);
		this._ui.create.prop('disabled', !available || this._busy || !String(this._ui.createLabel.val() || '').trim());
		this._ui.refresh.prop('disabled', !available || this._busy);
		if ( !this._project ) {
			this._ui.list.empty().append($('<p class="publication-editor-empty"></p>').text(t('publication.noProject')));
			return;
		}
		if ( !available ) {
			this._ui.list.empty().append($('<p class="publication-editor-empty"></p>').text(t('publication.unavailable')));
			return;
		}
		if ( this._publication ) this._renderEditor();
		else this._renderIndex();
	}

	_renderIndex() {
		this._ui.workspace.prop('hidden', true);
		this._ui.index.prop('hidden', false);
		this._ui.back.hide();
		this._ui.list.empty();
		if ( this._items.length === 0 ) {
			this._ui.list.append($('<p class="publication-editor-empty"></p>').text(t('publication.empty')));
			return;
		}
		for ( let item of this._items ) {
			let card = $('<article class="publication-editor-list-item"></article>');
			let heading = $('<h3></h3>').text(publicationLabel(item, t('publication.untitled')));
			let state = $('<span class="publication-editor-state"></span>').text(t('publication.state.' + String(item.editorialState || 'draft').toLowerCase()));
			let meta = $('<div class="publication-editor-meta"></div>');
			meta.append($('<span></span>').text(item.lifecycleState === 'DISCARDED' ? t('publication.lifecycle.discarded') : t('publication.lifecycle.active')));
			if ( item.updatedAt ) meta.append($('<time></time>').attr('datetime', item.updatedAt).text(formatUILocaleDate(item.updatedAt)));
			meta.append($('<code></code>').text(item.publicationUuid));
			let open = $('<button type="button" class="btn btn-sm btn-light"></button>').text(t('publication.continue'));
			open.prop('disabled', item.lifecycleState === 'DISCARDED').on('click', () => void this.openPublication(item.publicationUuid));
			card.append($('<div class="publication-editor-list-main"></div>').append(heading, state, meta), open);
			this._ui.list.append(card);
		}
	}

	_renderEditor() {
		this._ui.index.prop('hidden', true);
		this._ui.workspace.prop('hidden', false);
		this._ui.back.show();
		this._renderIdentity();
		this._ui.stages.empty();
		for ( let stage of PUBLICATION_EDITOR_STAGES ) {
			let button = $('<button type="button" class="publication-editor-stage-button"></button>');
			button.attr({'aria-current': stage.id === this._stage ? 'step' : null, 'data-stage': stage.id});
			button.toggleClass('active', stage.id === this._stage);
			button.append($('<span class="publication-editor-stage-number"></span>').text(stage.number));
			button.append($('<span></span>').text(t(stage.labelKey)));
			button.on('click', () => void this.showStage(stage.id));
			this._ui.stages.append(button);
		}
		this._renderConflict();
		this._renderStage();
		this._renderDraftStatus();
		if (this._busy) this._setBusy(true);
	}

	_renderStage() {
		this._ui.stage.empty();
		if ( !this._publication ) return;
		if ( this._stage === 'content' ) this._renderContent();
		if ( this._stage === 'rights' ) this._renderRights();
		if ( this._stage === 'publish' ) this._renderPublish();
		if (this._busy) this._setBusy(true);
	}

	_stageHeader(titleKey, noteKey) {
		return $('<header class="publication-editor-stage-header"></header>')
			.append($('<h3></h3>').text(t(titleKey)), $('<p></p>').text(t(noteKey)));
	}

	_renderIdentity() {
		this._ui.identity.empty();
		let project = this._publication.project || {languages: ['de'], defaultLanguage: 'de'};
		let form = $('<form class="publication-editor-form publication-details-form publication-editor-card"></form>');
		form.append($('<header class="publication-editor-identity-heading"></header>').append(
			$('<h3></h3>').text(t('publication.details.title')),
			$('<p></p>').text(t('publication.details.note'))
		));
		for ( let language of project.languages || [] ) {
			let fieldset = $('<fieldset class="publication-editor-language"></fieldset>');
			let suffix = language === project.defaultLanguage ? ' · ' + t('publication.defaultLanguage') : '';
			fieldset.append($('<legend></legend>').text(language.toUpperCase() + suffix));
			let labelID = 'publication-label-' + language;
			let summaryID = 'publication-summary-' + language;
			fieldset.append($('<label></label>').attr('for', labelID).text(t('publication.details.label')));
			fieldset.append($('<input class="form-control publication-detail-label" maxlength="4096">').attr({id: labelID, name: 'label:' + language, 'data-language': language}).val(this._publication.text?.labels?.[language] || ''));
			fieldset.append($('<label></label>').attr('for', summaryID).text(t('publication.details.summary')));
			fieldset.append($('<textarea class="form-control publication-detail-summary" rows="4" maxlength="32768"></textarea>').attr({id: summaryID, name: 'summary:' + language, 'data-language': language}).val(this._publication.text?.summaries?.[language] || ''));
			form.append(fieldset);
		}
		let save = $('<button type="submit" class="btn btn-primary"></button>').text(t('publication.details.save'));
		form.append($('<div class="publication-editor-form-actions"></div>').append(save));
		this._bindDraft(form, 'details', async values => {
			let labels = {}, summaries = {};
			for (const [key, raw] of Object.entries(values)) {
				const [kind, language] = key.split(':');
				if (raw.trim()) (kind === 'label' ? labels : summaries)[language] = raw.trim();
			}
			return !!await this._mutation('/details', 'PATCH', {labels, summaries}, async response => {
				this._publication.text = response.result;
			});
		});
		this._ui.identity.append(form);
	}

	_renderContent() {
		let data = this._stageData.content;
		this._ui.stage.append(this._stageHeader('publication.content.title', 'publication.content.note'));
		if ( !data ) { this._ui.stage.append($('<p></p>').text(t('publication.loading'))); return; }
		let start = $('<section class="publication-editor-card"></section>').append($('<h4></h4>').text(t('publication.content.start')));
		let whole = $('<button type="button" class="btn btn-sm btn-light"></button>').text(t('publication.content.wholeProject', {count: data.eligibleObjectCount}));
		whole.on('click', async () => {
			if ( !await this._confirm(t('publication.content.wholeTitle'), t('publication.content.wholeConfirm', {count: data.eligibleObjectCount})) ) return;
			await this._mutation('/selection/seed/project', 'POST', {}, () => this._loadStage());
		});
		start.append(whole, $('<p class="publication-editor-help"></p>').text(t('publication.content.frozen')));
		let groups = $('<div class="publication-editor-groups"></div>');
		for ( let group of data.groups || [] ) {
			let button = $('<button type="button" class="publication-editor-choice"></button>');
			button.append(
				$('<strong></strong>').text(group.label),
				$('<span></span>').text(t('publication.content.groupCounts', {
					count: group.objectCount,
					overlap: group.overlapCount || 0,
					additions: group.additionCount || 0
				}))
			);
			button.on('click', async () => {
				if ( !await this._confirm(t('publication.content.groupTitle'), t('publication.content.groupConfirm', {
					label: group.label,
					count: group.objectCount,
					overlap: group.overlapCount || 0,
					additions: group.additionCount || 0
				})) ) return;
				await this._mutation('/selection/seed/group', 'POST', {groupUuid: group.uuid}, () => this._loadStage());
			});
			groups.append(button);
		}
		start.append($('<h5></h5>').text(t('publication.content.groups')), groups);
		this._ui.stage.append(start);

		let browse = $('<section class="publication-editor-card"></section>').append($('<h4></h4>').text(t('publication.content.manual')));
		let search = $('<form class="publication-editor-search"><label class="visually-hidden" for="publication-object-search"></label><input id="publication-object-search" class="form-control"><button class="btn btn-sm btn-light" type="submit"></button></form>');
		search.find('label').text(t('publication.content.search'));
		search.find('input').attr('placeholder', t('publication.content.search')).val(data.objects?.query || '');
		search.find('button').text(t('publication.content.searchAction'));
		search.on('submit', event => { event.preventDefault(); void this._loadStage({query: {q: search.find('input').val(), page: 1, pageSize: DEFAULT_PAGE_SIZE}}); });
		browse.append(search);
		let catalog = $('<div class="publication-editor-catalog"></div>');
		for ( let object of data.objects?.items || [] ) {
			let row = $('<label class="publication-editor-catalog-row"></label>');
			let checkbox = $('<input type="checkbox" class="publication-manual-object">').attr('data-uuid', object.uuid).prop('checked', object.selected && object.included);
			let thumbnail = $('<img class="publication-editor-object-thumbnail" alt="" loading="lazy" decoding="async">')
				.attr('src', this._objectThumbnailUrl(object.uuid))
				.on('error', event => $(event.currentTarget).attr('hidden', true));
			row.append(thumbnail, checkbox, $('<span></span>').text(object.label), $('<small></small>').text(t('publication.content.viewCount', {count: object.viewCount})));
			catalog.append(row);
		}
		browse.append(catalog);
		let add = $('<button type="button" class="btn btn-sm btn-primary"></button>').text(t('publication.content.addSelected'));
		add.on('click', async () => {
			let uuids = browse.find('.publication-manual-object:checked').map((index, node) => $(node).data('uuid')).get();
			if ( uuids.length === 0 ) return;
			await this._mutation('/selection/seed/objects', 'POST', {objectUuids: uuids}, () => this._loadStage());
		});
		let pager = this._pager(data.objects, page => this._loadStage({query: {q: data.objects.query, page, pageSize: data.objects.pageSize}}));
		browse.append($('<div class="publication-editor-catalog-actions"></div>').append(add, pager));
		this._ui.stage.append(browse);

		let selected = $('<section class="publication-editor-card"></section>').append($('<h4></h4>').text(t('publication.content.selection')));
		selected.append($('<p class="publication-editor-help"></p>').text(t('publication.content.reviewChanges')));
		let ordered = (data.orderedObjects || []).filter(item => item.included);
		let list = $('<ol class="publication-editor-order"></ol>');
		ordered.forEach((object, index) => {
			let row = $('<li></li>').attr({draggable: 'true', 'data-object-uuid': object.uuid});
			let expand = $('<button type="button" class="publication-editor-object-open"></button>').text(object.label);
			expand.on('click', () => void this._loadStage({query: {objectUuid: object.uuid, page: data.objects.page, pageSize: data.objects.pageSize}}));
			let up = $('<button type="button" class="btn btn-sm btn-outline-light"><i class="fas fa-arrow-up"></i></button>').attr('aria-label', t('publication.content.moveUp', {label: object.label})).prop('disabled', index === 0);
			let down = $('<button type="button" class="btn btn-sm btn-outline-light"><i class="fas fa-arrow-down"></i></button>').attr('aria-label', t('publication.content.moveDown', {label: object.label})).prop('disabled', index === ordered.length - 1);
			up.on('click', () => void this._reorder(ordered, index, index - 1));
			down.on('click', () => void this._reorder(ordered, index, index + 1));
			let exclude = $('<button type="button" class="btn btn-sm btn-outline-warning"></button>').text(t('publication.content.exclude'));
			exclude.on('click', () => void this._mutation('/selection/object/' + encodeURIComponent(object.uuid), 'PATCH', {included: false, reasonCode: 'EDITOR_EXCLUDED'}, () => this._loadStage()));
			row.append(expand, $('<span class="publication-editor-order-actions"></span>').append(up, down, exclude));
			row.on('dragstart', event => {
				this._draggedObjectUuid = object.uuid;
				row.addClass('dragging');
				event.originalEvent?.dataTransfer?.setData('text/plain', object.uuid);
				if ( event.originalEvent?.dataTransfer ) event.originalEvent.dataTransfer.effectAllowed = 'move';
			});
			row.on('dragend', () => { this._draggedObjectUuid = null; list.find('li').removeClass('dragging drag-target'); });
			row.on('dragover', event => {
				if ( !this._draggedObjectUuid || this._draggedObjectUuid === object.uuid ) return;
				event.preventDefault();
				list.find('li').removeClass('drag-target');
				row.addClass('drag-target');
			});
			row.on('drop', event => {
				event.preventDefault();
				let from = ordered.findIndex(item => item.uuid === this._draggedObjectUuid);
				if ( from >= 0 && from !== index ) void this._reorder(ordered, from, index);
			});
			list.append(row);
		});
		selected.append(list);
		if ( data.focus ) selected.append(this._renderFocus(data.focus));
		selected.append(this._renderReseed(data));
		this._ui.stage.append(selected);
		this._renderRelationships();
	}

	_objectThumbnailUrl(objectUuid) {
		return '/api/editor/projects/' + encodeURIComponent(this._project.id)
			+ '/publications/' + encodeURIComponent(this._publication.publicationUuid)
			+ '/objects/' + encodeURIComponent(objectUuid) + '/thumbnail';
	}

	_renderReseed(data) {
		let section = $('<section class="publication-editor-reseed"></section>');
		section.append($('<h5></h5>').text(t('publication.content.reseed')));
		section.append($('<p class="publication-editor-help"></p>').text(t('publication.content.reseedNote')));
		let controls = $('<div class="publication-editor-reseed-controls"></div>');
		let label = $('<label></label>').text(t('publication.content.reseedSource'));
		let source = $('<select class="form-select publication-editor-reseed-source"></select>');
		source.append($('<option></option>').val('WHOLE_PROJECT').text(t('publication.content.reseedWholeProject')));
		for ( let group of data.groups || [] ) {
			source.append($('<option></option>').val('GROUP:' + group.uuid).text(t('publication.content.reseedGroup', {label: group.label})));
		}
		let previewAction = $('<button type="button" class="btn btn-sm btn-outline-light"></button>').text(t('publication.content.reseedPreview'));
		previewAction.on('click', () => {
			let [seedKind, groupUuid] = String(source.val()).split(':', 2);
			void this._previewReseed(seedKind, groupUuid || null);
		});
		controls.append(label.append(source), previewAction);
		section.append(controls);
		let reviewed = this._stageData.reseedPreview;
		if ( reviewed ) section.append(this._renderReseedPreview(reviewed));
		return section;
	}

	_renderReseedPreview(reviewed) {
		let preview = reviewed.preview;
		let result = $('<section class="publication-editor-reseed-preview" aria-live="polite"></section>');
		result.append($('<h6></h6>').text(t('publication.content.reseedExactPreview')));
		let directions = [
			{key: 'add', label: t('publication.content.reseedAdditions')},
			{key: 'remove', label: t('publication.content.reseedRemovals')}
		];
		for ( let direction of directions ) {
			let block = $('<div class="publication-editor-reseed-diff"></div>');
			block.append($('<strong></strong>').text(direction.label));
			let list = $('<ul></ul>');
			for ( let bucket of ['objects', 'views', 'layers'] ) {
				for ( let entity of preview.describedDiff?.[direction.key]?.[bucket] || [] ) {
					list.append($('<li></li>').text(t('publication.content.reseedEntity', {
						type: t('publication.entity.' + bucket.slice(0, -1)),
						label: entity.label
					})));
				}
			}
			if ( list.children().length === 0 ) list.append($('<li></li>').text(t('publication.content.reseedNone')));
			block.append(list);
			result.append(block);
		}
		if ( Array.isArray(preview.diagnostics) && preview.diagnostics.length ) {
			result.append($('<p class="publication-editor-help"></p>').text(t('publication.content.reseedDiagnostics', {count: preview.diagnostics.length})));
		}
		let apply = $('<button type="button" class="btn btn-sm btn-primary"></button>').text(t('publication.content.reseedApply'));
		apply.on('click', () => void this._applyReseedPreview(reviewed));
		let cancel = $('<button type="button" class="btn btn-sm btn-outline-light"></button>').text(t('publication.content.reseedCancel'));
		cancel.on('click', () => { delete this._stageData.reseedPreview; this._renderStage(); });
		result.append($('<div class="publication-editor-form-actions"></div>').append(apply, cancel));
		return result;
	}

	_renderFocus(focus) {
		let section = $('<section class="publication-editor-focus"></section>').append($('<h5></h5>').text(focus.label));
		for ( let view of focus.views || [] ) {
			let viewRow = $('<div class="publication-editor-focus-row"></div>');
			let toggle = $('<button type="button" class="btn btn-sm"></button>').addClass(view.included ? 'btn-success' : 'btn-outline-light').text(view.included ? t('publication.included') : t('publication.excluded'));
			toggle.on('click', () => void this._mutation('/selection/view/' + encodeURIComponent(view.uuid), 'PATCH', {included: !view.included, reasonCode: view.included ? 'EDITOR_EXCLUDED' : null}, () => this._loadStage()));
			let layers = $('<button type="button" class="publication-editor-object-open"></button>').text(view.label + ' · ' + t('publication.content.layerCount', {count: view.layerCount}));
			layers.on('click', () => void this._loadStage({query: {objectUuid: focus.uuid, viewUuid: view.uuid, layerPage: 1, layerPageSize: 50}}));
			viewRow.append(layers, toggle);
			if ( view.layers ) {
				let layerList = $('<div class="publication-editor-layers"></div>');
				for ( let layer of view.layers.items || [] ) {
					let layerToggle = $('<button type="button" class="publication-editor-layer"></button>');
					layerToggle.toggleClass('included', layer.included).append($('<span></span>').text(layer.label), $('<small></small>').text(layer.included ? t('publication.included') : t('publication.excluded')));
					layerToggle.on('click', () => void this._mutation('/selection/layer/' + encodeURIComponent(layer.uuid), 'PATCH', {included: !layer.included, reasonCode: layer.included ? 'EDITOR_EXCLUDED' : null}, () => this._loadStage({query: {objectUuid: focus.uuid, viewUuid: view.uuid}})));
					layerList.append(layerToggle);
				}
				viewRow.append(layerList);
			}
			section.append(viewRow);
		}
		return section;
	}

	async _reorder(items, from, to) {
		let reordered = items.slice();
		let [moved] = reordered.splice(from, 1);
		reordered.splice(to, 0, moved);
		await this._mutation('/selection/reorder', 'POST', {orderedObjectUuids: reordered.map(item => item.uuid)}, () => this._loadStage());
	}

	async _previewReseed(seedKind, groupUuid=null) {
		let payload = {expectedDraftVersion: this._publication.draftVersion, seedKind, groupUuid};
		try {
			let preview = await this._request('/selection/reseed/preview', {method: 'POST', payload});
			this._stageData.reseedPreview = {preview, seedKind, groupUuid};
			this._renderStage();
		} catch (error) { this._showError(error, t('publication.error.save')); }
	}

	async _applyReseedPreview(reviewed) {
		let add = reviewed.preview.diff?.add?.objects?.length || 0;
		let remove = reviewed.preview.diff?.remove?.objects?.length || 0;
		if ( !await this._confirm(t('publication.content.reseedApply'), t('publication.content.reseedConfirm', {add, remove})) ) return;
		let result = await this._mutation('/selection/reseed/apply', 'POST', {
			seedKind: reviewed.seedKind,
			groupUuid: reviewed.groupUuid,
			confirmationToken: reviewed.preview.confirmationToken
		}, async () => {
			delete this._stageData.reseedPreview;
			await this._loadStage();
		});
		return result;
	}

	_renderRelationships() {
		let data = this._stageData.relationships;
		this._ui.stage.append(this._stageHeader('publication.relationships.title', 'publication.relationships.note'));
		if ( !data ) { this._ui.stage.append($('<p></p>').text(t('publication.loading'))); return; }
		let links = (data.dependencies || []).filter(item => item.kind === 'LINK');
		let tags = (data.dependencies || []).filter(item => item.kind === 'TAG');
		let linkSection = $('<section class="publication-editor-card"></section>').append($('<h4></h4>').text(t('publication.relationships.links')));
		let includedLinks = links.filter(item => item.state === 'RESOLVED_INCLUDE' || item.state === 'RESOLVED_CONFIRMED');
		let omittedLinks = links.filter(item => item.state === 'RESOLVED_OMIT');
		linkSection.append($('<p class="publication-editor-help"></p>').text(
			links.length === 0 ? t('publication.relationships.none') : t('publication.relationships.automatic', {count: includedLinks.length})
		));
		for ( let dependency of links.filter(item => item.state === 'UNRESOLVED' || (item.state === 'RESOLVED_OMIT' && (item.requiredAddition || item.reason)))) {
			let card = $('<article class="publication-editor-dependency"></article>');
			card.append($('<div></div>').append($('<strong></strong>').text(dependency.sourceLabel), $('<span></span>').text(' → ' + (dependency.targetLabel || t('publication.relationships.unsupported')))));
			let canExpand = Array.isArray(dependency.requiredAddition);
			card.toggleClass('publication-editor-dependency-warning', dependency.state === 'RESOLVED_OMIT');
			card.append($('<p></p>').text(canExpand ? t('publication.relationships.externalWarning') : t('publication.relationships.unsupportedWarning')));
			if ( dependency.state === 'UNRESOLVED' || canExpand ) {
				let include = $('<button type="button" class="btn btn-sm btn-primary"></button>').text(t('publication.relationships.include'));
				let mayInclude = Array.isArray(dependency.allowedDecisions)
					&& (dependency.allowedDecisions.includes('INCLUDE') || dependency.allowedDecisions.includes('ADD_DESTINATION'));
				include.prop('disabled', !mayInclude).on('click', () => void this._includeDependency(dependency));
				if ( mayInclude ) card.append($('<div class="publication-editor-form-actions"></div>').append(include));
			}
			linkSection.append(card);
		}
		if ( omittedLinks.length > 0 ) linkSection.append($('<p class="publication-editor-help"></p>').text(t('publication.relationships.omittedCount', {count: omittedLinks.length})));
		this._ui.stage.append(linkSection);
		let tagSection = $('<section class="publication-editor-card"></section>').append($('<h4></h4>').text(t('publication.relationships.tags')));
		let includedTags = tags.filter(item => item.state === 'RESOLVED_INCLUDE');
		tagSection.append($('<p></p>').text(t('publication.relationships.tagsAutomatic', {count: includedTags.length, total: tags.length})));
		let tagDetails = $('<details class="publication-editor-technical publication-editor-tag-details"><summary></summary><div></div></details>');
		tagDetails.find('summary').text(t('publication.relationships.tagDetails', {count: tags.length}));
		let tagList = tagDetails.find('div');
		for ( let dependency of tags ) {
			let row = $('<article class="publication-editor-dependency"></article>');
			row.append($('<div></div>').append(
				$('<strong></strong>').text(dependency.targetLabel || t('publication.relationships.tagFallback')),
				$('<span></span>').text(t('publication.relationships.tagSource', {label: dependency.sourceLabel}))
			));
			row.append($('<span class="publication-editor-state"></span>').text(t('publication.relationships.state.' + String(dependency.state || 'unresolved').toLowerCase())));
			let decision = dependency.state === 'RESOLVED_OMIT' ? 'INCLUDE' : 'OMIT';
			let toggle = $('<button type="button" class="btn btn-sm btn-outline-light"></button>').text(
				decision === 'INCLUDE' ? t('publication.relationships.tagInclude') : t('publication.relationships.tagOmit')
			);
			toggle.on('click', () => void this._mutation('/dependencies/' + dependency.key + '/resolve', 'POST', {decision}, () => this._loadStage()));
			row.append(toggle);
			tagList.append(row);
		}
		tagSection.append(tagDetails);
		this._ui.stage.append(tagSection);
	}

	async _includeDependency(dependency) {
		if ( dependency.allowedDecisions?.includes('INCLUDE') ) {
			await this._mutation('/dependencies/' + dependency.key + '/resolve', 'POST', {decision: 'INCLUDE'}, () => this._loadStage());
			return;
		}
		try {
			let preview = await this._request('/dependencies/' + dependency.key + '/preview-add', {method: 'POST', payload: {expectedDraftVersion: this._publication.draftVersion}});
			let contexts = (preview.describedAddition || []).map(item => t('publication.relationships.additionContext', {
				type: t('publication.entity.' + String(item.type || '').toLowerCase()),
				label: item.label
			}));
			if ( !await this._confirm(t('publication.relationships.include'), t('publication.relationships.includeConfirm', {count: contexts.length, context: contexts.join(', ')})) ) return;
			await this._mutation('/dependencies/' + dependency.key + '/resolve', 'POST', {decision: 'ADD_DESTINATION', confirmationToken: preview.confirmationToken}, () => this._loadStage());
		} catch (error) { this._showError(error, t('publication.error.save')); }
	}

	_renderRights() {
		let data = this._stageData.rights;
		this._ui.stage.append(this._stageHeader('publication.rights.title', 'publication.rights.note'));
		if ( !data ) { this._ui.stage.append($('<p></p>').text(t('publication.loading'))); return; }
		let defaultScope = (data.scopes || []).find(scope => scope.scopeType === 'PUBLICATION');
		let section = $('<section class="publication-editor-card"></section>').append($('<h4></h4>').text(t('publication.rights.default')));
		section.append(this._rightsForm(defaultScope?.configuration || {}, data.policy, null));
		this._ui.stage.append(section);
		let reviews = $('<section class="publication-editor-card"></section>').append($('<h4></h4>').text(t('publication.rights.views')));
		let unconfirmed = (data.review?.views || []).filter(view => !view.confirmed);
		reviews.append($('<p></p>').text(t('publication.rights.progress', {confirmed: data.review?.confirmedViews || 0, total: data.review?.totalViews || 0})));
		let bulk = $('<button type="button" class="btn btn-sm btn-primary"></button>').text(t('publication.rights.bulk'));
		bulk.prop('disabled', unconfirmed.length === 0).on('click', () => void this._bulkConfirmRights(data));
		reviews.append(bulk);
		let list = $('<div class="publication-editor-rights-views"></div>');
		const exceptionHosts = new Map();
		let objects = new Map();
		for ( let view of data.review?.views || [] ) {
			if ( !objects.has(view.objectUuid) ) objects.set(view.objectUuid, {uuid: view.objectUuid, label: view.objectLabel, views: []});
			objects.get(view.objectUuid).views.push(view);
		}
		for ( let object of objects.values() ) {
			let group = $('<section class="publication-editor-rights-object"></section>');
			let objectHeading = $('<header></header>').append($('<h5></h5>').text(object.label));
			let objectEdit = $('<button type="button" class="btn btn-sm btn-outline-light"></button>').text(t('publication.rights.objectException'));
			let objectTarget = {scopeType: 'OBJECT', scopeUuid: object.uuid, label: object.label};
			exceptionHosts.set('OBJECT:' + object.uuid, group);
			objectEdit.on('click', () => {
				this._rightsTarget = objectTarget;
				reviews.find('.publication-editor-rights-exception').remove();
				group.append(this._rightsForm(this._scopeConfiguration(data, 'OBJECT', object.uuid), data.policy, objectTarget));
			});
			objectHeading.append(objectEdit);
			group.append(objectHeading);
			let exceptionalViews = object.views.filter(view => view.effectiveScope !== 'PUBLICATION' || !view.configurationReviewed);
			let inheritedCount = object.views.length - exceptionalViews.length;
			if ( inheritedCount > 0 ) group.append($('<p class="publication-editor-help"></p>').text(t('publication.rights.inheritedCount', {count: inheritedCount})));
			for ( let view of exceptionalViews ) {
				let row = $('<article></article>');
				let effective = t('publication.rights.effective.' + String(view.effectiveScope || 'publication').toLowerCase());
				row.append($('<div></div>').append($('<strong></strong>').text(view.viewLabel), $('<small></small>').text(effective)));
				row.append($('<span class="publication-editor-state"></span>').text(view.confirmed ? t('publication.rights.reviewed') : (view.configurationReviewed ? t('publication.rights.unconfirmed') : t('publication.rights.invalid'))));
				let edit = $('<button type="button" class="btn btn-sm btn-outline-light"></button>').text(t('publication.rights.viewException'));
				let viewTarget = {scopeType: 'VIEW', scopeUuid: view.viewUuid, label: view.viewLabel};
				exceptionHosts.set('VIEW:' + view.viewUuid, row);
				edit.on('click', () => {
					this._rightsTarget = viewTarget;
					reviews.find('.publication-editor-rights-exception').remove();
					row.append(this._rightsForm(this._scopeConfiguration(data, 'VIEW', view.viewUuid), data.policy, viewTarget));
				});
				row.append(edit);
				group.append(row);
			}
			list.append(group);
		}
		reviews.append(list);
		this._ui.stage.append(reviews);
		if (this._rightsTarget) {
			const target = this._rightsTarget;
			const host = exceptionHosts.get(target.scopeType + ':' + target.scopeUuid) || reviews;
			host.append(this._rightsForm(this._scopeConfiguration(data, target.scopeType, target.scopeUuid), data.policy, target));
		}
		this._ui.stage.append(this._renderAuthorityMappings());
	}

	_renderAuthorityMappings() {
		let state = this._authorityMappings;
		let section = $('<section class="publication-editor-card publication-authority-mappings"></section>');
		section.append($('<h4></h4>').text(t('publication.authority.title')));
		section.append($('<p class="publication-editor-help"></p>').text(t('publication.authority.note')));
		if ( !state ) return section.append($('<p></p>').text(t('publication.loading')));

		let mappings = Array.isArray(state.mappings) ? state.mappings : [];
		let list = $('<div class="publication-authority-list"></div>');
		if ( mappings.length === 0 ) list.append($('<p class="publication-editor-empty"></p>').text(t('publication.authority.empty')));
		for ( let mapping of mappings ) {
			let row = $('<div class="publication-authority-row"></div>');
			row.append($('<code></code>').text(mapping.metadataKey));
			row.append($('<span></span>').text(t('publication.authority.relation.' + mapping.relation)));
			let remove = $('<button type="button" class="btn btn-sm btn-outline-danger"></button>')
				.attr('aria-label', t('publication.authority.removeLabel', {key: mapping.metadataKey}))
				.text(t('publication.authority.remove'));
			remove.on('click', async () => {
				if (await this._saveAuthorityMappings(mappings.filter(item => item.metadataKey !== mapping.metadataKey))) this._renderStage();
			});
			row.append(remove);
			list.append(row);
		}
		section.append(list);

		let form = $('<form class="publication-authority-add publication-editor-form"></form>');
		let listId = 'publication-authority-keys-' + Number(this._project?.id || 0);
		let keyId = listId + '-input';
		let relationId = listId + '-relation';
		let key = $('<input class="form-control" name="metadataKey" required maxlength="255" autocomplete="off">')
			.attr({id: keyId, list: listId, placeholder: t('publication.authority.fieldPlaceholder')});
		let suggestions = $('<datalist></datalist>').attr('id', listId);
		let used = new Set(mappings.map(item => item.metadataKey));
		for ( let available of state.availableMetadataKeys || [] ) {
			if ( !used.has(available) ) suggestions.append($('<option></option>').val(available));
		}
		let relation = $('<select class="form-select" name="relation"></select>').attr('id', relationId);
		for ( let value of ['exactMatch', 'closeMatch', 'broadMatch', 'narrowMatch', 'relatedMatch'] ) {
			relation.append($('<option></option>').val(value).text(t('publication.authority.relation.' + value)));
		}
		let add = $('<button type="submit" class="btn btn-primary"></button>').text(t('publication.authority.add'));
		form.append(
			$('<div class="publication-authority-field"></div>').append(
				$('<label></label>').attr('for', keyId).text(t('publication.authority.field')), key, suggestions
			),
			$('<div class="publication-authority-field"></div>').append(
				$('<label></label>').attr('for', relationId).text(t('publication.authority.relation')), relation
			),
			add
		);
		this._bindDraft(form, 'authority', async values => {
			const metadataKey = values.metadataKey.trim();
			const currentMappings = this._authorityMappings?.mappings || [];
			if (!metadataKey || currentMappings.some(item => item.metadataKey === metadataKey)) return false;
			return this._saveAuthorityMappings([...currentMappings, {metadataKey, relation: values.relation}]);
		});
		key.on('input', () => key[0].setCustomValidity(''));
		section.append(form);

		let diagnostics = state.diagnostics || {};
		section.append($('<p class="publication-authority-summary"></p>').text(t('publication.authority.summary', {
			fields: diagnostics.mappedFields || 0,
			valid: diagnostics.validUris || 0
		})));
		if ( Number(diagnostics.invalidValues) > 0 ) {
			section.append($('<p class="publication-authority-warning" role="alert"></p>').text(t('publication.authority.invalid', {count: diagnostics.invalidValues})));
		}
		if ( Number(state.reviewedAt) > 0 ) {
			section.append($('<p class="publication-editor-help"></p>').text(t('publication.authority.reviewed', {date: this._formatTimestamp(state.reviewedAt)})));
		}
		return section;
	}

	async _saveAuthorityMappings(mappings) {
		if ( this._busy || !this._authorityMappings ) return false;
		const context = this._context();
		const release = this._beginBusy(t('publication.authority.saving'));
		try {
			this._authorityMappings = await context.run(() => this._getEditorRuntime().manager.updatePublicationAuthorityMappings(
				this._project, this._authorityMappings.version, mappings
			));
			this._clearError();
			this._announce(t('publication.authority.saved'));
			return true;
		} catch (error) {
			if ( error?.reason === 'authority_mapping_version_conflict' ) {
				this._showError(error, t('publication.authority.conflict'));
			} else this._showError(error, t('publication.authority.error'));
			return false;
		} finally { release(); }
	}

	_scopeConfiguration(data, type, uuid) {
		let exact = (data.scopes || []).find(scope => scope.scopeType === type && scope.scopeUuid === uuid)?.configuration;
		if ( exact ) return exact;
		let inherited = (data.scopes || []).find(scope => scope.scopeType === 'PUBLICATION')?.configuration || {};
		return {...JSON.parse(JSON.stringify(inherited)), inheritanceMode: 'INHERIT'};
	}

	_rightsForm(configuration, policy, target) {
		let form = $('<form class="publication-editor-form publication-editor-rights-form"></form>').toggleClass('publication-editor-rights-exception', !!target);
		let language = this._publication.project?.defaultLanguage || this._publication.project?.languages?.[0] || 'de';
		let formID = 'publication-rights-' + (target ? target.scopeType.toLowerCase() + '-' + target.scopeUuid : 'publication');
		let select = (name, options, value) => {
			let node = $('<select class="form-select"></select>').attr('name', name);
			for ( let option of options ) node.append($('<option></option>').val(option.value).text(option.label));
			return node.val(value);
		};
		let appendField = (labelKey, control, suffix) => {
			let id = formID + '-' + suffix;
			control.attr('id', id);
			form.append($('<label></label>').attr('for', id).text(t(labelKey)), control);
			return control;
		};
		if ( target ) form.append($('<h5></h5>').text(t('publication.rights.exceptionFor', {label: target.label})));
		let inheritance = select('inheritanceMode', [{value: 'INHERIT', label: t('publication.rights.inherit')}, {value: 'OVERRIDE', label: t('publication.rights.override')}], configuration.inheritanceMode || 'OVERRIDE').prop('disabled', !target);
		appendField('publication.rights.inheritance', inheritance, 'inheritance');
		appendField('publication.rights.statement', select('rightsReviewState', [
			{value: 'UNREVIEWED', label: t('publication.rights.unreviewed')},
			{value: 'REVIEWED_WITHOUT_RIGHTS', label: t('publication.rights.without')},
			{value: 'REVIEWED_WITH_RIGHTS', label: t('publication.rights.with')}
		], configuration.rightsReviewState || 'UNREVIEWED'), 'status');
		let uri = select('rightsUri', [{value: '', label: t('publication.rights.choose')}].concat((policy?.allowedUris || []).map(value => ({value, label: this._rightsLabel(value)}))), configuration.rightsUri || '');
		appendField('publication.rights.uri', uri, 'uri');
		let statement = configuration.requiredStatement || {};
		appendField('publication.rights.attribution', select('statementState', this._reviewOptions(), statement.reviewState || 'UNREVIEWED'), 'attribution-state');
		appendField('publication.rights.attributionLabel', $('<input class="form-control" name="statementLabel" maxlength="4096">').val(statement.label?.[language] || ''), 'attribution-label');
		appendField('publication.rights.attributionValue', $('<textarea class="form-control" name="statementValue" rows="3" maxlength="32768"></textarea>').val(statement.value?.[language] || ''), 'attribution-value');
		let provider = configuration.provider || {};
		appendField('publication.rights.provider', select('providerState', this._reviewOptions(), provider.reviewState || 'UNREVIEWED'), 'provider-state');
		appendField('publication.rights.providerId', $('<input class="form-control" name="providerId" type="url" maxlength="2048">').val(provider.id || ''), 'provider-id');
		appendField('publication.rights.providerLabel', $('<input class="form-control" name="providerLabel" maxlength="4096">').val(provider.label?.[language] || ''), 'provider-label');
		appendField('publication.rights.providerHomepage', $('<input class="form-control" name="providerHomepage" type="url" maxlength="2048">').val(provider.homepages?.[0]?.url || ''), 'provider-homepage');
		let homepages = configuration.homepages || {};
		appendField('publication.rights.homepage', select('homepageState', this._reviewOptions(), homepages.reviewState || 'UNREVIEWED'), 'homepage-state');
		appendField('publication.rights.homepageUrl', $('<input class="form-control" name="homepageUrl" type="url" maxlength="2048">').val(homepages.items?.[0]?.url || ''), 'homepage-url');
		appendField('publication.rights.homepageLabel', $('<input class="form-control" name="homepageLabel" maxlength="4096">').val(homepages.items?.[0]?.label?.[language] || ''), 'homepage-label');
		form.append($('<button type="submit" class="btn btn-primary"></button>').text(t('publication.rights.save')));
		let updateInheritedControls = () => {
			let inherited = !!target && inheritance.val() === 'INHERIT';
			form.find('input, textarea, select').not('[name="inheritanceMode"]').prop('disabled', inherited);
		};
		inheritance.on('change', updateInheritedControls);
		this._bindDraft(form, formID, async values => {
			let suffix = target
				? '/rights/' + target.scopeType.toLowerCase() + '/' + encodeURIComponent(target.scopeUuid)
				: '/rights/publication';
			return !!await this._mutation(suffix, 'PATCH', {configuration: rightsConfigurationFromForm(values, language)}, () => this._loadStage());
		});
		updateInheritedControls();
		return form;
	}

	_reviewOptions() {
		return [
			{value: 'UNREVIEWED', label: t('publication.rights.unreviewed')},
			{value: 'REVIEWED_ABSENT', label: t('publication.rights.absent')},
			{value: 'REVIEWED_PRESENT', label: t('publication.rights.present')}
		];
	}

	_rightsLabel(uri) {
		let tail = String(uri).replace(/\/$/, '').split('/').slice(-2).join(' ');
		return tail || uri;
	}

	async _bulkConfirmRights(data) {
		try {
			let preview = await this._request('/rights/views/bulk-review', {method: 'POST', payload: {expectedDraftVersion: this._publication.draftVersion, mode: 'PREVIEW'}});
			let previewSet = new Set(preview.viewUuids || []);
			let context = (data.review?.views || [])
				.filter(view => previewSet.has(view.viewUuid))
				.slice(0, 8)
				.map(view => view.objectLabel + ' · ' + view.viewLabel)
				.join(', ');
			if ( !await this._confirm(t('publication.rights.bulk'), t('publication.rights.bulkConfirm', {count: preview.count, context})) ) return;
			await this._mutation('/rights/views/bulk-review', 'POST', {mode: 'CONFIRM', viewUuids: preview.viewUuids}, () => this._loadStage());
		} catch (error) { this._showError(error, t('publication.error.save')); }
	}

	_renderPublish() {
		let data = this._stageData.review;
		let history = this._stageData.revisions?.items || [];
		this._ui.stage.append(this._stageHeader('publication.publish.title', 'publication.publish.note'));
		if ( !data ) { this._ui.stage.append($('<p></p>').text(t('publication.loading'))); return; }

		let latest = history.length ? history[history.length - 1] : null;
		let currentState = latest?.state === 'WITHDRAWN' ? 'withdrawn'
			: latest?.state === 'PUBLISHED' ? 'published'
				: this._previewJob?.status === 'ready' || latest ? 'ready'
					: ['queued', 'running'].includes(this._previewJob?.status) ? 'preparing' : 'draft';
		let progress = $('<ol class="publication-editor-publish-progress"></ol>');
		for ( let [id, label] of [['draft', t('publication.publish.status.draft')], ['preparing', t('publication.publish.status.preparing')], ['ready', t('publication.publish.status.ready')], ['published', t('publication.publish.status.published')]] ) {
			let item = $('<li></li>').attr('data-status', id).text(label);
			let order = {draft: 0, preparing: 1, ready: 2, published: 3, withdrawn: 3};
			item.toggleClass('complete', order[id] < order[currentState]).toggleClass('active', id === currentState || (currentState === 'withdrawn' && id === 'published'));
			progress.append(item);
		}
		this._ui.stage.append(progress);

		let dashboard = $('<section class="publication-editor-card publication-editor-review"></section>');
		dashboard.append($('<h4></h4>').text(data.readyForCandidate ? t('publication.publish.ready') : t('publication.publish.attention')));
		let summary = data.publication?.selectionSummary || {};
		let dl = $('<dl></dl>');
		let fact = (label, value) => dl.append($('<div></div>').append($('<dt></dt>').text(label), $('<dd></dd>').text(value)));
		fact(t('publication.review.objects'), summary.includedObjects || 0);
		fact(t('publication.review.views'), summary.includedViews || 0);
		fact(t('publication.review.layers'), summary.includedLayers || 0);
		fact(t('publication.review.rights'), (data.rightsSummary?.confirmedViews || 0) + ' / ' + (data.rightsSummary?.totalViews || 0));
		dashboard.append(dl);
		let issues = $('<ul class="publication-editor-issues"></ul>');
		for ( let issue of data.issues || [] ) {
			let row = $('<li></li>').append($('<span></span>').text(this._issueMessage(issue)));
			let stage = this._issueStage(issue);
			let jump = $('<button type="button" class="btn btn-sm btn-outline-light"></button>').text(t('publication.review.resolve'));
			jump.on('click', () => void this.showStage(stage));
			row.append(jump);
			issues.append(row);
		}
		if ( issues.children().length ) dashboard.append(issues);
		if ( data.readyForCandidate ) dashboard.append($('<p class="publication-editor-ready-note"></p>').text(t('publication.publish.readyNote')));
		let create = $('<button type="button" class="btn btn-primary"></button>').text(t('publication.publish.createPreview'));
		create.prop('disabled', !data.readyForCandidate || ['queued', 'running'].includes(this._previewJob?.status));
		create.on('click', () => void this._createPreview());
		let discard = $('<button type="button" class="btn btn-outline-danger"></button>').text(t('publication.discard'));
		discard.on('click', () => void this._discard());
		dashboard.append($('<div class="publication-editor-form-actions"></div>').append(create, discard));
		this._ui.stage.append(dashboard);

		if ( this._previewJob ) this._ui.stage.append(this._renderPreviewJob());
		if ( this._stageData.revisionSummary ) this._ui.stage.append(this._renderRevisionActions(this._stageData.revisionSummary));
		if ( history.length ) this._ui.stage.append(this._renderRevisionHistory(history, !!this._stageData.revisions?.publicIiifEnabled));
	}

	_renderPreviewJob() {
		let job = this._previewJob;
		let card = $('<section class="publication-editor-card publication-editor-build"></section>');
		card.append($('<h4></h4>').text(t('publication.publish.build.' + String(job.status || 'queued'))));
		let progress = $('<progress max="100"></progress>').val(Number(job.progress) || 0).attr('aria-label', t('publication.publish.progress'));
		card.append(progress, $('<p></p>').text(t('publication.publish.progressValue', {progress: Number(job.progress) || 0})));
		if ( job.failureReason ) {
			let key = job.failureReason === 'publication_preview_worker_unavailable' ? 'publication.publish.workerUnavailable'
				: job.failureReason === 'publication_preview_worker_interrupted' ? 'publication.publish.workerInterrupted' : 'publication.publish.buildFailed';
			card.append($('<p class="publication-editor-build-error"></p>').text(t(key)));
		}
		if ( job.cancellable ) {
			let cancel = $('<button type="button" class="btn btn-sm btn-outline-warning"></button>').text(t('publication.publish.cancel'));
			cancel.on('click', () => void this._cancelPreview());
			card.append(cancel);
		}
		return card;
	}

	_renderRevisionActions(summary) {
		let card = $('<section class="publication-editor-card publication-editor-revision-actions"></section>');
		card.append($('<h4></h4>').text(summary.state === 'PUBLISHED' ? t('publication.publish.publishedTitle') : t('publication.publish.previewTitle')));
		let open = $('<button type="button" class="btn btn-primary"></button>').text(t('publication.publish.openPreview'));
		open.prop('disabled', !summary.manifestId).on('click', () => this._openPreview(summary.manifestId));
		let actions = $('<div class="publication-editor-form-actions"></div>').append(open);
		if ( summary.state !== 'PUBLISHED' ) {
			let publish = $('<button type="button" class="btn btn-success"></button>').text(t('publication.publish.action'));
			publish.on('click', () => void this._publishRevision(summary));
			actions.append(publish);
		} else {
			actions.append(this._copyButton(summary.collectionId, 'publication.publish.copyCollection'));
			if ( summary.manifestId ) actions.append(this._copyButton(summary.manifestId, 'publication.publish.copyManifest'));
			if ( summary.researchGraphId ) actions.append(this._copyButton(summary.researchGraphId, 'publication.publish.copyResearchGraph'));
		}
		card.append(actions);
		if ( summary.state === 'PUBLISHED' && !summary.publiclyAvailable ) card.append($('<p class="publication-editor-help"></p>').text(t('publication.publish.publicDisabled')));
		return card;
	}

	_renderRevisionHistory(history, publicEnabled) {
		let section = $('<section class="publication-editor-card publication-editor-history"></section>').append($('<h4></h4>').text(t('publication.publish.history')));
		let list = $('<ol></ol>');
		for ( let revision of history.slice().reverse() ) {
			let row = $('<li></li>');
			let date = revision.publishedAt || revision.validatedAt || revision.createdAt;
			let state = t('publication.publish.revisionState.' + String(revision.state || '').toLowerCase());
			row.append($('<div></div>').append(
				$('<strong></strong>').text(t('publication.publish.revision', {number: revision.ordinal})),
				$('<span class="publication-editor-state"></span>').text(state),
				$('<time></time>').text(this._formatTimestamp(date))
			));
			let actions = $('<div class="publication-editor-form-actions"></div>');
			if ( revision.openable ) {
				let open = $('<button type="button" class="btn btn-sm btn-outline-light"></button>').text(t('publication.publish.open'));
				open.on('click', () => void this._openRevision(revision));
				actions.append(open, this._copyButton(revision.collectionId, 'publication.publish.copyCollection', true));
			}
			if ( revision.state === 'PUBLISHED' ) {
				let withdraw = $('<button type="button" class="btn btn-sm btn-outline-danger"></button>').text(t('publication.publish.withdraw'));
				withdraw.on('click', () => void this._withdrawRevision(revision));
				actions.append(withdraw);
			}
			row.append(actions);
			list.append(row);
		}
		section.append(list);
		if ( !publicEnabled ) section.append($('<p class="publication-editor-help"></p>').text(t('publication.publish.publicDisabled')));
		return section;
	}

	async _createPreview() {
		if ( this._busy || !this._publication ) return;
		const context = this._context();
		// Explicitly build saved source without silently saving or discarding any editor.
		if (this.hasChanges() || this._getEditorRuntime()?.gui?.hasUnsavedWork?.()) {
			const confirmed = await this._getEditorRuntime()?.gui?.displayUserYesNoDialog(t('publication.publish.savedSourceTitle'), t('publication.publish.savedSourceQuestion'));
			if (!confirmed || !context.isCurrent() || this._busy) return;
		}
		const release = this._beginBusy(t('publication.publish.starting'));
		this._previewEpoch = (this._previewEpoch || 0) + 1;
		try {
			let response = await this._request('/preview', {method: 'POST', payload: {expectedDraftVersion: this._publication.draftVersion}});
			this._previewJob = response.job;
			this._stageData.revisionSummary = null;
			this._clearError();
			this._renderStage();
			this._schedulePreviewPoll();
		} catch (error) {
			this._showError(error, t(safeReasonCode(error) === 'publication_preview_worker_unavailable'
				? 'publication.publish.workerUnavailable' : 'publication.publish.errorStart'));
		}
		finally { release(); }
	}

	async _refreshPreviewJob(render=true) {
		if ( !this._previewJob?.id || !this._publication || this._previewRefresh ) return;
		const owner = this._context();
		const epoch = this._previewEpoch;
		const context = createRequestContext(() => owner.isCurrent() && epoch === this._previewEpoch);
		const refresh = this._previewRefresh = {};
		try {
			let response = await this._request('/preview-jobs/' + encodeURIComponent(this._previewJob.id), {}, context);
			this._previewJob = response.job;
			if ( this._previewJob.status === 'ready' && this._previewJob.revisionUuid ) {
				this._stageData.revisionSummary = await this._request('/revisions/' + encodeURIComponent(this._previewJob.revisionUuid), {}, context);
				this._stageData.revisions = await this._request('/revisions', {}, context);
			}
			if ( ['queued', 'running'].includes(this._previewJob.status) ) this._schedulePreviewPoll();
			else this._stopPreviewPolling();
			if ( render && this._stage === 'publish' ) this._renderStage();
		} catch (error) {
			if (!context.isCurrent()) return;
			this._stopPreviewPolling();
			if ( render ) this._showError(error, t('publication.publish.errorStatus'));
		} finally { if (this._previewRefresh === refresh) this._previewRefresh = null; }
	}

	_schedulePreviewPoll() {
		this._stopPreviewPolling();
		if ( this._stage !== 'publish' || !['queued', 'running'].includes(this._previewJob?.status) ) return;
		const context = this._context();
		this._previewPollTimer = window.setTimeout(() => { if (context.isCurrent()) void this._refreshPreviewJob(); }, 1500);
	}

	_stopPreviewPolling() {
		if ( this._previewPollTimer !== null ) window.clearTimeout(this._previewPollTimer);
		this._previewPollTimer = null;
	}

	async _cancelPreview() {
		if ( this._busy || !this._previewJob?.id ) return;
		this._previewEpoch = (this._previewEpoch || 0) + 1;
		const release = this._beginBusy(t('publication.saving'));
		try {
			let response = await this._request('/preview-jobs/' + encodeURIComponent(this._previewJob.id), {method: 'DELETE'});
			this._previewJob = response.job;
			this._stopPreviewPolling();
			this._renderStage();
		} catch (error) { this._showError(error, t('publication.publish.errorCancel')); }
		finally { release(); }
	}

	async _publishRevision(summary) {
		if (this._busy) return;
		if ( !await this._confirm(t('publication.publish.action'), t('publication.publish.confirm')) ) return;
		const release = this._beginBusy(t('publication.publish.publishing'));
		try {
			await this._request('/revisions/' + encodeURIComponent(summary.revisionUuid) + '/publish', {
				method: 'POST', payload: {expectedRevisionDigest: summary.revisionDigest}
			});
			this._stageData.revisionSummary = await this._request('/revisions/' + encodeURIComponent(summary.revisionUuid));
			this._stageData.revisions = await this._request('/revisions');
			this._renderStage();
		} catch (error) { this._showError(error, t('publication.publish.errorPublish')); }
		finally { release(); }
	}

	async _withdrawRevision(revision) {
		if (this._busy) return;
		if ( !await this._confirm(t('publication.publish.withdraw'), t('publication.publish.withdrawConfirm')) ) return;
		const release = this._beginBusy(t('publication.publish.withdrawing'));
		try {
			await this._request('/revisions/' + encodeURIComponent(revision.revisionUuid) + '/withdraw', {
				method: 'POST', payload: {expectedRevisionDigest: revision.revisionDigest, reasonCategory: 'EDITORIAL'}
			});
			this._stageData.revisions = await this._request('/revisions');
			if ( this._stageData.revisionSummary?.revisionUuid === revision.revisionUuid ) this._stageData.revisionSummary = null;
			this._renderStage();
		} catch (error) { this._showError(error, t('publication.publish.errorWithdraw')); }
		finally { release(); }
	}

	async _openRevision(revision) {
		let popup = window.open('about:blank', '_blank');
		if ( popup ) popup.opener = null;
		try {
			let summary = await this._request('/revisions/' + encodeURIComponent(revision.revisionUuid));
			let url = this._previewUrl(summary.manifestId);
			if ( popup ) popup.location.replace(url); else window.open(url, '_blank', 'noopener');
		} catch (error) {
			if ( popup ) popup.close();
			this._showError(error, t('publication.publish.errorOpen'));
		}
	}

	_openPreview(manifestId) {
		if ( manifestId ) window.open(this._previewUrl(manifestId), '_blank', 'noopener');
	}

	_previewUrl(manifestId) {
		return '/app/iiif-viewer/index.html?manifest=' + encodeURIComponent(manifestId);
	}

	_copyButton(value, labelKey, compact=false) {
		let button = $('<button type="button"></button>').addClass(compact ? 'btn btn-sm btn-outline-light' : 'btn btn-outline-light').text(t(labelKey));
		button.prop('disabled', !value).on('click', () => void this._copyText(value));
		return button;
	}

	async _copyText(value) {
		try {
			if ( navigator.clipboard?.writeText ) await navigator.clipboard.writeText(value);
			else {
				let input = $('<textarea class="visually-hidden"></textarea>').val(value).appendTo(document.body);
				input[0].select();
				if ( !document.execCommand('copy') ) throw new Error('copy failed');
				input.remove();
			}
			this._announce(t('publication.publish.copied'));
		} catch (error) { this._showError(error, t('publication.publish.errorCopy')); }
	}

	_formatTimestamp(value) {
		if ( typeof value === 'number' ) return formatUILocaleDate(new Date(value).toISOString());
		return value ? formatUILocaleDate(value) : '';
	}

	_issueMessage(issue) {
		let key = 'publication.issue.' + String(issue?.code || '').toLowerCase();
		let translated = t(key, {count: issue?.count || 0});
		return translated === key ? t('publication.issue.source_problem') : translated;
	}

	_issueStage(issue) {
		let code = String(issue?.code || '');
		if ( code.includes('LABEL') ) return 'content';
		if ( code.includes('DEPENDENCY') || code.includes('TAG') || code.includes('LINK') ) return 'content';
		if ( code.includes('RIGHTS') || code.includes('PROVIDER') || code.includes('HOMEPAGE') ) return 'rights';
		return 'content';
	}

	async _discard() {
		let uuid = this._publication.publicationUuid;
		if ( !await this._confirm(t('publication.discard'), t('publication.discardConfirm', {uuid})) ) return;
		let result = await this._mutation('/discard', 'POST', {confirmation: uuid});
		if ( result ) { this._resetContext(); this._publication = null; await this.reloadIndex(); this._render(); }
	}

	async _refreshPublication() {
		if ( this._busy || !this._publication ) return;
		if (this.hasChanges() && !await this._confirm(t('publication.conflict.refresh'), t('publication.unsaved.reload'))) return;
		const context = this._context();
		const release = this._beginBusy(t('publication.loading'));
		let uuid = this._publication.publicationUuid;
		try {
			this._publication = await context.run(() => this._getEditorRuntime().manager.getPublicationDraft(this._project, uuid));
			this._stageData = {};
			this._conflict = null;
			this._renderEditor();
			await this._loadStage();
		} catch (error) { this._showError(error, t('publication.error.open')); }
		finally { release(); }
	}

	_renderConflict() {
		this._ui.conflict.empty().prop('hidden', !this._conflict);
		if ( !this._conflict ) return;
		this._ui.conflict.append($('<strong></strong>').text(t('publication.conflict.title')));
		this._ui.conflict.append($('<p></p>').text(t('publication.conflict.note', {submitted: this._conflict.submittedDraftVersion ?? '?', current: this._conflict.currentDraftVersion ?? '?'})));
		let refresh = $('<button type="button" class="btn btn-sm btn-warning"></button>').text(t('publication.conflict.refresh'));
		refresh.on('click', () => void this._refreshPublication());
		this._ui.conflict.append(refresh);
	}

	_pager(pageData, handler) {
		let pager = $('<nav class="publication-editor-pager"></nav>').attr('aria-label', t('publication.pagination'));
		let previous = $('<button type="button" class="btn btn-sm btn-outline-light"><i class="fas fa-chevron-left"></i></button>').attr('aria-label', t('publication.page.previous')).prop('disabled', !pageData || pageData.page <= 1);
		let next = $('<button type="button" class="btn btn-sm btn-outline-light"><i class="fas fa-chevron-right"></i></button>').attr('aria-label', t('publication.page.next')).prop('disabled', !pageData?.hasMore);
		previous.on('click', () => handler(pageData.page - 1));
		next.on('click', () => handler(pageData.page + 1));
		pager.append(previous, $('<span></span>').text(t('publication.page', {page: pageData?.page || 1, total: pageData?.total || 0})), next);
		return pager;
	}

	async _confirm(title, message) {
		let editor = this._getEditorRuntime();
		const context = this._context();
		if ( editor?.gui?.displayUserYesNoDialog ) return !!(await editor.gui.displayUserYesNoDialog(title, message)) && context.isCurrent() && !this._busy;
		return false;
	}

	_showError(error, fallback) {
		if (error?.code === 'YENDA_REQUEST_CONTEXT_CHANGED') return;
		const conflict = publicationConflict(error);
		if (conflict) { this._conflict = conflict; this._renderConflict(); return; }
		let reason = safeReasonCode(error);
		this._ui.alert.empty().text(fallback + ' (' + reason + ')').attr('tabindex', '-1').prop('hidden', false).trigger('focus');
		this._announce(fallback);
	}

	_clearError() { this._ui.alert.empty().removeAttr('tabindex').prop('hidden', true); }

	_announce(message, busy=false) {
		this._busyAnnouncement = busy ? message : null;
		this._ui.status.text(message || '');
	}

	_setBusy(busy, message='') {
		this._busy = !!busy;
		this._ui.element.attr('aria-busy', this._busy ? 'true' : 'false');
		this._ui.element.find('button, input, textarea, select').each((index, node) => {
			let control = $(node);
			if ( this._busy ) {
				if (control.data('publication-disabled-before-busy') === undefined) control.data('publication-disabled-before-busy', control.prop('disabled'));
				control.prop('disabled', true);
			} else {
				if (control.data('publication-disabled-before-busy') !== undefined) control.prop('disabled', control.data('publication-disabled-before-busy') === true);
				control.removeData('publication-disabled-before-busy');
			}
		});
		if ( message ) this._announce(message, true);
		else if (!this._busy && this._busyAnnouncement != null) this._announce('');
	}

	_setStageLoading(loading) {
		this._stageLoading = !!loading;
		this._ui.stage.attr('aria-busy', loading ? 'true' : 'false');
		if ( loading ) this._announce(t('publication.loading'), true);
	}

	_isAvailable() {
		let editor = this._getEditorRuntime();
		return !!(this._project && editor?.system?.publicationEnabled && editor?.manager?.canAdministrateProject?.());
	}

	_isVisible() { return this._ui.element.is(':visible'); }
}
