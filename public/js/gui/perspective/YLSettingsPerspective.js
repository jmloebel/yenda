import YendaPerspective from './YendaPerspective.js';
import YLMessageTypes from '../../events/YLMessageTypes.js';
import MetadataHelper from '../../util/MetadataHelper.js';
import YLPreferenceSettingsPanel from '../settings/YLPreferenceSettingsPanel.js';
import YLExportSettingsPanel from '../settings/YLExportSettingsPanel.js';
import YLProjectSettingsPanel from '../settings/YLProjectSettingsPanel.js';
import YLProjectUsersSettingsPanel from '../settings/YLProjectUsersSettingsPanel.js';
import YLPublicationSettingsPanel from '../settings/YLPublicationSettingsPanel.js';
import YLTemplateSettingsPanel from '../settings/YLTemplateSettingsPanel.js';
import YLResearchAssistanceSettingsPanel from '../settings/YLResearchAssistanceSettingsPanel.js';
import {t} from '../../util/Localization.js';

/**
 * @author Jens-Martin Loebel
 */
export default class YLSettingsPerspective extends YendaPerspective {
	constructor() {
		super('settings');
		this._project = null;
		this._activeSection = 'project';
		this._sections = [
			{id: 'project', labelKey: 'settings.section.project', icon: 'fas fa-folder-open', enabled: true},
			{id: 'templates', labelKey: 'settings.section.templates', icon: 'fas fa-table', enabled: false},
			{id: 'preferences', labelKey: 'settings.section.preferences', icon: 'fas fa-swatchbook', enabled: false},
			{id: 'exports', labelKey: 'settings.section.exports', icon: 'fas fa-file-export', enabled: false},
			{id: 'publications', labelKey: 'settings.section.publications', icon: 'fas fa-book-open', enabled: false},
			{id: 'assistance', labelKey: 'settings.section.assistance', icon: 'fas fa-wand-magic-sparkles', enabled: false},
			{id: 'users', labelKey: 'settings.section.users', icon: 'fas fa-users-cog', enabled: false}
		];
		
		this.initPerspective();
	}

	_getEditorRuntime() {
		return (typeof YLEditor !== 'undefined') ? YLEditor : null;
	}
	
	initPerspective() {
		this._ui = {};
		this._ui.template = '<div class="yleditor-perspective yleditor-settingspane invisible"><div class="settings-dashboard container-fluid"><div class="settings-shell"><aside class="settings-sidebar"><section class="settings-summary-card"><h1 class="settings-title">Projekteinstellungen</h1><div class="settings-project"></div></section><nav class="settings-nav"></nav><div class="settings-context-host"></div></aside><section class="settings-detail"><div class="settings-section-host"></div></section></div></div></div>';
		this._ui.element = $(this._ui.template);
		this._ui.projectLabel = this._ui.element.find('.settings-project');
		this._ui.nav = this._ui.element.find('.settings-nav');
		this._ui.contextHost = this._ui.element.find('.settings-context-host');
		this._ui.sectionHost = this._ui.element.find('.settings-section-host');
		this._ui.buttonTemplate = '<button class="'+this._name+'-tab yendaui-tab btn btn-sm btn-dark"><i class="fas fa-cog"></i></button>';
		this._ui.button = $(this._ui.buttonTemplate);
		this._ui.button.attr('title', 'Projekteinstellungen');

		this._projectSettingsPanel = new YLProjectSettingsPanel({
			projectUpdatedHandler: (project) => this._updateProjectSummary(project)
		});
		this._templateSettingsPanel = new YLTemplateSettingsPanel();
		this._preferenceSettingsPanel = new YLPreferenceSettingsPanel();
		this._exportSettingsPanel = new YLExportSettingsPanel();
		this._publicationSettingsPanel = new YLPublicationSettingsPanel();
		this._researchAssistanceSettingsPanel = new YLResearchAssistanceSettingsPanel();
		this._projectUsersSettingsPanel = new YLProjectUsersSettingsPanel();
		let projectContextCard = this._projectSettingsPanel.element.find('.project-settings-overview').first().detach();
		if ( projectContextCard.length > 0 ) this._ui.contextHost.append(projectContextCard);
		this._syncSectionAvailability();
		this._renderNavigation();
		this._showSection(this._activeSection);
		this._updateProjectSummary(null);
		this.updateLanguage();
	}

