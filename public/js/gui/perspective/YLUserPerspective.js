import YendaPerspective from './YendaPerspective.js';
import {t} from '../../util/Localization.js';
import BrowserMfaDialog from '../BrowserMfaDialog.js';
import BrowserPasskeyDialog from '../BrowserPasskeyDialog.js';

/**
 * @author Jens-Martin Loebel
 */
export default class YLUserPerspective extends YendaPerspective {
	constructor() {
		super('user');
		this._user = null;
		this._savedProfile = this._createProfileSnapshot(null);
		this._profileDraft = this._createProfileSnapshot(null);
		this._newPassword = '';
		this._passwordConfirmation = '';
		this._passwordVisible = false;
		this._saving = false;
		this._savePromise = null;
		this._mfaStatus = null;
		this._mfaLoading = false;
		this._mfaLoadGeneration = 0;
		this._mfaDialog = new BrowserMfaDialog();
		this._passkeyStatus = null;
		this._passkeyLoading = false;
		this._passkeyLoadGeneration = 0;
		this._passkeyDialog = new BrowserPasskeyDialog();
		
		this.initPerspective();
	}

	_getEditorRuntime() {
		return (typeof YLEditor !== 'undefined') ? YLEditor : null;
	}

	setUser(user) {
		let nextUser = user || null;
		let userChanged = this._getUserIdentity(this._user) !== this._getUserIdentity(nextUser);
		this._user = nextUser;
		if ( userChanged ) {
			++this._mfaLoadGeneration;
			++this._passkeyLoadGeneration;
			this._mfaStatus = null;
			this._passkeyStatus = null;
			this._mfaLoading = !!this._user;
			this._passkeyLoading = !!this._user;
			this._resetDraftsFromCurrentUser();
		}
		else if ( !this.hasMetadataChanges() ) this._syncSavedProfileFromCurrentUser();
		this._render();
		if ( userChanged && this._user ) {
			void this._loadMfaStatus();
			void this._loadPasskeyStatus();
		}
	}

	refreshRuntimeState() {
		let editor = this._getEditorRuntime();
		this.setUser(editor && editor.manager ? editor.manager.getCurrentUser() : null);
	}

	becameVisible() {
		this.refreshRuntimeState();
		void this._loadMfaStatus();
		void this._loadPasskeyStatus();
	}
	
