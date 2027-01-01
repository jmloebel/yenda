import YendaPerspective from './YendaPerspective.js';
import MetadataHelper from '../../util/MetadataHelper.js';
import {getUILocale, t, tp} from '../../util/Localization.js';

/**
 * @author Jens-Martin Loebel
 */
export default class YLProjectsPerspective extends YendaPerspective {
	constructor() {
		super('projects');
		this._projects = [];
		this._selectedProjectId = null;
		this._currentProjectId = null;
		this._currentUser = null;
		this._projectRoles = new Map();
		this._busy = false;
		this._loadErrorStatus = null;
		this._projectSelectionHandler = null;
		this._gettingStartedHandler = null;
		this._refreshHandler = null;
		
		this.initPerspective();
	}

	setProjectSelectionHandler(handler) {
		this._projectSelectionHandler = handler;
	}

	setGettingStartedHandler(handler) {
		this._gettingStartedHandler = typeof handler === 'function' ? handler : null;
		this._renderProjects();
	}

	setRefreshHandler(handler) {
		this._refreshHandler = handler;
	}

	setProjects(projects=[], currentProject=null, currentUser=null, projectRoles=new Map()) {
		this._loadErrorStatus = null;
		this._projects = Array.isArray(projects) ? projects.slice() : [];
		this._currentProjectId = currentProject ? currentProject.id : null;
		this._currentUser = currentUser || null;
		this._projectRoles = projectRoles instanceof Map ? new Map(projectRoles) : new Map(Object.entries(projectRoles || {}));
		if ( this._projects.length === 0 ) this._selectedProjectId = null;
		else if ( this._currentProjectId != null ) this._selectedProjectId = this._currentProjectId;
		else if ( !this._projects.find((project) => project.id === this._selectedProjectId) ) this._selectedProjectId = this._projects[0].id;
		this._renderProjects();
	}

	setLoadError(error=null, currentUser=null) {
		let status = Number(error && error.status);
		this._loadErrorStatus = Number.isFinite(status) && status > 0 ? status : 0;
		if ( currentUser ) this._currentUser = currentUser;
		this._renderProjects();
	}

	setSelectedProject(projectOrId) {
		let projectID = projectOrId;
		if ( projectOrId && typeof projectOrId === 'object' ) projectID = projectOrId.id;
		this._selectedProjectId = projectID;
		this._renderProjects();
	}

	setProjectRole(projectOrId, role) {
		let projectID = projectOrId;
		if ( projectOrId && typeof projectOrId === 'object' ) projectID = projectOrId.id;
		projectID = Number(projectID);
		if ( !Number.isFinite(projectID) ) return false;
		this._projectRoles.set(projectID, role || null);
		this._renderProjects();
		return true;
	}

	setBusy(busy, message='') {
		this._busy = !!busy;
		this._ui.element.toggleClass('busy', this._busy);
		this._ui.refreshButton.prop('disabled', this._busy);
		this._ui.busyNotice.text(message || '');
		this._ui.cards.find('.project-open-button, .project-getting-started-button').prop('disabled', this._busy);
		this._ui.cards.find('.project-card').attr('aria-disabled', this._busy ? 'true' : 'false');
		this._ui.empty.find('.projects-retry-button').prop('disabled', this._busy);
	}

	getSelectedProject() {
		return this._findProjectByID(this._selectedProjectId);
	}
	
