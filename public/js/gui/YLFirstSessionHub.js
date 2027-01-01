import {hideModal, showModal} from '../util/BootstrapComponents.js';
import {markFirstSessionEntry, readFirstSessionEntry, shouldShowFirstSessionEntry} from '../util/FirstSessionEntry.js';
import {t} from '../util/Localization.js';

export default class YLFirstSessionHub {
	constructor(options={}) {
		this._storage = options.storage;
		this._handlers = {
			start: typeof options.onStart === 'function' ? options.onStart : null,
			import: typeof options.onImport === 'function' ? options.onImport : null,
			demo: typeof options.onDemo === 'function' ? options.onDemo : null,
			groups: typeof options.onExploreGroups === 'function' ? options.onExploreGroups : null,
			search: typeof options.onExploreSearch === 'function' ? options.onExploreSearch : null,
			preview: typeof options.onExplorePreview === 'function' ? options.onExplorePreview : null
		};
		this._user = null;
		this._project = null;
		this._access = {canEdit: false, canAdmin: false};
		this._state = 'choices';
		this._busy = false;
		this._programmaticHide = false;
		this._progress = '';
		this._errorCode = '';
		this._errorScope = 'demo';
		this._lastAction = 'start';
		this._ui = this._buildUI();
		this._bindActions();
		this.updateLanguage();
	}

	get element() { return this._ui.element; }

	display({selfHosting=false, user=null, project=null, accessContext={}, force=false}={}) {
		if ( !shouldShowFirstSessionEntry({selfHosting, user, project, force, storage: this._storage}) ) return false;
		this._user = user;
		this._project = project;
		this._access = {
			canEdit: accessContext && accessContext.canEdit === true,
			canAdmin: accessContext && accessContext.canAdmin === true
		};
		this._state = 'choices';
		this._busy = false;
		this._progress = '';
		this._errorCode = '';
		this._errorScope = 'demo';
		this._lastAction = 'start';
		this.updateLanguage();
		showModal(this._ui.element, {backdrop: 'static', keyboard: true, focus: true});
		return true;
	}

	hide() {
		this._programmaticHide = true;
		try { hideModal(this._ui.element); }
		finally { this._programmaticHide = false; }
	}

	updateLanguage() {
		this._ui.title.text(t('firstSession.title'));
		this._ui.kicker.text(t('firstSession.kicker'));
		this._ui.intro.text(t('firstSession.intro'));
		this._ui.dismiss.text(t('firstSession.later'));
		this._ui.close.attr('aria-label', t('common.close'));
		this._ui.back.text(t('onboarding.back'));
		this._ui.demoInstall.text(t('firstSession.demo.install'));
		this._ui.cards.each((_index, element) => {
			let card = $(element);
			let action = card.attr('data-action');
			card.find('.first-session-card-title').text(t(`firstSession.${action}.title`));
			card.find('.first-session-card-description').text(t(`firstSession.${action}.description`));
			card.find('.first-session-card-action span').text(t(`firstSession.${action}.action`));
		});
		this._ui.demoConfirmTitle.text(t('firstSession.demo.confirmTitle'));
		this._ui.demoConfirmText.text(t('firstSession.demo.confirmText'));
		this._ui.demoContents.text(t('firstSession.demo.contents'));
		this._ui.demoLicenseLabel.text(t('firstSession.demo.licenseLabel'));
		this._ui.demoLicense.text(t('firstSession.demo.license'));
		this._ui.demoAttribution.text(t('firstSession.demo.attribution'));
		this._ui.completeTitle.text(t('firstSession.demo.completeTitle'));
		this._ui.completeText.text(t('firstSession.demo.completeText'));
		this._ui.exploreGroups.find('span').text(t('firstSession.demo.exploreGroups'));
		this._ui.exploreSearch.find('span').text(t('firstSession.demo.exploreSearch'));
		this._ui.explorePreview.find('span').text(t('firstSession.demo.explorePreview'));
		this._ui.done.text(t('common.done'));
		this._renderState();
	}