	initPerspective() {
		this._ui = {};
		this._ui.template = `<div class="yleditor-perspective yleditor-userpane invisible">
			<div class="user-dashboard container-fluid">
				<div class="row g-0 align-items-start user-hero-row">
					<div class="col-12 col-xl-8 pe-xl-3 mb-3 mb-xl-0">
						<section class="user-hero-card">
							<div class="user-kicker">Account</div>
							<h1 class="user-title">Benutzerprofil bearbeiten</h1>
							<p class="user-subtitle">Daten bearbeiten</p>
							<div class="user-current-user"></div>
						</section>
					</div>
					<div class="col-12 col-xl-4 ps-xl-3">
						<section class="user-status-card">
							<div class="user-status-headline">Account Daten</div>
							<div class="user-status-text">Vorname, Nachname, E-Mail und Benutzername des angemeldeten Benutzers.</div>
						</section>
					</div>
				</div>
				<div class="user-empty alert alert-light invisible" role="alert"></div>
				<form class="user-account-form" autocomplete="off" novalidate>
				<section class="user-form-card invisible">
					<div class="user-form-kicker">Account Daten</div>
					<h2 class="user-form-title">Daten bearbeiten</h2>
					<div class="user-form-grid">
						<div class="user-form-field">
							<label for="user-profile-firstname">Vorname</label>
							<input id="user-profile-firstname" type="text" class="form-control user-profile-firstname" autocomplete="given-name" />
						</div>
						<div class="user-form-field">
							<label for="user-profile-lastname">Nachname</label>
							<input id="user-profile-lastname" type="text" class="form-control user-profile-lastname" autocomplete="family-name" aria-describedby="user-profile-metadata-notice" />
						</div>
						<div class="user-form-field">
							<label for="user-profile-email">E-Mail</label>
							<input id="user-profile-email" type="email" class="form-control user-profile-email" autocomplete="email" />
						</div>
						<div class="user-form-field">
							<label for="user-profile-username">Benutzername</label>
							<input id="user-profile-username" type="text" class="form-control user-profile-username" autocomplete="username" readonly disabled />
						</div>
					</div>
					<div id="user-profile-metadata-notice" class="user-metadata-notice alert alert-warning invisible" role="alert"></div>
				</section>
				<section class="user-password-card invisible">
					<div class="user-form-kicker">Account Passwort</div>
					<h2 class="user-form-title">Passwortänderung</h2>
					<div class="user-password-grid">
						<div class="user-form-field">
							<label for="user-profile-newpassword">Neues Passwort</label>
							<div class="input-group user-password-input-group">
								<input id="user-profile-newpassword" type="password" class="form-control user-profile-newpassword" autocomplete="new-password" aria-describedby="user-profile-password-notice" />
								<button type="button" class="btn btn-outline-light user-password-toggle" aria-label="Passwort anzeigen" aria-pressed="false" aria-controls="user-profile-newpassword user-profile-password-confirmation"><i class="fas fa-eye" aria-hidden="true"></i></button>
							</div>
						</div>
						<div class="user-form-field">
							<label for="user-profile-password-confirmation">Neues Passwort bestätigen</label>
							<input id="user-profile-password-confirmation" type="password" class="form-control user-profile-password-confirmation" autocomplete="new-password" aria-describedby="user-profile-password-notice" />
						</div>
					</div>
					<div id="user-profile-password-notice" class="user-password-notice alert alert-warning invisible" role="alert" aria-live="polite"></div>
				</section>
				<section class="user-mfa-card invisible">
					<div class="user-mfa-icon" aria-hidden="true"><i class="fas fa-shield-halved"></i></div>
					<div class="user-mfa-copy"><div class="user-form-kicker user-mfa-kicker"></div><h2 class="user-form-title user-mfa-title"></h2><p class="user-mfa-description"></p><div class="user-mfa-status user-totp-status" role="status" aria-live="polite"></div></div>
					<div class="user-mfa-actions"><button type="button" class="btn btn-sm btn-light user-mfa-enable"></button><button type="button" class="btn btn-sm btn-outline-light user-mfa-regenerate"></button><button type="button" class="btn btn-sm btn-outline-danger user-mfa-disable"></button></div>
				</section>
				<section class="user-mfa-card user-passkey-card invisible">
					<div class="user-mfa-icon" aria-hidden="true"><i class="fas fa-fingerprint"></i></div>
					<div class="user-mfa-copy"><div class="user-form-kicker user-passkey-kicker"></div><h2 class="user-form-title user-passkey-title"></h2><p class="user-mfa-description user-passkey-description"></p><div class="user-mfa-status user-passkey-status" role="status" aria-live="polite"></div></div>
					<div class="user-mfa-actions"><button type="button" class="btn btn-sm btn-light user-passkey-manage"></button></div>
				</section>
				<div class="user-form-actions invisible">
					<button type="button" class="btn btn-sm btn-outline-light user-cancel-button" disabled>Abbruch</button>
					<button type="submit" class="btn btn-sm btn-light user-update-button" disabled>Daten ändern</button>
				</div>
				</form>
			</div>
		</div>`;
		this._ui.element = $(this._ui.template);
		this._ui.currentUser = this._ui.element.find('.user-current-user');
		this._ui.empty = this._ui.element.find('.user-empty');
		this._ui.accountForm = this._ui.element.find('.user-account-form');
		this._ui.formCard = this._ui.element.find('.user-form-card');
		this._ui.passwordCard = this._ui.element.find('.user-password-card');
		this._ui.mfaCard = this._ui.element.find('.user-mfa-card');
		this._ui.mfaStatus = this._ui.element.find('.user-totp-status');
		this._ui.mfaEnable = this._ui.element.find('.user-mfa-enable');
		this._ui.mfaRegenerate = this._ui.element.find('.user-mfa-regenerate');
		this._ui.mfaDisable = this._ui.element.find('.user-mfa-disable');
		this._ui.passkeyCard = this._ui.element.find('.user-passkey-card');
		this._ui.passkeyStatus = this._ui.element.find('.user-passkey-status');
		this._ui.passkeyManage = this._ui.element.find('.user-passkey-manage');
		this._ui.actions = this._ui.element.find('.user-form-actions');
		this._ui.firstName = this._ui.element.find('.user-profile-firstname');
		this._ui.lastName = this._ui.element.find('.user-profile-lastname');
		this._ui.email = this._ui.element.find('.user-profile-email');
		this._ui.userName = this._ui.element.find('.user-profile-username');
		this._ui.metadataNotice = this._ui.element.find('.user-metadata-notice');
		this._ui.newPassword = this._ui.element.find('.user-profile-newpassword');
		this._ui.passwordConfirmation = this._ui.element.find('.user-profile-password-confirmation');
		this._ui.passwordToggle = this._ui.element.find('.user-password-toggle');
		this._ui.passwordNotice = this._ui.element.find('.user-password-notice');
		this._ui.cancelButton = this._ui.element.find('.user-cancel-button');
		this._ui.updateButton = this._ui.element.find('.user-update-button');
		this._ui.buttonTemplate = '<button class="'+this._name+'-tab yendaui-tab btn btn-sm btn-dark mt-2"><i class="fas fa-user"></i></button>';
		this._ui.button = $(this._ui.buttonTemplate);
		this.updateLanguage();
		this._ui.firstName.on('input change', ()=>this._handleMetadataInput());
		this._ui.lastName.on('input change', ()=>this._handleMetadataInput());
		this._ui.email.on('input change', ()=>this._handleMetadataInput());
		this._ui.newPassword.on('input change', ()=>this._handlePasswordInput());
		this._ui.passwordConfirmation.on('input change', ()=>this._handlePasswordInput());
		this._ui.passwordToggle.on('click', ()=>this._togglePasswordVisibility());
		this._ui.mfaEnable.on('click', () => this._openMfaDialog('enroll'));
		this._ui.mfaRegenerate.on('click', () => this._openMfaDialog('regenerate'));
		this._ui.mfaDisable.on('click', () => this._openMfaDialog('disable'));
		this._ui.passkeyManage.on('click', () => this._openPasskeyDialog());
		this._ui.cancelButton.on('click', ()=>this.discardChanges());
		this._ui.accountForm.on('submit', (event)=>{
			event.preventDefault();
			if ( !this._ui.updateButton.prop('disabled') ) void this.saveChanges();
		});
		this._render();
	}