	setProject(project) {
		this._project = project || null;
		this._projectSettingsPanel.setProject(this._project);
		this._templateSettingsPanel.setProject(this._project);
		this._preferenceSettingsPanel.setProject(this._project);
		this._exportSettingsPanel.setProject(this._project);
		this._publicationSettingsPanel.setProject(this._project);
		this._researchAssistanceSettingsPanel.setProject(this._project);
		this._projectUsersSettingsPanel.setProject(this._project);
		this._syncSectionAvailability();
		this._showSection(this._activeSection);
		this._updateProjectSummary(this._project);
	}

	refreshProjectState() {
		this._syncSectionAvailability();
		this._renderNavigation();
		this._updateProjectSummary(this._project);
		if ( this._projectSettingsPanel && typeof this._projectSettingsPanel.refreshRuntimeState === 'function' ) this._projectSettingsPanel.refreshRuntimeState();
		if ( this._templateSettingsPanel && typeof this._templateSettingsPanel.refreshRuntimeState === 'function' ) this._templateSettingsPanel.refreshRuntimeState();
		if ( this._preferenceSettingsPanel && typeof this._preferenceSettingsPanel.refreshRuntimeState === 'function' ) this._preferenceSettingsPanel.refreshRuntimeState();
		if ( this._exportSettingsPanel && typeof this._exportSettingsPanel.refreshRuntimeState === 'function' ) this._exportSettingsPanel.refreshRuntimeState();
		if ( this._publicationSettingsPanel && typeof this._publicationSettingsPanel.refreshRuntimeState === 'function' ) this._publicationSettingsPanel.refreshRuntimeState();
		if ( this._researchAssistanceSettingsPanel && typeof this._researchAssistanceSettingsPanel.refreshRuntimeState === 'function' ) this._researchAssistanceSettingsPanel.refreshRuntimeState();
		if ( this._projectUsersSettingsPanel && typeof this._projectUsersSettingsPanel.refreshRuntimeState === 'function' ) this._projectUsersSettingsPanel.refreshRuntimeState();
	}

	updateLanguage() {
		this._ui.element.find('.settings-title').text(t('settings.title'));
		this._ui.button.attr({title: t('shell.settings'), 'aria-label': t('shell.settings')});
		for ( let panel of [
			this._projectSettingsPanel,
			this._templateSettingsPanel,
			this._preferenceSettingsPanel,
			this._exportSettingsPanel,
			this._publicationSettingsPanel,
			this._researchAssistanceSettingsPanel,
			this._projectUsersSettingsPanel
		] ) {
			if ( panel && typeof panel.updateLanguage === 'function' ) panel.updateLanguage();
		}
		this._renderNavigation();
		this._updateProjectSummary(this._project);
	}

