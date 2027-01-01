import UILanguageSwitcher from './UILanguageSwitcher.js';
import {hideModal, showModal} from '../util/BootstrapComponents.js';
import {CLIENT_BUILD, CLIENT_VERSION} from '../util/ClientVersion.js';
import {t} from '../util/Localization.js';

/**
 * Browser counterpart to the Java LoginDialog. It keeps the same explicit
 * username/password contract while adding native form, accessibility and
 * connection-state behavior expected from a production web entry point.
 *
 * @author Jens-Martin Loebel
 */
export default class LoginDialog {
	constructor(gui) {
		this._gui = gui;
		this._enabled = true;
		this._lastUsername = '';
		this._reauthentication = false;
		this._submitHandler = null;
		this._credentialSubmitHandler = null;
		this._recoveryHandler = null;
		this._recoveryAvailable = false;
		this._mode = 'credentials';
		this._mfaCancelHandler = null;
		this._passkeyHandler = null;
		this._passkeyAvailable = false;

		this._ui = {};
		this._ui.template = `<div class="modal fade yleditor-logindialog" tabindex="-1" role="dialog" aria-modal="true" aria-labelledby="yenda-login-title" aria-describedby="yenda-login-description">
			<div class="modal-dialog modal-dialog-centered" role="document">
				<div class="modal-content">
					<div class="modal-header login-brand-header">
						<img src="img/yenda-logo.png" alt="Yenda – Picture Knowledge">
					</div>
					<form class="login-form" novalidate>
						<div class="modal-body">
							<div class="login-kicker">Yenda Web Client</div>
							<h1 id="yenda-login-title" class="login-title">Willkommen zurück</h1>
							<p id="yenda-login-description" class="login-description">Melden Sie sich mit Ihrem bestehenden Yenda-Benutzerkonto an.</p>
							<div class="alert alert-danger login-error-notice d-none" role="alert" aria-live="assertive"></div>
							<div class="login-credential-fields"><div class="mb-3 login-field-group">
								<label for="yenda-login-user">Benutzername</label>
								<div class="input-group">
									<span class="input-group-text" aria-hidden="true"><i class="fas fa-user fa-fw"></i></span>
									<input id="yenda-login-user" type="text" class="form-control login-user" autocomplete="username" autocapitalize="none" spellcheck="false" required>
								</div>
							</div>
							<div class="mb-3 login-field-group">
								<label for="yenda-login-password">Passwort</label>
								<div class="input-group">
									<span class="input-group-text" aria-hidden="true"><i class="fas fa-lock fa-fw"></i></span>
									<input id="yenda-login-password" type="password" class="form-control login-password" autocomplete="current-password" required>
									<button type="button" class="btn btn-outline-secondary login-password-toggle" aria-label="Passwort anzeigen" aria-pressed="false" title="Passwort anzeigen"><i class="fas fa-eye" aria-hidden="true"></i></button>
								</div>
							</div></div>
							<div class="login-mfa-fields d-none">
								<div class="mb-3 login-field-group">
									<label for="yenda-login-mfa"></label>
									<div class="input-group"><span class="input-group-text" aria-hidden="true"><i class="fas fa-shield-halved fa-fw"></i></span><input id="yenda-login-mfa" type="text" class="form-control login-mfa" autocomplete="one-time-code" autocapitalize="characters" spellcheck="false" maxlength="64" required></div>
									<div class="form-text login-mfa-help"></div>
								</div>
							</div>
							<div class="login-progress" role="status" aria-live="polite"></div>
							<button type="submit" class="btn btn-primary w-100 login-submit" disabled>
								<span>Anmelden</span>
								<i class="login-icon fas fa-sign-in-alt ms-2" aria-hidden="true"></i>
								<i class="login-working-icon fas fa-spin fa-spinner ms-2" aria-hidden="true"></i>
							</button>
							<div class="login-passkey-separator d-none" aria-hidden="true"><span></span></div>
							<button type="button" class="btn btn-outline-primary w-100 login-passkey d-none"><i class="fas fa-fingerprint me-2" aria-hidden="true"></i><span></span></button>
							<button type="button" class="btn btn-link w-100 login-recovery d-none"></button>
							<button type="button" class="btn btn-link w-100 login-mfa-cancel d-none"></button>
						</div>
					</form>
					<div class="login-client-version"></div>
				</div>
			</div>
		</div>`;

		this._ui.element = $(this._ui.template);
		this._languageSwitcher = new UILanguageSwitcher();
		this._languageSwitcher.element.addClass('login-page-language-switcher');
		this._ui.element.prepend(this._languageSwitcher.element);
		this._ui.form = this._ui.element.find('.login-form');
		this._ui.user = this._ui.element.find('.login-user');
		this._ui.password = this._ui.element.find('.login-password');
		this._ui.passwordToggle = this._ui.element.find('.login-password-toggle');
		this._ui.mfa = this._ui.element.find('.login-mfa');
		this._ui.submit = this._ui.element.find('.login-submit');
		this._ui.notice = this._ui.element.find('.login-error-notice');
		this._ui.progress = this._ui.element.find('.login-progress');
		this._ui.clientVersion = this._ui.element.find('.login-client-version');
		this._ui.recovery = this._ui.element.find('.login-recovery');
		this._ui.mfaCancel = this._ui.element.find('.login-mfa-cancel');
		this._ui.passkey = this._ui.element.find('.login-passkey');
		$('body').prepend(this._ui.element);

		this._ui.user.on('input', () => {
			this.notice = '';
			this._updateSubmitState();
		});
		this._ui.password.on('input', () => {
			this.notice = '';
			this._updateSubmitState();
		});
		this._ui.mfa.on('input', () => {
			this.notice = '';
			this._updateSubmitState();
		});
		this._ui.user.on('keydown', (event) => {
			if ( event.key === 'Enter' && this._ui.password.val().length === 0 ) {
				event.preventDefault();
				this._ui.password.trigger('focus');
			}
		});
		this._ui.form.on('submit', (event) => {
			event.preventDefault();
			if ( !this._canSubmit() || typeof this._submitHandler !== 'function' ) return;
			this._submitHandler();
		});
		this._ui.passwordToggle.on('click', () => this._togglePasswordVisibility());
		this._ui.recovery.on('click', () => {
			if ( this._enabled && !this._reauthentication && typeof this._recoveryHandler === 'function' ) this._recoveryHandler(this.user);
		});
		this._ui.mfaCancel.on('click', () => {
			if ( !this._enabled || this._mode !== 'mfa' ) return;
			let handler = this._mfaCancelHandler;
			this._mfaCancelHandler = null;
			this.displayLogin(this._credentialSubmitHandler, {username: this._lastUsername, reauthentication: this._reauthentication});
			if ( typeof handler === 'function' ) handler();
		});
		this._ui.passkey.on('click', () => {
			if ( this._enabled && this._mode === 'credentials' && typeof this._passkeyHandler === 'function' ) this._passkeyHandler();
		});
		this._ui.element.on('shown.bs.modal', () => {
			let focusTarget = this._mode === 'mfa' ? this._ui.mfa : (this.user.length > 0 ? this._ui.password : this._ui.user);
			focusTarget.trigger('focus');
		});
		this.updateLanguage();
	}

