import YendaPerspective from './YendaPerspective.js';
import YLBase from '../../model/YLBase.js';
import YLQuickInfo from '../../model/YLQuickInfo.js';
import YLMessageTypes from '../../events/YLMessageTypes.js';
import MetadataHelper from '../../util/MetadataHelper.js';
import {getUILocale, t} from '../../util/Localization.js';
import {
	PUBLICATION_PREVIEW_STATES,
	getPublicationPreviewPresentation,
	normalizePublicationPreviewMessage
} from '../../util/PublicationPreviewProtocol.js';

const PREVIEW_LOAD_TIMEOUT_MS = 10 * 60 * 1000;

/**
 * Embedded counterpart to the Java client's external live-preview action.
 * The external action remains available while the web client additionally
 * reports the previewer's real loading, ready and failure states in place.
 *
 * @author Jens-Martin Loebel
 */
export default class YLPreviewPerspective extends YendaPerspective {
	constructor() {
		super('preview');
		this._project = null;
		this._previewState = PUBLICATION_PREVIEW_STATES.NO_PROJECT;
		this._previewDetail = '';
		this._previewSessionCounter = 0;
		this._previewSession = '';
		this._currentPreviewBaseURL = null;
		this._currentPreviewURL = null;
		this._previewTimeout = null;
		this._pendingElementUUID = null;
		this._boundPreviewMessageHandler = (event) => this._receivePreviewMessage(event);

		this.initPerspective();
		window.addEventListener('message', this._boundPreviewMessageHandler);
	}

	setProject(project) {
		let previousProjectID = this._project && Number.isFinite(this._project.id) ? this._project.id : null;
		let nextProjectID = project && Number.isFinite(project.id) ? project.id : null;
		this._project = project || null;
		if ( previousProjectID !== nextProjectID ) this._pendingElementUUID = null;
		this._applyProjectContext(false);
	}

	clearProject() {
		this.setProject(null);
	}

	_getEditorRuntime() {
		return (typeof YLEditor !== 'undefined') ? YLEditor : null;
	}

	becameVisible() {
		this._applyProjectContext(false);
	}

	showElement(element) {
		let uuid = null;
		if ( !element ) return;
		if ( element instanceof YLBase || element instanceof YLQuickInfo ) uuid = element.uuid;
		else uuid = element;
		if ( uuid == null || !this._project ) return;

		this._pendingElementUUID = String(uuid);
		this._applyPendingElement();
	}

	_reloadPreview() {
		this._applyProjectContext(true);
	}

	async _showPreviewSettings() {
		let editor = this._getEditorRuntime();
		if ( !editor || !editor.gui ) return false;
		let settingsPerspective = typeof editor.gui.getPerspective === 'function' ? editor.gui.getPerspective('settings') : null;
		let perspectiveChanged = typeof editor.gui.requestPerspectiveChange === 'function'
			? await editor.gui.requestPerspectiveChange('settings')
			: (editor.gui.showPerspective('settings'), true);
		if ( !perspectiveChanged ) return false;
		if ( settingsPerspective && typeof settingsPerspective.showPreviewSettings === 'function' ) {
			settingsPerspective.showPreviewSettings();
			return true;
		}
		if ( settingsPerspective && typeof settingsPerspective.showSection === 'function' ) return settingsPerspective.showSection('exports');
		return true;
	}

	_showHome() {
		this._pendingElementUUID = null;
		if ( this._previewState !== PUBLICATION_PREVIEW_STATES.READY ) return;
		let frameWindow = this._ui.previewer[0] ? this._ui.previewer[0].contentWindow : null;
		if ( frameWindow ) frameWindow.location.hash = '';
	}

	_openPreviewInNewWindow() {
		let previewURL = this._getPreviewURL();
		if ( previewURL == null ) return false;
		let externalURL = new URL(previewURL);
		if ( this._pendingElementUUID ) externalURL.hash = '#' + this._pendingElementUUID;
		window.open(externalURL.toString(), '_blank', 'noopener,noreferrer');
		return true;
	}

	_getLegacyAPIBaseURL() {
		let editor = this._getEditorRuntime();
		let manager = editor && editor.manager ? editor.manager : null;
		return manager && typeof manager.getLegacyAPIBaseURL === 'function'
			? manager.getLegacyAPIBaseURL()
			: '/api/legacy/';
	}