	receiveMessage(message, base) {
		switch (message) {
		case YLMessageTypes.PROJECT_USERS_CHANGED:
			if ( this._projectUsersSettingsPanel && typeof this._projectUsersSettingsPanel.handleMessage === 'function' ) this._projectUsersSettingsPanel.handleMessage(message, base);
			this.refreshProjectState();
			return;
		case YLMessageTypes.PREFERENCE_MODIFIED:
		case YLMessageTypes.LANGUAGE_ADDED:
		case YLMessageTypes.LANGUAGE_REMOVED:
		case YLMessageTypes.DEFAULT_LANGUAGE_CHANGED:
			if ( this._exportSettingsPanel && typeof this._exportSettingsPanel.markStale === 'function' ) this._exportSettingsPanel.markStale();
			if ( this._activeSection === 'exports' && this._exportSettingsPanel && typeof this._exportSettingsPanel.reloadIfVisible === 'function' ) void this._exportSettingsPanel.reloadIfVisible();
			this.refreshProjectState();
			return;
		case YLMessageTypes.ENTITY_CHANGED:
		case YLMessageTypes.CHILD_ADDED:
		case YLMessageTypes.CHILD_REMOVED:
		case YLMessageTypes.CONTENT_MOVED_TO_TRASH:
			if ( this._projectSettingsPanel && typeof this._projectSettingsPanel.handleMessage === 'function' ) void this._projectSettingsPanel.handleMessage(message, base);
			if ( this._exportSettingsPanel && typeof this._exportSettingsPanel.markStale === 'function' ) this._exportSettingsPanel.markStale();
			if ( this._activeSection === 'exports' && this._exportSettingsPanel && typeof this._exportSettingsPanel.reloadIfVisible === 'function' ) void this._exportSettingsPanel.reloadIfVisible();
			return;
		default:
			return;
		}
	}

	async prepareProjectSwitch(nextProject) {
		if ( !this._project || !nextProject || this._project.id === nextProject.id ) return true;
		return this.confirmPendingChanges();
	}

	async requestClose() {
		return this.confirmPendingChanges();
	}

	hasChanges() {
		return [this._projectSettingsPanel, this._templateSettingsPanel, this._publicationSettingsPanel].some((panel) => (
			panel && typeof panel.hasChanges === 'function' && panel.hasChanges()
		));
	}

	hasUnsavedChanges() {
		return this.hasChanges() || [this._projectSettingsPanel, this._templateSettingsPanel, this._preferenceSettingsPanel, this._publicationSettingsPanel].some(panel => (
			panel && typeof panel.hasPendingChanges === 'function' && panel.hasPendingChanges()
		));
	}

	async confirmPendingChanges() {
		for ( let panel of [this._projectSettingsPanel, this._templateSettingsPanel, this._preferenceSettingsPanel, this._publicationSettingsPanel] ) {
			if ( panel && typeof panel.waitForPendingChanges === 'function' ) await panel.waitForPendingChanges();
		}
		if ( !this.hasChanges() ) return true;

		let editor = this._getEditorRuntime();
		if ( !editor || !editor.gui || typeof editor.gui.displayUserChoiceDialog !== 'function' ) return false;
		let choice = await editor.gui.displayUserChoiceDialog(t('settings.unsavedTitle'), t('settings.unsavedQuestion'));
		if ( choice === 1 ) return this.saveChanges();
		if ( choice === 0 ) {
			this.resetChanges();
			return true;
		}
		return false;
	}

	async saveChanges() {
		for ( let panel of [this._projectSettingsPanel, this._templateSettingsPanel, this._publicationSettingsPanel] ) {
			if ( !panel || typeof panel.hasChanges !== 'function' || !panel.hasChanges() ) continue;
			if ( typeof panel.saveChanges !== 'function' || !await panel.saveChanges() ) return false;
		}
		return true;
	}

	resetChanges() {
		for ( let panel of [this._projectSettingsPanel, this._templateSettingsPanel, this._publicationSettingsPanel] ) {
			if ( panel && typeof panel.resetChanges === 'function' ) panel.resetChanges();
		}
	}

	becameVisible() {
		let editor = this._getEditorRuntime();
		if ( !this._project && editor && editor.manager && editor.manager.state >= editor.manager.IN_PROJECT ) this.setProject(editor.manager.getProject());
		this.refreshProjectState();
	}

	showSection(sectionID) {
		let section = this._sections.find((entry) => entry.id === sectionID && entry.enabled);
		if ( !section ) return false;
		this._showSection(section.id);
		return true;
	}

	showImportSettings() {
		if ( !this.showSection('exports') ) return false;
		return this._exportSettingsPanel && typeof this._exportSettingsPanel.focusImportSelection === 'function'
			? this._exportSettingsPanel.focusImportSelection()
			: false;
	}