	initPerspective() {
		this._ui = {};
		this._ui.template = `<div class="yleditor-perspective yleditor-projectspane invisible">
			<div class="projects-dashboard container-fluid">
				<div class="row g-0 align-items-start projects-hero-row">
					<div class="col-12 col-xl-8 pe-xl-3 mb-3 mb-xl-0">
						<section class="projects-hero-card">
							<div class="projects-kicker">Legacy-Projektwahl</div>
							<h1 class="projects-title">Meine Projekte</h1>
							<p class="projects-subtitle">Wählen Sie den aktiven Projektkontext aus, bevor Sie Editoren und Vorschau öffnen.</p>
							<div class="projects-current-user"></div>
						</section>
					</div>
					<div class="col-12 col-xl-4 ps-xl-3">
						<section class="projects-status-card">
							<div class="projects-status-headline">Projektkontext</div>
							<div class="projects-status-text">Die Karte markiert das aktuell geöffnete Projekt. Ein Wechsel schließt offene projektgebundene Fenster kontrolliert.</div>
							<button type="button" class="btn btn-sm btn-outline-light projects-refresh-button"><i class="fas fa-sync-alt"></i> Projekte neu laden</button>
							<div class="projects-busy-notice"></div>
						</section>
					</div>
				</div>
				<div class="projects-empty alert alert-light invisible" role="alert"></div>
				<div class="projects-grid" role="list" aria-label="Verfügbare Projekte"></div>
			</div>
		</div>`;
		this._ui.element = $(this._ui.template);
		this._ui.cards = this._ui.element.find('.projects-grid');
		this._ui.currentUser = this._ui.element.find('.projects-current-user');
		this._ui.refreshButton = this._ui.element.find('.projects-refresh-button');
		this._ui.busyNotice = this._ui.element.find('.projects-busy-notice');
		this._ui.empty = this._ui.element.find('.projects-empty');
		this._ui.buttonTemplate = '<button class="'+this._name+'-tab yendaui-tab mb-2 btn btn-sm btn-dark"><i class="fas fa-project-diagram"></i></button>';
		this._ui.button = $(this._ui.buttonTemplate);
		this._ui.button.attr('title', 'Meine Projekte');

		let perspective = this;
		this._ui.refreshButton.on('click', function() {
			if ( perspective._busy || typeof perspective._refreshHandler !== 'function' ) return;
			perspective._refreshHandler();
		});
		this._ui.cards.on('click', '.project-card', function() {
			if ( perspective._busy ) return;
			let project = perspective._resolveProject($(this));
			if ( !project ) return;
			perspective.setSelectedProject(project.id);
		});
		this._ui.cards.on('dblclick', '.project-card', function() {
			if ( perspective._busy ) return;
			let project = perspective._resolveProject($(this));
			if ( project ) perspective._openProject(project);
		});
		this._ui.cards.on('click', '.project-open-button', function(event) {
			event.preventDefault();
			event.stopPropagation();
			if ( perspective._busy ) return;
			let project = perspective._resolveProject($(this).closest('.project-card'));
			if ( project ) perspective._openProject(project);
		});
		this._ui.cards.on('click', '.project-getting-started-button', function(event) {
			event.preventDefault();
			event.stopPropagation();
			if ( perspective._busy || typeof perspective._gettingStartedHandler !== 'function' ) return;
			let project = perspective._resolveProject($(this).closest('.project-card'));
			if ( project ) perspective._gettingStartedHandler(project);
		});
		this._ui.cards.on('keydown', '.project-card', function(event) {
			if ( perspective._busy || $(event.target).is('button') ) return;
			let project = perspective._resolveProject($(this));
			if ( !project ) return;
			if ( event.key === 'Enter' ) {
				event.preventDefault();
				perspective._openProject(project);
			}
			if ( event.key === ' ' ) {
				event.preventDefault();
				perspective.setSelectedProject(project.id);
			}
		});
		this._ui.empty.on('click', '.projects-retry-button', function() {
			if ( perspective._busy || typeof perspective._refreshHandler !== 'function' ) return;
			perspective._refreshHandler();
		});

		this.updateLanguage();
	}

	updateLanguage() {
		this._ui.element.find('.projects-kicker').text(t('projects.kicker'));
		this._ui.element.find('.projects-title').text(t('projects.title'));
		this._ui.element.find('.projects-subtitle').text(t('projects.subtitle'));
		this._ui.element.find('.projects-status-headline').text(t('projects.context'));
		this._ui.element.find('.projects-status-text').text(t('projects.contextHelp'));
		this._ui.refreshButton.html('<i class="fas fa-sync-alt" aria-hidden="true"></i> ' + t('projects.reload'));
		this._ui.cards.attr('aria-label', t('projects.availableAria'));
		this._ui.button.attr({title: t('shell.projects'), 'aria-label': t('shell.projects')});
		this._renderProjects();
	}