	get user() {
		return String(this._ui.user.val() || '').trim();
	}

	get password() {
		return String(this._ui.password.val() || '');
	}

	get mfaCredential() {
		return String(this._ui.mfa.val() || '').trim();
	}

	get enabled() {
		return this._enabled;
	}

	set enabled(enabled) {
		this._enabled = !!enabled;
		this._ui.user.prop('disabled', !this._enabled);
		this._ui.password.prop('disabled', !this._enabled);
		this._ui.passwordToggle.prop('disabled', !this._enabled);
		this._ui.mfa.prop('disabled', !this._enabled);
		this._ui.passkey.prop('disabled', !this._enabled);
		this._ui.element.toggleClass('working', !this._enabled).attr('aria-busy', this._enabled ? 'false' : 'true');
		this._ui.progress.text(this._enabled ? '' : t(this._mode === 'mfa' ? 'login.mfa.progress' : 'login.progress'));
		this._updateSubmitState();
		this._updateRecoveryState();
	}

	get ui() {
		return this._ui.element;
	}

	get notice() {
		return this._ui.notice.text();
	}

	set notice(error) {
		let message = error == null ? '' : String(error).trim();
		this._ui.notice.text(message).toggleClass('d-none', message.length === 0);
	}

	displayLogin(callback, {username=null, notice='', reauthentication=false}={}) {
		this._submitHandler = callback || null;
		this._credentialSubmitHandler = this._submitHandler;
		this._reauthentication = reauthentication === true;
		this._mode = 'credentials';
		this._mfaCancelHandler = null;
		if ( typeof username === 'string' ) this._lastUsername = username.trim();
		this._ui.user.val(this._lastUsername);
		this._ui.password.val('');
		this._ui.mfa.val('');
		this._setPasswordVisible(false);
		this.updateLanguage();
		this.notice = notice;
		this.enabled = true;
		showModal(this._ui.element, {backdrop: 'static', keyboard: false});
	}

	displayMfaChallenge(callback, {username='', notice='', reauthentication=false, onCancel=null}={}) {
		this._submitHandler = callback || null;
		this._mfaCancelHandler = typeof onCancel === 'function' ? onCancel : null;
		this._reauthentication = reauthentication === true;
		this._mode = 'mfa';
		this._lastUsername = String(username || '').trim();
		this._ui.user.val(this._lastUsername);
		this._ui.password.val('');
		this._ui.mfa.val('');
		this._setPasswordVisible(false);
		this.updateLanguage();
		this.notice = notice;
		this.enabled = true;
		showModal(this._ui.element, {backdrop: 'static', keyboard: false});
		this._ui.mfa.trigger('focus');
	}

