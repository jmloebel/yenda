import YLComponent from '../components/YLComponent.js';
import YLGroupBrowser from '../components/YLGroupBrowser.js';
import YLTagExplorer from '../components/YLTagExplorer.js';
import YLGenericMetadataEditor from '../components/YLGenericMetadataEditor.js';
import YLObjectEditor from '../components/YLObjectEditor.js';
import YLLayerEditor from '../components/YLLayerEditor.js';
import YLLightTableEditor from '../components/YLLightTableEditor.js';
import YLSearchModule from '../components/YLSearchModule.js';
import LoginDialog from './LoginDialog.js';
import AccountRecoveryDialog from './AccountRecoveryDialog.js';
import UILanguageSwitcher from './UILanguageSwitcher.js';
import YendaPerspective from './perspective/YendaPerspective.js';
import YLProjectsPerspective from './perspective/YLProjectsPerspective.js';
import YLEditPerspective from './perspective/YLEditPerspective.js';
import YLPreviewPerspective from './perspective/YLPreviewPerspective.js';
import YLSettingsPerspective from './perspective/YLSettingsPerspective.js';
import YLUserPerspective from './perspective/YLUserPerspective.js';
import YLObjectContentUI from './YLObjectContentUI.js';
import YLQuickInfoUI from './YLQuickInfoUI.js';
import YLQuickInfo from '../model/YLQuickInfo.js';
import YLText from '../model/YLText.js';
import YLURL from '../model/YLURL.js';
import YLGroup from '../model/YLGroup.js';
import YLObject from '../model/YLObject.js';
import YLView from '../model/YLView.js';
import YLLightTable from '../model/YLLightTable.js';
import YLProject from '../model/YLProject.js';
import YLMessageTypes, {normalizeYLMessageType} from '../events/YLMessageTypes.js';
import {getAuthenticationFailureMessage} from '../util/AuthenticationFeedback.js';
import {
	getLegacyNotificationEntity,
	getLegacyNotificationEntityTypeKey,
	getLegacyNotificationPresentation,
	synchronizeLegacyNotification
} from '../util/LegacyNotificationSync.js';
import MetadataHelper from '../util/MetadataHelper.js';
import {disposeToast, hideModal, showModal, showToast} from '../util/BootstrapComponents.js';
import {
	createEditWorkspaceSnapshot,
	getDefaultEditWorkspaceStorage,
	readEditWorkspaceSnapshot,
	writeEditWorkspaceSnapshot
} from '../util/EditWorkspacePersistence.js';
import ResearchNavigationStore, {getDefaultResearchNavigationStorage} from '../util/ResearchNavigationStore.js';
import {subscribeUILocale, t, tp} from '../util/Localization.js';
import YLOnboardingWizard, {isOnboardingCompleted} from './YLOnboardingWizard.js';
import YLFirstSessionHub from './YLFirstSessionHub.js';
import FullscreenController from './FullscreenController.js';
import {installDemoProject} from '../util/DemoProjectInstaller.js';

/**
 * @author Jens-Martin Loebel
 * Provides the HyperImage Client GUI
 */
export default class YLEditorGUI {


	constructor(options={}) {
		// init
		this._manager = null;
		this._components = []; // active Components
		this._ui = {
			frontComponent: null,
		};
		this._workspaceStorage = getDefaultEditWorkspaceStorage();
		this._workspaceSaveTimer = null;
		this._workspaceResizeTimer = null;
		this._workspacePersistencePaused = false;
		this._workspaceRestoring = false;
		this._workspaceRestoreRun = null;
		this._researchNavigation = new ResearchNavigationStore({storage: getDefaultResearchNavigationStorage()});
		this._projectContextGeneration = 0;
		this._projectActivationQueue = Promise.resolve();
		this._remoteNotificationQueue = Promise.resolve();
		this._isAuthenticated = false;
		this._selfHosting = options.selfHosting === true;
		this._fullscreenController = new FullscreenController({
			documentObject: document,
			targetElement: document.documentElement,
			onChange: () => this._updateFullscreenButton()
		});
		this._wizard = new YLOnboardingWizard({
			showPerspective: (name) => this.showPerspective(name),
			onPauseForProject: () => {
				let firstProject = this.getPerspective('projects').ui.find('.project-card').first();
				if ( firstProject.length > 0 ) firstProject.trigger('focus');
			}
		});

		// set initial GUI state
		this._initUI();
		this._firstSessionHub = new YLFirstSessionHub({
			storage: this._workspaceStorage,
			onStart: () => this._beginFirstProjectWork(),
			onImport: () => this._openFirstSessionImport(),
			onDemo: ({onProgress}) => this._installFirstSessionDemo(onProgress),
			onExploreGroups: () => this._exploreDemoGroups(),
			onExploreSearch: () => this.openSearch(),
			onExplorePreview: () => this.requestPerspectiveChange('preview')
		});

		// append to document
		$(document.body).append(this._ui.element);
		this._bindWorkspacePersistenceLifecycle();
		this._unsubscribeLocale = subscribeUILocale(() => this.updateLanguage());
		this.updateLanguage();

	}

	get ui() {
		return this._ui.element;
	}

	get researchNavigation() {
		return this._researchNavigation;
	}

	bindManager(manager) {
		this._manager = manager || null;
		this._ui.accountRecoveryDialog.bindManager(this._manager);
		if ( this._manager && typeof this._manager.setAuthenticationRecoveryHandler === 'function' ) {
			this._manager.setAuthenticationRecoveryHandler((failure) => this.requestReauthentication(failure));
		}
	}

	async _refreshAccountRecoveryCapability() {
		let available = false;
		try {
			let capability = this._manager && typeof this._manager.getAccountRecoveryCapability === 'function'
				? await this._manager.getAccountRecoveryCapability()
				: null;
			available = !!(capability && capability.available === true);
		} catch (_error) { available = false; }
		this.getLoginDialog().setRecoveryAvailable(available);
		return available;
	}

	async _refreshPasskeyCapability() {
		let available = false;
		try {
			let capability = this._manager && typeof this._manager.getPasskeyCapability === 'function'
				? await this._manager.getPasskeyCapability()
				: null;
			available = !!(capability && capability.available === true);
		} catch (_error) { available = false; }
		this.getLoginDialog().setPasskeyAvailable(available);
		return available;
	}

	showAccountRecoveryRequest(identifier='') {
		let loginUI = this.getLoginDialog().ui;
		loginUI.one('hidden.bs.modal', () => {
			this._ui.accountRecoveryDialog.displayRequest({
				identifier,
				onReturn: () => this.promptLogin(false)
			});
		});
		this.getLoginDialog().close();
	}

	showAccountRecoveryReset(token) {
		this._ui.accountRecoveryDialog.displayReset(token, {
			onReturn: () => {
				this.promptLogin(false);
			}
		});
	}

	updateLanguage() {
		this._ui.exitButton.attr({title: t('shell.logout'), 'aria-label': t('shell.logout')});
		this._ui.helpButton.attr({title: t('onboarding.replay'), 'aria-label': t('onboarding.replay')});
		this._ui.helppane.attr({'aria-label': t('shell.utilities')});
		this._updateFullscreenButton();
		this._ui.messageDialog.find('.dialog-cancel').attr('aria-label', t('shell.closeDialog'));
		this._updateLocalizedParticipant(this._ui.languageSwitcher);
		this._updateLocalizedParticipant(this._ui.loginDialog);
		this._updateLocalizedParticipant(this._ui.accountRecoveryDialog);
		this._updateLocalizedParticipant(this._wizard);
		this._updateLocalizedParticipant(this._firstSessionHub);
		for ( let perspective of this._ui.perspectives.values() ) this._updateLocalizedParticipant(perspective);
		for ( let component of this._components ) this._updateLocalizedParticipant(component);
		this.updateProjectTitle();
	}

	_updateLocalizedParticipant(participant) {
		if ( !participant || typeof participant.updateLanguage !== 'function' ) return false;
		try {
			participant.updateLanguage();
			return true;
		} catch (error) {
			if ( typeof console !== 'undefined' && typeof console.error === 'function' ) console.error('Yenda::GUI:language update failed', error);
			return false;
		}
	}

	_normalizeContextMenu(menu) {
		if (!menu) return null;
		if (menu.ui) return menu.ui;
		if (menu instanceof jQuery) return menu;
		return $(menu);
	}

	registerContextMenu(menu) {
		if (!menu || !this._ui.contextMenuPane) return;
		let element = this._normalizeContextMenu(menu);
		if (!element) return;
		this._ui.contextMenus.add(element);
		if (!$.contains(this._ui.contextMenuPane[0], element[0])) {
			element.detach();
			this._ui.contextMenuPane.append(element);
		}
	}

	showContextMenu(menu, position) {
		if (!menu) return;
		this.registerContextMenu(menu);
		let element = this._normalizeContextMenu(menu);
		if (!element) return;
		let x = position && Number.isFinite(position.x) ? position.x : 0;
		let y = position && Number.isFinite(position.y) ? position.y : 0;
		element.css({display: 'block', left: 0, top: 0});
		let menuWidth = element.outerWidth();
		let menuHeight = element.outerHeight();
		let maxX = Math.max(0, window.innerWidth - menuWidth - 4);
		let maxY = Math.max(0, window.innerHeight - menuHeight - 4);
		x = Math.min(Math.max(0, x), maxX);
		y = Math.min(Math.max(0, y), maxY);
		element.css({left: x, top: y});
	}

	hideContextMenu(menu) {
		if (!menu) return;
		let element = this._normalizeContextMenu(menu);
		if (!element) return;
		element.hide();
	}

	hideAllContextMenus() {
		if (!this._ui.contextMenus) return;
		for (let menu of this._ui.contextMenus) menu.hide();
	}

	getPerspective(perspectivename) {
		return this._ui.perspectives.get(perspectivename);
	}

    getVisiblePerspective() {
        for ( let perspective of this._ui.perspectives.values() ) {
            if ( perspective.visible ) return perspective;
        }
        return null;
    }

	showPerspective(perspectivename) {
		if ( !perspectivename ) return;
        this.hideAllPerspectives();
		if ( this._ui.perspectives.has(perspectivename) ) {
			this._ui.perspectives.get(perspectivename).visible = true;
			if ( perspectivename === 'edit' ) this.fitEditWorkspaceToBounds();
		}
	}

    async requestPerspectiveChange(perspectivename) {
        if ( !perspectivename || !this._ui.perspectives.has(perspectivename) ) return false;

        let targetPerspective = this._ui.perspectives.get(perspectivename);
        if ( !targetPerspective.enabled ) return false;

        let currentPerspective = this.getVisiblePerspective();
        if ( currentPerspective && currentPerspective.name !== perspectivename && typeof currentPerspective.requestClose === 'function' ) {
            let closeAllowed = await currentPerspective.requestClose();
            if ( !closeAllowed ) return false;
        }

        this.showPerspective(perspectivename);
        return true;
    }