	updateLanguage() {
		this._ui.element.find('.user-kicker').text(t('profile.kicker'));
		this._ui.element.find('.user-title').text(t('profile.title'));
		this._ui.element.find('.user-subtitle').text(t('profile.subtitle'));
		this._ui.element.find('.user-status-headline').text(t('profile.dataHeadline'));
		this._ui.element.find('.user-status-text').text(t('profile.dataHelp'));
		let formKickers = this._ui.element.find('.user-form-kicker');
		formKickers.eq(0).text(t('profile.dataHeadline'));
		formKickers.eq(1).text(t('profile.passwordKicker'));
		let formTitles = this._ui.element.find('.user-form-title');
		formTitles.eq(0).text(t('profile.subtitle'));
		formTitles.eq(1).text(t('profile.passwordTitle'));
		this._ui.element.find('label[for="user-profile-firstname"]').text(t('profile.firstName'));
		this._ui.element.find('label[for="user-profile-lastname"]').text(t('profile.lastName'));
		this._ui.element.find('label[for="user-profile-email"]').text(t('profile.email'));
		this._ui.element.find('label[for="user-profile-username"]').text(t('profile.username'));
		this._ui.element.find('label[for="user-profile-newpassword"]').text(t('profile.newPassword'));
		this._ui.element.find('label[for="user-profile-password-confirmation"]').text(t('profile.confirmPassword'));
		this._ui.cancelButton.text(t('common.cancel'));
		this._ui.updateButton.text(t('profile.update'));
		this._ui.element.find('.user-mfa-kicker').text(t('profile.mfa.kicker'));
		this._ui.element.find('.user-mfa-title').text(t('profile.mfa.title'));
		this._ui.element.find('.user-mfa-description').text(t('profile.mfa.description'));
		this._ui.mfaEnable.text(t('profile.mfa.configure'));
		this._ui.mfaRegenerate.text(t('profile.mfa.regenerate'));
		this._ui.mfaDisable.text(t('profile.mfa.disable'));
		this._mfaDialog.updateLanguage();
		this._ui.element.find('.user-passkey-kicker').text(t('profile.passkeys.kicker'));
		this._ui.element.find('.user-passkey-title').text(t('profile.passkeys.title'));
		this._ui.element.find('.user-passkey-description').text(t('profile.passkeys.description'));
		this._ui.passkeyManage.text(t('profile.passkeys.manage'));
		this._passkeyDialog.updateLanguage();
		this._updatePasswordToggleLabel();
		this._ui.button.attr({title: t('shell.profile'), 'aria-label': t('shell.profile')});
		this._render();
	}

