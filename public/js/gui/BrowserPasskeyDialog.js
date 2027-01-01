import {hideModal, showModal} from '../util/BootstrapComponents.js';
import {formatUILocaleDate, t} from '../util/Localization.js';

export default class BrowserPasskeyDialog {
	constructor() {
		this._manager = null;
		this._status = null;
		this._onChanged = null;
		this._mode = 'list';
		this._selected = null;
		this._busy = false;
		this._ui = {};
		this._ui.element = $(`<div class="modal fade yenda-passkey-dialog" tabindex="-1" role="dialog" aria-modal="true" aria-labelledby="yenda-passkey-title" aria-describedby="yenda-passkey-description">
			<div class="modal-dialog modal-dialog-centered" role="document"><div class="modal-content">
				<div class="modal-header"><div><div class="passkey-kicker"></div><h2 id="yenda-passkey-title" class="modal-title"></h2></div><button type="button" class="btn-close btn-close-white passkey-close" aria-label=""></button></div>
				<form class="passkey-form" novalidate><div class="modal-body">
					<p id="yenda-passkey-description" class="passkey-description"></p>
					<div class="alert passkey-notice d-none" role="status" aria-live="polite"></div>
					<section class="passkey-list-stage"><div class="passkey-list"></div><button type="button" class="btn btn-sm btn-primary passkey-add"><i class="fas fa-plus me-2" aria-hidden="true"></i><span></span></button></section>
					<section class="passkey-action-stage d-none"><p class="passkey-action-description"></p><div class="mb-3 passkey-name-group"><label for="yenda-passkey-name" class="form-label passkey-name-label"></label><input id="yenda-passkey-name" class="form-control passkey-name" type="text" autocomplete="off" maxlength="80" required></div><div class="mb-1"><label for="yenda-passkey-password" class="form-label passkey-password-label"></label><input id="yenda-passkey-password" class="form-control passkey-password" type="password" autocomplete="current-password" maxlength="4096" required></div></section>
				</div><div class="modal-footer"><button type="button" class="btn btn-outline-secondary passkey-cancel"></button><button type="submit" class="btn btn-primary passkey-submit d-none"><span></span><i class="fas fa-spinner fa-spin ms-2 passkey-spinner d-none" aria-hidden="true"></i></button></div></form>
			</div></div></div>`);
		for ( let name of ['form', 'notice', 'list', 'add', 'name', 'password', 'cancel', 'submit', 'close'] ) {
			this._ui[name] = this._ui.element.find('.passkey-' + name);
		}
		$('body').prepend(this._ui.element);
		this._ui.form.on('submit', (event) => { event.preventDefault(); void this._submit(); });
		this._ui.add.on('click', () => this._setMode('add'));
		this._ui.cancel.on('click', () => this._mode === 'list' ? this.close() : this._setMode('list'));
		this._ui.close.on('click', () => this.close());
		this._ui.element.on('hidden.bs.modal', () => this._reset());
		this.updateLanguage();
	}

	show(manager, status, {onChanged=null}={}) {
		if ( !manager || !status || status.available !== true ) return false;
		this._manager = manager;
		this._status = status;
		this._onChanged = typeof onChanged === 'function' ? onChanged : null;
		this._setMode('list');
		showModal(this._ui.element, {backdrop: 'static', keyboard: false});
		return true;
	}

	close() {
		if ( this._busy ) return;
		hideModal(this._ui.element);
	}

	async _submit() {
		if ( this._busy || !this._manager || !this._ui.password[0].reportValidity() ) return;
		if ( this._mode === 'add' && !this._ui.name[0].reportValidity() ) return;
		this._setBusy(true);
		this._setNotice('');
		try {
			if ( this._mode === 'add' ) {
				await this._manager.registerBrowserPasskey(this._ui.name.val(), this._ui.password.val());
				this._setNotice(t('profile.passkeys.added'), 'success');
			}
			else if ( this._mode === 'remove' && this._selected ) {
				await this._manager.removeBrowserPasskey(this._selected.id, this._ui.password.val());
				this._setNotice(t('profile.passkeys.removed'), 'success');
			}
			this._status = await this._manager.getBrowserPasskeyStatus();
			if ( this._onChanged ) await this._onChanged();
			this._setMode('list', {retainNotice: true});
		} catch (error) {
			if ( error && error.passkeyCancelled ) return;
			let status = Number(error && error.status);
			let key = status === 403 ? 'profile.passkeys.error.password'
				: (status === 409 ? 'profile.passkeys.error.limit'
					: (status === 429 ? 'profile.passkeys.error.rateLimited' : 'profile.passkeys.error.unavailable'));
			this._setNotice(t(key), 'danger');
		} finally {
			this._ui.password.val('');
			this._setBusy(false);
		}
	}