    hideAllPerspectives() {
        for (let ui of this._ui.perspectives.values()) ui.visible = false;
    }

	registerPerspective(perspective) {
		if ( !(perspective instanceof YendaPerspective) ) return;

		this._ui.perspectives.set(perspective.name, perspective);
		this._ui.perspectivepane.append(perspective.ui);
		this._ui.tablist.append(perspective.button);
		perspective.button.on('click', {action:perspective.name}, this.perspectiveActionListener);
	}

	_initUI() {
		this._ui.template = '<div class="yleditor"><div class="yleditor-tabpane"><img class="yenda-logo" alt="Yenda – Picture Knowledge" src="img/yenda-icon.png" /><div class="yleditor-preferencepane"></div><div class="yendaui-tablist"></div><div class="yleditor-helppane invisible" role="group"></div><div class="yleditor-sessionpane"></div></div><div class="yleditor-perspectivepane"><div aria-live="polite" aria-atomic="true" style="position: relative; z-index:1500"><div class="yleditor-notificationpane m-4"></div></div></div><div class="yleditor-contextmenupane"></div></div>';
		this._ui.element = $(this._ui.template);
		this._ui.contextMenuPane = this._ui.element.find('.yleditor-contextmenupane');
		this._ui.contextMenus = new Set();
		let gui = this;
		$(document).on('mousedown.contextmenu', function(e) {
			if (!gui._ui.contextMenus || gui._ui.contextMenus.size === 0) return;
			let target = e.target;
			for (let menu of gui._ui.contextMenus) {
				if (!menu || !menu.is(':visible')) continue;
				if (menu[0] === target || $.contains(menu[0], target)) return;
			}
			gui.hideAllContextMenus();
		});
		this._ui.notificationTemplate = `<div class="yenda-notification toast mb-1" role="alert" aria-live="assertive" aria-atomic="true">
				<div class="toast-header">
					<span class="notification-action-color badge"><i class="notification-action fas fa-fw"></i></span>
					&nbsp;<strong class="notification-user me-auto">(unbekannt)</strong>
					<small class="notification-time text-muted" data-timestamp="">gerade eben</small>
					<button type="button" class="ms-2 mb-1 btn-close" data-bs-dismiss="toast" aria-label="Close"></button>
				</div>
				<div class="notification-message toast-body"></div>
		</div>`;
		this._ui.tablist = this._ui.element.find('.yleditor-tabpane .yendaui-tablist');
		this._ui.preferencepane = this._ui.element.find('.yleditor-preferencepane');
		this._ui.helppane = this._ui.element.find('.yleditor-helppane');
		this._ui.sessionpane = this._ui.element.find('.yleditor-sessionpane');
		this._ui.exitButtonTemplate = '<button type="button" class="exit-tab yendaui-tab btn btn-sm btn-dark text-danger"><i class="fas fa-power-off" aria-hidden="true"></i></button>';
		this._ui.exitButton = $(this._ui.exitButtonTemplate);
		this._ui.fullscreenButton = $('<button type="button" class="yenda-shell-utility yenda-fullscreen-trigger" aria-pressed="false"><i class="fas fa-expand" aria-hidden="true"></i></button>');
		this._ui.fullscreenButton.on('click', () => { void this.toggleFullscreen(); });
		this._ui.helpButton = $('<button type="button" class="yenda-help-trigger"><i class="fas fa-question-circle" aria-hidden="true"></i></button>');
		this._ui.helpButton.on('click', () => this.replayOnboarding());
		this._ui.languageSwitcher = new UILanguageSwitcher({compact: true});

		this._ui.perspectivepane = this._ui.element.find('.yleditor-perspectivepane');
		this._ui.notificationpane = this._ui.element.find('.yleditor-notificationpane');
		this._ui.tabpane = this._ui.element.find('.yleditor-tabpane');

		// perspectives
		this._ui.perspectives = new Map();
		this.registerPerspective(new YLProjectsPerspective());
		this.registerPerspective(new YLEditPerspective());
		this.registerPerspective(new YLPreviewPerspective());
		this.registerPerspective(new YLSettingsPerspective());
		this.registerPerspective(new YLUserPerspective());
        this.getPerspective('projects').setProjectSelectionHandler((project)=>this.activateProject(project, {showPerspective:'edit', openDefaultLayout:true}));
        this.getPerspective('projects').setRefreshHandler(()=>this.loadProjectsOverview(true));
		if ( this._selfHosting ) this.getPerspective('projects').setGettingStartedHandler((project) => { void this._replayFirstSessionForProject(project); });
		this._ui.preferencepane.append(this._ui.languageSwitcher.element);
		this._ui.helppane.append(this._ui.fullscreenButton, this._ui.helpButton);
		this._ui.sessionpane.append(this._ui.exitButton);

		// edit perspective action buttons
		this._ui.searchButton = this._ui.perspectives.get('edit').searchButton;
		this._ui.groupbrowserButton = this._ui.perspectives.get('edit').groupbrowserButton;
        this._ui.tagextplorerButton = this._ui.perspectives.get('edit').tagexplorerButton;
		this._ui.editpane = this._ui.perspectives.get('edit').ui;
		this._ui.taskbar = this._ui.perspectives.get('edit').taskbar;

		// dialogs
		this._ui.messageDialogTemplate = '<div class="modal fade yleditor-messagedialog" tabindex="-1" role="dialog"><div class="modal-dialog modal-dialog-centered" role="document"><div class="modal-content"><div class="modal-header"><h5 class="modal-title"><i class="dialog-type"></i>&nbsp;&nbsp;<span class="dialog-title"></span></h5><button type="button" class="btn-close dialog-cancel" aria-label=""></button></div><div class="modal-body"><p class="dialog-message"></p></div><div class="modal-footer"><button type="button" class="dialog-cancel dialog-cancel-text btn btn-secondary"></button><button type="button" class="dialog-no btn btn-secondary"></button><button type="button" class="dialog-confirm dialog-yes btn btn-primary"></button></div></div></div></div>';
		this._ui.messageDialog = $(this._ui.messageDialogTemplate);
		$('body').prepend(this._ui.messageDialog);
	        this._ui.loginDialog = new LoginDialog(this);
		this._ui.accountRecoveryDialog = new AccountRecoveryDialog();
		this._ui.loginDialog.setRecoveryHandler((identifier) => this.showAccountRecoveryRequest(identifier));
		this._ui.loginDialog.setPasskeyHandler(() => this.handlePasskeyLogin());

		// attach listeners
        this._ui.searchButton.on('click', {action:'newSearch'}, this.editPaneActionListener);
		this._ui.groupbrowserButton.on('click', {action:'newBrowser'}, this.editPaneActionListener);
        this._ui.tagextplorerButton.on('click', {action:'newTagExplorer'}, this.editPaneActionListener);
		this._ui.exitButton.on('click', {action:'logout'}, () => { void this.tryLogoutAndExit(); });

        this._setAuthenticatedState(false);
        this._setProjectState(false);
        this.hideAllPerspectives();
        this.updateProjectTitle();

	}

	scrollTaskItemIntoView(ui) {
		if ( !ui ) return;
		if ( ui.position().left < 0 ) {
			let pos = ui.scrollParent().scrollLeft() + ui.position().left;
			ui.scrollParent().stop().animate({ scrollLeft: pos }, 100);
		} else if ( (ui.position().left + ui.width() + 25) > ui.scrollParent().width() ) {
			let pos = ui.position().left + ui.width() + 25 - ui.scrollParent().width() + ui.scrollParent().scrollLeft();
			ui.scrollParent().stop().animate({ scrollLeft: pos }, 100);
		}
	}


	getLoginDialog() {
		return this._ui.loginDialog;
	}

	_getEditorRuntime() {
		return (typeof YLEditor !== 'undefined') ? YLEditor : null;
	}

	_bindWorkspacePersistenceLifecycle() {
		if ( typeof window !== 'undefined' && typeof window.addEventListener === 'function' ) {
			window.addEventListener('pagehide', () => this.persistEditWorkspaceNow());
			window.addEventListener('beforeunload', (event) => {
				this.persistEditWorkspaceNow();
				if ( !this.hasUnsavedWork() ) return;
				// Browsers provide their own localized wording and may require prior interaction.
				event.preventDefault();
				event.returnValue = '';
			});
			window.addEventListener('resize', () => this.scheduleEditWorkspaceBoundsFit());
		}
		if ( typeof document !== 'undefined' && typeof document.addEventListener === 'function' ) {
			document.addEventListener('visibilitychange', () => {
				if ( document.visibilityState === 'hidden' ) this.persistEditWorkspaceNow();
			});
		}
	}

	_getEditWorkspaceContext() {
		let editor = this._getEditorRuntime();
		if ( !editor || !editor.manager || editor.manager.state < editor.manager.IN_PROJECT ) return null;
		let user = editor.manager.getCurrentUser();
		let project = editor.manager.getProject();
		if ( !user || !project || user.id == null || project.id == null ) return null;
		return {userID: user.id, projectID: project.id};
	}

	_advanceProjectContext() {
		if ( this._projectOperations ) this._projectOperations.clear();
		this._projectContextGeneration += 1;
		this._workspaceRestoreRun = null;
		this._workspaceRestoring = false;
		return this._projectContextGeneration;
	}

	_captureProjectContextToken() {
		let context = this._getEditWorkspaceContext();
		if ( !context ) return null;
		return {
			userID: Number(context.userID),
			projectID: Number(context.projectID),
			generation: this._projectContextGeneration
		};
	}

	_isProjectContextTokenCurrent(token) {
		if ( !token || token.generation !== this._projectContextGeneration ) return false;
		let context = this._getEditWorkspaceContext();
		return !!(context
			&& Number(context.userID) === token.userID
			&& Number(context.projectID) === token.projectID
		);
	}

	_getEditWorkspaceBounds() {
		return {
			width: Math.max(200, Math.round(this._ui.editpane.innerWidth() || window.innerWidth || 200)),
			// The pane's bottom padding reserves the dock; absolute windows must
			// fit its content height, not the padding-inclusive innerHeight.
			height: Math.max(150, Math.round(this._ui.editpane.height() || window.innerHeight || 150))
		};
	}

	scheduleEditWorkspaceBoundsFit(delay=100) {
		if ( typeof window === 'undefined' ) return false;
		if ( this._workspaceResizeTimer != null ) window.clearTimeout(this._workspaceResizeTimer);
		this._workspaceResizeTimer = window.setTimeout(() => {
			this._workspaceResizeTimer = null;
			let editPerspective = this.getPerspective('edit');
			if ( editPerspective && editPerspective.visible ) this.fitEditWorkspaceToBounds();
		}, delay);
		return true;
	}