	showPreviewSettings() {
		let preferredSectionIDs = ['publication', 'exports', 'project'];
		for ( let sectionID of preferredSectionIDs ) {
			if ( this.showSection(sectionID) ) return sectionID;
		}
		return null;
	}

	_renderNavigation() {
		this._ui.nav.empty();
		for ( let section of this._sections ) {
			let button = $('<button type="button" class="settings-nav-item btn btn-dark"></button>');
			button.attr('data-section', section.id);
			button.prop('disabled', !section.enabled);
			button.append($('<i></i>').addClass(section.icon));
			button.append($('<span></span>').text(t(section.labelKey)));
			if ( section.id === this._activeSection ) button.addClass('active');
			button.on('click', () => {
				if ( !section.enabled ) return;
				this.showSection(section.id);
			});
			this._ui.nav.append(button);
		}
	}

	_showSection(sectionID) {
		let section = this._sections.find((entry) => entry.id === sectionID && entry.enabled);
		if ( !section ) return;
		this._activeSection = section.id;
		this._renderNavigation();
		let panel = null;
		if ( section.id === 'project' ) panel = this._projectSettingsPanel.element;
		if ( section.id === 'templates' ) panel = this._templateSettingsPanel.element;
		if ( section.id === 'preferences' ) panel = this._preferenceSettingsPanel.element;
		if ( section.id === 'exports' ) panel = this._exportSettingsPanel.element;
		if ( section.id === 'publications' ) panel = this._publicationSettingsPanel.element;
		if ( section.id === 'assistance' ) panel = this._researchAssistanceSettingsPanel.element;
		if ( section.id === 'users' ) panel = this._projectUsersSettingsPanel.element;
		this._mountSectionPanel(panel);
		if ( section.id === 'exports' && this._exportSettingsPanel && typeof this._exportSettingsPanel.reloadIfVisible === 'function' ) void this._exportSettingsPanel.reloadIfVisible();
		if ( section.id === 'publications' && this._publicationSettingsPanel && typeof this._publicationSettingsPanel.refreshRuntimeState === 'function' ) this._publicationSettingsPanel.refreshRuntimeState();
	}

	_mountSectionPanel(panel) {
		// These are long-lived panel instances. jQuery.empty() destroys the event
		// handlers of removed descendants, leaving reinserted Settings controls
		// inert after a project or section change. detach() preserves their state
		// and event data for the next mount.
		this._ui.sectionHost.children().detach();
		if ( panel ) this._ui.sectionHost.append(panel);
	}

	_syncSectionAvailability() {
		let hasProject = !!this._project;
		let editor = this._getEditorRuntime();
		let canAdmin = !!(hasProject && editor && editor.manager && typeof editor.manager.canAdministrateProject === 'function' && editor.manager.canAdministrateProject());
		let publicationEnabled = !!(editor && editor.system && editor.system.publicationEnabled === true);
		let assistanceEnabled = !!(editor && editor.system && editor.system.researchAssistanceEnabled === true);
		for ( let section of this._sections ) {
			if ( section.id === 'project' ) section.enabled = true;
			if ( section.id === 'templates' ) section.enabled = hasProject;
			if ( section.id === 'preferences' ) section.enabled = hasProject;
			if ( section.id === 'exports' ) section.enabled = hasProject;
			if ( section.id === 'publications' ) section.enabled = hasProject && canAdmin && publicationEnabled;
			if ( section.id === 'assistance' ) section.enabled = hasProject && canAdmin && assistanceEnabled;
			if ( section.id === 'users' ) section.enabled = hasProject && canAdmin;
		}
		if ( !this._sections.some((section) => section.id === this._activeSection && section.enabled) ) this._activeSection = 'project';
	}

	_updateProjectSummary(project) {
		if ( !project ) {
			this._ui.projectLabel.text(t('common.noActiveProject'));
			return;
		}
		this._ui.projectLabel.text(MetadataHelper.getProjectTitle(project));
	}

}