	_resolveProject(element) {
		let projectID = Number($(element).attr('data-project-id'));
		return this._findProjectByID(projectID);
	}

	_openProject(project) {
		if ( typeof this._projectSelectionHandler === 'function' ) this._projectSelectionHandler(project);
	}

	_findProjectByID(projectID) {
		if ( !Number.isFinite(projectID) ) return null;
		return this._projects.find((project) => project.id === projectID) || null;
	}

	_getUserDisplayName() {
		if ( !this._currentUser ) return t('common.notSignedIn');
		let nameParts = [];
		if ( this._currentUser.firstName ) nameParts.push(this._currentUser.firstName);
		if ( this._currentUser.lastName ) nameParts.push(this._currentUser.lastName);
		if ( nameParts.length > 0 ) return nameParts.join(' ');
		return this._currentUser.userName || this._currentUser.email || t('common.user');
	}

	_formatStorage(value) {
		if ( !Number.isFinite(value) || value < 0 ) return 'unbekannt';
		let units = ['B', 'KB', 'MB', 'GB', 'TB'];
		let size = value;
		let unit = units[0];
		for ( let nextUnit of units ) {
			unit = nextUnit;
			if ( size < 1024 || unit === units[units.length - 1] ) break;
			size = size / 1024;
		}
		let decimals = size >= 10 || unit === 'B' ? 0 : 1;
		return new Intl.NumberFormat(getUILocale() === 'en' ? 'en-GB' : 'de-DE', {
			minimumFractionDigits: decimals,
			maximumFractionDigits: decimals
		}).format(size)+' '+unit;
	}

	_getStorageLabel(project) {
		let used = this._formatStorage(project.used);
		if ( !Number.isFinite(project.quota) || project.quota <= 0 ) return t('projects.storage', {used});
		return t('projects.storageQuota', {used, quota: this._formatStorage(project.quota)});
	}

	_getQuotaUsagePercent(project) {
		if ( !Number.isFinite(project.quota) || project.quota <= 0 || !Number.isFinite(project.used) || project.used < 0 ) return null;
		if ( project.quota === 0 ) return null;
		let percent = (project.used / project.quota) * 100;
		return Math.max(0, Math.min(100, percent));
	}

	_getRoleBadge(project) {
		let role = this._projectRoles.has(project.id) ? this._projectRoles.get(project.id) : null;
		let badge = $('<span class="badge project-role-badge"></span>');
		let normalizedRole = role || 'UNBEKANNT';
		let label = normalizedRole;
		switch (normalizedRole) {
		case 'ADMIN':
			badge.addClass('role-admin');
			label = t('projects.role.admin');
			break;
		case 'USER':
			badge.addClass('role-user');
			label = t('projects.role.user');
			break;
		case 'GUEST':
			badge.addClass('role-guest');
			label = t('projects.role.guest');
			break;
		default:
			badge.addClass('role-unknown');
			label = t('projects.role.unknown');
			break;
		}
		badge.text(label);
		return badge;
	}

	_getLanguageBadges(project) {
		let badges = $('<div class="project-language-badges"></div>');
		let languages = Array.isArray(project.languages) ? project.languages : [];
		for ( let language of languages ) {
			let badge = $('<span class="badge project-language-badge"></span>');
			badge.text(language.languageId || '-');
			if ( project.defLang && language.languageId === project.defLang.languageId ) badge.addClass('default-language');
			badges.append(badge);
		}
		if ( project.defLang && !languages.find((language) => language.languageId === project.defLang.languageId) ) {
			badges.append($('<span class="badge project-language-badge default-language"></span>').text(project.defLang.languageId));
		}
		return badges;
	}