	fitEditWorkspaceToBounds() {
		if ( this._components.length === 0 ) return false;
		let bounds = this._getEditWorkspaceBounds();
		let changed = false;
		for ( let component of this._components ) {
			if ( component && typeof component.fitWorkspaceFrameToBounds === 'function' ) {
				changed = component.fitWorkspaceFrameToBounds(bounds) || changed;
			}
		}
		if ( changed ) this.scheduleEditWorkspaceSave(150);
		return changed;
	}

	_getComponentsInWorkspaceOrder() {
		let byElement = new Map(this._components.map((component) => [component.ui[0], component]));
		let ordered = this._ui.editpane.find('.ylcomponent-frame').toArray()
			.map((element) => byElement.get(element))
			.filter((component) => component != null);
		for ( let component of this._components ) if ( ordered.indexOf(component) < 0 ) ordered.push(component);
		return ordered;
	}

	_captureEditWorkspaceSnapshot() {
		let windows = [];
		let activeWindow = -1;
		for ( let component of this._getComponentsInWorkspaceOrder() ) {
			if ( !component || typeof component.getWorkspaceDescriptor !== 'function' ) continue;
			let descriptor = component.getWorkspaceDescriptor();
			if ( !descriptor ) continue;
			if ( component === this._ui.frontComponent ) activeWindow = windows.length;
			windows.push({...descriptor, frame: component.getWorkspaceFrameState()});
		}
		return createEditWorkspaceSnapshot(windows, activeWindow);
	}

	scheduleEditWorkspaceSave(delay=350) {
		if ( this._workspacePersistencePaused || this._workspaceRestoring ) return false;
		if ( this._workspaceSaveTimer != null ) window.clearTimeout(this._workspaceSaveTimer);
		this._workspaceSaveTimer = window.setTimeout(() => {
			this._workspaceSaveTimer = null;
			this.persistEditWorkspaceNow();
		}, delay);
		return true;
	}

	persistEditWorkspaceNow() {
		if ( this._workspacePersistencePaused || this._workspaceRestoring ) return false;
		if ( this._workspaceSaveTimer != null ) {
			window.clearTimeout(this._workspaceSaveTimer);
			this._workspaceSaveTimer = null;
		}
		let context = this._getEditWorkspaceContext();
		if ( !context ) return false;
		return writeEditWorkspaceSnapshot(
			this._workspaceStorage,
			context.userID,
			context.projectID,
			this._captureEditWorkspaceSnapshot()
		);
	}

	async _createComponentFromWorkspaceWindow(windowState) {
		let state = windowState.state || {};
		switch (windowState.type) {
		case 'group-browser': {
			let group = state.groupID ? await YLEditor.manager.getBaseElement(state.groupID) : null;
			return new YLGroupBrowser(group instanceof YLGroup ? group : null, {silentRestore: true});
		}
		case 'tag-explorer': {
			let tag = state.tagID ? await YLEditor.manager.getBaseElement(state.tagID) : null;
			return new YLTagExplorer(tag instanceof YLGroup && tag.type === 'tag' ? tag : null, {silentRestore: true});
		}
		case 'search':
			return new YLSearchModule();
		case 'metadata-editor': {
			let base = await YLEditor.manager.getBaseElement(state.baseID);
			return (base instanceof YLText || base instanceof YLURL) ? new YLGenericMetadataEditor(base) : null;
		}
		case 'object-editor': {
			let object = await YLEditor.manager.getBaseElement(state.baseID);
			return object instanceof YLObject ? new YLObjectEditor(object, state.contentID || -1, {silentRestore: true}) : null;
		}
		case 'layer-editor': {
			let view = await YLEditor.manager.getBaseElement(state.viewID);
			return view instanceof YLView ? new YLLayerEditor(view, state.layerID || -1, {silentRestore: true}) : null;
		}
		case 'light-table-editor': {
			let lightTable = await YLEditor.manager.getBaseElement(state.lightTableID);
			return lightTable instanceof YLLightTable ? new YLLightTableEditor(lightTable) : null;
		}
		default:
			return null;
		}
	}

	async restoreEditWorkspace() {
		let contextToken = this._captureProjectContextToken();
		if ( !contextToken ) return {found: false, hadWindows: false, restored: 0, cancelled: false};
		let snapshot = readEditWorkspaceSnapshot(this._workspaceStorage, contextToken.userID, contextToken.projectID);
		if ( !snapshot ) return {found: false, hadWindows: false, restored: 0, cancelled: false};

		let restoredByIndex = new Map();
		let restoreRun = Symbol('workspace-restore');
		let cancelled = false;
		this._workspaceRestoreRun = restoreRun;
		this._workspaceRestoring = true;
		try {
			for ( let index = 0; index < snapshot.windows.length; index++ ) {
				if ( !this._isProjectContextTokenCurrent(contextToken) ) {
					cancelled = true;
					break;
				}
				let windowState = snapshot.windows[index];
				try {
					let component = await this._createComponentFromWorkspaceWindow(windowState);
					if ( !this._isProjectContextTokenCurrent(contextToken) ) {
						cancelled = true;
						break;
					}
					if ( !component ) continue;
					this.registerComponent(component, {workspaceFrame: windowState.frame});
					if ( typeof component.restoreWorkspaceState === 'function' ) await component.restoreWorkspaceState(windowState.state);
					if ( !this._isProjectContextTokenCurrent(contextToken) ) {
						cancelled = true;
						if ( this._components.indexOf(component) >= 0 ) await this.deregisterComponent(component, true);
						break;
					}
					restoredByIndex.set(index, component);
				} catch (error) {
					// Workspace restoration is deliberately best effort and never user-visible.
				}
			}
			if ( cancelled ) {
				for ( let component of restoredByIndex.values() ) {
					if ( this._components.indexOf(component) >= 0 ) await this.deregisterComponent(component, true);
				}
				restoredByIndex.clear();
			}
			let activeComponent = !cancelled ? restoredByIndex.get(snapshot.activeWindow) : null;
			if ( activeComponent ) this.focusComponent(activeComponent);
		} finally {
			if ( this._workspaceRestoreRun === restoreRun ) {
				this._workspaceRestoreRun = null;
				this._workspaceRestoring = false;
			}
		}

		if ( !cancelled && this._isProjectContextTokenCurrent(contextToken) ) this.scheduleEditWorkspaceSave();
		return {
			found: true,
			hadWindows: snapshot.windows.length > 0,
			restored: restoredByIndex.size,
			cancelled
		};
	}

	async _tryShowFirstSessionHub({force=false}={}) {
		if ( !this._selfHosting || !this._firstSessionHub ) return false;
		let editor = this._getEditorRuntime();
		let manager = editor && editor.manager ? editor.manager : null;
		if ( !manager || manager.state < manager.IN_PROJECT ) return false;
		let user = manager.getCurrentUser();
		let project = manager.getProject();
		if ( !user || !project ) return false;
		return this._firstSessionHub.display({
			selfHosting: true,
			user,
			project,
			accessContext: this._getOnboardingAccessContext(),
			force
		});
	}

	async _replayFirstSessionForProject(project) {
		let editor = this._getEditorRuntime();
		let manager = editor && editor.manager ? editor.manager : null;
		if ( !this._selfHosting || !manager || !project ) return false;
		let active = manager.state >= manager.IN_PROJECT ? manager.getProject() : null;
		if ( !active || active.id !== project.id ) {
			let activated = await this.activateProject(project, {
				showPerspective: 'edit',
				openDefaultLayout: true,
				showFirstSession: false,
				startOnboarding: false
			});
			if ( !activated ) return false;
		}
		return this._tryShowFirstSessionHub({force: true});
	}

	_beginFirstProjectWork() {
		let editor = this._getEditorRuntime();
		if ( !editor || !editor.manager || !editor.manager.canEditProject() ) return false;
		let browser = null;
		for ( let component of this._components ) {
			if ( component instanceof YLGroupBrowser && !(component instanceof YLTagExplorer) ) {
				browser = component;
				break;
			}
		}
		if ( !browser ) browser = this.openGroupBrowser();
		else {
			this.showPerspective('edit');
			this.focusComponent(browser);
		}
		if ( browser && typeof browser.focusImageImport === 'function' ) void browser.focusImageImport();
		return !!browser;
	}

	async _openFirstSessionImport() {
		let editor = this._getEditorRuntime();
		if ( !editor || !editor.manager || !editor.manager.canAdministrateProject() ) return false;
		let settings = this.getPerspective('settings');
		if ( !settings || !await this.requestPerspectiveChange('settings') ) return false;
		return settings.showImportSettings();
	}

	async _installFirstSessionDemo(onProgress) {
		let editor = this._getEditorRuntime();
		let manager = editor && editor.manager ? editor.manager : null;
		if ( !manager || !manager.canAdministrateProject() ) return false;
		if ( !await this.saveAllOpenWork() ) return false;
		let result = await installDemoProject({
			manager,
			project: manager.getProject(),
			onProgress
		});
		this._workspacePersistencePaused = true;
		try { await this.closeAllComponents(true); }
		finally { this._workspacePersistencePaused = false; }
		let project = manager.getProject();
		let settings = this.getPerspective('settings');
		if ( settings && typeof settings.setProject === 'function' ) settings.setProject(project);
		this.getPerspective('preview').setProject(project);
		this.updateProjectTitle(project);
		await this.loadProjectsOverview(true);
		this.showPerspective('edit');
		this.openGroupBrowser();
		return result;
	}

	_exploreDemoGroups() {
		for ( let component of this._components ) {
			if ( component instanceof YLGroupBrowser && !(component instanceof YLTagExplorer) ) {
				this.showPerspective('edit');
				this.focusComponent(component);
				return component;
			}
		}
		return this.openGroupBrowser();
	}


    async _tryStartOnboarding({phase=null, force=false}={}) {
		if ( !this._wizard || this._wizard.isActive ) return false;
		let editor = this._getEditorRuntime();
		let manager = editor && editor.manager ? editor.manager : null;
		if ( !manager ) return false;
		let user = null;
		try { user = typeof manager.getCurrentUser === 'function' ? manager.getCurrentUser() : null; }
		catch (_error) { return false; }
		if ( !user ) return false;
		this._wizard.setUser(user);
        if ( !force && isOnboardingCompleted(user) ) return false;
		let hasProject = false;
		try {
			hasProject = manager.state >= manager.IN_PROJECT && typeof manager.getProject === 'function' && !!manager.getProject();
		} catch (_error) { hasProject = false; }
		let resolvedPhase = phase || (hasProject ? 'workspace' : 'projects');
		if ( resolvedPhase === 'workspace' ) {
			let perspectiveReady = await this.requestPerspectiveChange('edit');
			if ( !perspectiveReady ) return false;
		}
        await this._waitForPerspectiveLayout();
		return this._wizard.start({phase: resolvedPhase, force, accessContext: this._getOnboardingAccessContext()});
    }