	_getPreviewEntryURL() {
		let legacyBase = this._getLegacyAPIBaseURL();
		let previewURL = new URL(legacyBase, window.location.href);
		previewURL.search = '';
		previewURL.hash = '';

		if ( /\/api\/legacy\/?$/i.test(previewURL.pathname) ) {
			previewURL.pathname = previewURL.pathname.replace(/\/api\/legacy\/?$/i, '/app/previewer/index.html');
			return previewURL;
		}

		return new URL('app/previewer/index.html', window.location.href);
	}

	_getPreviewURL(session='') {
		if ( !this._project ) return null;
		let token = MetadataHelper.findPreferenceValue(this._project, 'admin.publication.token');
		if ( token == null || token.length === 0 ) return null;
		let previewURL = this._getPreviewEntryURL();
		let legacyBase = this._getLegacyAPIBaseURL();
		if ( legacyBase ) previewURL.searchParams.set('apiBase', new URL(legacyBase, window.location.href).toString());
		previewURL.searchParams.set('project', this._project.id);
		previewURL.searchParams.set('token', token);
		previewURL.searchParams.set('lang', getUILocale());
		if ( session ) previewURL.searchParams.set('session', session);
		return previewURL.toString();
	}

	_applyProjectContext(forceReload=false) {
		this._renderProjectContext();

		if ( !this._project ) {
			this._clearPreviewLoad();
			this._currentPreviewBaseURL = null;
			this._currentPreviewURL = null;
			this._ui.previewer.attr('src', 'about:blank');
			this._setPreviewState(PUBLICATION_PREVIEW_STATES.NO_PROJECT);
			return;
		}

		let basePreviewURL = this._getPreviewURL();
		if ( basePreviewURL == null ) {
			this._clearPreviewLoad();
			this._currentPreviewBaseURL = null;
			this._currentPreviewURL = null;
			this._ui.previewer.attr('src', 'about:blank');
			this._setPreviewState(PUBLICATION_PREVIEW_STATES.MISSING_TOKEN);
			return;
		}

		if ( !forceReload && this._currentPreviewBaseURL === basePreviewURL && (
			this._previewState === PUBLICATION_PREVIEW_STATES.LOADING
			|| this._previewState === PUBLICATION_PREVIEW_STATES.READY
		) ) return;

		this._startPreviewLoad(forceReload);
	}

	_startPreviewLoad(forceReload=false) {
		this._clearPreviewLoad();
		this._previewSession = String(++this._previewSessionCounter);
		this._currentPreviewBaseURL = this._getPreviewURL();
		this._currentPreviewURL = this._getPreviewURL(this._previewSession);
		if ( this._currentPreviewURL == null ) {
			this._setPreviewState(PUBLICATION_PREVIEW_STATES.MISSING_TOKEN);
			return;
		}

		this._setPreviewState(PUBLICATION_PREVIEW_STATES.LOADING);
		let frame = this._ui.previewer[0];
		if ( forceReload && frame && frame.contentWindow ) frame.contentWindow.location.replace(this._currentPreviewURL);
		else this._ui.previewer.attr('src', this._currentPreviewURL);

		this._previewTimeout = window.setTimeout(() => {
			if ( this._previewState !== PUBLICATION_PREVIEW_STATES.LOADING ) return;
			this._setPreviewState(
				PUBLICATION_PREVIEW_STATES.ERROR,
				t('preview.timeout')
			);
		}, PREVIEW_LOAD_TIMEOUT_MS);
	}

	_receivePreviewMessage(event) {
		let frame = this._ui.previewer[0];
		if ( !frame || event.source !== frame.contentWindow || event.origin !== window.location.origin || !this._project ) return;
		let message = normalizePublicationPreviewMessage(event.data, this._project.id, this._previewSession);
		if ( !message ) return;

		if ( message.status === PUBLICATION_PREVIEW_STATES.LOADING ) {
			this._setPreviewState(PUBLICATION_PREVIEW_STATES.LOADING, message.message);
			return;
		}

		this._clearPreviewTimeout();
		if ( message.status === PUBLICATION_PREVIEW_STATES.READY ) {
			this._setPreviewState(PUBLICATION_PREVIEW_STATES.READY);
			this._applyPendingElement();
			return;
		}

		this._setPreviewState(PUBLICATION_PREVIEW_STATES.ERROR, message.message);
	}