	_setMode(mode, {retainNotice=false}={}) {
		this._mode = mode;
		if ( mode !== 'remove' ) this._selected = null;
		if ( !retainNotice ) this._setNotice('');
		this._ui.name.val('');
		this._ui.password.val('');
		this._ui.element.find('.passkey-list-stage').toggleClass('d-none', mode !== 'list');
		this._ui.element.find('.passkey-action-stage').toggleClass('d-none', mode === 'list');
		this._ui.element.find('.passkey-name-group').toggleClass('d-none', mode !== 'add');
		this._ui.submit.toggleClass('d-none', mode === 'list');
		this._renderList();
		this.updateLanguage();
		if ( mode === 'add' ) this._ui.name.trigger('focus');
		else if ( mode === 'remove' ) this._ui.password.trigger('focus');
	}

	_selectRemoval(credential) {
		this._selected = credential;
		this._mode = 'remove';
		this._ui.element.find('.passkey-list-stage').addClass('d-none');
		this._ui.element.find('.passkey-action-stage').removeClass('d-none');
		this._ui.element.find('.passkey-name-group').addClass('d-none');
		this._ui.submit.removeClass('d-none');
		this._setNotice('');
		this.updateLanguage();
		this._ui.password.trigger('focus');
	}

	_renderList() {
		this._ui.list.empty();
		let credentials = Array.isArray(this._status && this._status.credentials) ? this._status.credentials : [];
		if ( credentials.length === 0 ) {
			this._ui.list.append($('<div class="passkey-empty"></div>').text(t('profile.passkeys.empty')));
			return;
		}
		for ( let credential of credentials ) {
			let item = $('<div class="passkey-item"></div>');
			let icon = $('<div class="passkey-item-icon"><i class="fas fa-fingerprint" aria-hidden="true"></i></div>');
			let copy = $('<div class="passkey-item-copy"></div>');
			copy.append($('<strong></strong>').text(credential.name));
			let details = t('profile.passkeys.created', {date: formatUILocaleDate(credential.createdAt, {dateStyle: 'medium'})});
			if ( credential.lastUsedAt ) details += ' · ' + t('profile.passkeys.lastUsed', {date: formatUILocaleDate(credential.lastUsedAt, {dateStyle: 'medium'})});
			if ( credential.backedUp ) details += ' · ' + t('profile.passkeys.synced');
			copy.append($('<span></span>').text(details));
			let remove = $('<button type="button" class="btn btn-sm btn-outline-danger passkey-item-remove"><i class="fas fa-trash" aria-hidden="true"></i></button>')
				.attr({'aria-label': t('profile.passkeys.removeNamed', {name: credential.name}), title: t('profile.passkeys.remove')})
				.on('click', () => this._selectRemoval(credential));
			item.append(icon, copy, remove);
			this._ui.list.append(item);
		}
	}

	_setBusy(busy) {
		this._busy = busy === true;
		this._ui.element.find('button,input').prop('disabled', this._busy);
		this._ui.element.find('.passkey-spinner').toggleClass('d-none', !this._busy);
		this._ui.element.attr('aria-busy', String(this._busy));
	}

	_setNotice(message, type='danger') {
		message = String(message || '');
		this._ui.notice.attr('class', `alert alert-${type} passkey-notice${message ? '' : ' d-none'}`).text(message);
	}

	updateLanguage() {
		this._ui.element.find('.passkey-kicker').text(t('profile.passkeys.kicker'));
		this._ui.element.find('.modal-title').text(t('profile.passkeys.title'));
		this._ui.element.find('.passkey-description').text(t('profile.passkeys.description'));
		this._ui.add.find('span').text(t('profile.passkeys.add'));
		this._ui.element.find('.passkey-name-label').text(t('profile.passkeys.name'));
		this._ui.element.find('.passkey-password-label').text(t('profile.passkeys.currentPassword'));
		this._ui.element.find('.passkey-action-description').text(this._mode === 'remove'
			? t('profile.passkeys.removeDescription', {name: this._selected ? this._selected.name : ''})
			: t('profile.passkeys.addDescription'));
		this._ui.cancel.text(this._mode === 'list' ? t('common.close') : t('common.cancel'));
		this._ui.submit.find('span').text(t(this._mode === 'remove' ? 'profile.passkeys.remove' : 'profile.passkeys.register'));
		this._ui.close.attr('aria-label', t('common.close'));
		this._renderListLabelsOnly();
	}

	_renderListLabelsOnly() {
		if ( this._mode === 'list' && this._status ) this._renderList();
	}

	_reset() {
		this._manager = null;
		this._status = null;
		this._onChanged = null;
		this._selected = null;
		this._mode = 'list';
		this._ui.name.val('');
		this._ui.password.val('');
		this._setNotice('');
	}
}