	/** Opens help scoped to the exact component window that requested it. */
	async showComponentHelp(component) {
		if ( !component || !(component instanceof YLComponent) ) return false;
		if ( !this._wizard || this._wizard.isActive ) return false;
		let tour = component.getHelpTour();
		if ( !tour ) return false;
		this.focusComponent(component);
		await this._waitForPerspectiveLayout();
		return this._wizard.startComponentHelp({...tour, accessContext: this._getOnboardingAccessContext()});
	}

	/** Replays the main onboarding wizard. */
	replayOnboarding() {
		return this._tryStartOnboarding({force: true});
    }

    promptLogin(logout=true) {
        let editor = this._getEditorRuntime();
		if ( this._wizard ) this._wizard.cancel();
		if ( this._firstSessionHub ) this._firstSessionHub.hide();
		if ( logout && editor && editor.manager ) {
			this.persistEditWorkspaceNow();
			this._advanceProjectContext();
			void editor.manager.logout();
		}
        this._ui.notificationpane.empty();
        this._setAuthenticatedState(false);
        this._setProjectState(false);
        this.updateProjectTitle();
        this.getPerspective('projects').setProjects([], null, null);
        this.getPerspective('preview').clearProject();
		for (let perspective of this._ui.perspectives.values()) perspective.enabled = false;
        this.hideAllPerspectives();
        this._ui.loginDialog.displayLogin(() => this.handleLogin());
		void this._refreshAccountRecoveryCapability();
		void this._refreshPasskeyCapability();
	}

    async handleLogin() {
		let editor = this._getEditorRuntime();
		if ( editor && editor.manager && typeof editor.manager.requiresReauthentication === 'function'
			&& editor.manager.requiresReauthentication()
		) {
			return this.resumeSession(this.getLoginDialog().user, this.getLoginDialog().password);
		}
        return this.startSession(this.getLoginDialog().user, this.getLoginDialog().password, {closeLoginDialog: true});
    }

	async handlePasskeyLogin() {
		let editor = this._getEditorRuntime();
		if ( !editor || !editor.manager ) return false;
		let reauthentication = typeof editor.manager.requiresReauthentication === 'function' && editor.manager.requiresReauthentication();
		if ( !reauthentication ) {
			this.persistEditWorkspaceNow();
			this._advanceProjectContext();
			await editor.manager.logout();
		}
		this.getLoginDialog().enabled = false;
		this.getLoginDialog().notice = '';
		try {
			let result = reauthentication
				? await editor.manager.reauthenticateWithPasskey()
				: await editor.manager.loginWithPasskey();
			if ( !result.success ) {
				if ( result.reason !== 'cancelled' ) {
					let failure = editor.manager.getLastAuthenticationFailure();
					this.getLoginDialog().notice = result.reason === 'unsupported' || result.reason === 'unavailable'
						? t('login.passkey.unavailable')
						: (failure && failure.status === 429 ? getAuthenticationFailureMessage(failure) : t('login.passkey.failed'));
				}
				return false;
			}
			return reauthentication ? this._finishReauthentication(result) : this._finishNewSession();
		} catch (error) {
			this.getLoginDialog().notice = error && error.passkeyCancelled ? '' : t('login.passkey.failed');
			return false;
		} finally {
			this.getLoginDialog().enabled = true;
		}
	}

	requestReauthentication(failure=null) {
		let editor = this._getEditorRuntime();
		if ( !editor || !editor.manager || !editor.manager.requiresReauthentication() ) return false;
		this.persistEditWorkspaceNow();
		this.hideAllContextMenus();
		let notice = failure && failure.status === 429 ? getAuthenticationFailureMessage(failure) : '';
		this.getLoginDialog().displayLogin(() => this.handleLogin(), {
			username: editor.manager.getReauthenticationUsername(),
			notice,
			reauthentication: true
		});
		void this._refreshPasskeyCapability();
		return true;
	}

	async resumeSession(username, password) {
		let editor = this._getEditorRuntime();
		if ( !editor || !editor.manager ) return false;
		this.getLoginDialog().enabled = false;
		this.getLoginDialog().notice = '';
		try {
			let result = await editor.manager.reauthenticate(username, password);
			if ( !result.success ) {
				if ( result.mfaRequired === true && editor.manager.hasPendingMfaChallenge() ) {
					this._showPendingMfaChallenge({reauthentication: true});
					return false;
				}
				this.getLoginDialog().notice = getAuthenticationFailureMessage(editor.manager.getLastAuthenticationFailure());
				return false;
			}

			return this._finishReauthentication(result);
		} catch (error) {
			if ( editor.manager.requiresReauthentication() ) return false;
			this.reportError(error, null, null);
			return false;
		} finally {
			this.getLoginDialog().enabled = true;
		}
	}

    async startDevelopmentSession(username, password) {
        let success = await this.startSession(username, password, {
			closeLoginDialog: false,
			startOnboarding: false,
			mfaAutoSelectProject: true
		});
        if ( !success ) {
			if ( YLEditor.manager.hasPendingMfaChallenge() ) return false;
            let failureNotice = this.getLoginDialog().notice;
            this.promptLogin(false);
            this.getLoginDialog().notice = failureNotice;
            return false;
        }

		let projects = await this.loadProjectsOverview(false);
		if ( !Array.isArray(projects) ) return true;
		if ( projects.length === 0 ) {
			await this._tryStartOnboarding({phase: 'projects'});
			return true;
		}
        return this.activateProject(projects[0], {showPerspective:'edit', openDefaultLayout:true});
    }

	async restoreBrowserSession() {
		let editor = this._getEditorRuntime();
		if ( !editor || !editor.manager || typeof editor.manager.restoreBrowserSession !== 'function' ) return false;
		try {
			let restored = await editor.manager.restoreBrowserSession();
			if ( !restored ) return false;
			this._setAuthenticatedState(true);
			this._setProjectState(false);
			this.updateProjectTitle();
			let projects = await this.loadProjectsOverview(true);
			this.showPerspective('projects');
			if ( Array.isArray(projects) ) await this._tryStartOnboarding({phase: 'projects'});
			return true;
		} catch (error) {
			return false;
		}
	}

    _setAuthenticatedState(isAuthenticated) {
		this._isAuthenticated = isAuthenticated === true;
        this.getPerspective('projects').enabled = isAuthenticated;
        this.getPerspective('user').enabled = isAuthenticated;
		this._ui.helppane.toggleClass('invisible', !isAuthenticated);
		this._ui.helpButton.prop('disabled', !isAuthenticated);
		this._updateFullscreenButton();
        this._ui.exitButton.prop('disabled', !isAuthenticated);
        let userPerspective = this.getPerspective('user');
        if ( userPerspective && typeof userPerspective.setUser === 'function' ) {
            let editor = this._getEditorRuntime();
            userPerspective.setUser(isAuthenticated && editor && editor.manager ? editor.manager.getCurrentUser() : null);
        }
        if ( !isAuthenticated ) this._ui.frontComponent = null;
    }

	async toggleFullscreen() {
		if ( !this._isAuthenticated || !this._fullscreenController ) return false;
		let toggled = await this._fullscreenController.toggle();
		this._updateFullscreenButton();
		return toggled;
	}

	_updateFullscreenButton() {
		let button = this._ui && this._ui.fullscreenButton;
		if ( !button || button.length === 0 || !this._fullscreenController ) return;
		let supported = this._fullscreenController.supported;
		let active = supported && this._fullscreenController.active;
		let labelKey = !supported
			? 'shell.fullscreen.unsupported'
			: (active ? 'shell.fullscreen.exit' : 'shell.fullscreen.enter');
		button
			.prop('disabled', !this._isAuthenticated || !supported)
			.attr({title: t(labelKey), 'aria-label': t(labelKey), 'aria-pressed': String(active)})
			.toggleClass('active', active);
		button.find('i').toggleClass('fa-expand', !active).toggleClass('fa-compress', active);
	}

    _setProjectState(hasProject) {
        this.getPerspective('edit').enabled = hasProject;
        this.getPerspective('preview').enabled = hasProject;
        this.getPerspective('settings').enabled = hasProject;
		if ( !hasProject ) this.getPerspective('settings').setProject(null);
    }

    updateProjectTitle(project=null) {
        let editor = this._getEditorRuntime();
        if ( !project && editor && editor.manager && editor.manager.state >= editor.manager.IN_PROJECT ) project = editor.manager.getProject();
        let title = 'Yenda';
        if ( project ) title += ' - ' + MetadataHelper.getProjectTitle(project);
        else if ( editor && editor.manager && editor.manager.getCurrentUser() ) title += ' - ' + t('shell.projects');
        document.title = title;
    }

	async startSession(username, password, {closeLoginDialog=true, startOnboarding=true, mfaAutoSelectProject=false}={}) {
		this.persistEditWorkspaceNow();
		this._advanceProjectContext();
		await YLEditor.manager.logout();
        this.getLoginDialog().enabled = false;
        this.getLoginDialog().notice = '';
        try {
            let success = await YLEditor.manager.login(username, password);
            if ( !success ) {
				if ( YLEditor.manager.hasPendingMfaChallenge() ) {
					this._showPendingMfaChallenge({closeLoginDialog, startOnboarding, mfaAutoSelectProject});
					return false;
				}
                this.getLoginDialog().notice = getAuthenticationFailureMessage(YLEditor.manager.getLastAuthenticationFailure());
                return false;
            }

			return this._finishNewSession({closeLoginDialog, startOnboarding});
        } catch (error) {
            console.log('YLEDITOR::LOGIN:SERVER SIDE SERVICE EXCEPTION:', error);
			this.getLoginDialog().notice = t('login.failure.incomplete');
            return false;
        } finally {
            this.getLoginDialog().enabled = true;
        }
    }

	async loadProjectsOverview(reload=false) {
		let perspective = this.getPerspective('projects');
		perspective.setBusy(true, t('projects.loading'));
		try {
			let projects = await YLEditor.manager.getProjects(reload);
			let currentProject = (YLEditor.manager.state >= YLEditor.manager.IN_PROJECT) ? YLEditor.manager.getProject() : null;
			if ( currentProject && !projects.some((project) => project && project.id === currentProject.id) ) {
				await this._leaveLostProjectContext(currentProject);
				currentProject = null;
			}
			let projectRoles = await YLEditor.manager.getProjectRoles(projects, reload);
			perspective.setProjects(projects, currentProject, YLEditor.manager.getCurrentUser(), projectRoles);
			if ( currentProject ) this.refreshRuntimeAccessState();
			return projects;
        } catch (error) {
			perspective.setLoadError(error, YLEditor.manager.getCurrentUser());
			if ( Number(error && error.status) === 429 ) {
				console.warn('Yenda project loading was rate limited; the authenticated session remains active.', error);
			} else {
				this.reportError(error, null, null);
			}
			return null;
        } finally {
            perspective.setBusy(false);
        }
    }