	_buildUI() {
		let element = $(`<div class="modal fade first-session-modal" tabindex="-1" role="dialog" aria-labelledby="first-session-title" aria-describedby="first-session-intro">
			<div class="modal-dialog modal-dialog-centered modal-xl" role="document"><div class="modal-content">
				<div class="modal-header first-session-header"><div><div class="first-session-kicker"></div><h2 class="modal-title" id="first-session-title"></h2></div><button type="button" class="btn-close first-session-close"></button></div>
				<div class="modal-body">
					<section class="first-session-choices"><p class="first-session-intro" id="first-session-intro"></p><div class="first-session-grid">
						<article class="first-session-card" data-action="start"><div class="first-session-card-icon"><i class="fas fa-image" aria-hidden="true"></i></div><h3 class="first-session-card-title"></h3><p class="first-session-card-description"></p><button type="button" class="btn btn-primary first-session-card-action"><i class="fas fa-upload" aria-hidden="true"></i><span></span></button><p class="first-session-card-lock" hidden></p></article>
						<article class="first-session-card" data-action="import"><div class="first-session-card-icon"><i class="fas fa-file-import" aria-hidden="true"></i></div><h3 class="first-session-card-title"></h3><p class="first-session-card-description"></p><button type="button" class="btn btn-primary first-session-card-action"><i class="fas fa-arrow-right" aria-hidden="true"></i><span></span></button><p class="first-session-card-lock" hidden></p></article>
						<article class="first-session-card" data-action="demo"><div class="first-session-card-icon"><i class="fas fa-compass" aria-hidden="true"></i></div><h3 class="first-session-card-title"></h3><p class="first-session-card-description"></p><button type="button" class="btn btn-primary first-session-card-action"><i class="fas fa-box-open" aria-hidden="true"></i><span></span></button><p class="first-session-card-lock" hidden></p></article>
					</div></section>
					<section class="first-session-demo-confirm" hidden><div class="first-session-demo-badge"><i class="fas fa-shield-alt" aria-hidden="true"></i></div><h3 class="first-session-demo-confirm-title" tabindex="-1"></h3><p class="first-session-demo-confirm-text"></p><ul><li class="first-session-demo-contents"></li><li><strong class="first-session-demo-license-label"></strong> <a class="first-session-demo-license" href="https://creativecommons.org/publicdomain/zero/1.0/" target="_blank" rel="noopener noreferrer"></a></li><li class="first-session-demo-attribution"></li></ul><div class="first-session-inline-actions"><button type="button" class="btn btn-outline-secondary first-session-back"></button><button type="button" class="btn btn-primary first-session-demo-install"></button></div></section>
					<section class="first-session-busy" hidden aria-live="polite" aria-atomic="true"><div class="spinner-border text-primary" role="status" aria-hidden="true"></div><h3 tabindex="-1"></h3><p></p></section>
					<section class="first-session-error alert alert-danger" hidden role="alert"><h3 tabindex="-1"></h3><p></p><button type="button" class="btn btn-outline-danger first-session-error-back"></button></section>
					<section class="first-session-complete" hidden><div class="first-session-complete-icon"><i class="fas fa-check" aria-hidden="true"></i></div><h3 class="first-session-complete-title" tabindex="-1"></h3><p class="first-session-complete-text"></p><div class="first-session-explore-actions"><button type="button" class="btn btn-outline-primary first-session-explore-groups"><i class="fas fa-folder-open" aria-hidden="true"></i><span></span></button><button type="button" class="btn btn-outline-primary first-session-explore-search"><i class="fas fa-search" aria-hidden="true"></i><span></span></button><button type="button" class="btn btn-primary first-session-explore-preview"><i class="fas fa-eye" aria-hidden="true"></i><span></span></button></div><button type="button" class="btn btn-link first-session-done"></button></section>
				</div>
				<div class="modal-footer first-session-footer"><button type="button" class="btn btn-link first-session-dismiss"></button></div>
			</div></div>
		</div>`);
		$('body').append(element);
		return {
			element,
			title: element.find('.modal-title'), kicker: element.find('.first-session-kicker'), intro: element.find('.first-session-intro'),
			close: element.find('.first-session-close'), dismiss: element.find('.first-session-dismiss'), cards: element.find('.first-session-card'),
			choices: element.find('.first-session-choices'), confirm: element.find('.first-session-demo-confirm'), busy: element.find('.first-session-busy'),
			error: element.find('.first-session-error'), complete: element.find('.first-session-complete'), footer: element.find('.first-session-footer'),
			back: element.find('.first-session-back'), demoInstall: element.find('.first-session-demo-install'), errorBack: element.find('.first-session-error-back'),
			demoConfirmTitle: element.find('.first-session-demo-confirm-title'), demoConfirmText: element.find('.first-session-demo-confirm-text'), demoContents: element.find('.first-session-demo-contents'),
			demoLicenseLabel: element.find('.first-session-demo-license-label'), demoLicense: element.find('.first-session-demo-license'), demoAttribution: element.find('.first-session-demo-attribution'),
			completeTitle: element.find('.first-session-complete-title'), completeText: element.find('.first-session-complete-text'),
			exploreGroups: element.find('.first-session-explore-groups'), exploreSearch: element.find('.first-session-explore-search'), explorePreview: element.find('.first-session-explore-preview'), done: element.find('.first-session-done')
		};
	}

