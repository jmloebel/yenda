import {hideModal, showModal} from '../util/BootstrapComponents.js';
import {t} from '../util/Localization.js';

/** Guided, reauthenticated enrollment and recovery-code management. */
export default class BrowserMfaDialog {
	constructor() {
		this._manager = null;
		this._mode = 'enroll';
		this._stage = 'authenticate';
		this._enrollment = null;
		this._recoveryCodes = [];
		this._onChanged = null;
		this._busy = false;
		this._ui = {};
		this._ui.element = $(`<div class="modal fade yenda-mfa-dialog" tabindex="-1" role="dialog" aria-modal="true" aria-labelledby="yenda-mfa-title" aria-describedby="yenda-mfa-description">
			<div class="modal-dialog modal-dialog-centered modal-lg" role="document"><div class="modal-content">
				<div class="modal-header"><div><div class="mfa-kicker"></div><h2 id="yenda-mfa-title" class="modal-title"></h2></div></div>
				<form class="mfa-form" novalidate><div class="modal-body">
					<p id="yenda-mfa-description" class="mfa-description"></p>
					<div class="alert mfa-notice d-none" role="status" aria-live="polite"></div>
					<section class="mfa-authentication-stage">
						<div class="mb-3"><label for="yenda-mfa-current-password" class="form-label mfa-password-label"></label><input id="yenda-mfa-current-password" class="form-control mfa-current-password" type="password" autocomplete="current-password" maxlength="4096" required></div>
						<div class="mb-3 mfa-existing-credential-group"><label for="yenda-mfa-existing-credential" class="form-label mfa-credential-label"></label><input id="yenda-mfa-existing-credential" class="form-control mfa-existing-credential" type="text" autocomplete="one-time-code" autocapitalize="characters" spellcheck="false" maxlength="64"></div>
					</section>
					<section class="mfa-setup-stage d-none">
						<div class="mfa-setup-layout"><img class="mfa-qr" alt=""><div><p class="mfa-setup-help"></p><div class="mfa-secret-wrap"><code class="mfa-secret"></code><button type="button" class="btn btn-sm btn-outline-secondary mfa-copy-secret"><i class="far fa-copy" aria-hidden="true"></i><span></span></button></div><a class="btn btn-sm btn-outline-secondary mfa-open-authenticator" href="#"></a></div></div>
						<div class="mt-3"><label for="yenda-mfa-confirm-code" class="form-label mfa-confirm-label"></label><input id="yenda-mfa-confirm-code" class="form-control mfa-confirm-code" type="text" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required></div>
					</section>
					<section class="mfa-recovery-stage d-none">
						<div class="alert alert-warning mfa-recovery-warning"></div><pre class="mfa-recovery-codes" tabindex="0"></pre>
						<div class="d-flex flex-wrap gap-2"><button type="button" class="btn btn-sm btn-outline-secondary mfa-copy-codes"><i class="far fa-copy" aria-hidden="true"></i><span></span></button><button type="button" class="btn btn-sm btn-outline-secondary mfa-download-codes"><i class="fas fa-download" aria-hidden="true"></i><span></span></button></div>
						<div class="form-check mt-3"><input class="form-check-input mfa-acknowledge" type="checkbox" id="yenda-mfa-acknowledge"><label class="form-check-label" for="yenda-mfa-acknowledge"></label></div>
					</section>
				</div><div class="modal-footer"><button type="button" class="btn btn-outline-secondary mfa-cancel"></button><button type="submit" class="btn btn-primary mfa-submit"><span></span><i class="fas fa-spinner fa-spin ms-2 mfa-spinner d-none" aria-hidden="true"></i></button></div></form>
			</div></div>
		</div>`);
		$('body').prepend(this._ui.element);
		for ( let name of ['form', 'notice', 'currentPassword', 'existingCredential', 'confirmCode', 'qr', 'secret', 'openAuthenticator', 'recoveryCodes', 'acknowledge', 'submit', 'cancel'] ) {
			let className = name.replace(/[A-Z]/g, (letter) => '-' + letter.toLowerCase());
			this._ui[name] = this._ui.element.find('.mfa-' + className);
		}
		this._ui.form.on('submit', (event) => { event.preventDefault(); void this._submit(); });
		this._ui.cancel.on('click', () => this._close());
		this._ui.acknowledge.on('change', () => this._render());
		this._ui.element.find('.mfa-copy-secret').on('click', () => void this._copy(this._enrollment ? this._enrollment.secret : ''));
		this._ui.element.find('.mfa-copy-codes').on('click', () => void this._copy(this._recoveryCodes.join('\n')));
		this._ui.element.find('.mfa-download-codes').on('click', () => this._downloadCodes());
		this._ui.element.on('shown.bs.modal', () => this._focusStage());
	}