    _waitForPerspectiveLayout() {
        return new Promise((resolve) => {
            requestAnimationFrame(() => requestAnimationFrame(resolve));
        });
    }

	_getOnboardingAccessContext() {
		let editor = this._getEditorRuntime();
		let manager = editor && editor.manager ? editor.manager : null;
		if ( !manager ) return {role: null, canEdit: null, canAdmin: null};
		let safelyCall = (methodName) => {
			try { return typeof manager[methodName] === 'function' ? manager[methodName]() : null; }
			catch (_error) { return null; }
		};
		let canEdit = safelyCall('canEditProject');
		let canAdmin = safelyCall('canAdministrateProject');
		return {
			role: safelyCall('getCurrentRole'),
			canEdit: typeof canEdit === 'boolean' ? canEdit : null,
			canAdmin: typeof canAdmin === 'boolean' ? canAdmin : null
		};
	}

	activateProject(project, options={}) {
		if ( this._logoutPromise ) return Promise.resolve(false);
		let run = () => this._activateProjectNow(project, options);
		let activation = this._projectActivationQueue.then(run, run);
		this._projectActivationQueue = activation.catch(() => false);
		return activation;
	}

	async _activateProjectNow(project, {showPerspective='edit', openDefaultLayout=true, showFirstSession=true, startOnboarding=true}={}) {
		if ( !project || this._logoutPromise ) return false;
		if ( this._refuseActiveProjectOperation() ) return false;
		let projectsPerspective = this.getPerspective('projects');
		this._projectActivationInProgress = true;
		let settingsPerspective = this.getPerspective('settings');
		projectsPerspective.setBusy(true, t('projects.opening'));
        projectsPerspective.setSelectedProject(project);

		let currentProject = (YLEditor.manager.state >= YLEditor.manager.IN_PROJECT) ? YLEditor.manager.getProject() : null;
		let isProjectSwitch = currentProject != null && currentProject.id !== project.id;
		let hasCurrentProject = currentProject != null && YLEditor.manager.state >= YLEditor.manager.IN_PROJECT;
		let projectCommitted = false;

        try {
			if ( isProjectSwitch && settingsPerspective && typeof settingsPerspective.prepareProjectSwitch === 'function' ) {
				let settingsReady = await settingsPerspective.prepareProjectSwitch(project);
				if ( !settingsReady ) {
					projectsPerspective.setSelectedProject(currentProject);
					return false;
				}
			}

            if ( isProjectSwitch ) {
				this.persistEditWorkspaceNow();
				this._workspacePersistencePaused = true;
				let closed;
				try {
					closed = await this.closeAllComponents(false);
				} finally {
					this._workspacePersistencePaused = false;
				}
                if ( !closed ) {
                    projectsPerspective.setSelectedProject(currentProject);
					this.scheduleEditWorkspaceSave();
					this.displayInfoDialog(t('projects.switchCancelledTitle'), t('projects.switchCancelledDetail'));
                    return false;
                }
                this._ui.notificationpane.empty();
            }

			if ( !hasCurrentProject || isProjectSwitch ) {
				this._advanceProjectContext();
				let projectReady = await YLEditor.manager.setProject(project);
				if ( projectReady === false ) throw new Error('Project context could not be initialized.');
				projectCommitted = true;
			}
			this._setProjectState(true);
			this.updateProjectTitle(project);
			let projects = [YLEditor.manager.getProject()];
			let projectRoles = new Map([[YLEditor.manager.getProject().id, YLEditor.manager.getCurrentRole()]]);
			try {
				projects = await YLEditor.manager.getProjects(false);
				projectRoles = await YLEditor.manager.getProjectRoles(projects, false);
			} catch (error) {
				// The active project is already complete. A temporarily unavailable
				// overview must not roll back or strand that usable project context.
				if ( typeof console !== 'undefined' && typeof console.error === 'function' ) console.error('Yenda::GUI:project overview refresh failed', error);
			}
			projectsPerspective.setProjects(projects, YLEditor.manager.getProject(), YLEditor.manager.getCurrentUser(), projectRoles);
			this.getPerspective('preview').setProject(YLEditor.manager.getProject());
			if ( settingsPerspective && typeof settingsPerspective.setProject === 'function' ) settingsPerspective.setProject(YLEditor.manager.getProject());
			this.refreshRuntimeAccessState();
			if ( showPerspective ) await this.requestPerspectiveChange(showPerspective);
            if ( openDefaultLayout && this._components.length === 0 ) {
                await this._waitForPerspectiveLayout();
				let restoration = await this.restoreEditWorkspace();
				if ( this._components.length === 0 && (!restoration.found || restoration.hadWindows) ) this.openGroupBrowser();
            }
			let firstSessionShown = showFirstSession ? await this._tryShowFirstSessionHub() : false;
			if ( startOnboarding && !firstSessionShown ) await this._tryStartOnboarding({phase: 'workspace'});
			return true;
		} catch (error) {
			if ( !projectCommitted && currentProject && YLEditor.manager.state >= YLEditor.manager.IN_PROJECT ) {
				this._setProjectState(true);
				this.updateProjectTitle(currentProject);
				projectsPerspective.setSelectedProject(currentProject);
				this.getPerspective('preview').setProject(currentProject);
				if ( settingsPerspective && typeof settingsPerspective.setProject === 'function' ) settingsPerspective.setProject(currentProject);
				if ( this._components.length === 0 ) {
					await this._waitForPerspectiveLayout();
					let restoration = await this.restoreEditWorkspace();
					if ( this._components.length === 0 && (!restoration.found || restoration.hadWindows) ) this.openGroupBrowser();
				}
			} else if ( !projectCommitted ) {
				this._setProjectState(false);
				this.getPerspective('preview').clearProject();
				this.updateProjectTitle();
			}
			this.reportError(error, project, null);
			return false;
        } finally {
            projectsPerspective.setBusy(false);
            this._projectActivationInProgress = false;
        }
	}

    tryLogoutAndExit() {
		if ( this._logoutPromise ) return this._logoutPromise;
		let operation = Promise.resolve().then(() => this._logoutAndExitNow()).catch(error => {
			this.reportError(error, null, null);
			return false;
		}).finally(() => { this._logoutPromise = null; });
		this._logoutPromise = operation;
		return operation;
	}

	_getWorkParticipants() {
		let perspectives = this._ui && this._ui.perspectives ? Array.from(this._ui.perspectives.values()) : [];
		return [...perspectives, ...(this._components || [])];
	}

	hasUnsavedWork() {
		if ( this._projectOperations && this._projectOperations.size > 0 ) return true;
		return this._getWorkParticipants().some(participant => {
			try {
				if ( typeof participant.hasUnsavedChanges === 'function' ) return participant.hasUnsavedChanges();
				return typeof participant.hasChanges === 'function' && participant.hasChanges();
			} catch (_error) {
				// An unavailable dirty-state check must not silently authorize losing work.
				return true;
			}
		});
	}

	async _logoutAndExitNow() {
		if ( this._refuseActiveProjectOperation() ) return false;
		// Finish an already-running activation before inspecting its editors.
		if ( this._projectActivationQueue ) await this._projectActivationQueue;
		// Ask every owner, including hidden/minimized windows and hidden settings.
		// No window is destroyed until all owners consent and all saves succeed.
		for ( let participant of this._getWorkParticipants() ) {
			if ( typeof participant.requestClose === 'function' && !await participant.requestClose() ) return false;
		}
		this.persistEditWorkspaceNow();
		this._advanceProjectContext();
		this._workspacePersistencePaused = true;
		try {
			await this.closeAllComponents(true);
		} finally {
			this._workspacePersistencePaused = false;
		}
        console.log('YendaEditor::Logout');
        await YLEditor.manager.logout();
        this.promptLogin(false);
        return true;
	}

	displayNotImplementedDialog() {
		this.displayInfoDialog('Alpha-Version', 'Diese Funktion befindet sich in der Testphase und ist noch nicht freigeschaltet.');
 	}
	getComponentTypeCount(componentClass) {
		let name = ( componentClass.constructor.name != 'Function' ) ? componentClass.constructor.name : componentClass.name;
		let count = 0;
		for (let component of this._components) if ( component.constructor.name == name ) count += 1;
		return count;
	}

	getLayerEditingComponentForView(view) {
		if ( !(view instanceof YLView) ) return null;

		for ( let component of this._components )
			if (  component instanceof YLLayerEditor && component.baseElement && component.baseElement.id == view.id )
				return component;

		return null; // no component was found
	}


	getEditingComponentForElement(info) {
		if ( !(info instanceof YLQuickInfo) ) return null;

		switch(info.type) {
		case 'HIObject':
			for ( let component of this._components )
				if ( component.baseElement && component.baseElement.id == info.baseID ) return component;
			return null;
		case 'HIView':
		case 'HIInscription':
			for ( let component of this._components )
				if ( component instanceof YLObjectEditor && component.baseElement && component.baseElement.id == info.relatedID ) return component;
			return null;
		case 'HILayer':
			for ( let component of this._components )
				if ( component instanceof YLLayerEditor && component.baseElement && component.baseElement.id == info.relatedID ) return component;
			return null;
		case 'HIGroup':
			for ( let component of this._components )
				if ( component instanceof YLGroupBrowser && component.baseElement && component.baseElement.id == info.baseID ) return component;
			return null;
		case 'HIText':
		case 'HIURL':
			for ( let component of this._components )
				if ( component instanceof YLGenericMetadataEditor && component.baseElement && component.baseElement.id == info.baseID ) return component;
			return null;
		case 'HILightTable':
			for ( let component of this._components )
				if ( component instanceof YLLightTableEditor && component.baseElement && component.baseElement.id == info.baseID ) return component;
			return null;
		}

		return null; // no component was found
	}

    _normalizeProjectStartTarget(target) {
        if ( !target || typeof target !== 'object' ) return null;
        if ( Number.isFinite(target.baseID) ) return {baseID: Number(target.baseID)};
        if ( Number.isFinite(target.id) ) return {baseID: Number(target.id)};
        return null;
    }

