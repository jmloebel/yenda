import YLServiceManager from '../js/YLServiceManager.js';
import {getClientVersionLabel} from '../js/util/ClientVersion.js';
import {
	ASSURANCE_IDS,
	formatOperationalAge,
	formatOperationalDate,
	normalizeOperationalStatus,
	operationalCheckDetail,
	operationalCheckLabel,
	operationalIncidentLabel,
	operationalStatePresentation
} from './operational-status.js';

const ROLE_LABELS = Object.freeze({ADMIN: 'Admin', USER: 'Benutzer/-in', GUEST: 'Gast'});
const PASSWORD_MIN_LENGTH = 6;

function createElement(tagName, options={}) {
	let element = document.createElement(tagName);
	if ( options.className ) element.className = options.className;
	if ( options.text != null ) element.textContent = String(options.text);
	if ( options.attributes ) {
		for ( let [name, value] of Object.entries(options.attributes) ) {
			if ( value != null ) element.setAttribute(name, String(value));
		}
	}
	return element;
}

function appendIcon(target, name, className='') {
	let icon = createElement('i', {className: `fa-solid ${name}${className ? ` ${className}` : ''}`});
	icon.setAttribute('aria-hidden', 'true');
	target.append(icon);
	return icon;
}

function createButton(label, icon, className='btn btn-sm btn-outline-primary') {
	let button = createElement('button', {
		className,
		attributes: {type: 'button', 'data-sysop-action': 'true'}
	});
	if ( icon ) appendIcon(button, icon, 'me-2');
	button.append(document.createTextNode(label));
	return button;
}

function projectTitle(project) {
	let records = Array.isArray(project && project.metadata) ? project.metadata : [];
	let defaultLanguage = project && project.defLang ? project.defLang.languageId : '';
	let preferred = records.find((record) => record && record.lang === defaultLanguage && String(record.title || '').trim() !== '');
	let fallback = records.find((record) => record && String(record.title || '').trim() !== '');
	return String((preferred || fallback || {}).title || '').trim() || `Projekt ${project.id}`;
}

function userDisplayName(user) {
	let name = [user && user.firstName, user && user.lastName]
		.map((part) => String(part || '').trim())
		.filter(Boolean)
		.join(' ');
	return name || (user ? user.userName : '');
}

function formatBytes(value) {
	let bytes = Number(value);
	if ( !Number.isFinite(bytes) || bytes < 0 ) return '—';
	if ( bytes === 0 ) return '0 B';
	let units = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
	let index = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
	let amount = bytes / (1024 ** index);
	return `${amount.toLocaleString('de-DE', {maximumFractionDigits: index === 0 ? 0 : 1})} ${units[index]}`;
}

function serviceErrorMessage(error, fallback='Die Aktion konnte nicht abgeschlossen werden.') {
	let status = Number(error && error.status);
	if ( status === 0 ) return 'Der Server ist derzeit nicht erreichbar.';
	if ( status === 401 ) return 'Die Sitzung ist abgelaufen. Bitte melden Sie sich erneut an.';
	if ( status === 403 ) return 'Diese Aktion ist nur für den Systemoperator erlaubt.';
	if ( status === 404 ) return 'Der ausgewählte Datensatz wurde nicht gefunden. Bitte aktualisieren Sie die Ansicht.';
	if ( status === 409 ) return 'Die Aktion steht im Konflikt mit vorhandenen Projektdaten und wurde nicht ausgeführt.';
	if ( status === 429 ) return 'Zu viele Anfragen. Bitte warten Sie einen Moment und versuchen Sie es erneut.';

	let response = error && error.responseJSON;
	let candidate = typeof response === 'string' ? response : response && response.message;
	if ( !candidate && error && typeof error.responseText === 'string' ) {
		try {
			let parsed = JSON.parse(error.responseText);
			candidate = typeof parsed === 'string' ? parsed : parsed && parsed.message;
		} catch (_parseError) {
			candidate = '';
		}
	}
	return typeof candidate === 'string' && candidate.trim() !== '' ? candidate.trim() : fallback;
}

function authenticationMessage(failure) {
	let status = Number(failure && failure.status);
	if ( status === 401 ) return 'Benutzername oder Passwort sind nicht korrekt.';
	if ( status === 403 ) return 'Dieses Konto besitzt keinen Zugriff auf die Systemverwaltung.';
	if ( status === 429 ) return 'Zu viele fehlgeschlagene Anmeldeversuche. Bitte warten Sie und versuchen Sie es später erneut.';
	if ( status >= 500 ) return 'Die Anmeldung ist wegen eines Serverfehlers derzeit nicht möglich.';
	return 'Die Anmeldung ist derzeit nicht möglich. Bitte prüfen Sie die Verbindung.';
}

class YendaSysopApp {
	constructor(root, manager) {
		this.root = root;
		this.manager = manager;
		this.users = [];
		this.projects = [];
		this.securityEvents = null;
		this.recoveryStatuses = {available: false, evidenceAvailable: false, linkEvidenceAvailable: false, items: []};
		this.mfaStatuses = {available: false, items: []};
		this.passkeyStatuses = {available: false, items: []};
		this.operationalStatus = null;
		this.activeTab = 'users';
		this.busy = false;
		this.alertTimer = null;
		this.memberGeneration = 0;
		this.manager.setAuthenticationRecoveryHandler(() => this.showLogin('Die Sitzung ist abgelaufen. Bitte melden Sie sich erneut an.'));
	}

	async start() {
		this.root.setAttribute('aria-busy', 'true');
		let restored = false;
		try {
			restored = await this.manager.restoreBrowserSession();
		} catch (_error) {
			restored = false;
		}
		if ( restored && this.manager.isSysopUser() ) {
			await this.showApplication();
			return;
		}
		this.showLogin(restored ? 'Das angemeldete Konto ist kein Systemoperator.' : '');
	}

	showLogin(notice='') {
		this.memberGeneration++;
		this.root.className = 'sysop-login-page';
		this.root.setAttribute('aria-busy', 'false');
		this.root.innerHTML = `
			<section class="sysop-login-card" aria-labelledby="sysop-login-title">
				<div class="sysop-login-mark" aria-hidden="true"><i class="fa-solid fa-shield-halved"></i></div>
				<div class="sysop-login-heading">
					<p class="sysop-eyebrow">Yenda</p>
					<h1 id="sysop-login-title">Systemverwaltung</h1>
					<p>Projekte, Konten und Projektzugriffe verwalten</p>
				</div>
				<div class="alert alert-danger sysop-login-error" role="alert" aria-live="assertive" hidden></div>
				<form class="sysop-login-form" novalidate>
					<div class="sysop-login-credentials">
					<div class="mb-3">
						<label class="form-label" for="sysop-username">Benutzername</label>
						<input class="form-control" id="sysop-username" name="username" autocomplete="username" required autofocus>
					</div>
					<div class="mb-4">
						<label class="form-label" for="sysop-password">Passwort</label>
						<input class="form-control" id="sysop-password" name="password" type="password" autocomplete="current-password" required>
					</div>
					</div>
					<div class="sysop-login-mfa" hidden>
						<div class="alert alert-info"><i class="fa-solid fa-shield-halved me-2" aria-hidden="true"></i>Passwort bestätigt. Geben Sie den aktuellen sechsstelligen Authenticator-Code oder einen Wiederherstellungscode ein.</div>
						<div class="mb-3"><label class="form-label" for="sysop-mfa-code">Bestätigungscode</label><input class="form-control" id="sysop-mfa-code" name="mfa" type="text" autocomplete="one-time-code" autocapitalize="characters" spellcheck="false" maxlength="64"></div>
					</div>
					<button class="btn btn-primary w-100 sysop-login-submit" type="submit" data-sysop-action="true">
						<i class="fa-solid fa-right-to-bracket me-2" aria-hidden="true"></i><span>Anmelden</span>
					</button>
					<button class="btn btn-link w-100 sysop-mfa-back" type="button" data-sysop-action="true" hidden>Zurück zu Benutzername und Passwort</button>
				</form>
				<div class="sysop-login-footer">
					<span>Nur für Systemoperatoren</span>
					<span>${getClientVersionLabel()}</span>
				</div>
			</section>`;

		let form = this.root.querySelector('.sysop-login-form');
		let errorUI = this.root.querySelector('.sysop-login-error');
		let mode = 'credentials';
		let setLoginMode = (nextMode, message='') => {
			mode = nextMode === 'mfa' ? 'mfa' : 'credentials';
			let mfa = mode === 'mfa';
			form.querySelector('.sysop-login-credentials').hidden = mfa;
			form.querySelector('.sysop-login-mfa').hidden = !mfa;
			form.querySelector('.sysop-mfa-back').hidden = !mfa;
			form.querySelector('.sysop-login-submit span').textContent = mfa ? 'Anmeldung bestätigen' : 'Anmelden';
			form.elements.username.disabled = mfa;
			form.elements.password.disabled = mfa;
			form.elements.mfa.disabled = !mfa;
			form.elements.mfa.required = mfa;
			form.elements.password.value = '';
			form.elements.mfa.value = '';
			errorUI.textContent = message;
			errorUI.hidden = message === '';
			(mfa ? form.elements.mfa : (form.elements.username.value ? form.elements.password : form.elements.username)).focus();
		};
		setLoginMode('credentials', notice);
		form.querySelector('.sysop-mfa-back').addEventListener('click', () => {
			this.manager.cancelPendingMfaChallenge();
			setLoginMode('credentials');
		});
		form.addEventListener('submit', async (event) => {
			event.preventDefault();
			if ( !form.reportValidity() || this.busy ) return;
			this.setBusy(true);
			errorUI.hidden = true;
			try {
				let authenticated = false;
				if ( mode === 'mfa' ) {
					let result = await this.manager.completeMfaChallenge(form.elements.mfa.value);
					form.elements.mfa.value = '';
					if ( !result.success ) {
						if ( !this.manager.hasPendingMfaChallenge() ) {
							let message = result.reason === 'mfa_challenge_expired'
								? 'Die Bestätigung ist abgelaufen. Melden Sie sich bitte erneut an.'
								: authenticationMessage(result.failure);
							setLoginMode('credentials', message);
							return;
						}
						throw {...(result.failure || {status: 401}), sysopMfaFailure: true};
					}
					authenticated = true;
				} else {
					authenticated = await this.manager.login(form.elements.username.value.trim(), form.elements.password.value);
					form.elements.password.value = '';
					if ( !authenticated && this.manager.hasPendingMfaChallenge() ) {
						setLoginMode('mfa');
						return;
					}
					if ( !authenticated ) throw this.manager.getLastAuthenticationFailure();
				}
				if ( !this.manager.isSysopUser() ) {
					await this.manager.logout();
					setLoginMode('credentials', 'Dieses Konto ist kein Systemoperator.');
					return;
				}
				this.setBusy(false);
				await this.showApplication();
			} catch (error) {
				form.elements.password.value = '';
				form.elements.mfa.value = '';
				errorUI.textContent = error && error.sysopMfaFailure && Number(error.status) === 401
					? 'Der Code ist ungültig oder wurde bereits verwendet.'
					: (error && error.kind ? authenticationMessage(error) : serviceErrorMessage(error, authenticationMessage(error)));
				errorUI.hidden = false;
			} finally {
				this.setBusy(false);
			}
		});
	}