	_applyPendingElement() {
		if ( !this._pendingElementUUID || this._previewState !== PUBLICATION_PREVIEW_STATES.READY ) return;
		let frameWindow = this._ui.previewer[0] ? this._ui.previewer[0].contentWindow : null;
		if ( frameWindow ) frameWindow.location.hash = '#' + this._pendingElementUUID;
	}

	_setPreviewState(state, detail='') {
		this._previewState = state;
		this._previewDetail = detail;
		let presentation = getPublicationPreviewPresentation(state, detail);
		let ready = state === PUBLICATION_PREVIEW_STATES.READY;
		let canOpen = this._getPreviewURL() != null;
		let canReload = canOpen && state !== PUBLICATION_PREVIEW_STATES.LOADING;
		let canRetry = canOpen && state === PUBLICATION_PREVIEW_STATES.ERROR;

		this._ui.element.attr('data-preview-state', state);
		this._ui.runtimeStatus.attr('data-state', state).text(presentation.label);
		this._ui.noticeIcon.attr('class', 'preview-state-icon ' + presentation.icon);
		this._ui.noticeTitle.text(presentation.title);
		this._ui.noticeDetail.text(presentation.detail);
		this._ui.notice.toggleClass('invisible', ready);
		this._ui.previewer.toggleClass('invisible', !ready);
		this._ui.retryButton.toggleClass('invisible', !canRetry).prop('disabled', !canRetry);
		this._ui.noticeSettingsButton.toggleClass('invisible', state === PUBLICATION_PREVIEW_STATES.NO_PROJECT);
		this._ui.noticeOpenButton.toggleClass('invisible', !canOpen).prop('disabled', !canOpen);
		this._ui.homeButton.prop('disabled', !ready);
		this._ui.reloadButton.prop('disabled', !canReload);
		this._ui.openButton.prop('disabled', !canOpen);
	}

	_renderProjectContext() {
		let title = this._project ? MetadataHelper.getProjectTitle(this._project) : t('common.noActiveProject');
		this._ui.projectContext.text(title || t('common.projectFallback', {id: this._project.id}));
	}

	_clearPreviewTimeout() {
		if ( this._previewTimeout != null ) window.clearTimeout(this._previewTimeout);
		this._previewTimeout = null;
	}

	_clearPreviewLoad() {
		this._clearPreviewTimeout();
		this._previewSession = '';
	}

	receiveMessage(message) {
		if ( message !== YLMessageTypes.PREFERENCE_MODIFIED ) return;
		this._applyProjectContext(this.visible);
	}

	updateLanguage() {
		this._ui.button.attr({title: t('shell.preview'), 'aria-label': t('shell.preview')});
		this._ui.element.find('.btn-group').first().attr('aria-label', t('preview.navigation'));
		this._ui.homeButton.attr({title: t('preview.home'), 'aria-label': t('preview.home')});
		this._ui.reloadButton.attr({title: t('preview.reload'), 'aria-label': t('preview.reload')});
		this._ui.element.find('.settings-action').attr({title: t('preview.settings'), 'aria-label': t('preview.settings')});
		this._ui.openButton.attr({title: t('preview.openLegacy'), 'aria-label': t('preview.open')});
		this._ui.retryButton.text(t('common.retry'));
		this._ui.noticeSettingsButton.text(t('preview.settingsOpen'));
		this._ui.noticeOpenButton.text(t('preview.openShort'));
		this._ui.previewer.attr('title', t('preview.frameTitle'));
		this._renderProjectContext();
		this._setPreviewState(this._previewState, this._previewDetail);
		if ( this._project && this.visible ) this._applyProjectContext(true);
	}