	_renderProjects() {
		let projectCountLabel = this._loadErrorStatus !== null && this._projects.length === 0
			? t('projects.countUnavailable')
			: tp('projects.count', this._projects.length);
		this._ui.currentUser.empty()
			.append($('<span class="label"></span>').text(t('common.signedInAs')))
			.append($('<strong></strong>').text(this._getUserDisplayName()))
			.append($('<span class="project-count"></span>').text(projectCountLabel));
		this._ui.cards.empty();
		this._ui.empty.removeClass('alert-light alert-warning projects-load-error');

		if ( this._loadErrorStatus !== null ) {
			let detailKey = this._loadErrorStatus === 429 ? 'projects.loadRateLimited' : 'projects.loadFailed';
			let notice = $('<div class="projects-load-error-content"></div>')
				.append($('<i class="fas fa-exclamation-triangle" aria-hidden="true"></i>'))
				.append($('<div></div>')
					.append($('<strong></strong>').text(t('projects.loadFailedTitle')))
					.append($('<p></p>').text(t(detailKey))));
			let retry = $('<button type="button" class="btn btn-sm btn-outline-dark projects-retry-button"></button>')
				.html('<i class="fas fa-sync-alt" aria-hidden="true"></i> ' + t('common.retry'))
				.prop('disabled', this._busy);
			this._ui.empty.addClass('alert-warning projects-load-error').removeClass('invisible').empty()
				.append(notice)
				.append(retry);
			if ( this._projects.length === 0 ) return;
		} else if ( this._projects.length === 0 ) {
			this._ui.empty.addClass('alert-light').removeClass('invisible').text(t('projects.none'));
			return;
		} else {
			this._ui.empty.addClass('invisible').empty();
		}

		for ( let project of this._projects ) {
			let title = MetadataHelper.getProjectTitle(project);
			let isSelected = project.id === this._selectedProjectId;
			let isActive = project.id === this._currentProjectId;
			let usagePercent = this._getQuotaUsagePercent(project);
			let card = $('<article class="project-card"></article>');
			card.attr({
				'data-project-id': project.id,
				'role': 'listitem',
				'tabindex': '0',
				'aria-disabled': this._busy ? 'true' : 'false',
				'aria-current': isActive ? 'true' : 'false',
				'aria-label': t(isSelected && !isActive ? 'projects.aria.selected' : (isActive ? 'projects.aria.active' : 'projects.aria.available'), {title})
			});
			if ( isSelected ) card.addClass('selected');
			if ( isActive ) card.addClass('active');

			let statusBadge = $('<span class="project-status badge"></span>');
			statusBadge.addClass(isActive ? 'text-bg-success' : 'text-bg-light');
			statusBadge.text(t(isActive ? 'projects.status.active' : 'projects.status.available'));

			let header = $('<div class="project-card-header"></div>');
			header.append(statusBadge);
			header.append($('<span class="project-id"></span>').text('P'+project.id));

			let titleElement = $('<h2 class="project-card-title"></h2>').text(title);
			let meta = $('<div class="project-card-meta"></div>');
			let badgeRow = $('<div class="project-card-badges"></div>');
			badgeRow.append(this._getRoleBadge(project));
			badgeRow.append(this._getLanguageBadges(project));
			meta.append(badgeRow);
			meta.append($('<span class="project-storage-label"></span>').text(this._getStorageLabel(project)));
			if ( usagePercent != null ) {
				let progress = $('<div class="project-storage-progress" role="progressbar" aria-valuemin="0" aria-valuemax="100"><div class="project-storage-progress-bar"></div></div>');
				progress.attr('aria-valuenow', usagePercent.toFixed(1));
				progress.find('.project-storage-progress-bar').css('width', usagePercent+'%');
				meta.append(progress);
			}

			let actionRow = $('<div class="project-card-actions"></div>');
			if ( typeof this._gettingStartedHandler === 'function' ) {
				actionRow.append($('<button type="button" class="btn btn-sm btn-outline-secondary project-getting-started-button"></button>')
					.html('<i class="fas fa-compass" aria-hidden="true"></i> <span></span>')
					.find('span').text(t('projects.gettingStarted')).end()
					.prop('disabled', this._busy));
			}
			actionRow.append($('<button type="button" class="btn btn-sm btn-primary project-open-button"></button>').text(t(isActive ? 'projects.goTo' : 'projects.open')).prop('disabled', this._busy));

			card.append(header);
			card.append(titleElement);
			card.append(meta);
			card.append(actionRow);
			this._ui.cards.append(card);
		}
	}

}
