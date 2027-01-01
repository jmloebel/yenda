import {t} from '../../util/Localization.js';

/** Project-Admin controls for closed, independently enabled assistance tasks. */
export default class YLResearchAssistanceSettingsPanel {
	constructor() {
		this._project = null;
		this._configuration = null;
		this._transcriptionConfiguration = null;
		this._metadataConfiguration = null;
		this._loading = false;
		this._saveFailed = false;
		this._initUI();
		this.updateLanguage();
	}

	get element() { return this._ui.element; }
	_getEditorRuntime() { return typeof YLEditor !== 'undefined' ? YLEditor : null; }

	setProject(project) {
		this._project = project || null;
		this._configuration = null;
		this._transcriptionConfiguration = null;
		this._metadataConfiguration = null;
		this._saveFailed = false;
		this._render();
		if (this._project) void this.reload();
	}

	refreshRuntimeState() { this._render(); }

	async reload() {
		let editor = this._getEditorRuntime();
		if (!this._project || !editor?.manager?.getResearchAssistanceConfiguration) return;
		this._setLoading(true);
		try {
			let results = await Promise.allSettled([
				editor.manager.getResearchAssistanceConfiguration(this._project),
				editor.manager.getTranscriptionAssistanceConfiguration(this._project),
				editor.manager.getMetadataAssistanceConfiguration(this._project)
			]);
			this._configuration = results[0].status === 'fulfilled' ? results[0].value : {available:false,enabled:false,canConfigure:false};
			this._transcriptionConfiguration = results[1].status === 'fulfilled' ? results[1].value : {available:false,enabled:false,canConfigure:false};
			this._metadataConfiguration = results[2].status === 'fulfilled' ? results[2].value : {available:false,enabled:false,canConfigure:false};
			this._saveFailed = false;
		} catch (error) {
			this._configuration = {available: false, enabled: false, canConfigure: false};
			this._transcriptionConfiguration = {available: false, enabled: false, canConfigure: false};
			this._metadataConfiguration = {available: false, enabled: false, canConfigure: false};
		} finally {
			this._setLoading(false);
		}
	}

	async _setTranscriptionEnabled(enabled) {
		let editor = this._getEditorRuntime();
		if (!this._project || !editor?.manager?.configureTranscriptionAssistance || this._loading) return;
		this._setLoading(true);
		try {
			this._transcriptionConfiguration = await editor.manager.configureTranscriptionAssistance(this._project, enabled);
			this._saveFailed = false;
		} catch (error) { this._saveFailed = true; }
		finally { this._setLoading(false); }
	}

	async _setMetadataEnabled(enabled) {
		let editor = this._getEditorRuntime();
		if (!this._project || !editor?.manager?.configureMetadataAssistance || this._loading) return;
		this._setLoading(true);
		try {
			this._metadataConfiguration = await editor.manager.configureMetadataAssistance(this._project, enabled);
			this._saveFailed = false;
		} catch (error) {
			this._saveFailed = true;
		}
		finally { this._setLoading(false); }
	}

	async _setEnabled(enabled) {
		let editor = this._getEditorRuntime();
		if (!this._project || !editor?.manager?.configureResearchAssistance || this._loading) return;
		this._setLoading(true);
		try {
			this._configuration = await editor.manager.configureResearchAssistance(this._project, enabled);
			this._saveFailed = false;
		} catch (error) {
			this._saveFailed = true;
		} finally {
			this._setLoading(false);
		}
	}

	_setLoading(loading) {
		this._loading = !!loading;
		this._ui.element.attr('aria-busy', this._loading ? 'true' : 'false');
		this._render();
	}