	async showApplication() {
		this.root.className = 'sysop-app';
		this.root.innerHTML = `
			<header class="sysop-header">
				<div class="sysop-brand">
					<div class="sysop-brand-mark" aria-hidden="true"><i class="fa-solid fa-shield-halved"></i></div>
					<div><span>Yenda</span><strong>Systemverwaltung</strong></div>
				</div>
				<div class="sysop-header-actions">
					<a class="btn btn-sm btn-outline-light" href="/" aria-label="Yenda Editor öffnen"><i class="fa-solid fa-arrow-up-right-from-square me-2" aria-hidden="true"></i>Editor</a>
					<button class="btn btn-sm btn-outline-light sysop-refresh" type="button" data-sysop-action="true"><i class="fa-solid fa-rotate me-2" aria-hidden="true"></i>Aktualisieren</button>
					<button class="btn btn-sm btn-light sysop-logout" type="button" data-sysop-action="true"><i class="fa-solid fa-right-from-bracket me-2" aria-hidden="true"></i>Abmelden</button>
				</div>
			</header>
			<div class="sysop-page">
				<section class="sysop-welcome" aria-labelledby="sysop-page-title">
					<div><p class="sysop-eyebrow">Angemeldet als <span class="sysop-current-user"></span></p><h1 id="sysop-page-title">Yenda-Systemverwaltung</h1></div>
					<p>Konten, Projekte, Sicherheit und Betriebszustand zentral verwalten.</p>
				</section>
				<div class="sysop-alert-region" aria-live="polite" aria-atomic="true"></div>
				<nav class="sysop-tabs" aria-label="Bereiche" role="tablist">
					<button class="sysop-tab" id="sysop-users-tab" type="button" role="tab" aria-controls="sysop-users-panel" data-tab="users"><i class="fa-solid fa-users" aria-hidden="true"></i><span>Benutzer</span><span class="badge sysop-user-count">0</span></button>
					<button class="sysop-tab" id="sysop-projects-tab" type="button" role="tab" aria-controls="sysop-projects-panel" data-tab="projects"><i class="fa-solid fa-folder-tree" aria-hidden="true"></i><span>Projekte</span><span class="badge sysop-project-count">0</span></button>
					<button class="sysop-tab" id="sysop-security-tab" type="button" role="tab" aria-controls="sysop-security-panel" data-tab="security"><i class="fa-solid fa-shield-halved" aria-hidden="true"></i><span>Kontosicherheit</span><span class="badge sysop-security-count">0</span></button>
					<button class="sysop-tab" id="sysop-operations-tab" type="button" role="tab" aria-controls="sysop-operations-panel" data-tab="operations"><i class="fa-solid fa-heart-pulse" aria-hidden="true"></i><span>Systemstatus</span><span class="badge sysop-operations-state">Unbekannt</span></button>
				</nav>
				<section class="sysop-panel" id="sysop-users-panel" role="tabpanel" aria-labelledby="sysop-users-tab"></section>
				<section class="sysop-panel" id="sysop-projects-panel" role="tabpanel" aria-labelledby="sysop-projects-tab"></section>
				<section class="sysop-panel" id="sysop-security-panel" role="tabpanel" aria-labelledby="sysop-security-tab"></section>
				<section class="sysop-panel" id="sysop-operations-panel" role="tabpanel" aria-labelledby="sysop-operations-tab"></section>
			</div>
			<footer class="sysop-footer"><span>Yenda Systemverwaltung</span><span>${getClientVersionLabel()}</span></footer>`;

		let currentUser = this.manager.getCurrentUser();
		this.root.querySelector('.sysop-current-user').textContent = currentUser ? currentUser.userName : 'sysop';
		this.root.querySelector('.sysop-refresh').addEventListener('click', () => this.refreshAll(true));
		this.root.querySelector('.sysop-logout').addEventListener('click', async () => {
			if ( this.busy ) return;
			this.setBusy(true);
			await this.manager.logout();
			this.setBusy(false);
			this.showLogin();
		});
		for ( let tab of this.root.querySelectorAll('.sysop-tab') ) tab.addEventListener('click', () => this.activateTab(tab.dataset.tab));
		this.activateTab(this.activeTab);
		await this.refreshAll(true);
	}

	activateTab(tabName) {
		this.activeTab = ['users', 'projects', 'security', 'operations'].includes(tabName) ? tabName : 'users';
		for ( let tab of this.root.querySelectorAll('.sysop-tab') ) {
			let active = tab.dataset.tab === this.activeTab;
			tab.classList.toggle('active', active);
			tab.setAttribute('aria-selected', String(active));
			tab.tabIndex = active ? 0 : -1;
		}
		for ( let panel of this.root.querySelectorAll('.sysop-panel') ) panel.hidden = panel.id !== `sysop-${this.activeTab}-panel`;
	}

	setBusy(busy) {
		this.busy = busy === true;
		this.root.setAttribute('aria-busy', String(this.busy));
		for ( let control of this.root.querySelectorAll('[data-sysop-action="true"], .sysop-role-select') ) {
			if ( this.busy ) {
				if ( control.dataset.sysopWasDisabled == null ) control.dataset.sysopWasDisabled = String(control.disabled);
				control.disabled = true;
			} else if ( control.dataset.sysopWasDisabled != null ) {
				control.disabled = control.dataset.sysopWasDisabled === 'true';
				delete control.dataset.sysopWasDisabled;
			}
		}
	}

	showAlert(type, message) {
		let region = this.root.querySelector('.sysop-alert-region');
		if ( !region ) return;
		window.clearTimeout(this.alertTimer);
		region.replaceChildren();
		let alert = createElement('div', {className: `alert alert-${type} sysop-alert`, attributes: {role: type === 'danger' ? 'alert' : 'status'}});
		appendIcon(alert, type === 'success' ? 'fa-circle-check' : 'fa-circle-exclamation', 'me-2');
		alert.append(document.createTextNode(message));
		let close = createElement('button', {className: 'btn-close', attributes: {type: 'button', 'aria-label': 'Meldung schließen'}});
		close.addEventListener('click', () => region.replaceChildren());
		alert.append(close);
		region.append(alert);
		this.alertTimer = window.setTimeout(() => region.replaceChildren(), 7000);
	}

	async refreshAll(announce=false) {
		if ( this.busy ) return;
		this.setBusy(true);
		this.memberGeneration++;
		try {
			[this.users, this.projects, this.securityEvents, this.recoveryStatuses, this.mfaStatuses, this.passkeyStatuses, this.operationalStatus] = await Promise.all([
				this.manager.getUsers(true),
				this.manager.getProjects(true),
				this.manager.getAccountSecurityEvents().catch(() => ({available: false, total: 0, items: []})),
				this.manager.getAccountRecoveryStatuses().catch(() => ({available: false, evidenceAvailable: false, linkEvidenceAvailable: false, items: []})),
				this.manager.getAccountMfaStatuses().catch(() => ({available: false, items: []})),
				this.manager.getAccountPasskeyStatuses().catch(() => ({available: false, items: []})),
				this.manager.getOperationalStatus().then(normalizeOperationalStatus).catch(() => null)
			]);
			this.renderUsers();
			this.renderProjects();
			this.renderSecurity();
			this.renderOperations();
			this.root.querySelector('.sysop-user-count').textContent = String(this.users.length);
			this.root.querySelector('.sysop-project-count').textContent = String(this.projects.length);
			this.root.querySelector('.sysop-security-count').textContent = String(Number(this.securityEvents && this.securityEvents.total) || 0);
			this.updateOperationalTabState();
			if ( announce ) this.showAlert('success', 'Daten wurden aktualisiert.');
		} catch (error) {
			this.showAlert('danger', serviceErrorMessage(error, 'Benutzer und Projekte konnten nicht geladen werden.'));
		} finally {
			this.setBusy(false);
			this.root.setAttribute('aria-busy', 'false');
		}
	}

