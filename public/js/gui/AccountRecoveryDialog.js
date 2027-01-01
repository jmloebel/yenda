import UILanguageSwitcher from './UILanguageSwitcher.js';
import {hideModal, showModal} from '../util/BootstrapComponents.js';
import {t} from '../util/Localization.js';

/** Accessible request/reset journey for the opt-in browser recovery API. */
export default class AccountRecoveryDialog {
	constructor() {
		this._manager = null;
		this._mode = 'request';
		this._token = '';
		this._enabled = true;
		this._completed = false;
		this._returnHandler = null;
		this._ui = {};
		this._ui.element = $(`<div class="modal fade yleditor-logindialog yleditor-recoverydialog" tabindex="-1" role="dialog" aria-modal="true" aria-labelledby="yenda-recovery-title" aria-describedby="yenda-recovery-description">
			<div class="modal-dialog modal-dialog-centered" role="document"><div class="modal-content">
				<div class="modal-header login-brand-header"><img src="img/yenda-logo.png" alt="Yenda – Picture Knowledge"></div>
				<form class="recovery-form" novalidate><div class="modal-body">
					<div class="login-kicker"></div><h1 id="yenda-recovery-title" class="login-title"></h1><p id="yenda-recovery-description" class="login-description"></p>
					<div class="alert recovery-notice d-none" role="status" aria-live="polite"></div>
					<div class="recovery-fields recovery-request-fields"><div class="mb-3 login-field-group">
						<label for="yenda-recovery-identifier"></label><div class="input-group"><span class="input-group-text" aria-hidden="true"><i class="fas fa-user fa-fw"></i></span><input id="yenda-recovery-identifier" class="form-control recovery-identifier" type="text" autocomplete="username" autocapitalize="none" spellcheck="false" maxlength="320" required></div>
					</div></div>
					<div class="recovery-fields recovery-reset-fields"><div class="mb-3 login-field-group">
						<label for="yenda-recovery-password"></label><div class="input-group"><span class="input-group-text" aria-hidden="true"><i class="fas fa-lock fa-fw"></i></span><input id="yenda-recovery-password" class="form-control recovery-password" type="password" autocomplete="new-password" minlength="6" maxlength="1024" required><button type="button" class="btn btn-outline-secondary login-password-toggle recovery-password-toggle" aria-pressed="false"><i class="fas fa-eye" aria-hidden="true"></i></button></div>
					</div><div class="mb-3 login-field-group"><label for="yenda-recovery-confirmation"></label><div class="input-group"><span class="input-group-text" aria-hidden="true"><i class="fas fa-check fa-fw"></i></span><input id="yenda-recovery-confirmation" class="form-control recovery-confirmation" type="password" autocomplete="new-password" minlength="6" maxlength="1024" required></div><div class="invalid-feedback recovery-validation"></div></div></div>
					<div class="login-progress recovery-progress" role="status" aria-live="polite"></div>
					<button type="submit" class="btn btn-primary w-100 recovery-submit"><span></span><i class="recovery-submit-icon fas fa-paper-plane ms-2" aria-hidden="true"></i><i class="recovery-working-icon fas fa-spin fa-spinner ms-2" aria-hidden="true"></i></button>
					<button type="button" class="btn btn-link w-100 recovery-return"></button>
				</div></form>
			</div></div>
		</div>`);
		this._languageSwitcher = new UILanguageSwitcher();
		this._languageSwitcher.element.addClass('login-page-language-switcher');
		this._ui.element.prepend(this._languageSwitcher.element);
		this._ui.form = this._ui.element.find('.recovery-form');
		this._ui.identifier = this._ui.element.find('.recovery-identifier');
		this._ui.password = this._ui.element.find('.recovery-password');
		this._ui.confirmation = this._ui.element.find('.recovery-confirmation');
		this._ui.passwordToggle = this._ui.element.find('.recovery-password-toggle');
		this._ui.submit = this._ui.element.find('.recovery-submit');
		this._ui.returnButton = this._ui.element.find('.recovery-return');
		this._ui.notice = this._ui.element.find('.recovery-notice');
		this._ui.progress = this._ui.element.find('.recovery-progress');
		$('body').prepend(this._ui.element);

		this._ui.form.on('submit', (event) => { event.preventDefault(); void this._submit(); });
		this._ui.returnButton.on('click', () => this._return());
		this._ui.passwordToggle.on('click', () => this._setPasswordVisible(this._ui.password.attr('type') === 'password'));
		this._ui.password.add(this._ui.confirmation).on('input', () => this._clearValidation());
		this._ui.element.on('shown.bs.modal', () => {
			(this._mode === 'reset' ? this._ui.password : this._ui.identifier).trigger('focus');
		});
		this.updateLanguage();
	}

	bindManager(manager) { this._manager = manager || null; }

	displayRequest({identifier='', onReturn=null}={}) {
		this._prepare('request', '', onReturn);
		this._ui.identifier.val(String(identifier || '').trim());
		showModal(this._ui.element, {backdrop: 'static', keyboard: false});
	}

	displayReset(token, {onReturn=null}={}) {
		this._prepare('reset', String(token || ''), onReturn);
		showModal(this._ui.element, {backdrop: 'static', keyboard: false});
	}