	initPerspective() {
		this._ui = {};
		this._ui.template = `<div class="yleditor-perspective yleditor-previewpane invisible" data-preview-state="no-project">
		<div class="toolbar-pane">
			<nav class="toolbar-area navbar navbar-expand-sm navbar-dark bg-dark">
				<div class="btn-group" role="group" aria-label="Vorschau-Navigation">
					<button type="button" class="yendaui-action home-action btn btn-sm btn-light" title="Startseite" aria-label="Startseite"><i class="fas fa-home"></i></button>
					<button type="button" class="yendaui-action reload-action btn btn-sm btn-light" title="Vorschau neu laden" aria-label="Vorschau neu laden"><i class="fas fa-redo"></i></button>
					<button type="button" class="yendaui-action settings-action btn btn-sm btn-light" title="Publikationseinstellungen" aria-label="Publikationseinstellungen"><i class="fas fa-cog"></i></button>
					<button type="button" class="yendaui-action open-action btn btn-sm btn-light" title="Wie im Legacy-Client in einem neuen Fenster öffnen" aria-label="Vorschau in neuem Fenster öffnen"><i class="fas fa-external-link-alt"></i></button>
				</div>
				<hr class="taskbar-divider">
				<div class="preview-toolbar-context"><i class="fas fa-eye" aria-hidden="true"></i><span class="preview-project-context">Kein Projekt aktiv</span></div>
				<div class="preview-runtime-status" data-state="no-project" role="status" aria-live="polite">Keine Vorschau</div>
			</nav>
		</div>
		<div class="preview-stage">
			<section class="preview-notice ylcomponent-frame selected" role="status" aria-live="polite">
				<div class="preview-state-card">
					<i class="preview-state-icon fas fa-folder-open" aria-hidden="true"></i>
					<h2 class="preview-state-title">Kein Projekt ausgewählt</h2>
					<p class="preview-state-detail">Wählen Sie zuerst ein Projekt im Tab Meine Projekte aus.</p>
					<div class="preview-state-actions">
						<button type="button" class="btn btn-sm btn-light preview-retry-action invisible">Erneut laden</button>
						<button type="button" class="btn btn-sm btn-outline-light preview-settings-action invisible">Einstellungen öffnen</button>
						<button type="button" class="btn btn-sm btn-outline-light preview-open-action invisible">In neuem Fenster öffnen</button>
					</div>
				</div>
			</section>
			<iframe title="Publikationsvorschau" sandbox="allow-scripts allow-same-origin" class="ylcomponent-frame selected preview-frame invisible" src="about:blank"></iframe>
		</div>
	</div>`;

		this._ui.element = $(this._ui.template);
		this._ui.buttonTemplate = '<button class="'+this._name+'-tab yendaui-tab btn btn-sm btn-dark"><i class="fas fa-eye"></i></button>';
		this._ui.button = $(this._ui.buttonTemplate);

		this._ui.notice = this._ui.element.find('.preview-notice');
		this._ui.noticeIcon = this._ui.element.find('.preview-state-icon');
		this._ui.noticeTitle = this._ui.element.find('.preview-state-title');
		this._ui.noticeDetail = this._ui.element.find('.preview-state-detail');
		this._ui.previewer = this._ui.element.find('.preview-frame');
		this._ui.projectContext = this._ui.element.find('.preview-project-context');
		this._ui.runtimeStatus = this._ui.element.find('.preview-runtime-status');
		this._ui.homeButton = this._ui.element.find('.home-action');
		this._ui.reloadButton = this._ui.element.find('.reload-action');
		this._ui.openButton = this._ui.element.find('.open-action');
		this._ui.retryButton = this._ui.element.find('.preview-retry-action');
		this._ui.noticeSettingsButton = this._ui.element.find('.preview-settings-action');
		this._ui.noticeOpenButton = this._ui.element.find('.preview-open-action');

		this._ui.homeButton.on('click', () => this._showHome());
		this._ui.reloadButton.on('click', () => this._reloadPreview());
		this._ui.element.find('.settings-action, .preview-settings-action').on('click', () => void this._showPreviewSettings());
		this._ui.element.find('.open-action, .preview-open-action').on('click', () => this._openPreviewInNewWindow());
		this._ui.retryButton.on('click', () => this._reloadPreview());
		this._ui.previewer.on('load', () => {
			if ( this._previewState === PUBLICATION_PREVIEW_STATES.LOADING ) {
				this._setPreviewState(PUBLICATION_PREVIEW_STATES.LOADING, t('preview.frameLoaded'));
			}
		});

		this._renderProjectContext();
		this._setPreviewState(PUBLICATION_PREVIEW_STATES.NO_PROJECT);
		this.updateLanguage();
	}
}