	_render() {
		let hasUser = !!this._user;
		this._ui.currentUser.html(this._getCurrentUserMarkup());
		this._ui.empty.toggleClass('invisible', hasUser);
		this._ui.formCard.toggleClass('invisible', !hasUser);
		this._ui.passwordCard.toggleClass('invisible', !hasUser);
		this._ui.mfaCard.toggleClass('invisible', !hasUser);
		this._ui.passkeyCard.toggleClass('invisible', !hasUser);
		this._ui.actions.toggleClass('invisible', !hasUser);
		this._ui.empty.text(hasUser ? '' : t('profile.noUser'));

		this._setFieldValue(this._ui.firstName, hasUser ? this._profileDraft.firstName : '');
		this._setFieldValue(this._ui.lastName, hasUser ? this._profileDraft.lastName : '');
		this._setFieldValue(this._ui.email, hasUser ? this._profileDraft.email : '');
		this._setFieldValue(this._ui.userName, hasUser ? this._savedProfile.userName : '');
		this._renderMetadataState();
		this._renderPasswordState();
		this._renderMfaState();
		this._renderPasskeyState();
	}

	_renderMfaState() {
		let status = this._mfaStatus;
		let available = !!(status && status.available === true);
		let enabled = !!(status && status.enabled === true);
		let stateKey = this._mfaLoading ? 'profile.mfa.loading'
			: (!status || !available ? 'profile.mfa.unavailable'
				: (enabled ? 'profile.mfa.enabledStatus' : 'profile.mfa.disabledStatus'));
		let replacements = enabled ? {count: Number(status.recoveryCodesRemaining) || 0} : {};
		this._ui.mfaStatus
			.attr('class', `user-mfa-status ${enabled ? 'enabled' : (available ? 'disabled' : 'unavailable')}`)
			.text(t(stateKey, replacements));
		this._ui.mfaEnable.toggleClass('d-none', !available || enabled).prop('disabled', this._mfaLoading);
		this._ui.mfaRegenerate.toggleClass('d-none', !available || !enabled).prop('disabled', this._mfaLoading);
		this._ui.mfaDisable.toggleClass('d-none', !available || !enabled).prop('disabled', this._mfaLoading);
	}

	async _loadMfaStatus() {
		let editor = this._getEditorRuntime();
		let generation = ++this._mfaLoadGeneration;
		if ( !this._user || !editor || !editor.manager || typeof editor.manager.getBrowserMfaStatus !== 'function' ) {
			this._mfaStatus = null;
			this._mfaLoading = false;
			this._renderMfaState();
			return;
		}
		this._mfaLoading = true;
		this._renderMfaState();
		try {
			let status = await editor.manager.getBrowserMfaStatus();
			if ( generation === this._mfaLoadGeneration ) this._mfaStatus = status;
		} catch (_error) {
			if ( generation === this._mfaLoadGeneration ) this._mfaStatus = null;
		} finally {
			if ( generation === this._mfaLoadGeneration ) {
				this._mfaLoading = false;
				this._renderMfaState();
			}
		}
	}

	_renderPasskeyState() {
		let status = this._passkeyStatus;
		let available = !!(status && status.available === true);
		let count = Array.isArray(status && status.credentials) ? status.credentials.length : 0;
		let key = this._passkeyLoading ? 'profile.passkeys.loading'
			: (!status || !available ? 'profile.passkeys.unavailable'
				: (count > 0 ? 'profile.passkeys.enabledStatus' : 'profile.passkeys.emptyStatus'));
		this._ui.passkeyStatus
			.attr('class', `user-mfa-status user-passkey-status ${count > 0 ? 'enabled' : (available ? 'disabled' : 'unavailable')}`)
			.text(t(key, {count}));
		this._ui.passkeyManage.prop('disabled', this._passkeyLoading).toggleClass('d-none', !available);
	}