	close() {
		this._lastUsername = this.user;
		this._ui.password.val('');
		this._ui.mfa.val('');
		this._mode = 'credentials';
		this._setPasswordVisible(false);
		hideModal(this._ui.element);
	}

	setRecoveryHandler(handler) {
		this._recoveryHandler = typeof handler === 'function' ? handler : null;
		this._updateRecoveryState();
	}

	setRecoveryAvailable(available) {
		this._recoveryAvailable = available === true;
		this._updateRecoveryState();
	}

	setPasskeyHandler(handler) {
		this._passkeyHandler = typeof handler === 'function' ? handler : null;
		this._updatePasskeyState();
	}

	setPasskeyAvailable(available) {
		this._passkeyAvailable = available === true;
		this._updatePasskeyState();
	}

	updateLanguage() {
		this._ui.element.find('.login-kicker').text(t('login.kicker'));
		let mfa = this._mode === 'mfa';
		this._ui.element.find('.login-title').text(t(mfa ? 'login.mfa.title' : (this._reauthentication ? 'login.reauthentication.title' : 'login.title')));
		this._ui.element.find('.login-description').text(t(mfa ? 'login.mfa.description' : (this._reauthentication ? 'login.reauthentication.description' : 'login.description')));
		this._ui.element.find('label[for="yenda-login-user"]').text(t('login.username'));
		this._ui.element.find('label[for="yenda-login-password"]').text(t('login.password'));
		this._ui.element.find('label[for="yenda-login-mfa"]').text(t('login.mfa.credential'));
		this._ui.element.find('.login-mfa-help').text(t('login.mfa.help'));
		this._ui.submit.find('span').text(t(mfa ? 'login.mfa.submit' : (this._reauthentication ? 'login.reauthentication.submit' : 'login.submit')));
		this._ui.recovery.text(t('login.forgotPassword'));
		this._ui.mfaCancel.text(t('login.mfa.cancel'));
		this._ui.passkey.find('span').text(t('login.passkey.submit'));
		this._ui.clientVersion
			.text(t('login.clientVersion', {version: CLIENT_VERSION, build: CLIENT_BUILD}))
			.attr('title', t('login.clientVersionTitle', {version: CLIENT_VERSION, build: CLIENT_BUILD}));
		this._languageSwitcher.updateLanguage();
		this._setPasswordVisible(this._ui.password.attr('type') === 'text');
		this._ui.element.toggleClass('login-mode-mfa', mfa);
		this._ui.element.find('.login-credential-fields').toggleClass('d-none', mfa);
		this._ui.element.find('.login-mfa-fields').toggleClass('d-none', !mfa);
		this._ui.mfaCancel.toggleClass('d-none', !mfa);
		if ( !this._enabled ) this._ui.progress.text(t(mfa ? 'login.mfa.progress' : 'login.progress'));
		this._updateRecoveryState();
		this._updatePasskeyState();
	}

	_canSubmit() {
		if ( this._mode === 'mfa' ) return this._enabled && this.mfaCredential.length >= 6;
		return this._enabled && this.user.length > 0 && this.password.length > 0;
	}

	_updateSubmitState() {
		this._ui.submit.prop('disabled', !this._canSubmit());
	}

	_updateRecoveryState() {
		let visible = this._mode !== 'mfa' && this._recoveryAvailable && !this._reauthentication && typeof this._recoveryHandler === 'function';
		this._ui.recovery.toggleClass('d-none', !visible).prop('disabled', !this._enabled);
	}

	_updatePasskeyState() {
		let visible = this._mode === 'credentials' && this._passkeyAvailable && typeof this._passkeyHandler === 'function';
		this._ui.passkey.toggleClass('d-none', !visible).prop('disabled', !this._enabled);
		this._ui.element.find('.login-passkey-separator').toggleClass('d-none', !visible);
	}

	_togglePasswordVisibility() {
		this._setPasswordVisible(this._ui.password.attr('type') === 'password');
		this._ui.password.trigger('focus');
	}

	_setPasswordVisible(visible) {
		this._ui.password.attr('type', visible ? 'text' : 'password');
		this._ui.passwordToggle
			.attr('aria-pressed', visible ? 'true' : 'false')
			.attr('aria-label', visible ? t('login.hidePassword') : t('login.showPassword'))
			.attr('title', visible ? t('login.hidePassword') : t('login.showPassword'));
		this._ui.passwordToggle.find('i').attr('class', visible ? 'fas fa-eye-slash' : 'fas fa-eye');
	}
}