	show(mode, manager, {onChanged=null}={}) {
		if ( !['enroll', 'regenerate', 'disable'].includes(mode) || !manager ) return false;
		this._manager = manager;
		this._mode = mode;
		this._stage = 'authenticate';
		this._enrollment = null;
		this._recoveryCodes = [];
		this._onChanged = typeof onChanged === 'function' ? onChanged : null;
		this._ui.currentPassword.val('');
		this._ui.existingCredential.val('');
		this._ui.confirmCode.val('');
		this._ui.acknowledge.prop('checked', false);
		this._setNotice('', 'info');
		this._setBusy(false);
		this.updateLanguage();
		showModal(this._ui.element, {backdrop: 'static', keyboard: false});
		return true;
	}

	async _submit() {
		if ( this._busy ) return;
		if ( this._stage === 'recovery' ) {
			if ( this._ui.acknowledge.prop('checked') ) this._close();
			return;
		}
		this._setNotice('', 'info');
		if ( this._stage === 'setup' ) {
			if ( !this._ui.confirmCode[0].reportValidity() || !this._enrollment ) return;
			await this._run(async () => {
				let result = await this._manager.confirmBrowserMfaEnrollment(this._enrollment.enrollmentId, this._ui.confirmCode.val());
				this._showRecoveryCodes(result.recoveryCodes);
				this._notifyChanged();
			});
			return;
		}

		if ( !this._ui.currentPassword[0].reportValidity() ) return;
		if ( this._mode !== 'enroll' && !String(this._ui.existingCredential.val() || '').trim() ) {
			this._ui.existingCredential.trigger('focus');
			return;
		}
		await this._run(async () => {
			let password = String(this._ui.currentPassword.val() || '');
			let credential = String(this._ui.existingCredential.val() || '').trim();
			if ( this._mode === 'enroll' ) {
				this._enrollment = await this._manager.beginBrowserMfaEnrollment(password);
				this._ui.currentPassword.val('');
				this._stage = 'setup';
				this.updateLanguage();
				this._focusStage();
				return;
			}
			if ( this._mode === 'regenerate' ) {
				let result = await this._manager.regenerateBrowserMfaRecoveryCodes(password, credential);
				this._showRecoveryCodes(result.recoveryCodes);
				this._notifyChanged();
				return;
			}
			await this._manager.disableBrowserMfa(password, credential);
			this._notifyChanged();
			this._close(true);
		});
	}

	async _run(operation) {
		this._setBusy(true);
		try {
			await operation();
		} catch (error) {
			let status = Number(error && error.status);
			let key = status === 403 ? 'profile.mfa.error.credentials'
				: (status === 429 ? 'profile.mfa.error.rateLimited'
					: (status === 400 ? 'profile.mfa.error.code' : 'profile.mfa.error.unavailable'));
			this._setNotice(t(key), 'danger');
		} finally {
			this._setBusy(false);
		}
	}

	_showRecoveryCodes(codes) {
		this._recoveryCodes = Array.isArray(codes) ? codes.map(String) : [];
		this._stage = 'recovery';
		this._ui.currentPassword.val('');
		this._ui.existingCredential.val('');
		this._ui.confirmCode.val('');
		this.updateLanguage();
		this._focusStage();
	}

	_notifyChanged() {
		if ( typeof this._onChanged === 'function' ) void Promise.resolve(this._onChanged());
	}

	_setBusy(busy) {
		this._busy = busy === true;
		this._ui.element.attr('aria-busy', String(this._busy));
		this._ui.element.find('input, button').prop('disabled', this._busy);
		this._ui.element.find('.mfa-spinner').toggleClass('d-none', !this._busy);
		this._render();
	}

	_setNotice(message, type) {
		message = String(message || '');
		this._ui.notice.attr({class: `alert alert-${type} mfa-notice${message ? '' : ' d-none'}`, role: type === 'danger' ? 'alert' : 'status'}).text(message);
	}