	async _loadPasskeyStatus() {
		let editor = this._getEditorRuntime();
		let generation = ++this._passkeyLoadGeneration;
		if ( !this._user || !editor || !editor.manager || typeof editor.manager.getBrowserPasskeyStatus !== 'function' ) {
			this._passkeyStatus = null;
			this._passkeyLoading = false;
			this._renderPasskeyState();
			return;
		}
		this._passkeyLoading = true;
		this._renderPasskeyState();
		try {
			let status = await editor.manager.getBrowserPasskeyStatus();
			if ( generation === this._passkeyLoadGeneration ) this._passkeyStatus = status;
		} catch (_error) {
			if ( generation === this._passkeyLoadGeneration ) this._passkeyStatus = null;
		} finally {
			if ( generation === this._passkeyLoadGeneration ) {
				this._passkeyLoading = false;
				this._renderPasskeyState();
			}
		}
	}

	_openPasskeyDialog() {
		let editor = this._getEditorRuntime();
		if ( this._passkeyLoading || !editor || !editor.manager || !this._passkeyStatus ) return false;
		return this._passkeyDialog.show(editor.manager, this._passkeyStatus, {onChanged: () => this._loadPasskeyStatus()});
	}

	_openMfaDialog(mode) {
		let editor = this._getEditorRuntime();
		if ( this._mfaLoading || !editor || !editor.manager ) return false;
		return this._mfaDialog.show(mode, editor.manager, {onChanged: () => this._loadMfaStatus()});
	}

	_renderMetadataState() {
		let canEdit = !!this._user && !this._saving;
		let metadataInvalid = !!this._user && !this._isMetadataDraftValid();
		this._ui.firstName.prop('disabled', !canEdit);
		this._ui.lastName.prop('disabled', !canEdit);
		this._ui.email.prop('disabled', !canEdit);
		this._ui.userName.prop('disabled', true);
		this._ui.lastName.toggleClass('user-profile-invalid', metadataInvalid).attr('aria-invalid', metadataInvalid ? 'true' : 'false');
		this._ui.metadataNotice.toggleClass('invisible', !metadataInvalid);
		this._ui.metadataNotice.text(metadataInvalid ? t('profile.lastNameRule') : '');
		this._ui.cancelButton.prop('disabled', !this._user || this._saving || !this.hasUnsavedChanges());
		this._ui.updateButton.prop('disabled', !this._canSaveChanges());
	}

	_handleMetadataInput() {
		this._profileDraft.firstName = this._ui.firstName.val() || '';
		this._profileDraft.lastName = this._ui.lastName.val() || '';
		this._profileDraft.email = this._ui.email.val() || '';
		this._renderMetadataState();
	}

	_handlePasswordInput() {
		this._newPassword = this._ui.newPassword.val() || '';
		this._passwordConfirmation = this._ui.passwordConfirmation.val() || '';
		this._renderMetadataState();
		this._renderPasswordState();
	}

	_renderPasswordState() {
		let hasUser = !!this._user;
		let passwordValue = hasUser ? this._newPassword : '';
		let confirmationValue = hasUser ? this._passwordConfirmation : '';
		let validationKey = hasUser ? this._getPasswordValidationKey() : null;
		let passwordInvalid = validationKey === 'profile.passwordRule';
		let confirmationInvalid = validationKey === 'profile.passwordMismatch';

		if ( this._ui.newPassword.val() !== passwordValue ) this._ui.newPassword.val(passwordValue);
		if ( this._ui.passwordConfirmation.val() !== confirmationValue ) this._ui.passwordConfirmation.val(confirmationValue);
		this._ui.newPassword.prop('disabled', !hasUser || this._saving);
		this._ui.passwordConfirmation.prop('disabled', !hasUser || this._saving);
		this._ui.passwordToggle.prop('disabled', !hasUser || this._saving);
		this._ui.newPassword.toggleClass('user-password-invalid', passwordInvalid).attr('aria-invalid', passwordInvalid ? 'true' : 'false');
		this._ui.passwordConfirmation.toggleClass('user-password-invalid', confirmationInvalid).attr('aria-invalid', confirmationInvalid ? 'true' : 'false');
		this._ui.passwordNotice.toggleClass('invisible', validationKey === null);
		this._ui.passwordNotice.text(validationKey === null ? '' : t(validationKey));
		this._ui.newPassword.attr('type', this._passwordVisible ? 'text' : 'password');
		this._ui.passwordConfirmation.attr('type', this._passwordVisible ? 'text' : 'password');
		this._updatePasswordToggleLabel();
	}