	_initUI() {
		this._ui = {};
		this._ui.element = $(
			'<section class="settings-section-panel research-assistance-settings-panel">'
				+'<section class="settings-card research-assistance-settings-card">'
					+'<div class="settings-card-kicker"></div>'
					+'<h2 class="settings-card-title"></h2>'
					+'<p class="research-assistance-settings-intro"></p>'
					+'<div class="research-assistance-profile research-assistance-polygon-profile">'
						+'<span class="research-assistance-profile-icon"><i class="fas fa-wand-magic-sparkles" aria-hidden="true"></i></span>'
						+'<span class="research-assistance-profile-copy"><strong></strong><small></small></span>'
						+'<div class="form-check form-switch"><input class="form-check-input research-assistance-toggle" type="checkbox" role="switch"><label class="form-check-label"></label></div>'
					+'</div>'
					+'<div class="research-assistance-profile research-assistance-transcription-profile">'
						+'<span class="research-assistance-profile-icon"><i class="fas fa-text-width" aria-hidden="true"></i></span>'
						+'<span class="research-assistance-profile-copy"><strong></strong><small></small></span>'
						+'<div class="form-check form-switch"><input class="form-check-input research-assistance-transcription-toggle" type="checkbox" role="switch"><label class="form-check-label"></label></div>'
					+'</div>'
					+'<div class="research-assistance-profile research-assistance-metadata-profile">'
						+'<span class="research-assistance-profile-icon"><i class="fas fa-list-check" aria-hidden="true"></i></span>'
						+'<span class="research-assistance-profile-copy"><strong></strong><small></small></span>'
						+'<div class="form-check form-switch"><input class="form-check-input research-assistance-metadata-toggle" type="checkbox" role="switch"><label class="form-check-label"></label></div>'
					+'</div>'
					+'<p class="research-assistance-settings-privacy"></p>'
					+'<div class="research-assistance-settings-status" role="status" aria-live="polite"></div>'
				+'</section>'
			+'</section>'
		);
		this._ui.kicker = this._ui.element.find('.settings-card-kicker');
		this._ui.title = this._ui.element.find('.settings-card-title');
		this._ui.intro = this._ui.element.find('.research-assistance-settings-intro');
		this._ui.profileTitle = this._ui.element.find('.research-assistance-polygon-profile .research-assistance-profile-copy strong');
		this._ui.profileDetail = this._ui.element.find('.research-assistance-polygon-profile .research-assistance-profile-copy small');
		this._ui.toggle = this._ui.element.find('.research-assistance-toggle');
		this._ui.toggleLabel = this._ui.element.find('.research-assistance-polygon-profile .form-check-label');
		this._ui.transcriptionProfileTitle = this._ui.element.find('.research-assistance-transcription-profile strong');
		this._ui.transcriptionProfileDetail = this._ui.element.find('.research-assistance-transcription-profile small');
		this._ui.transcriptionToggle = this._ui.element.find('.research-assistance-transcription-toggle');
		this._ui.transcriptionToggleLabel = this._ui.element.find('.research-assistance-transcription-profile .form-check-label');
		this._ui.metadataProfileTitle = this._ui.element.find('.research-assistance-metadata-profile strong');
		this._ui.metadataProfileDetail = this._ui.element.find('.research-assistance-metadata-profile small');
		this._ui.metadataToggle = this._ui.element.find('.research-assistance-metadata-toggle');
		this._ui.metadataToggleLabel = this._ui.element.find('.research-assistance-metadata-profile .form-check-label');
		this._ui.privacy = this._ui.element.find('.research-assistance-settings-privacy');
		this._ui.status = this._ui.element.find('.research-assistance-settings-status');
		this._ui.toggle.on('change', () => void this._setEnabled(this._ui.toggle.prop('checked')));
		this._ui.transcriptionToggle.on('change', () => void this._setTranscriptionEnabled(this._ui.transcriptionToggle.prop('checked')));
		this._ui.metadataToggle.on('change', () => void this._setMetadataEnabled(this._ui.metadataToggle.prop('checked')));
	}

	updateLanguage() {
		this._ui.kicker.text(t('assistance.settings.kicker'));
		this._ui.title.text(t('assistance.settings.title'));
		this._ui.intro.text(t('assistance.settings.intro'));
		this._ui.profileTitle.text(t('assistance.settings.polygonTitle'));
		this._ui.profileDetail.text(t('assistance.settings.polygonDetail'));
		this._ui.transcriptionProfileTitle.text(t('assistance.settings.transcriptionTitle'));
		this._ui.transcriptionProfileDetail.text(t('assistance.settings.transcriptionDetail'));
		this._ui.metadataProfileTitle.text(t('assistance.settings.metadataTitle'));
		this._ui.metadataProfileDetail.text(t('assistance.settings.metadataDetail'));
		this._ui.toggleLabel.text(t('assistance.settings.enable'));
		this._ui.transcriptionToggleLabel.text(t('assistance.settings.enable'));
		this._ui.metadataToggleLabel.text(t('assistance.settings.enable'));
		this._ui.privacy.text(t('assistance.settings.privacy'));
		this._render();
	}

	_render() {
		let config = this._configuration;
		let available = config?.available === true;
		let enabled = available && config?.enabled === true;
		let transcription = this._transcriptionConfiguration;
		let transcriptionAvailable = transcription?.available === true;
		let transcriptionEnabled = transcriptionAvailable && transcription?.enabled === true;
		let metadata = this._metadataConfiguration;
		let metadataAvailable = metadata?.available === true;
		let metadataEnabled = metadataAvailable && metadata?.enabled === true;
		this._ui.toggle.prop('checked', enabled);
		this._ui.toggle.prop('disabled', this._loading || !available || config?.canConfigure !== true);
		this._ui.transcriptionToggle.prop('checked', transcriptionEnabled);
		this._ui.transcriptionToggle.prop('disabled', this._loading || !transcriptionAvailable || transcription?.canConfigure !== true);
		this._ui.metadataToggle.prop('checked', metadataEnabled);
		this._ui.metadataToggle.prop('disabled', this._loading || !metadataAvailable || metadata?.canConfigure !== true);
		this._ui.status.removeClass('is-error');
		if (!this._project) this._ui.status.text(t('assistance.settings.noProject'));
		else if (this._loading) this._ui.status.text(t('assistance.settings.loading'));
		else if (this._saveFailed) this._ui.status.text(t('assistance.settings.saveFailed')).addClass('is-error');
		else if (!available) this._ui.status.text(t('assistance.settings.unavailable'));
		else if (!transcriptionAvailable) this._ui.status.text(t('assistance.settings.transcriptionUnavailable'));
		else if (!metadataAvailable) this._ui.status.text(t('assistance.settings.unavailable'));
		else this._ui.status.text((enabled || transcriptionEnabled || metadataEnabled) ? t('assistance.settings.enabled') : t('assistance.settings.disabled'));
	}
}