	_render() {
		let authenticate = this._stage === 'authenticate';
		let setup = this._stage === 'setup';
		let recovery = this._stage === 'recovery';
		this._ui.element.find('.mfa-authentication-stage').toggleClass('d-none', !authenticate);
		this._ui.element.find('.mfa-setup-stage').toggleClass('d-none', !setup);
		this._ui.element.find('.mfa-recovery-stage').toggleClass('d-none', !recovery);
		this._ui.element.find('.mfa-existing-credential-group').toggleClass('d-none', this._mode === 'enroll');
		if ( setup && this._enrollment ) {
			this._ui.qr.attr({src: this._enrollment.qrDataUri, alt: t('profile.mfa.qrAlt')});
			this._ui.secret.text(this._enrollment.secret);
			this._ui.openAuthenticator.attr('href', this._enrollment.otpauthUri);
		}
		this._ui.recoveryCodes.text(this._recoveryCodes.join('\n'));
		let acknowledged = this._ui.acknowledge.prop('checked');
		this._ui.submit.prop('disabled', this._busy || (recovery && !acknowledged));
		this._ui.cancel.prop('disabled', this._busy || recovery);
	}

	_focusStage() {
		let target = this._stage === 'authenticate' ? this._ui.currentPassword
			: (this._stage === 'setup' ? this._ui.confirmCode : this._ui.acknowledge);
		target.trigger('focus');
	}

	_close(force=false) {
		if ( this._busy || (this._stage === 'recovery' && !force && !this._ui.acknowledge.prop('checked')) ) return;
		this._ui.currentPassword.val('');
		this._ui.existingCredential.val('');
		this._ui.confirmCode.val('');
		this._enrollment = null;
		this._recoveryCodes = [];
		hideModal(this._ui.element);
	}

	async _copy(text) {
		try {
			if ( !navigator.clipboard || typeof navigator.clipboard.writeText !== 'function' ) throw new Error('clipboard unavailable');
			await navigator.clipboard.writeText(String(text || ''));
			this._setNotice(t('profile.mfa.copied'), 'success');
		} catch (_error) {
			this._setNotice(t('profile.mfa.copyFailed'), 'warning');
		}
	}

	_downloadCodes() {
		if ( this._recoveryCodes.length === 0 ) return;
		let blob = new Blob([this._recoveryCodes.join('\n') + '\n'], {type: 'text/plain;charset=utf-8'});
		let url = URL.createObjectURL(blob);
		let anchor = document.createElement('a');
		anchor.href = url;
		anchor.download = 'yenda-recovery-codes.txt';
		anchor.click();
		setTimeout(() => URL.revokeObjectURL(url), 0);
	}

	updateLanguage() {
		let titleKey = this._stage === 'recovery' ? 'profile.mfa.recovery.title'
			: `profile.mfa.${this._mode}.title`;
		let descriptionKey = this._stage === 'recovery' ? 'profile.mfa.recovery.description'
			: (this._stage === 'setup' ? 'profile.mfa.setup.description' : `profile.mfa.${this._mode}.description`);
		this._ui.element.find('.mfa-kicker').text(t('profile.mfa.kicker'));
		this._ui.element.find('.modal-title').text(t(titleKey));
		this._ui.element.find('.mfa-description').text(t(descriptionKey));
		this._ui.element.find('.mfa-password-label').text(t('profile.mfa.currentPassword'));
		this._ui.element.find('.mfa-credential-label').text(t('profile.mfa.currentCode'));
		this._ui.element.find('.mfa-setup-help').text(t('profile.mfa.setup.help'));
		this._ui.element.find('.mfa-copy-secret span').text(t('common.copy'));
		this._ui.openAuthenticator.text(t('profile.mfa.openAuthenticator'));
		this._ui.element.find('.mfa-confirm-label').text(t('profile.mfa.confirmCode'));
		this._ui.element.find('.mfa-recovery-warning').text(t('profile.mfa.recovery.warning'));
		this._ui.element.find('.mfa-copy-codes span').text(t('profile.mfa.copyCodes'));
		this._ui.element.find('.mfa-download-codes span').text(t('profile.mfa.downloadCodes'));
		this._ui.element.find('label[for="yenda-mfa-acknowledge"]').text(t('profile.mfa.recovery.acknowledge'));
		this._ui.cancel.text(t('common.cancel'));
		let submitKey = this._stage === 'recovery' ? 'common.done'
			: (this._stage === 'setup' ? 'profile.mfa.enable' : `profile.mfa.${this._mode}.submit`);
		this._ui.submit.find('span').text(t(submitKey));
		this._render();
	}
}