	renderSecurity() {
		let panel = this.root.querySelector('#sysop-security-panel');
		if ( !panel ) return;
		panel.replaceChildren();
		let card = createElement('div', {className: 'sysop-card'});
		let header = createElement('div', {className: 'sysop-card-header'});
		let heading = createElement('div');
		heading.append(
			createElement('h2', {text: 'Kontosicherheit'}),
			createElement('p', {text: 'Passwort-, Wiederherstellungs- und Zwei-Faktor-Vorgänge der letzten 90 Tage. Es werden keine Kennwörter, Codes, Links, E-Mail-Adressen oder IP-Adressen gespeichert.'})
		);
		header.append(heading);
		let body = createElement('div', {className: 'sysop-table-wrap'});
		let data = this.securityEvents;
		let items = Array.isArray(data && data.items) ? data.items : [];
		if ( !data || data.available !== true ) {
			body.append(this.emptyState('fa-triangle-exclamation', 'Der Sicherheitsnachweis ist derzeit nicht verfügbar. Benutzer- und Projektverwaltung bleiben davon unberührt.'));
		} else if ( items.length === 0 ) {
			body.append(this.emptyState('fa-shield', 'Noch keine Kontosicherheits-Ereignisse vorhanden.'));
		} else {
			let labels = {
				recovery_requested: 'Wiederherstellung angefordert',
				recovery_delivered: 'Wiederherstellungslink übermittelt',
				recovery_delivery_failed: 'Übermittlung fehlgeschlagen',
				password_changed: 'Passwort geändert',
				password_recovered: 'Passwort wiederhergestellt',
				mfa_enabled: 'Zwei-Faktor-Anmeldung aktiviert',
				mfa_disabled: 'Zwei-Faktor-Anmeldung deaktiviert',
				mfa_recovery_codes_regenerated: 'Wiederherstellungscodes erneuert',
				mfa_recovery_code_used: 'Wiederherstellungscode verwendet',
				mfa_sysop_reset: 'Zwei-Faktor-Anmeldung zurückgesetzt',
				passkey_registered: 'Passkey registriert',
				passkey_removed: 'Passkey entfernt',
				passkey_used: 'Passkey zur Anmeldung verwendet',
				passkey_sysop_reset: 'Passkeys durch Systemoperator entfernt'
			};
			let actorLabels = {self: 'Benutzer/-in', sysop: 'Systemoperator', recovery: 'Wiederherstellung'};
			let table = createElement('table', {className: 'table sysop-table sysop-security-table'});
			table.innerHTML = '<thead><tr><th scope="col">Zeitpunkt</th><th scope="col">Konto</th><th scope="col">Ereignis</th><th scope="col">Ausgelöst durch</th><th scope="col">Ergebnis</th></tr></thead>';
			let tbody = document.createElement('tbody');
			for ( let event of items ) {
				let row = document.createElement('tr');
				let occurredAt = new Date(event.occurredAt);
				let result = event.outcome === 'failure' ? 'Fehlgeschlagen' : (event.outcome === 'requested' ? 'Angefordert' : 'Erfolgreich');
				row.append(
					createElement('td', {text: Number.isNaN(occurredAt.getTime()) ? '—' : occurredAt.toLocaleString('de-DE')}),
					createElement('td', {text: `${event.username} (#${event.userID})`}),
					createElement('td', {text: labels[event.action] || event.action}),
					createElement('td', {text: actorLabels[event.actor] || event.actor}),
					createElement('td', {text: result})
				);
				tbody.append(row);
			}
			table.append(tbody);
			body.append(table);
		}
		card.append(header, body);
		panel.append(card);
	}

	updateOperationalTabState() {
		let badge = this.root.querySelector('.sysop-operations-state');
		if ( !badge ) return;
		let state = this.operationalStatus ? this.operationalStatus.overall : 'unknown';
		let presentation = operationalStatePresentation(state);
		badge.className = `badge sysop-operations-state state-${state}`;
		badge.textContent = presentation.label;
	}

	renderOperations() {
		let panel = this.root.querySelector('#sysop-operations-panel');
		if ( !panel ) return;
		panel.replaceChildren();
		let card = createElement('div', {className: 'sysop-card sysop-operations-card'});
		let header = createElement('div', {className: 'sysop-card-header sysop-operations-header'});
		let heading = createElement('div');
		heading.append(
			createElement('p', {className: 'sysop-eyebrow', text: 'Betrieb und Diagnose'}),
			createElement('h2', {text: 'Systemstatus'}),
			createElement('p', {text: 'Globaler, ausschließlich lesender Überblick über Anwendung, Infrastruktur, Hintergrunddienste und redigierte Störungsnachweise.'})
		);
		let reload = createButton('Status aktualisieren', 'fa-rotate', 'btn btn-primary');
		reload.classList.add('sysop-operations-reload');
		reload.addEventListener('click', () => this.refreshOperations());
		header.append(heading, reload);
		card.append(header);

		if ( !this.operationalStatus ) {
			card.append(this.emptyState('fa-triangle-exclamation', 'Der Systemstatus konnte nicht geladen werden. Benutzer- und Projektverwaltung bleiben davon unberührt.'));
			panel.append(card);
			return;
		}

		let summary = createElement('div', {className: `sysop-operations-summary state-${this.operationalStatus.overall}`, attributes: {'aria-live': 'polite'}});
		summary.append(
			this.createOperationalStateBadge(this.operationalStatus.overall, 'Gesamtzustand'),
			createElement('span', {text: `Stand: ${formatOperationalDate(this.operationalStatus.generatedAt)}`})
		);
		card.append(summary);

		let checks = createElement('div', {className: 'sysop-status-grid', attributes: {role: 'list', 'aria-label': 'Systemprüfungen'}});
		let assurance = [];
		for ( let check of this.operationalStatus.checks ) {
			if ( ASSURANCE_IDS.has(check.id) ) assurance.push(check);
			else checks.append(this.createOperationalCheck(check));
		}
		card.append(checks);
		if ( assurance.length > 0 ) card.append(this.createOperationalAssurance(assurance));
		card.append(this.createOperationalIncidents(this.operationalStatus.incidentLog));
		if ( this.operationalStatus.extensions.length > 0 ) card.append(this.createOperationalExtensions(this.operationalStatus.extensions));
		panel.append(card);
	}

	async refreshOperations() {
		if ( this.busy ) return;
		this.setBusy(true);
		try {
			this.operationalStatus = normalizeOperationalStatus(await this.manager.getOperationalStatus());
			this.renderOperations();
			this.updateOperationalTabState();
			this.showAlert(this.operationalStatus ? 'success' : 'danger', this.operationalStatus ? 'Der Systemstatus wurde aktualisiert.' : 'Die Statusantwort des Servers war nicht gültig.');
		} catch (error) {
			this.operationalStatus = null;
			this.renderOperations();
			this.updateOperationalTabState();
			this.showAlert('danger', serviceErrorMessage(error, 'Der Systemstatus konnte nicht aktualisiert werden.'));
		} finally {
			this.setBusy(false);
		}
	}

	createOperationalStateBadge(state, prefix='') {
		let presentation = operationalStatePresentation(state);
		let badge = createElement('span', {className: `sysop-status-badge state-${state}`});
		appendIcon(badge, presentation.icon, 'me-2');
		badge.append(document.createTextNode(prefix ? `${prefix}: ${presentation.label}` : presentation.label));
		return badge;
	}

	createOperationalCheck(check) {
		let item = createElement('article', {className: `sysop-status-check state-${check.state}`, attributes: {role: 'listitem'}});
		let header = createElement('div', {className: 'sysop-status-check-header'});
		header.append(createElement('h3', {text: operationalCheckLabel(check.id)}));
		if ( check.configured ) header.append(this.createOperationalStateBadge(check.state));
		else header.append(createElement('span', {className: 'sysop-status-badge state-unknown', text: 'Nicht konfiguriert'}));
		let observation = check.observedAt
			? `Beobachtet: ${formatOperationalDate(check.observedAt)}`
			: 'Noch keine verlässliche Beobachtung';
		item.append(
			header,
			createElement('p', {className: 'sysop-status-detail', text: operationalCheckDetail(check)}),
			createElement('p', {className: 'sysop-status-observed', text: observation})
		);
		return item;
	}