	hasMetadataChanges() {
		return this._profileDraft.firstName !== this._savedProfile.firstName
			|| this._profileDraft.lastName !== this._savedProfile.lastName
			|| this._profileDraft.email !== this._savedProfile.email;
	}

	_isMetadataDraftValid() {
		return this._profileDraft.lastName.trim().length > 0;
	}

	hasPasswordDraft() {
		return this._newPassword.length > 0 || this._passwordConfirmation.length > 0;
	}

	_getPasswordValidationKey() {
		if ( !this.hasPasswordDraft() ) return null;
		if ( this._newPassword.length < 6 ) return 'profile.passwordRule';
		if ( this._passwordConfirmation !== this._newPassword ) return 'profile.passwordMismatch';
		return null;
	}

	hasPasswordChanges() {
		return this.hasPasswordDraft() && this._getPasswordValidationKey() === null;
	}

	hasUnsavedChanges() {
		return this.hasMetadataChanges() || this.hasPasswordDraft();
	}

	_canSaveChanges() {
		if ( !this._user || this._saving || !this.hasUnsavedChanges() ) return false;
		if ( this.hasMetadataChanges() && !this._isMetadataDraftValid() ) return false;
		if ( this.hasPasswordDraft() && !this.hasPasswordChanges() ) return false;
		return true;
	}

	async requestClose() {
		return this.askToSaveOrCancelChanges();
	}

	async askToSaveOrCancelChanges() {
		if ( this._savePromise ) {
			let saved = await this._savePromise;
			if ( !saved ) return false;
		}
		if ( !this.hasUnsavedChanges() ) return true;

		let editor = this._getEditorRuntime();
		if ( !editor || !editor.gui || typeof editor.gui.displayUserChoiceDialog !== 'function' ) return true;

		let decision = await editor.gui.displayUserChoiceDialog(t('profile.unsavedTitle'), t('profile.unsavedQuestion'));
		if ( decision === -1 ) return false;
		if ( decision === 1 ) return this.saveChanges();
		this.discardChanges();
		return true;
	}

	saveChanges() {
		if ( this._savePromise ) return this._savePromise;
		let operation = this._performSaveChanges();
		let guardedOperation = operation.finally(() => {
			if ( this._savePromise === guardedOperation ) this._savePromise = null;
		});
		this._savePromise = guardedOperation;
		return guardedOperation;
	}

	async _performSaveChanges() {
		if ( !this._user ) return false;
		if ( !this._canSaveChanges() ) {
			this._render();
			this._focusFirstInvalidField();
			return false;
		}

		let editor = this._getEditorRuntime();
		if ( !editor || !editor.manager ) return false;

		let saveMetadata = this.hasMetadataChanges();
		let savePassword = this.hasPasswordChanges();
		if ( !saveMetadata && !savePassword ) return true;

		this._saving = true;
		this._render();

		let metadataSaved = true;
		let passwordSaved = true;

		try {
			if ( saveMetadata ) {
				try {
					metadataSaved = await editor.manager.updateUser(this._user, this._profileDraft.firstName, this._profileDraft.lastName, this._profileDraft.email);
					if ( metadataSaved ) {
						this._user = editor.manager.getCurrentUser() || this._user;
						this._syncSavedProfileFromCurrentUser();
						if ( editor.gui && typeof editor.gui.loadProjectsOverview === 'function' ) await editor.gui.loadProjectsOverview(false);
						if ( editor.gui && typeof editor.gui.updateProjectTitle === 'function' ) editor.gui.updateProjectTitle();
					}
				} catch (error) {
					metadataSaved = false;
					if ( editor.gui && typeof editor.gui.reportError === 'function' ) editor.gui.reportError(error, this._user, null);
				}
			}

			if ( savePassword ) {
				let password = this._newPassword;
				try {
					passwordSaved = await editor.manager.updateUserPassword(this._user, password);
					if ( passwordSaved ) {
						this._resetPasswordDraft();
						if ( editor.gui && typeof editor.gui.displayInfoDialog === 'function' ) {
							try {
								await editor.gui.displayInfoDialog(t('profile.passwordTitle'), t('profile.passwordChanged'));
							} catch (dialogError) {
								// The password is already persisted; a failed confirmation dialog must not turn it into a failed save.
							}
						}
					}
				} catch (error) {
					passwordSaved = false;
					if ( editor.gui && typeof editor.gui.reportError === 'function' ) editor.gui.reportError(error, this._user, null);
				}
			}
		} finally {
			this._saving = false;
			this._render();
		}

		return metadataSaved && passwordSaved;
	}