	_prepare(mode, token, onReturn) {
		this._mode = mode;
		this._token = token;
		this._returnHandler = typeof onReturn === 'function' ? onReturn : null;
		this._completed = false;
		this._ui.identifier.val('');
		this._ui.password.val('');
		this._ui.confirmation.val('');
		this._setPasswordVisible(false);
		this._clearValidation();
		this._setNotice('', 'info');
		this.enabled = true;
		this.updateLanguage();
	}

	set enabled(enabled) {
		this._enabled = enabled === true;
		this._ui.element.toggleClass('working', !this._enabled).attr('aria-busy', String(!this._enabled));
		this._ui.identifier.add(this._ui.password).add(this._ui.confirmation).add(this._ui.passwordToggle).prop('disabled', !this._enabled);
		this._ui.submit.prop('disabled', !this._enabled);
		this._ui.returnButton.prop('disabled', !this._enabled);
		this._ui.progress.text(this._enabled ? '' : t(this._mode === 'reset' ? 'recovery.reset.progress' : 'recovery.request.progress'));
	}

	async _submit() {
		if ( !this._enabled || this._completed || !this._manager ) return;
		if ( this._mode === 'request' ) {
			if ( !this._ui.identifier[0].reportValidity() ) return;
			this.enabled = false;
			try {
				await this._manager.requestAccountRecovery(this._ui.identifier.val());
				this._completed = true;
				this._setNotice(t('recovery.request.accepted'), 'success');
			} catch (_error) {
				this._setNotice(t('recovery.failure.unavailable'), 'danger');
			} finally { this.enabled = true; this.updateLanguage(); }
			return;
		}

		let password = String(this._ui.password.val() || '');
		let confirmation = String(this._ui.confirmation.val() || '');
		if ( password.length < 6 || password !== confirmation ) {
			this._ui.confirmation.addClass('is-invalid');
			this._ui.element.find('.recovery-validation').text(password.length < 6 ? t('recovery.reset.rule') : t('recovery.reset.mismatch'));
			this._ui.confirmation.trigger('focus');
			return;
		}
		this.enabled = false;
		try {
			await this._manager.resetAccountPassword(this._token, password);
			this._completed = true;
			this._token = '';
			this._ui.password.val('');
			this._ui.confirmation.val('');
			this._setNotice(t('recovery.reset.success'), 'success');
		} catch (error) {
			let key = Number(error && error.status) === 429 ? 'recovery.failure.rateLimited'
				: (Number(error && error.status) === 400 ? 'recovery.failure.invalid' : 'recovery.failure.unavailable');
			this._setNotice(t(key), 'danger');
		} finally { this.enabled = true; this.updateLanguage(); }
	}

	_return() {
		if ( !this._enabled ) return;
		let handler = this._returnHandler;
		let completed = this._completed;
		this._returnHandler = null;
		this._token = '';
		if ( handler ) this._ui.element.one('hidden.bs.modal', () => handler(completed));
		hideModal(this._ui.element);
	}

	_setNotice(message, type) {
		message = String(message || '');
		this._ui.notice
			.attr({class: `alert alert-${type} recovery-notice${message ? '' : ' d-none'}`, role: type === 'danger' ? 'alert' : 'status'})
			.text(message);
	}

	_clearValidation() {
		this._ui.password.add(this._ui.confirmation).removeClass('is-invalid');
		this._ui.element.find('.recovery-validation').text('');
	}

	_setPasswordVisible(visible) {
		this._ui.password.attr('type', visible ? 'text' : 'password');
		this._ui.passwordToggle.attr({
			'aria-pressed': String(visible),
			'aria-label': t(visible ? 'login.hidePassword' : 'login.showPassword'),
			title: t(visible ? 'login.hidePassword' : 'login.showPassword')
		});
		this._ui.passwordToggle.find('i').attr('class', visible ? 'fas fa-eye-slash' : 'fas fa-eye');
	}

	updateLanguage() {
		let reset = this._mode === 'reset';
		this._ui.element.find('.login-kicker').text(t('recovery.kicker'));
		this._ui.element.find('.login-title').text(t(reset ? 'recovery.reset.title' : 'recovery.request.title'));
		this._ui.element.find('.login-description').text(t(reset ? 'recovery.reset.description' : 'recovery.request.description'));
		this._ui.element.find('label[for="yenda-recovery-identifier"]').text(t('recovery.request.identifier'));
		this._ui.element.find('label[for="yenda-recovery-password"]').text(t('recovery.reset.password'));
		this._ui.element.find('label[for="yenda-recovery-confirmation"]').text(t('recovery.reset.confirmation'));
		this._ui.submit.find('span').text(t(reset ? 'recovery.reset.submit' : 'recovery.request.submit'));
		this._ui.returnButton.text(t(this._completed ? 'recovery.returnLogin' : 'recovery.cancel'));
		this._ui.element.toggleClass('recovery-mode-reset', reset).toggleClass('recovery-complete', this._completed);
		this._languageSwitcher.updateLanguage();
		this._setPasswordVisible(this._ui.password.attr('type') === 'text');
		if ( !this._enabled ) this._ui.progress.text(t(reset ? 'recovery.reset.progress' : 'recovery.request.progress'));
	}
}