    async setProjectStartObject(target, sender=null) {
        let editor = this._getEditorRuntime();
        if ( !editor || !editor.manager ) return false;
        if ( !this.checkAdminAbility(false) ) return false;

        let project = editor.manager.getProject();
        let normalizedTarget = this._normalizeProjectStartTarget(target);
        if ( !project || !normalizedTarget || !Number.isFinite(normalizedTarget.baseID) || normalizedTarget.baseID <= 0 ) return false;
        if ( project.startObjectInfo && Number.isFinite(project.startObjectInfo.baseID) && project.startObjectInfo.baseID === normalizedTarget.baseID ) return true;

        try {
            let info = await editor.manager.updateProjectStartElement(project.id, normalizedTarget.baseID);
            if ( !info ) {
				this.displayInfoDialog(t('permissions.startObjectTitle'), t('permissions.startObjectFailed'));
                return false;
            }
            let settingsPerspective = this.getPerspective('settings');
            if ( settingsPerspective && typeof settingsPerspective.refreshProjectState === 'function' ) settingsPerspective.refreshProjectState();
            return true;
        } catch (error) {
            this.reportError(error, project, sender);
            return false;
        }
    }

	focusComponent(component) {
		if (component == this._ui.frontComponent) return false;

		if ( this._ui.frontComponent ) this._ui.frontComponent.setSelected(false);
		this._ui.frontComponent = component;
        if ( component ) {
            component.ui.appendTo(this._ui.editpane);
            component.setSelected(true);
        }

		setTimeout(function() {if (component) YLEditor.gui.scrollTaskItemIntoView(component.taskbarItem.ui);}, 0);
		this.scheduleEditWorkspaceSave();

		return true;
	}

	beginProjectOperation() {
		if ( this._logoutPromise || this._projectActivationInProgress || this._refuseActiveProjectOperation() ) return null;
		if ( !this._projectOperations ) this._projectOperations = new Set();
		let operation = {};
		this._projectOperations.add(operation);
		return {release: () => this._projectOperations.delete(operation)};
	}

	_refuseActiveProjectOperation() {
		if ( !this._projectOperations || this._projectOperations.size === 0 ) return false;
		this.displayInfoDialog(t('export.operation.title'), t('export.operation.busy'));
		return true;
	}

	registerComponent(component, {workspaceFrame=null}={}) {
        if ( !(component instanceof YLComponent) ) return false;

		// try to find component --> focus
		if ( this._components.indexOf(component) >= 0 ) {
			this.focusComponent(component);
			return true;
		}

		// register new component
		this._components.push(component);
		component.updateLanguage();

		// Attach focus and workspace-persistence listeners.
		component.ui.on('click drag', component, this.hierarchyChanged);
		component.ui.on('input.ylworkspace change.ylworkspace dragstop.ylworkspace resizestop.ylworkspace ylworkspacechange.ylworkspace', () => this.scheduleEditWorkspaceSave());

                // add component to list of active GUI components
		this._ui.editpane.append(component.ui);
		component.ui.draggable({ handle: '.frame-titlebar', containment: 'parent' });
		component.ui.resizable({ containment: 'parent', minHeight: 150, minWidth: 200 });
		// add component to taskbar UI
		this._ui.taskbar.append(component.taskbarItem.ui);

                // position component
                if (component instanceof YLLayerEditor || component instanceof YLGroupBrowser || component instanceof YLTagExplorer) {
                    component.setSize(YLEditor.gui._ui.editpane.width(), component.getSize().height);
                    if (component instanceof YLLayerEditor || component instanceof YLGroupBrowser || component instanceof YLTagExplorer) {
			    component.setSize(YLEditor.gui._ui.editpane.width()-15, component.getSize().height);
			    if (component instanceof YLLayerEditor) component.setLocation(
                                5,
                                10 + (((this.getComponentTypeCount(YLLayerEditor)-1) * 50)));
    			    if (component instanceof YLGroupBrowser) component.setLocation(
                                    10,
                                    20 + ((this.getComponentTypeCount(YLGroupBrowser) * 50)));
                        if (component instanceof YLTagExplorer) component.setLocation(
                            15,
                            30 + ((this.getComponentTypeCount(YLTagExplorer) * 50)));
                    }
    				component.setMetadataVisible(true);
				} else {
					// Stagger new windows around the workspace center.
                    component.setLocation(
                            (YLEditor.gui._ui.editpane.width() / 2) - (component.getSize().width / 2) + ((this.getComponentTypeCount(component) * 30)),
                            (YLEditor.gui._ui.editpane.height() / 2) - (component.getSize().height / 2) + ((this.getComponentTypeCount(component) * 30)));
                }

                this.focusComponent(component);
				if ( workspaceFrame ) component.applyWorkspaceFrameState(workspaceFrame, this._getEditWorkspaceBounds());
				else component.fitWorkspaceFrameToBounds(this._getEditWorkspaceBounds());
				this.scheduleEditWorkspaceSave();
		return true;

	}

	async deregisterComponent(component, force=false) {
		if ( this._components.indexOf(component) < 0 ) return false;
		// bring frame to front
		this.focusComponent(component);

		// prompt the user if there are unsaved changes
		let closeAllowed = true;
		if ( !force ) {
			closeAllowed = await component.requestClose();
			if ( !closeAllowed ) return false;
		}

		// remove listeners
		component.ui.off('click drag', component, this.hierarchyChanged);
		component.ui.off('.ylworkspace');

		// focus on last window in queue
		if (this._components.length > 1) {
			let index = this._components.indexOf(component);
			index = index - 1;
			if (index < 0) {
				index = this._components.length - 1;
			}
			this.focusComponent(this._components[index]);
		} else this.focusComponent(null);

		// de-register the component and destroy the GUI window
		this._components.splice( this._components.indexOf(component),1 ); // remove from list of active GUI components
		component.ui.remove();
		// remove from taskbar
		component.taskbarItem.ui.remove();
		if ( typeof component.dispose === 'function' ) {
			try { component.dispose(); }
			catch (_error) { /* Component cleanup is best effort during close. */ }
		}
		this.scheduleEditWorkspaceSave();

        return true;
    }

    async closeAllComponents(force=false) {
        while ( this._components.length > 0 ) {
            let component = this._components[this._components.length - 1];
            if ( !await this.deregisterComponent(component, force) ) return false;
        }
        return true;
    }

    async saveAllOpenWork() {
        for ( let component of this._components ) {
            if ( !await component.requestClose() ) return false;
        }
        return true;
    }

    toggleFrontComponentMetadata() {
        if ( !this._ui.frontComponent || !this._ui.frontComponent.hasMetadataView() ) return false;
        this._ui.frontComponent.toggleMetadataVisible();
        return true;
    }

	openGroupBrowser(group=null) {
		this.showPerspective('edit');
		let browser = new YLGroupBrowser(group);
		this.registerComponent(browser);
		return browser;
	}

    openTagExplorer(tag=null) {
        this.showPerspective('edit');
        for ( let component of this._components ) {
            if ( component instanceof YLTagExplorer ) {
                this.focusComponent(component);
                if ( tag instanceof YLGroup && tag.type === 'tag' ) void component.selectTag(tag);
                return component;
            }
        }

        let tagExplorer = new YLTagExplorer(tag);
        this.registerComponent(tagExplorer);
        return tagExplorer;
    }

    openSearch() {
        this.showPerspective('edit');
        for ( let component of this._components ) {
            if ( component instanceof YLSearchModule ) {
                this.focusComponent(component);
                component.focusSearch();
                return component;
            }
        }

        let searchModule = new YLSearchModule();
        this.registerComponent(searchModule);
        searchModule.focusSearch();
        return searchModule;
    }

    async openProjectUsersManager() {
        if ( !this.checkAdminAbility(false) ) return false;
        let editor = this._getEditorRuntime();
        let settingsPerspective = this.getPerspective('settings');
        if ( !settingsPerspective ) return false;

        for ( let index = this._components.length - 1; index >= 0; index-- ) {
            let component = this._components[index];
            if ( component && component.constructor && component.constructor.name === 'YLProjectUsersManager' ) {
                if ( !await this.deregisterComponent(component, false) ) return false;
            }
        }

        if ( editor && editor.manager && editor.manager.state >= editor.manager.IN_PROJECT && typeof settingsPerspective.setProject === 'function' ) {
            settingsPerspective.setProject(editor.manager.getProject());
        }
        if ( !await this.requestPerspectiveChange('settings') ) return false;
        if ( typeof settingsPerspective.showSection === 'function' && !settingsPerspective.showSection('users') ) return false;
        return true;
    }

    loadPreview(infoUI) {
	    if ( ( !(infoUI instanceof YLQuickInfoUI) && !(infoUI instanceof YLObjectContentUI) ) || !infoUI.needsPreview ) return;
	    const revision = infoUI.previewRevision;
	    return YLEditor.manager.getImage(infoUI.previewID, 'HI_THUMBNAIL').then((blob)=>{
		    if ( infoUI.previewRevision === revision ) infoUI.setPreview(blob);
	    }).catch(()=> {
		    if ( infoUI.previewRevision === revision ) infoUI.setPreview(null);
	    });
	}

	dispatchNotification(notification) {
		if ( !notification ) return;
		let activeProject = YLEditor.manager.state == YLEditor.manager.IN_PROJECT ? YLEditor.manager.getProject() : null;
		if ( !activeProject || activeProject.id != notification.projectID ) return;

		// Keep both local observers and visible notices inside the active project.
		this.ui.trigger(notification.message+'.yenda.notification', notification);
		this.displayNotification(notification);
		if ( typeof this._synchronizeRemoteNotification !== 'function' ) return;
		const context = this._captureProjectContextToken();
		this._remoteNotificationQueue = Promise.resolve(this._remoteNotificationQueue)
			.then(() => this._synchronizeRemoteNotification(notification, context))
			.catch((error) => {
				if ( typeof console !== 'undefined' && typeof console.error === 'function' ) console.error('Yenda::GUI:notification sync failed', error);
			});
	}

	async _synchronizeRemoteNotification(notification, context=this._captureProjectContextToken()) {
		if ( !this._isProjectContextTokenCurrent(context) ) return false;
		let manager = YLEditor.manager;
		let project = manager && manager.state === manager.IN_PROJECT ? manager.getProject() : null;
		if ( !project || Number(project.id) !== Number(notification.projectID) ) return false;
		return synchronizeLegacyNotification(notification, {
			manager,
			isCurrent: () => YLEditor.manager === manager && this._isProjectContextTokenCurrent(context),
			sendMessage: (message, base, sender) => this.sendMessage(message, base, sender)
		});
	}