	discardChanges() {
		if ( !this._user || this._saving ) return false;
		this._profileDraft = {...this._savedProfile};
		this._resetPasswordDraft();
		this._render();
		return true;
	}

	_resetPasswordDraft() {
		this._newPassword = '';
		this._passwordConfirmation = '';
		this._passwordVisible = false;
		if ( this._ui && this._ui.newPassword ) this._ui.newPassword.val('');
		if ( this._ui && this._ui.passwordConfirmation ) this._ui.passwordConfirmation.val('');
		if ( this._ui && this._ui.passwordNotice ) {
			this._ui.passwordNotice.addClass('invisible').text('');
		}
		this._updatePasswordToggleLabel();
	}

	_togglePasswordVisibility() {
		if ( !this._user || this._saving ) return;
		this._passwordVisible = !this._passwordVisible;
		this._renderPasswordState();
		this._ui.newPassword.trigger('focus');
	}

	_updatePasswordToggleLabel() {
		if ( !this._ui || !this._ui.passwordToggle ) return;
		let label = t(this._passwordVisible ? 'profile.hidePassword' : 'profile.showPassword');
		this._ui.passwordToggle
			.attr({'aria-label': label, title: label, 'aria-pressed': this._passwordVisible ? 'true' : 'false'});
		this._ui.passwordToggle.find('i').attr('class', this._passwordVisible ? 'fas fa-eye-slash' : 'fas fa-eye');
	}

	_focusFirstInvalidField() {
		if ( !this._isMetadataDraftValid() ) {
			this._ui.lastName.trigger('focus');
			return;
		}
		if ( this._getPasswordValidationKey() === 'profile.passwordRule' ) {
			this._ui.newPassword.trigger('focus');
			return;
		}
		if ( this._getPasswordValidationKey() === 'profile.passwordMismatch' ) this._ui.passwordConfirmation.trigger('focus');
	}

	_resetDraftsFromCurrentUser() {
		this._savedProfile = this._createProfileSnapshot(this._user);
		this._profileDraft = {...this._savedProfile};
		this._resetPasswordDraft();
	}

	_syncSavedProfileFromCurrentUser() {
		this._savedProfile = this._createProfileSnapshot(this._user);
		this._profileDraft = {...this._savedProfile};
	}

	_createProfileSnapshot(user=this._user) {
		if ( !user ) return {
			firstName: '',
			lastName: '',
			email: '',
			userName: ''
		};

		return {
			firstName: user.firstName || '',
			lastName: user.lastName || '',
			email: user.email || '',
			userName: user.userName || ''
		};
	}

	_setFieldValue(field, value) {
		if ( field.val() !== value ) field.val(value);
	}

	_getUserIdentity(user) {
		if ( !user ) return null;
		if ( user.id !== undefined && user.id !== null ) return 'id:'+user.id;
		return 'userName:'+(user.userName || '');
	}

	_getCurrentUserMarkup() {
		if ( !this._user ) return '<span class="label">'+t('profile.status')+'</span><strong>'+t('common.notSignedIn')+'</strong>';
		let name = this._getUserDisplayName();
		let userName = this._escapeHTML(this._user.userName || '');
		return '<span class="label">'+t('common.signedInAs')+'</span><strong>'+this._escapeHTML(name)+'</strong>'+(userName.length > 0 ? '<span class="user-name">@'+userName+'</span>' : '');
	}

	_getUserDisplayName() {
		if ( !this._user ) return t('common.notSignedIn');
		let nameParts = [];
		if ( this._user.firstName ) nameParts.push(this._user.firstName);
		if ( this._user.lastName ) nameParts.push(this._user.lastName);
		if ( nameParts.length > 0 ) return nameParts.join(' ');
		return this._user.userName || this._user.email || t('common.user');
	}

	_escapeHTML(text) {
		return String(text || '')
			.replaceAll('&', '&amp;')
			.replaceAll('<', '&lt;')
			.replaceAll('>', '&gt;')
			.replaceAll('"', '&quot;')
			.replaceAll("'", '&#39;');
	}

}