	_bindActions() {
		this._ui.element.on('hide.bs.modal', (event) => {
			if ( this._busy && !this._programmaticHide ) {
				event.preventDefault();
				return;
			}
			if ( this._user && this._project && !readFirstSessionEntry(this._user, this._project, this._storage) ) {
				markFirstSessionEntry(this._user, this._project, 'dismissed', this._storage);
			}
		});
		this._ui.close.on('click', () => this._dismiss());
		this._ui.dismiss.on('click', () => this._dismiss());
		this._ui.cards.find('.first-session-card-action').on('click', (event) => {
			let action = $(event.currentTarget).closest('.first-session-card').attr('data-action');
			this._lastAction = action;
			if ( action === 'demo' ) {
				this._state = 'confirm';
				this._renderState();
				this._focusSoon(this._ui.demoConfirmTitle);
				return;
			}
			void this._runSimpleAction(action);
		});
		this._ui.back.on('click', () => { this._state = 'choices'; this._errorCode = ''; this._renderState(); this._focusChoice('demo'); });
		this._ui.errorBack.on('click', () => {
			let action = this._errorScope === 'demo' ? 'demo' : this._lastAction;
			this._state = 'choices';
			this._errorCode = '';
			this._errorScope = 'demo';
			this._renderState();
			this._focusChoice(action);
		});
		this._ui.demoInstall.on('click', () => { void this._installDemo(); });
		this._ui.exploreGroups.on('click', () => this._finishJourney('groups'));
		this._ui.exploreSearch.on('click', () => this._finishJourney('search'));
		this._ui.explorePreview.on('click', () => this._finishJourney('preview'));
		this._ui.done.on('click', () => this.hide());
	}

	_renderState() {
		let choices = this._state === 'choices';
		this._ui.choices.prop('hidden', !choices);
		this._ui.confirm.prop('hidden', this._state !== 'confirm');
		this._ui.busy.prop('hidden', this._state !== 'busy');
		this._ui.error.prop('hidden', this._state !== 'error');
		this._ui.complete.prop('hidden', this._state !== 'complete');
		this._ui.footer.prop('hidden', !choices);
		this._ui.close.prop('disabled', this._busy).attr('aria-disabled', this._busy ? 'true' : 'false');
		let permissionMessage = t('firstSession.permission.admin');
		for ( let action of ['start', 'import', 'demo'] ) {
			let card = this._ui.cards.filter(`[data-action="${action}"]`);
			let allowed = action === 'start' ? this._access.canEdit : this._access.canAdmin;
			card.toggleClass('locked', !allowed).find('.first-session-card-action').prop('disabled', !allowed || this._busy);
			card.find('.first-session-card-lock').prop('hidden', allowed).text(action === 'start' ? t('firstSession.permission.edit') : permissionMessage);
		}
		if ( this._state === 'busy' ) {
			this._ui.busy.find('h3').text(t('firstSession.demo.installing'));
			this._ui.busy.find('p').text(this._progress || t('firstSession.demo.preparing'));
		}
		if ( this._state === 'error' ) {
			let isDemoError = this._errorScope === 'demo';
			this._ui.error.find('h3').text(t(isDemoError ? 'firstSession.demo.errorTitle' : 'firstSession.action.errorTitle'));
			this._ui.error.find('p').text(t(isDemoError ? `firstSession.demo.error.${this._errorCode || 'unknown'}` : 'firstSession.action.error'));
			this._ui.errorBack.text(t('onboarding.back'));
		}
	}

	async _runSimpleAction(action) {
		let handler = this._handlers[action];
		if ( !handler || (action === 'start' && !this._access.canEdit) || (action === 'import' && !this._access.canAdmin) ) return false;
		this._busy = true;
		this._renderState();
		try {
			let result = await handler({project: this._project});
			if ( result === false ) throw new Error('action_failed');
			markFirstSessionEntry(this._user, this._project, action, this._storage);
			this.hide();
			return true;
		} catch (_error) {
			this._errorScope = 'action';
			this._errorCode = 'action_failed';
			this._state = 'error';
			this._focusSoon(this._ui.error.find('h3'));
			return false;
		} finally {
			this._busy = false;
			this._renderState();
		}
	}

	async _installDemo() {
		if ( this._busy || !this._access.canAdmin || !this._handlers.demo ) return false;
		this._busy = true;
		this._state = 'busy';
		this._progress = t('firstSession.demo.preparing');
		this._renderState();
		this._focusSoon(this._ui.busy.find('h3'));
		try {
			let result = await this._handlers.demo({
				project: this._project,
				onProgress: (message) => { this._progress = message || t('firstSession.demo.installing'); this._renderState(); }
			});
			if ( !result ) throw new Error('unknown');
			markFirstSessionEntry(this._user, this._project, 'demo', this._storage);
			this._state = 'complete';
			this._renderState();
			this._focusSoon(this._ui.completeTitle);
			return true;
		} catch (error) {
			this._errorScope = 'demo';
			this._errorCode = error && typeof error.code === 'string' ? error.code : 'unknown';
			this._state = 'error';
			this._renderState();
			this._focusSoon(this._ui.error.find('h3'));
			return false;
		} finally {
			this._busy = false;
			this._renderState();
		}
	}

	_dismiss() {
		if ( this._busy ) return;
		markFirstSessionEntry(this._user, this._project, 'dismissed', this._storage);
		this.hide();
	}

	_finishJourney(action) {
		this.hide();
		let handler = this._handlers[action];
		if ( handler ) void Promise.resolve().then(() => handler({project: this._project})).catch(() => {});
	}

	_focusChoice(action) {
		this._focusSoon(this._ui.cards.filter(`[data-action="${action}"]`).find('.first-session-card-action'));
	}

	_focusSoon(element) {
		if ( !element || element.length === 0 ) return;
		window.setTimeout(() => element.trigger('focus'), 0);
	}
}