	displayNotification(notification) {
		if (!notification) return;
		let ui = $(this._ui.notificationTemplate);
		let color = 'text-bg-info';
		let action = 'fa-question';
		let sender = notification.from && typeof notification.from === 'object' ? notification.from : {};
		let user = [sender.firstName, sender.lastName].filter((part) => typeof part === 'string' && part.trim() !== '').join(' ') || t('notifications.unknownUser');
		let message = t('notifications.unknownActionPerformed');
		let delay = 5000;
		let entity = getLegacyNotificationEntity(notification);
		let presentation = getLegacyNotificationPresentation(notification);

		// parse and style notification
		switch (notification.message) {
			case 'subscribe-project':
				color = 'text-bg-primary';
				action = 'fa-eye';
				message = t('notifications.projectOpened');
				break;
			case 'unsubscribe-project':
				color = 'text-bg-secondary';
				action = 'fa-eye';
				message = t('notifications.projectClosed');
				break;
			case 'project-subscribers':
				color = 'text-bg-primary';
				action = 'fa-user-friends';
				user = t('notifications.editors');
				let subscribers = Array.isArray(notification.data) ? notification.data : [];
				let names = subscribers.map((subscriber) => [subscriber && subscriber.firstName, subscriber && subscriber.lastName]
					.filter((part) => typeof part === 'string' && part.trim() !== '').join(' '))
					.filter((name) => name !== '');
				message = t('notifications.projectEditors', {
					names: names.join(', ') || t('notifications.unknownUser'),
					activity: tp('notifications.projectAlsoEdited', subscribers.length)
				});
				delay += subscribers.length*1000;
				break;
			default:
				if ( presentation ) {
					color = presentation.tone;
					action = presentation.icon;
					message = t(presentation.messageKey, {
						type: t(getLegacyNotificationEntityTypeKey(entity)),
						label: entity ? entity.label : t('notifications.entityFallback')
					});
				} else message = t('notifications.unknownAction', {action: notification.message});
				break;
		}
		ui.find('.notification-action-color').addClass(color);
		ui.find('.notification-action').addClass(action);
		ui.find('.notification-user').text(user);
		ui.find('.notification-message').text(message);
		ui.find('.notification-time').attr('data-timestamp', notification.timestamp);
		ui.on('hidden.bs.toast', function() {
			disposeToast(this);
			$(this).remove();
		});
		this._ui.notificationpane.prepend(ui);
		showToast(ui, {delay: delay});

		for (let item of this._ui.notificationpane.find('.yenda-notification')) {
			let time = $(item).find('.notification-time');
			time.text(MetadataHelper.getFuzzyDate(time.attr('data-timestamp')));
		}
	}

	_showPendingMfaChallenge({reauthentication=false, closeLoginDialog=true, startOnboarding=true, mfaAutoSelectProject=false}={}) {
		let editor = this._getEditorRuntime();
		let challenge = editor && editor.manager ? editor.manager.getPendingMfaChallenge() : null;
		if ( !challenge ) return false;
		this.getLoginDialog().displayMfaChallenge(
			() => this._completePendingMfaChallenge({
				reauthentication,
				closeLoginDialog,
				startOnboarding,
				mfaAutoSelectProject
			}),
			{
				username: challenge.username,
				reauthentication,
				onCancel: () => {
					editor.manager.cancelPendingMfaChallenge();
				}
			}
		);
		return true;
	}

	async _completePendingMfaChallenge({reauthentication=false, closeLoginDialog=true, startOnboarding=true, mfaAutoSelectProject=false}={}) {
		let editor = this._getEditorRuntime();
		if ( !editor || !editor.manager ) return false;
		this.getLoginDialog().enabled = false;
		this.getLoginDialog().notice = '';
		try {
			let result = await editor.manager.completeMfaChallenge(this.getLoginDialog().mfaCredential);
			if ( !result.success ) {
				if ( !editor.manager.hasPendingMfaChallenge() ) {
					let notice = result.reason === 'mfa_challenge_expired'
						? t('login.mfa.expired')
						: getAuthenticationFailureMessage(result.failure);
					this.getLoginDialog().displayLogin(() => this.handleLogin(), {
						username: this.getLoginDialog().user,
						notice,
						reauthentication
					});
					return false;
				}
				this.getLoginDialog().notice = result.failure && result.failure.status === 401
					? t('login.mfa.invalid')
					: getAuthenticationFailureMessage(result.failure);
				return false;
			}
			if ( reauthentication ) return this._finishReauthentication(result);
			let finished = await this._finishNewSession({closeLoginDialog, startOnboarding});
			if ( finished && mfaAutoSelectProject ) {
				let projects = await this.loadProjectsOverview(false);
				if ( Array.isArray(projects) && projects.length > 0 ) {
					return this.activateProject(projects[0], {showPerspective: 'edit', openDefaultLayout: true});
				}
			}
			return finished;
		} catch (_error) {
			this.getLoginDialog().notice = t('login.failure.incomplete');
			return false;
		} finally {
			this.getLoginDialog().enabled = true;
		}
	}

	async _finishNewSession({closeLoginDialog=true, startOnboarding=true}={}) {
		console.log('YendaEditor::Login');
		if ( closeLoginDialog ) this.getLoginDialog().close();
		this._setAuthenticatedState(true);
		this._setProjectState(false);
		this.updateProjectTitle();
		let projects = await this.loadProjectsOverview(true);
		this.showPerspective('projects');
		if ( startOnboarding && Array.isArray(projects) ) await this._tryStartOnboarding({phase: 'projects'});
		return true;
	}

	async _finishReauthentication(result) {
		let editor = this._getEditorRuntime();
		this.getLoginDialog().close();
		if ( !result.resumed ) {
			this._advanceProjectContext();
			this._workspacePersistencePaused = true;
			try {
				await this.closeAllComponents(true);
			} finally {
				this._workspacePersistencePaused = false;
			}
			this._ui.notificationpane.empty();
			this.getPerspective('preview').clearProject();
			this._setAuthenticatedState(true);
			this._setProjectState(false);
			this.updateProjectTitle();
			let projects = await this.loadProjectsOverview(true);
			this.showPerspective('projects');
			if ( Array.isArray(projects) ) await this._tryStartOnboarding({phase: 'projects'});
			return true;
		}

		if ( result.project instanceof YLProject ) {
			let project = result.project;
			await editor.manager.setProject(project);
			this._setAuthenticatedState(true);
			this._setProjectState(true);
			this.updateProjectTitle(project);
			this.getPerspective('preview').setProject(project);
			let settingsPerspective = this.getPerspective('settings');
			if ( settingsPerspective && typeof settingsPerspective.setProject === 'function' ) settingsPerspective.setProject(project);
			if ( this._components.length === 0 ) {
				await this._waitForPerspectiveLayout();
				let restoration = await this.restoreEditWorkspace();
				if ( this._components.length === 0 && (!restoration.found || restoration.hadWindows) ) this.openGroupBrowser();
			}
		}
		return true;
	}

	refreshRuntimeAccessState() {
		let editor = this._getEditorRuntime();
		let manager = editor && editor.manager ? editor.manager : null;
		if ( !manager || manager.state < manager.IN_PROJECT ) return false;
		let project = manager.getProject();
		let projectsPerspective = this.getPerspective('projects');
		if ( projectsPerspective && typeof projectsPerspective.setProjectRole === 'function' ) {
			try { projectsPerspective.setProjectRole(project, manager.getCurrentRole()); }
			catch (error) { this._logRuntimeRefreshError(error); }
		}
		let settingsPerspective = this.getPerspective('settings');
		if ( settingsPerspective && typeof settingsPerspective.refreshProjectState === 'function' ) {
			try { settingsPerspective.refreshProjectState(); }
			catch (error) { this._logRuntimeRefreshError(error); }
		}
		for ( let component of this._components ) {
			if ( !component || typeof component.refreshRuntimeState !== 'function' ) continue;
			try {
				component.refreshRuntimeState();
			} catch (error) { this._logRuntimeRefreshError(error); }
		}
		return true;
	}

	_logRuntimeRefreshError(error) {
		if ( typeof console !== 'undefined' && typeof console.error === 'function' ) console.error('Yenda::GUI:runtime refresh failed', error);
	}

	async _leaveLostProjectContext(project) {
		this.persistEditWorkspaceNow();
		this._advanceProjectContext();
		this._workspacePersistencePaused = true;
		try {
			await this.closeAllComponents(true);
		} finally {
			this._workspacePersistencePaused = false;
		}
		if ( YLEditor.manager && typeof YLEditor.manager.leaveProject === 'function' ) YLEditor.manager.leaveProject();
		this._ui.notificationpane.empty();
		this.getPerspective('preview').clearProject();
		this._setProjectState(false);
		this.updateProjectTitle();
		this.showPerspective('projects');
		this.displayInfoDialog(
			t('projects.accessLostTitle'),
			t('projects.accessLostDetail', {project: MetadataHelper.getProjectTitle(project)})
		);
	}


	/**
	* propagates changes of a base element (group, object, layer, etc.) to all
	* other GUI components / frames so all frames and views are in sync and
	* display the updated data This method should be called by a HIComponent
	* after a "save" operation.
	*
	* @param message the type of update (add, delete, change, ...) specified by
	* HIComponent.HIMessageTypes enum
	* @param base HI Editor element that was updated
	* @param sender component that updated this element
	*/
	sendMessage(message, base, sender) {
		let normalizedMessage = normalizeYLMessageType(message);
		if ( sender instanceof YLComponent && this._components.indexOf(sender) < 0 ) return false;
		let messageProjectID = this._getMessageProjectID(normalizedMessage, base);
		if ( messageProjectID != null ) {
			let context = this._getEditWorkspaceContext();
			if ( !context || Number(context.projectID) !== messageProjectID ) return false;
		}
		for ( let component of this._components ) {
			// don´t send message back to sender
			if ( component != sender ) this._deliverMessage(component, normalizedMessage, base);
		}
		for ( let perspective of this._ui.perspectives.values() ) {
			if ( perspective != sender ) this._deliverMessage(perspective, normalizedMessage, base);
		}
		if ( normalizedMessage === YLMessageTypes.PROJECT_USERS_CHANGED ) this.refreshRuntimeAccessState();
		return true;
	}

	_deliverMessage(receiver, message, base) {
		if ( !receiver || typeof receiver.receiveMessage !== 'function' ) return false;
		try {
			receiver.receiveMessage(message, base);
			return true;
		} catch (error) {
			if ( typeof console !== 'undefined' && typeof console.error === 'function' ) console.error('Yenda::GUI:message receiver failed', error);
			return false;
		}
	}

	_getMessageProjectID(message, base) {
		if ( !base ) return null;
		if ( message === YLMessageTypes.PROJECT_USERS_CHANGED ) {
			let projectID = Number(base.id);
			return Number.isFinite(projectID) ? projectID : null;
		}
		let projectID = base.projectID == null ? Number.NaN : Number(base.projectID);
		if ( !Number.isFinite(projectID) && base.model && base.model.projectID != null ) projectID = Number(base.model.projectID);
		return Number.isFinite(projectID) ? projectID : null;
	}