	createOperationalAssurance(checks) {
		let section = createElement('section', {className: 'sysop-status-section'});
		section.append(
			createElement('h3', {text: 'Betriebliche Nachweise'}),
			createElement('p', {text: 'Diese Nachweise werden von externen Sicherungs- und Prüfprozessen gemeldet; Yenda führt diese Prozesse nicht selbst aus.'})
		);
		let grid = createElement('div', {className: 'sysop-status-grid sysop-status-assurance-grid', attributes: {role: 'list'}});
		for ( let check of checks ) {
			let item = this.createOperationalCheck(check);
			let observed = item.querySelector('.sysop-status-observed');
			if ( observed ) observed.textContent = check.observedAt
				? `Letzter Erfolg: ${formatOperationalDate(check.observedAt)} (${formatOperationalAge(check.ageSeconds)})`
				: 'Noch kein erfolgreicher Nachweis';
			grid.append(item);
		}
		section.append(grid);
		return section;
	}

	createOperationalIncidents(log) {
		let section = createElement('section', {className: 'sysop-status-section'});
		section.append(
			createElement('h3', {text: 'Aktuelle Störungen'}),
			createElement('p', {text: 'Nur redigierte Supportreferenzen werden angezeigt; Anfragen, Zugangsdaten, Pfade und Forschungsinhalte bleiben verborgen.'})
		);
		if ( !log || log.available !== true ) {
			section.append(this.emptyState('fa-circle-question', 'Der Störungsnachweis ist derzeit nicht verfügbar.'));
			return section;
		}
		section.append(createElement('p', {className: 'sysop-status-section-summary', text: `${log.total} Meldung(en) innerhalb von ${log.retentionDays} Tagen${log.truncated ? ' · Anzeige gekürzt' : ''}.`}));
		if ( log.items.length === 0 ) {
			section.append(this.emptyState('fa-circle-check', 'Keine aktuellen Störungsmeldungen.'));
			return section;
		}
		let list = createElement('div', {className: 'sysop-incident-list', attributes: {role: 'list'}});
		for ( let incident of log.items ) {
			let item = createElement('article', {className: `sysop-incident severity-${incident.severity}`, attributes: {role: 'listitem'}});
			let heading = createElement('div', {className: 'sysop-incident-heading'});
			heading.append(
				createElement('h4', {text: operationalIncidentLabel(incident.category)}),
				createElement('span', {className: `sysop-incident-severity severity-${incident.severity}`, text: incident.severity === 'warning' ? 'Warnung' : (incident.severity === 'critical' ? 'Kritisch' : 'Fehler')})
			);
			let metadata = [incident.source === 'request' ? 'Webanfrage' : 'Hintergrunddienst', formatOperationalDate(incident.occurredAt)];
			if ( incident.projectId ) metadata.push(`Projekt ${incident.projectId}`);
			let reference = createElement('div', {className: 'sysop-incident-reference'});
			reference.append(createElement('code', {text: incident.correlationId}));
			let copy = createButton('Referenz kopieren', 'fa-copy', 'btn btn-sm btn-outline-secondary');
			copy.setAttribute('aria-label', `Supportreferenz ${incident.correlationId} kopieren`);
			copy.addEventListener('click', () => this.copyOperationalReference(incident.correlationId));
			reference.append(copy);
			item.append(heading, createElement('p', {className: 'sysop-incident-meta', text: metadata.join(' · ')}), reference);
			list.append(item);
		}
		section.append(list);
		return section;
	}

	createOperationalExtensions(extensions) {
		let section = createElement('section', {className: 'sysop-status-section'});
		section.append(
			createElement('h3', {text: 'Optionale Erweiterungen'}),
			createElement('p', {text: 'Nicht konfigurierte Erweiterungen beeinflussen den Gesamtzustand nicht.'})
		);
		let list = createElement('div', {className: 'sysop-extension-list'});
		for ( let extension of extensions ) {
			let item = createElement('div', {className: 'sysop-extension-item'});
			item.append(createElement('span', {text: operationalCheckLabel(extension.id)}), createElement('span', {className: 'badge text-bg-secondary', text: 'Nicht konfiguriert'}));
			list.append(item);
		}
		section.append(list);
		return section;
	}

	async copyOperationalReference(reference) {
		try {
			if ( !navigator.clipboard || typeof navigator.clipboard.writeText !== 'function' ) throw new Error('Clipboard unavailable');
			await navigator.clipboard.writeText(reference);
			this.showAlert('success', 'Die Supportreferenz wurde kopiert.');
		} catch (_error) {
			this.showAlert('danger', 'Die Supportreferenz konnte nicht kopiert werden.');
		}
	}

	renderUsers(filter='') {
		let panel = this.root.querySelector('#sysop-users-panel');
		if ( !panel ) return;
		panel.replaceChildren();
		let card = createElement('div', {className: 'sysop-card'});
		let header = createElement('div', {className: 'sysop-card-header'});
		let heading = createElement('div');
		heading.append(createElement('h2', {text: 'Benutzerkonten'}), createElement('p', {text: 'Kontaktdaten, Passwörter und Kontolebenszyklus verwalten.'}));
		let add = createButton('Neues Konto', 'fa-user-plus', 'btn btn-primary');
		add.addEventListener('click', () => this.openUserDialog());
		header.append(heading, add);
		let toolbar = createElement('div', {className: 'sysop-list-toolbar'});
		let searchLabel = createElement('label', {className: 'visually-hidden', text: 'Benutzer durchsuchen', attributes: {for: 'sysop-user-search'}});
		let search = createElement('input', {className: 'form-control', attributes: {id: 'sysop-user-search', type: 'search', placeholder: 'Name, Benutzername oder E-Mail suchen …', autocomplete: 'off'}});
		search.value = filter;
		search.addEventListener('input', () => this.renderUsers(search.value));
		toolbar.append(searchLabel, search);
		let body = createElement('div', {className: 'sysop-table-wrap'});
		let normalizedFilter = filter.trim().toLocaleLowerCase('de');
		let users = this.users.filter((user) => [user.userName, user.firstName, user.lastName, user.email]
			.some((value) => String(value || '').toLocaleLowerCase('de').includes(normalizedFilter)));
		if ( users.length === 0 ) body.append(this.emptyState('fa-user-slash', normalizedFilter ? 'Keine passenden Benutzer gefunden.' : 'Keine Benutzer vorhanden.'));
		else body.append(this.buildUsersTable(users));
		card.append(header, toolbar, body);
		panel.append(card);
		search.focus({preventScroll: true});
	}

	buildUsersTable(users) {
		let table = createElement('table', {className: 'table sysop-table'});
		table.innerHTML = '<thead><tr><th scope="col">Benutzername</th><th scope="col">Name</th><th scope="col">E-Mail</th><th scope="col">Anmeldesicherheit</th><th scope="col">Passwortwiederherstellung</th><th scope="col" class="text-end">Aktionen</th></tr></thead>';
		let tbody = document.createElement('tbody');
		let currentUser = this.manager.getCurrentUser();
		let mfaAvailable = this.mfaStatuses && this.mfaStatuses.available === true;
		let mfaByUser = new Map((Array.isArray(this.mfaStatuses && this.mfaStatuses.items) ? this.mfaStatuses.items : [])
			.map((status) => [Number(status.userID), status]));
		let passkeysAvailable = this.passkeyStatuses && this.passkeyStatuses.available === true;
		let passkeysByUser = new Map((Array.isArray(this.passkeyStatuses && this.passkeyStatuses.items) ? this.passkeyStatuses.items : [])
			.map((status) => [Number(status.userID), status]));
		let recoveryByUser = new Map((Array.isArray(this.recoveryStatuses && this.recoveryStatuses.items) ? this.recoveryStatuses.items : [])
			.map((status) => [Number(status.userID), status]));
		for ( let user of users ) {
			let row = document.createElement('tr');
			let username = createElement('td');
			username.append(createElement('code', {text: user.userName}));
			if ( String(user.userName).toLowerCase() === 'sysop' ) username.append(createElement('span', {className: 'badge text-bg-dark ms-2', text: 'Systemoperator'}));
			let mfaStatus = mfaByUser.get(Number(user.id));
			let mfaText = !mfaAvailable
				? 'Nicht verfügbar'
				: (mfaStatus && mfaStatus.unavailable
					? 'Aktiv · Status nicht lesbar'
					: (mfaStatus && mfaStatus.enabled
					? `Aktiv · ${Number(mfaStatus.recoveryCodesRemaining) || 0} Codes`
					: 'Nicht aktiv'));
			let mfaCell = createElement('td');
			mfaCell.append(createElement('span', {
				className: `badge ${mfaStatus && mfaStatus.enabled ? 'text-bg-success' : 'text-bg-secondary'}`,
				text: mfaText
			}));
			let passkeyStatus = passkeysByUser.get(Number(user.id));
			let passkeyCount = Number(passkeyStatus && passkeyStatus.credentialCount) || 0;
			let passkeyText = !passkeysAvailable ? 'Passkeys nicht verfügbar'
				: (passkeyStatus && passkeyStatus.unavailable ? 'Passkey-Status nicht lesbar'
					: (passkeyCount > 0 ? `${passkeyCount} Passkey(s)` : 'Keine Passkeys'));
			mfaCell.append(document.createTextNode(' '), createElement('span', {
				className: `badge ${passkeyCount > 0 ? 'text-bg-primary' : 'text-bg-secondary'}`,
				text: passkeyText
			}));
			let recoveryStatus = recoveryByUser.get(Number(user.id)) || null;
			row.append(
				username,
				createElement('td', {text: userDisplayName(user)}),
				createElement('td', {text: user.email || '—'}),
				mfaCell,
				this.createRecoveryStatusCell(recoveryStatus)
			);
			let actions = createElement('td', {className: 'text-end'});
			let group = createElement('div', {className: 'sysop-row-actions'});
			let edit = createButton('Bearbeiten', 'fa-pen', 'btn btn-sm btn-outline-primary');
			edit.addEventListener('click', () => this.openUserDialog(user));
			let recovery = createButton('Reset-Link senden', 'fa-envelope', 'btn btn-sm btn-outline-primary');
			let recoveryAvailable = this.recoveryStatuses && this.recoveryStatuses.available === true;
			let emailAvailable = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(user.email || ''));
			recovery.disabled = !recoveryAvailable || !emailAvailable;
			if ( !recoveryAvailable ) recovery.title = 'Passwortwiederherstellung und Mailversand sind auf diesem Server nicht konfiguriert.';
			else if ( !emailAvailable ) recovery.title = 'Für dieses Konto ist keine gültige E-Mail-Adresse hinterlegt.';
			else recovery.addEventListener('click', () => this.requestPasswordReset(user));
			let remove = createButton('Löschen', 'fa-trash', 'btn btn-sm btn-outline-danger');
			let protectedUser = String(user.userName).toLowerCase() === 'sysop' || (currentUser && currentUser.id === user.id);
			remove.disabled = protectedUser;
			if ( protectedUser ) remove.title = 'Das aktive Systemoperator-Konto kann nicht gelöscht werden.';
			else remove.addEventListener('click', () => this.deleteUser(user));
			if ( mfaAvailable && mfaStatus && mfaStatus.enabled ) {
				let resetMfa = createButton('2FA zurücksetzen', 'fa-shield-halved', 'btn btn-sm btn-outline-danger');
				let isSelf = currentUser && Number(currentUser.id) === Number(user.id);
				resetMfa.disabled = isSelf;
				if ( isSelf ) resetMfa.title = 'Die eigene Zwei-Faktor-Anmeldung wird im Yenda-Benutzerprofil verwaltet.';
				else resetMfa.addEventListener('click', () => this.resetUserMfa(user));
				group.append(resetMfa);
			}
			if ( passkeysAvailable && passkeyCount > 0 ) {
				let resetPasskeys = createButton('Passkeys entfernen', 'fa-fingerprint', 'btn btn-sm btn-outline-danger');
				let isSelf = currentUser && Number(currentUser.id) === Number(user.id);
				resetPasskeys.disabled = isSelf;
				if ( isSelf ) resetPasskeys.title = 'Die eigenen Passkeys werden im Yenda-Benutzerprofil verwaltet.';
				else resetPasskeys.addEventListener('click', () => this.resetUserPasskeys(user));
				group.append(resetPasskeys);
			}
			group.append(recovery, edit, remove);
			actions.append(group);
			row.append(actions);
			tbody.append(row);
		}
		table.append(tbody);
		return table;
	}

	createRecoveryStatusCell(status) {
		let cell = createElement('td', {className: 'sysop-recovery-status'});
		if ( !this.recoveryStatuses || this.recoveryStatuses.evidenceAvailable !== true || this.recoveryStatuses.linkEvidenceAvailable !== true ) {
			cell.append(createElement('span', {className: 'badge text-bg-secondary', text: 'Status nicht verfügbar'}));
			return cell;
		}
		let state = status && status.status ? status.status : 'none';
		let labels = {
			none: ['Keine Anfrage', 'text-bg-secondary'],
			requested: ['Angefordert', 'text-bg-warning'],
			active: ['Reset-Link aktiv', 'text-bg-primary'],
			expired: ['Link abgelaufen', 'text-bg-secondary'],
			delivery_failed: ['Versand fehlgeschlagen', 'text-bg-danger'],
			completed: ['Abgeschlossen', 'text-bg-success']
		};
		let presentation = labels[state] || labels.none;
		cell.append(createElement('span', {className: `badge ${presentation[1]}`, text: presentation[0]}));
		if ( status && status.requestedAt ) {
			let actor = status.requestedBy === 'sysop' ? 'Durch Systemoperator' : 'Über „Passwort vergessen“';
			cell.append(createElement('small', {text: `${actor} · ${formatOperationalDate(status.requestedAt)}`}));
		}
		if ( state === 'active' && status.expiresAt ) cell.append(createElement('small', {text: `Gültig bis ${formatOperationalDate(status.expiresAt)}`}));
		return cell;
	}

	requestPasswordReset(user) {
		let dialog = this.createDialog('Passwort-Reset-Link senden', 'Die vorhandene Passwortwiederherstellung sendet einen einmaligen Link an die hinterlegte E-Mail-Adresse.');
		let form = createElement('form', {className: 'sysop-dialog-form', attributes: {method: 'dialog'}});
		form.innerHTML = `
			<div class="alert alert-danger sysop-dialog-error" role="alert" hidden></div>
			<div class="alert alert-info" role="note"><i class="fa-solid fa-envelope me-2" aria-hidden="true"></i>Der Link ist 30 Minuten gültig. Ein bereits vorhandener Reset-Link für dieses Konto wird dadurch ungültig.</div>
			<dl class="sysop-confirmation-details"><div><dt>Konto</dt><dd data-recovery-account></dd></div><div><dt>Empfänger</dt><dd data-recovery-email></dd></div></dl>
			<footer class="sysop-dialog-actions"><button class="btn btn-outline-secondary" type="button" data-cancel>Abbrechen</button><button class="btn btn-primary" type="submit"><i class="fa-solid fa-paper-plane me-2" aria-hidden="true"></i>Reset-Link senden</button></footer>`;
		form.querySelector('[data-recovery-account]').textContent = `${userDisplayName(user)} (${user.userName})`;
		form.querySelector('[data-recovery-email]').textContent = String(user.email || '—');
		form.querySelector('[data-cancel]').addEventListener('click', () => dialog.close('cancel'));
		form.addEventListener('submit', async (event) => {
			event.preventDefault();
			this.setDialogBusy(dialog, true);
			try {
				let result = await this.manager.requestUserAccountRecovery(user.id);
				if ( !result || result.status !== 'delivered' ) throw {status: 503};
				dialog.close('sent');
				await this.refreshAll(false);
				this.showAlert('success', `Der Passwort-Reset-Link wurde an ${user.email} gesendet.`);
			} catch (error) {
				this.setDialogError(dialog, error, Number(error && error.status) === 409
					? 'Für dieses Konto ist keine zustellbare E-Mail-Adresse hinterlegt.'
					: 'Der Passwort-Reset-Link konnte nicht gesendet werden.');
				this.setDialogBusy(dialog, false);
			}
		});
		dialog.append(form);
		dialog.showModal();
		form.querySelector('[type="submit"]').focus();
	}

	resetUserMfa(user) {
		let dialog = this.createDialog('Zwei-Faktor-Anmeldung zurücksetzen', 'Nur verwenden, wenn die Person weder Authenticator noch Wiederherstellungscodes nutzen kann. Alle aktiven Sitzungen dieses Kontos werden beendet.');
		let form = createElement('form', {className: 'sysop-dialog-form', attributes: {method: 'dialog'}});
		form.innerHTML = `
			<div class="alert alert-danger sysop-dialog-error" role="alert" hidden></div>
			<div class="alert alert-warning" role="note"><strong>Sicherheitsrelevanter Eingriff:</strong> Die Zwei-Faktor-Anmeldung wird vollständig entfernt. Die Person muss sie anschließend im Benutzerprofil neu einrichten.</div>
			<div class="mb-3"><label class="form-label" for="sysop-mfa-confirmation">Zur Bestätigung den Benutzernamen <code data-mfa-username></code> eingeben</label><input class="form-control" id="sysop-mfa-confirmation" name="confirmation" autocomplete="off" required></div>
			<footer class="sysop-dialog-actions"><button class="btn btn-outline-secondary" type="button" data-cancel>Abbrechen</button><button class="btn btn-danger" type="submit"><i class="fa-solid fa-shield-halved me-2" aria-hidden="true"></i>2FA zurücksetzen</button></footer>`;
		form.querySelector('[data-mfa-username]').textContent = String(user.userName);
		form.querySelector('[data-cancel]').addEventListener('click', () => dialog.close('cancel'));
		form.addEventListener('submit', async (event) => {
			event.preventDefault();
			if ( form.elements.confirmation.value !== String(user.userName) ) {
				form.elements.confirmation.setCustomValidity('Der Benutzername stimmt nicht überein.');
				form.elements.confirmation.reportValidity();
				return;
			}
			form.elements.confirmation.setCustomValidity('');
			this.setDialogBusy(dialog, true);
			try {
				await this.manager.resetUserBrowserMfa(user.id, form.elements.confirmation.value);
				dialog.close('saved');
				await this.refreshAll(false);
				this.showAlert('success', `Die Zwei-Faktor-Anmeldung von ${userDisplayName(user)} wurde zurückgesetzt.`);
			} catch (error) {
				this.setDialogError(dialog, error, 'Die Zwei-Faktor-Anmeldung konnte nicht zurückgesetzt werden.');
				this.setDialogBusy(dialog, false);
			}
		});
		dialog.append(form);
		dialog.showModal();
		form.elements.confirmation.focus();
	}

	resetUserPasskeys(user) {
		let dialog = this.createDialog('Passkeys entfernen', 'Nur verwenden, wenn die Person ihre registrierten Geräte nicht mehr verwalten kann. Passwort und Zwei-Faktor-Anmeldung bleiben unverändert.');
		let form = createElement('form', {className: 'sysop-dialog-form', attributes: {method: 'dialog'}});
		form.innerHTML = `
			<div class="alert alert-danger sysop-dialog-error" role="alert" hidden></div>
			<div class="alert alert-warning" role="note"><strong>Sicherheitsrelevanter Eingriff:</strong> Alle Passkeys dieses Kontos werden entfernt und alle Browser-Sitzungen widerrufen.</div>
			<div class="mb-3"><label class="form-label" for="sysop-passkey-confirmation">Zur Bestätigung den Benutzernamen <code data-passkey-username></code> eingeben</label><input class="form-control" id="sysop-passkey-confirmation" name="confirmation" autocomplete="off" required></div>
			<footer class="sysop-dialog-actions"><button class="btn btn-outline-secondary" type="button" data-cancel>Abbrechen</button><button class="btn btn-danger" type="submit"><i class="fa-solid fa-fingerprint me-2" aria-hidden="true"></i>Alle Passkeys entfernen</button></footer>`;
		form.querySelector('[data-passkey-username]').textContent = String(user.userName);
		form.querySelector('[data-cancel]').addEventListener('click', () => dialog.close('cancel'));
		form.addEventListener('submit', async (event) => {
			event.preventDefault();
			if ( form.elements.confirmation.value !== String(user.userName) ) {
				form.elements.confirmation.setCustomValidity('Der Benutzername stimmt nicht überein.');
				form.elements.confirmation.reportValidity();
				return;
			}
			form.elements.confirmation.setCustomValidity('');
			this.setDialogBusy(dialog, true);
			try {
				await this.manager.resetUserBrowserPasskeys(user.id, form.elements.confirmation.value);
				dialog.close('saved');
				await this.refreshAll(false);
				this.showAlert('success', `Die Passkeys von ${userDisplayName(user)} wurden entfernt.`);
			} catch (error) {
				this.setDialogError(dialog, error, 'Die Passkeys konnten nicht entfernt werden.');
				this.setDialogBusy(dialog, false);
			}
		});
		dialog.append(form);
		dialog.showModal();
		form.elements.confirmation.focus();
	}

	renderProjects() {
		let panel = this.root.querySelector('#sysop-projects-panel');
		if ( !panel ) return;
		panel.replaceChildren();
		let card = createElement('div', {className: 'sysop-card'});
		let header = createElement('div', {className: 'sysop-card-header'});
		let heading = createElement('div');
		heading.append(createElement('h2', {text: 'Projekte'}), createElement('p', {text: 'Projekte anlegen, Zugriffe steuern und Speichergrenzen verwalten.'}));
		let add = createButton('Neues Projekt', 'fa-folder-plus', 'btn btn-primary');
		add.addEventListener('click', () => this.openProjectDialog());
		header.append(heading, add);
		let list = createElement('div', {className: 'sysop-project-list'});
		if ( this.projects.length === 0 ) list.append(this.emptyState('fa-folder-open', 'Keine Projekte vorhanden.'));
		for ( let project of this.projects ) list.append(this.buildProject(project));
		card.append(header, list);
		panel.append(card);
	}

	buildProject(project) {
		let details = createElement('details', {className: 'sysop-project'});
		let summary = document.createElement('summary');
		let summaryMain = createElement('div', {className: 'sysop-project-main'});
		let title = createElement('strong', {text: projectTitle(project)});
		title.append(createElement('span', {className: 'sysop-id', text: `P${project.id}`}));
		let language = project.defLang ? String(project.defLang.languageId || '').toUpperCase() : '—';
		let summaryParts = [`Standardsprache ${language}`];
		let viewCount = Number(project.views);
		if ( Number.isFinite(viewCount) && viewCount >= 0 ) summaryParts.push(`${viewCount.toLocaleString('de-DE')} Ansichten`);
		summaryParts.push(`${formatBytes(project.used)} belegt`);
		let meta = createElement('span', {text: summaryParts.join(' · ')});
		summaryMain.append(title, meta);
		let chevron = createElement('i', {className: 'fa-solid fa-chevron-down sysop-project-chevron', attributes: {'aria-hidden': 'true'}});
		summary.append(summaryMain, chevron);
		let content = createElement('div', {className: 'sysop-project-content'});
		content.append(createElement('div', {className: 'sysop-loading', text: 'Projektzugriffe werden beim Öffnen geladen.'}));
		details.append(summary, content);
		let loaded = false;
		details.addEventListener('toggle', () => {
			if ( details.open && !loaded ) {
				loaded = true;
				void this.loadProjectMembers(project, content);
			}
		});
		return details;
	}

	async loadProjectMembers(project, content) {
		let generation = this.memberGeneration;
		content.replaceChildren(createElement('div', {className: 'sysop-loading', text: 'Projektzugriffe werden geladen …', attributes: {role: 'status'}}));
		try {
			let users = await this.manager.getUsersForProject(project, true);
			let members = await Promise.all(users.map(async (user) => ({
				user,
				role: await this.manager.getRoleInProject(user, project, true)
			})));
			if ( generation !== this.memberGeneration || !content.isConnected ) return;
			this.renderProjectMembers(project, members, content);
		} catch (error) {
			if ( generation !== this.memberGeneration || !content.isConnected ) return;
			content.replaceChildren(this.inlineError(serviceErrorMessage(error, 'Projektzugriffe konnten nicht geladen werden.'), () => this.loadProjectMembers(project, content)));
		}
	}

	renderProjectMembers(project, members, content) {
		content.replaceChildren();
		let overview = createElement('div', {className: 'sysop-project-overview'});
		let quota = Number(project.quota || 0);
		let quotaText = quota > 0 ? `${formatBytes(project.used)} von ${formatBytes(quota)}` : `${formatBytes(project.used)} belegt · keine Speichergrenze`;
		let stats = createElement('div');
		stats.append(createElement('span', {className: 'sysop-stat-label', text: 'Speicher'}), createElement('strong', {text: quotaText}));
		let actions = createElement('div', {className: 'sysop-row-actions'});
		let quotaButton = createButton('Speichergrenze', 'fa-hard-drive');
		quotaButton.addEventListener('click', () => this.openQuotaDialog(project));
		let addButton = createButton('Benutzer hinzufügen', 'fa-user-plus', 'btn btn-sm btn-primary');
		addButton.addEventListener('click', () => this.openAssignUserDialog(project, members, content));
		let deleteButton = createButton('Projekt löschen', 'fa-trash', 'btn btn-sm btn-outline-danger');
		deleteButton.addEventListener('click', () => this.deleteProject(project));
		actions.append(quotaButton, addButton, deleteButton);
		overview.append(stats, actions);
		content.append(overview);
		if ( members.length === 0 ) {
			content.append(this.emptyState('fa-user-lock', 'Diesem Projekt sind keine Benutzer zugeordnet.'));
			return;
		}

		let table = createElement('table', {className: 'table sysop-table sysop-members-table'});
		table.innerHTML = '<thead><tr><th scope="col">Benutzer</th><th scope="col">Rolle</th><th scope="col" class="text-end">Aktion</th></tr></thead>';
		let tbody = document.createElement('tbody');
		let currentUser = this.manager.getCurrentUser();
		for ( let member of members ) {
			let row = document.createElement('tr');
			let identity = createElement('td');
			identity.append(createElement('strong', {text: userDisplayName(member.user)}), createElement('span', {className: 'sysop-secondary-line', text: member.user.userName}));
			let roleCell = document.createElement('td');
			let select = createElement('select', {className: 'form-select form-select-sm sysop-role-select', attributes: {'aria-label': `Rolle von ${userDisplayName(member.user)}`}});
			for ( let role of ['ADMIN', 'USER', 'GUEST'] ) select.append(createElement('option', {text: ROLE_LABELS[role], attributes: {value: role}}));
			select.value = member.role || 'GUEST';
			let self = currentUser && currentUser.id === member.user.id;
			select.disabled = self;
			if ( self ) select.title = 'Die eigene administrative Berechtigung kann hier nicht geändert werden.';
			select.addEventListener('change', async () => {
				let oldRole = member.role;
				this.setBusy(true);
				try {
					let changed = await this.manager.setProjectRole(member.user, select.value, project);
					if ( !changed ) throw new Error('role-update-failed');
					member.role = select.value;
					this.showAlert('success', `Rolle von ${userDisplayName(member.user)} wurde aktualisiert.`);
				} catch (error) {
					select.value = oldRole || 'GUEST';
					this.showAlert('danger', serviceErrorMessage(error, 'Die Projektrolle konnte nicht geändert werden.'));
				} finally {
					this.setBusy(false);
				}
			});
			roleCell.append(select);
			let actionCell = createElement('td', {className: 'text-end'});
			let remove = createButton('Entfernen', 'fa-user-minus', 'btn btn-sm btn-outline-danger');
			remove.disabled = self;
			if ( self ) remove.title = 'Das aktive Systemoperator-Konto wird nicht aus dem Projekt entfernt.';
			else remove.addEventListener('click', () => this.removeProjectMember(project, member.user, content));
			actionCell.append(remove);
			row.append(identity, roleCell, actionCell);
			tbody.append(row);
		}
		table.append(tbody);
		content.append(createElement('div', {className: 'sysop-table-wrap'}));
		content.lastElementChild.append(table);
	}

	emptyState(icon, message) {
		let empty = createElement('div', {className: 'sysop-empty'});
		appendIcon(empty, icon);
		empty.append(createElement('p', {text: message}));
		return empty;
	}

	inlineError(message, retry) {
		let error = createElement('div', {className: 'alert alert-danger sysop-inline-error', attributes: {role: 'alert'}});
		error.append(createElement('span', {text: message}));
		let button = createButton('Erneut versuchen', 'fa-rotate', 'btn btn-sm btn-outline-danger');
		button.addEventListener('click', retry);
		error.append(button);
		return error;
	}

	createDialog(title, description='') {
		let dialog = createElement('dialog', {className: 'sysop-dialog'});
		let header = createElement('header', {className: 'sysop-dialog-header'});
		let heading = createElement('div');
		let titleID = `sysop-dialog-${Date.now()}-${Math.random().toString(16).slice(2)}`;
		heading.append(createElement('h2', {text: title, attributes: {id: titleID}}));
		if ( description ) heading.append(createElement('p', {text: description}));
		let close = createElement('button', {className: 'btn-close btn-close-white', attributes: {type: 'button', 'aria-label': 'Dialog schließen'}});
		close.addEventListener('click', () => dialog.close('cancel'));
		header.append(heading, close);
		dialog.append(header);
		dialog.setAttribute('aria-labelledby', titleID);
		dialog.addEventListener('close', () => dialog.remove(), {once: true});
		document.body.append(dialog);
		return dialog;
	}

	setDialogError(dialog, error, fallback) {
		let target = dialog.querySelector('.sysop-dialog-error');
		if ( !target ) return;
		target.textContent = serviceErrorMessage(error, fallback);
		target.hidden = false;
	}

	setDialogBusy(dialog, busy) {
		dialog.setAttribute('aria-busy', String(busy));
		for ( let control of dialog.querySelectorAll('button, input, select') ) {
			if ( busy ) {
				if ( control.dataset.sysopWasDisabled == null ) control.dataset.sysopWasDisabled = String(control.disabled);
				control.disabled = true;
			} else if ( control.dataset.sysopWasDisabled != null ) {
				control.disabled = control.dataset.sysopWasDisabled === 'true';
				delete control.dataset.sysopWasDisabled;
			}
		}
	}

	openUserDialog(user=null) {
		let editing = user != null;
		let dialog = this.createDialog(editing ? 'Benutzer bearbeiten' : 'Neues Benutzerkonto', editing ? 'Kontaktdaten ändern oder ein neues Passwort vergeben.' : 'Ein Konto für die Arbeit mit Yenda anlegen.');
		let form = createElement('form', {className: 'sysop-dialog-form', attributes: {method: 'dialog'}});
		form.innerHTML = `
			<div class="alert alert-danger sysop-dialog-error" role="alert" hidden></div>
			<div class="mb-3"><label class="form-label" for="sysop-user-name">Benutzername</label><input class="form-control" id="sysop-user-name" name="userName" autocomplete="off" maxlength="255" required></div>
			<div class="sysop-form-grid"><div><label class="form-label" for="sysop-first-name">Vorname <span>(optional)</span></label><input class="form-control" id="sysop-first-name" name="firstName" autocomplete="given-name" maxlength="255"></div><div><label class="form-label" for="sysop-last-name">Nachname</label><input class="form-control" id="sysop-last-name" name="lastName" autocomplete="family-name" maxlength="255" required></div></div>
			<div class="mb-3"><label class="form-label" for="sysop-email">E-Mail <span>(optional)</span></label><input class="form-control" id="sysop-email" name="email" type="email" autocomplete="email" maxlength="255"></div>
			<div class="sysop-form-grid"><div><label class="form-label" for="sysop-new-password">${editing ? 'Neues Passwort (optional)' : 'Passwort'}</label><input class="form-control" id="sysop-new-password" name="password" type="password" autocomplete="new-password" minlength="${PASSWORD_MIN_LENGTH}" ${editing ? '' : 'required'}></div><div><label class="form-label" for="sysop-password-confirmation">Passwort bestätigen</label><input class="form-control" id="sysop-password-confirmation" name="confirmation" type="password" autocomplete="new-password" ${editing ? '' : 'required'}></div></div>
			<p class="sysop-form-hint">Passwörter müssen mindestens ${PASSWORD_MIN_LENGTH} Zeichen lang sein und werden nicht im Browser gespeichert.</p>
			<footer class="sysop-dialog-actions"><button class="btn btn-outline-secondary" type="button" data-cancel>Abbrechen</button><button class="btn btn-primary" type="submit"><i class="fa-solid fa-floppy-disk me-2" aria-hidden="true"></i>Speichern</button></footer>`;
		form.elements.userName.value = editing ? user.userName : '';
		form.elements.userName.disabled = editing;
		form.elements.firstName.value = editing ? user.firstName || '' : '';
		form.elements.lastName.value = editing ? user.lastName || '' : '';
		form.elements.email.value = editing ? user.email || '' : '';
		form.querySelector('[data-cancel]').addEventListener('click', () => dialog.close('cancel'));
		form.addEventListener('submit', async (event) => {
			event.preventDefault();
			let password = form.elements.password.value;
			let confirmation = form.elements.confirmation.value;
			form.elements.confirmation.setCustomValidity(password === confirmation ? '' : 'Die Passwörter stimmen nicht überein.');
			if ( !form.reportValidity() ) return;
			this.setDialogBusy(dialog, true);
			try {
				if ( editing ) {
					let updated = await this.manager.updateUser(user, form.elements.firstName.value.trim(), form.elements.lastName.value.trim(), form.elements.email.value.trim());
					if ( !updated ) throw new Error('user-update-failed');
					if ( password ) {
						let passwordUpdated = await this.manager.updateUserPassword(user, password);
						if ( !passwordUpdated ) throw new Error('password-update-failed');
					}
				} else {
					let created = await this.manager.createUser(form.elements.firstName.value, form.elements.lastName.value, form.elements.userName.value, password, form.elements.email.value);
					if ( !created ) throw new Error('user-create-failed');
				}
				dialog.close('saved');
				await this.refreshAll(false);
				this.showAlert('success', editing ? 'Benutzerkonto wurde aktualisiert.' : 'Benutzerkonto wurde erstellt.');
			} catch (error) {
				this.setDialogError(dialog, error, 'Das Benutzerkonto konnte nicht gespeichert werden.');
				this.setDialogBusy(dialog, false);
			}
		});
		dialog.append(form);
		dialog.showModal();
	}

	openProjectDialog() {
		let dialog = this.createDialog('Neues Projekt', 'Das Projekt wird mit Importgruppe, Papierkorb und Systemvorlagen vollständig angelegt.');
		let form = createElement('form', {className: 'sysop-dialog-form', attributes: {method: 'dialog'}});
		form.innerHTML = `
			<div class="alert alert-danger sysop-dialog-error" role="alert" hidden></div>
			<div class="mb-3"><label class="form-label" for="sysop-project-admin">Projektadministrator/-in</label><select class="form-select" id="sysop-project-admin" name="admin" required><option value="">Bitte auswählen …</option></select></div>
			<div class="mb-3"><label class="form-label" for="sysop-project-language">Standardsprache</label><select class="form-select" id="sysop-project-language" name="language"><option value="de">Deutsch (DE)</option><option value="en">English (EN)</option></select></div>
			<div class="alert alert-info"><i class="fa-solid fa-circle-info me-2" aria-hidden="true"></i>Der Projekttitel und weitere Sprachen können anschließend im Yenda Editor gepflegt werden.</div>
			<footer class="sysop-dialog-actions"><button class="btn btn-outline-secondary" type="button" data-cancel>Abbrechen</button><button class="btn btn-primary" type="submit"><i class="fa-solid fa-folder-plus me-2" aria-hidden="true"></i>Projekt anlegen</button></footer>`;
		let select = form.elements.admin;
		for ( let user of this.users ) select.append(createElement('option', {text: `${userDisplayName(user)} (${user.userName})`, attributes: {value: user.id}}));
		form.querySelector('[data-cancel]').addEventListener('click', () => dialog.close('cancel'));
		form.addEventListener('submit', async (event) => {
			event.preventDefault();
			if ( !form.reportValidity() ) return;
			let admin = this.users.find((user) => user.id === Number(select.value));
			if ( !admin ) return;
			this.setDialogBusy(dialog, true);
			try {
				let project = await this.manager.createProject(admin, form.elements.language.value);
				if ( !project ) throw new Error('project-create-failed');
				dialog.close('created');
				this.activeTab = 'projects';
				await this.refreshAll(false);
				this.activateTab('projects');
				this.showAlert('success', `Projekt P${project.id} wurde angelegt.`);
			} catch (error) {
				this.setDialogError(dialog, error, 'Das Projekt konnte nicht angelegt werden.');
				this.setDialogBusy(dialog, false);
			}
		});
		dialog.append(form);
		dialog.showModal();
	}

	openQuotaDialog(project) {
		let dialog = this.createDialog('Speichergrenze ändern', projectTitle(project));
		let form = createElement('form', {className: 'sysop-dialog-form', attributes: {method: 'dialog'}});
		form.innerHTML = `
			<div class="alert alert-danger sysop-dialog-error" role="alert" hidden></div>
			<div class="mb-3"><label class="form-label" for="sysop-project-quota">Speichergrenze in MiB</label><input class="form-control" id="sysop-project-quota" name="quota" type="number" min="0" max="2047" step="1" required></div>
			<p class="sysop-form-hint">0 bedeutet keine festgelegte Speichergrenze. Aktuell belegt: ${formatBytes(project.used)}.</p>
			<footer class="sysop-dialog-actions"><button class="btn btn-outline-secondary" type="button" data-cancel>Abbrechen</button><button class="btn btn-primary" type="submit">Speichern</button></footer>`;
		form.elements.quota.value = String(Math.round(Number(project.quota || 0) / 1048576));
		form.querySelector('[data-cancel]').addEventListener('click', () => dialog.close('cancel'));
		form.addEventListener('submit', async (event) => {
			event.preventDefault();
			if ( !form.reportValidity() ) return;
			let bytes = Number(form.elements.quota.value) * 1048576;
			this.setDialogBusy(dialog, true);
			try {
				let updated = await this.manager.updateProjectQuota(project, bytes);
				if ( !updated ) throw new Error('quota-update-failed');
				dialog.close('saved');
				await this.refreshAll(false);
				this.activateTab('projects');
				this.showAlert('success', 'Speichergrenze wurde aktualisiert.');
			} catch (error) {
				this.setDialogError(dialog, error, 'Die Speichergrenze konnte nicht gespeichert werden.');
				this.setDialogBusy(dialog, false);
			}
		});
		dialog.append(form);
		dialog.showModal();
	}

	openAssignUserDialog(project, members, content) {
		let assigned = new Set(members.map((member) => member.user.id));
		let candidates = this.users.filter((user) => !assigned.has(user.id));
		let dialog = this.createDialog('Benutzer zum Projekt hinzufügen', projectTitle(project));
		let form = createElement('form', {className: 'sysop-dialog-form', attributes: {method: 'dialog'}});
		form.innerHTML = `
			<div class="alert alert-danger sysop-dialog-error" role="alert" hidden></div>
			<div class="mb-3"><label class="form-label" for="sysop-member-user">Benutzer</label><select class="form-select" id="sysop-member-user" name="user" required><option value="">Bitte auswählen …</option></select></div>
			<div class="mb-3"><label class="form-label" for="sysop-member-role">Rolle</label><select class="form-select" id="sysop-member-role" name="role"><option value="USER">Benutzer/-in</option><option value="GUEST">Gast</option><option value="ADMIN">Admin</option></select></div>
			<footer class="sysop-dialog-actions"><button class="btn btn-outline-secondary" type="button" data-cancel>Abbrechen</button><button class="btn btn-primary" type="submit">Hinzufügen</button></footer>`;
		for ( let user of candidates ) form.elements.user.append(createElement('option', {text: `${userDisplayName(user)} (${user.userName})`, attributes: {value: user.id}}));
		if ( candidates.length === 0 ) {
			form.elements.user.disabled = true;
			form.querySelector('[type="submit"]').disabled = true;
			let info = createElement('div', {className: 'alert alert-info', text: 'Alle Benutzer sind diesem Projekt bereits zugeordnet.'});
			form.insertBefore(info, form.querySelector('.sysop-dialog-actions'));
		}
		form.querySelector('[data-cancel]').addEventListener('click', () => dialog.close('cancel'));
		form.addEventListener('submit', async (event) => {
			event.preventDefault();
			if ( !form.reportValidity() ) return;
			let user = this.users.find((candidate) => candidate.id === Number(form.elements.user.value));
			if ( !user ) return;
			this.setDialogBusy(dialog, true);
			try {
				let added = await this.manager.addUserToProject(user, form.elements.role.value, project);
				if ( !added ) throw new Error('member-add-failed');
				dialog.close('added');
				await this.loadProjectMembers(project, content);
				this.showAlert('success', `${userDisplayName(user)} wurde zum Projekt hinzugefügt.`);
			} catch (error) {
				this.setDialogError(dialog, error, 'Der Benutzer konnte nicht hinzugefügt werden.');
				this.setDialogBusy(dialog, false);
			}
		});
		dialog.append(form);
		dialog.showModal();
	}

	async confirmDestructive(title, message, confirmation='') {
		let dialog = this.createDialog(title);
		let form = createElement('form', {className: 'sysop-dialog-form', attributes: {method: 'dialog'}});
		let warning = createElement('div', {className: 'alert alert-danger sysop-danger-notice'});
		appendIcon(warning, 'fa-triangle-exclamation', 'me-2');
		warning.append(document.createTextNode(message));
		form.append(warning);
		let input = null;
		if ( confirmation ) {
			let group = createElement('div', {className: 'mb-3'});
			let id = `sysop-confirm-${Date.now()}`;
			group.append(createElement('label', {className: 'form-label', text: `Zur Bestätigung „${confirmation}“ eingeben`, attributes: {for: id}}));
			input = createElement('input', {className: 'form-control', attributes: {id, autocomplete: 'off', required: 'required'}});
			group.append(input);
			form.append(group);
		}
		let actions = createElement('footer', {className: 'sysop-dialog-actions'});
		let cancel = createButton('Abbrechen', null, 'btn btn-outline-secondary');
		let confirm = createButton('Endgültig löschen', 'fa-trash', 'btn btn-danger');
		confirm.type = 'submit';
		actions.append(cancel, confirm);
		form.append(actions);
		dialog.append(form);
		return new Promise((resolve) => {
			cancel.addEventListener('click', () => dialog.close('cancel'));
			form.addEventListener('submit', (event) => {
				event.preventDefault();
				if ( input && input.value !== confirmation ) {
					input.setCustomValidity('Die Bestätigung stimmt nicht überein.');
					input.reportValidity();
					return;
				}
				dialog.close('confirm');
			});
			dialog.addEventListener('close', () => resolve(dialog.returnValue === 'confirm'), {once: true});
			dialog.showModal();
		});
	}

	async deleteUser(user) {
		let confirmed = await this.confirmDestructive('Benutzerkonto löschen', `Das Konto „${user.userName}“ und alle Projektzuordnungen werden dauerhaft gelöscht.`);
		if ( !confirmed ) return;
		this.setBusy(true);
		try {
			let deleted = await this.manager.deleteUser(user);
			if ( !deleted ) throw new Error('user-delete-failed');
			this.setBusy(false);
			await this.refreshAll(false);
			this.showAlert('success', `Benutzerkonto „${user.userName}“ wurde gelöscht.`);
		} catch (error) {
			this.showAlert('danger', serviceErrorMessage(error, 'Das Benutzerkonto konnte nicht gelöscht werden.'));
		} finally {
			this.setBusy(false);
		}
	}

	async deleteProject(project) {
		let confirmation = `P${project.id}`;
		let confirmed = await this.confirmDestructive('Projekt endgültig löschen', `„${projectTitle(project)}“ einschließlich aller Inhalte und Medien wird dauerhaft gelöscht. Diese Aktion kann nicht rückgängig gemacht werden.`, confirmation);
		if ( !confirmed ) return;
		this.setBusy(true);
		try {
			let deleted = await this.manager.deleteProject(project);
			if ( !deleted ) throw new Error('project-delete-failed');
			this.setBusy(false);
			await this.refreshAll(false);
			this.activateTab('projects');
			this.showAlert('success', `Projekt ${confirmation} wurde gelöscht.`);
		} catch (error) {
			this.showAlert('danger', serviceErrorMessage(error, 'Das Projekt konnte nicht gelöscht werden.'));
		} finally {
			this.setBusy(false);
		}
	}

	async removeProjectMember(project, user, content) {
		let confirmed = await this.confirmDestructive('Projektzugriff entfernen', `${userDisplayName(user)} verliert den Zugriff auf „${projectTitle(project)}“.`);
		if ( !confirmed ) return;
		this.setBusy(true);
		try {
			let removed = await this.manager.removeUserFromProject(user, project);
			if ( !removed ) throw new Error('member-remove-failed');
			await this.loadProjectMembers(project, content);
			this.showAlert('success', `${userDisplayName(user)} wurde aus dem Projekt entfernt.`);
		} catch (error) {
			this.showAlert('danger', serviceErrorMessage(error, 'Der Projektzugriff konnte nicht entfernt werden.'));
		} finally {
			this.setBusy(false);
		}
	}
}

window.addEventListener('DOMContentLoaded', () => {
	let root = document.querySelector('#sysop-root');
	if ( !root ) return;
	let app = new YendaSysopApp(root, new YLServiceManager('/'));
	window.YendaSysop = app;
	void app.start();
});

export {YendaSysopApp, authenticationMessage, formatBytes, projectTitle, serviceErrorMessage};