	openContentEditor(content, sender=null) {
		if ( !content ) return;
        this.showPerspective('edit');

		if ( sender instanceof YLGroupBrowser && content.type == 'HIGroup' ) {
			sender.setGroupForContent(content);
			if ( typeof this._rememberRecentContent === 'function' ) this._rememberRecentContent(content);
			return;
		}

		// check if this element is already being edited by a component, if so bring that window to front
		// instead of opening a new window
		let editingComponent = this.getEditingComponentForElement(content);
		if ( editingComponent ) {
			this.focusComponent(editingComponent);
	                if ( content.type == 'HIView' || content.type == 'HIInscription' ) editingComponent.displayContentByID(content.baseID);
	                if ( content.type == 'HILayer' ) editingComponent.displayLayerByID(content.baseID);
	                if ( typeof this._rememberRecentContent === 'function' ) this._rememberRecentContent(content);
	                return;
		}

		// open new editor for user requested content
		if ( content.type == 'HIText' || content.type == 'HIURL' ) {
			YLEditor.manager.getBaseElement(content.baseID).then((base)=>{
				this.registerComponent(new YLGenericMetadataEditor(base));
				if ( typeof this._rememberRecentContent === 'function' ) this._rememberRecentContent(content);
			}).catch((error)=>{
				console.log(error);
				console.log('ERROR:LOADING BASE FOR', content);
				// report error
				this.reportError(error, content, null);
			})
		} else if ( content.type == 'HIObject' ) {
			YLEditor.manager.getBaseElement(content.baseID).then((base)=>{
				this.registerComponent(new YLObjectEditor(base));
				if ( typeof this._rememberRecentContent === 'function' ) this._rememberRecentContent(content);
			}).catch((error)=>{
				console.log(error);
				console.log('ERROR:LOADING BASE FOR', content);
				// report error
				this.reportError(error, content, null);
			})
		} else if ( content.type == 'HIView' || content.type == 'HIInscription' ) {
			YLEditor.manager.getBaseElement(content.relatedID).then((base)=>{
				this.registerComponent(new YLObjectEditor(base, content.baseID));
				if ( typeof this._rememberRecentContent === 'function' ) this._rememberRecentContent(content);
			}).catch((error)=>{
				console.log(error);
				console.log('ERROR:LOADING BASE FOR', content);
				// report error
				this.reportError(error, content, null);
			})
		} else if ( content.type == 'HILayer' ) {
			YLEditor.manager.getBaseElement(content.relatedID).then((base)=>{
				this.registerComponent(new YLLayerEditor(base, content.baseID));
				if ( typeof this._rememberRecentContent === 'function' ) this._rememberRecentContent(content);
			}).catch((error)=>{
				console.log(error);
				console.log('ERROR:LOADING BASE FOR', content);
				// report error
				this.reportError(error, content, null);
			})
        } else if ( content.type == 'HILightTable' ) {
            YLEditor.manager.getBaseElement(content.baseID).then((base)=>{
                this.registerComponent(new YLLightTableEditor(base));
				if ( typeof this._rememberRecentContent === 'function' ) this._rememberRecentContent(content);
            }).catch((error)=>{
                console.log(error);
                console.log('ERROR:LOADING BASE FOR', content);
                this.reportError(error, content, null);
            })
        } else if ( content.type == 'HIGroup' ) {
            YLEditor.manager.getBaseElement(content.baseID).then((base)=>{
                this.openGroupBrowser(base);
				if ( typeof this._rememberRecentContent === 'function' ) this._rememberRecentContent(content);
            }).catch((error)=>{
                console.log(error);
                console.log('ERROR:LOADING BASE FOR', content);
                this.reportError(error, content, null);
            })
		} else this.displayNotImplementedDialog();


		console.log("EDITOR::OPEN:",content);

	}

	openLayerEditor(view, layerID = -1) {
        this.showPerspective('edit');

		let component = this.getLayerEditingComponentForView(view);
		if ( component ) {
			this.focusComponent(component);
            if ( layerID > 0 ) component.displayLayerByID(layerID);
		} else {
			// pre-select user requested layer if possible
	                if ( layerID > 0 ) this.registerComponent(new YLLayerEditor(view, layerID));
			else this.registerComponent(new YLLayerEditor(view));
		}
		if ( typeof this._rememberRecentContent === 'function' ) this._rememberRecentContent(layerID > 0 ? layerID : view);

        // execute in separate thread

	}

	_rememberRecentContent(contentOrID) {
		let context = this._getEditWorkspaceContext();
		if ( !context || !this._researchNavigation ) return false;
		return this._researchNavigation.recordRecentItem(context.userID, context.projectID, contentOrID);
	}

	showMessagageDialog(type, title, message) {
		let gui = this;
		return new Promise(function(resolve, reject) {
			let dialog = gui._ui.messageDialog;
			dialog.find('.dialog-yes').off();
			dialog.find('.dialog-no').off();
			dialog.find('.dialog-cancel').off();
			dialog.find('.dialog-type').removeClass().addClass('dialog-type');
			let yesValue = true;
			let noValue = false, cancelValue = false;
			if ( type == 'yesno' ) {
				dialog.find('.dialog-type').addClass('fas fa-exclamation-triangle text-warning');
				dialog.find('button.dialog-yes').text(t('common.yes')).show();
				dialog.find('button.dialog-no').text(t('common.no')).show();
				dialog.find('button.dialog-cancel-text').hide();
			}
			if ( type == 'confirm' ) {
				yesValue = 1; noValue = 0; cancelValue = -1;
				dialog.find('.dialog-type').addClass('fas fa-question-circle text-info');
				dialog.find('button.dialog-yes').text(t('common.save')).show();
				dialog.find('button.dialog-no').text(t('common.discard')).show();
				dialog.find('button.dialog-cancel-text').text(t('common.cancel')).show();
			}
			if ( type == 'info' ) {
				dialog.find('.dialog-type').addClass('fas fa-info-circle text-primary');
				dialog.find('button.dialog-yes').text(t('common.ok')).show();
				dialog.find('button.dialog-no').hide();
				dialog.find('button.dialog-cancel-text').hide();
			}
			dialog.find('.dialog-title').html(title);
			dialog.find('.dialog-message').html(message);
			// attach listeners
			dialog.find('.dialog-yes').on('click', function() {resolve(yesValue);hideModal(dialog);return yesValue;});
			dialog.find('.dialog-no').on('click', function() {resolve(noValue);hideModal(dialog);return noValue;});
			dialog.find('.dialog-cancel').on('click', function() {resolve(cancelValue);hideModal(dialog);return cancelValue;});
			showModal(dialog, {backdrop: 'static'});
		});
	}

	displayUserYesNoDialog(title, message) {
		return this.showMessagageDialog('yesno', title, message);
	}

	displayUserChoiceDialog(title, message) {
		return this.showMessagageDialog('confirm', title, message);
        }

	displayInfoDialog(title, message) {
		return this.showMessagageDialog('info', title, message);
        }

	reportError(error, content, sender) {
		let editor = this._getEditorRuntime();
		if ( error && (error.yendaAuthenticationFailure || error.yendaAuthenticationCancelled || Number(error.status) === 401)
			|| (editor && editor.manager && typeof editor.manager.requiresReauthentication === 'function' && editor.manager.requiresReauthentication())
		) {
			console.warn('Yenda authentication recovery suppressed a secondary service error.', error);
			return;
		}
		this._lastWSError = error;
		// display error
		let typeinfo = t('errors.serverReported') + '<br>';
		let idinfo = (content) ? 'UUID: '+content.uuid+' - ID: '+((content.baseID)?content.baseID:content.id)+'<br>' : '<br>'
		this.displayInfoDialog(t('errors.webService'), typeinfo+idinfo+'<strong>'+t('errors.error')+'</strong><br>'+error.status+' - '+error.statusText+'<br>'+error.responseText);
        console.log('ERROR:WEBSERVICE:', error);
	}



	checkEditAbility(silent) {
        let canEdit = false;
        let editor = this._getEditorRuntime();
        if (editor && editor.manager && typeof editor.manager.canEditProject === 'function')
            canEdit = editor.manager.canEditProject();
        else if (editor && editor.manager && typeof editor.manager.getCurrentRole === 'function')
            canEdit = editor.manager.getCurrentRole() !== 'GUEST';
        if (canEdit) return true;

        if (!silent) {
            let role = (editor && editor.manager && typeof editor.manager.getCurrentRole === 'function')
                ? editor.manager.getCurrentRole()
                : null;
			let message = (role == null)
				? t('permissions.projectRequired')
				: t('permissions.editRequired');
			this.displayInfoDialog(t('permissions.deniedTitle'), message);
        }
        return false;
	}

    checkAdminAbility(silent) {
        let canAdmin = false;
        let editor = this._getEditorRuntime();
        if (editor && editor.manager && typeof editor.manager.canAdministrateProject === 'function')
            canAdmin = editor.manager.canAdministrateProject();
        else if (editor && editor.manager && typeof editor.manager.getCurrentRole === 'function')
            canAdmin = editor.manager.getCurrentRole() === 'ADMIN';
        if (canAdmin) return true;

        if (!silent) {
            let role = (editor && editor.manager && typeof editor.manager.getCurrentRole === 'function')
                ? editor.manager.getCurrentRole()
                : null;
			let message = (role == null)
				? t('permissions.projectRequired')
				: t('permissions.adminRequired');
			this.displayInfoDialog(t('permissions.adminDeniedTitle'), message);
        }
        return false;
    }

	editPaneActionListener(event) {
		let data = event.data;
		if ( !data ) return;

        if ( data.action == 'newSearch' ) YLEditor.gui.openSearch();
        if ( data.action == 'newBrowser' ) YLEditor.gui.openGroupBrowser();
        if ( data.action == 'newTagExplorer' ) YLEditor.gui.openTagExplorer();

	}
    async perspectiveActionListener(event) {
		let data = event.data;
		if ( !data || !data.action ) return;
        await YLEditor.gui.requestPerspectiveChange(data.action);
	}
	hierarchyChanged(event) {
		if ( YLEditor.gui.focusComponent(event.data) ) {
			// sort frame order
			let sortedFrames = $.makeArray(YLEditor.gui._ui.editpane.find('.ylcomponent-frame'));
			sortedFrames.sort(function(a,b) {
				return (parseInt($(a).css("zIndex"),10) || 0) - (parseInt($(b).css("zIndex"),10) || 0);
			});
			$(sortedFrames).each(function(i) { $(this).css("zIndex", i+11); });
		}
	}
}
