/**
 * Context-aware onboarding for the authenticated Yenda workflow.
 *
 * The first phase explains real project selection and then gets out of the
 * user's way. Once a project has actually opened, the second phase resumes in
 * the edit workspace. Completion is stored per user and can always be replayed.
 */
import {t} from '../util/Localization.js';

export const ONBOARDING_VERSION = 1;
const ONBOARDING_KEY_PREFIX = 'yenda.onboarding.v' + ONBOARDING_VERSION + '.user.';
const PROJECT_ROLES = new Set(['GUEST', 'USER', 'ADMIN']);

function resolveStorage(storage) {
	if ( storage !== undefined ) return storage;
	try { return globalThis.localStorage || null; } catch (_error) { return null; }
}

function normalizePrincipal(userOrID) {
	if ( userOrID && typeof userOrID === 'object' ) {
		if ( userOrID.id !== undefined && userOrID.id !== null ) return String(userOrID.id);
		if ( userOrID.userName ) return 'name:' + String(userOrID.userName).trim().toLowerCase();
	}
	if ( userOrID === undefined || userOrID === null || String(userOrID).trim() === '' ) return null;
	return String(userOrID).trim();
}

function normalizeRole(role) {
	if ( typeof role !== 'string' ) return null;
	let normalized = role.trim().toUpperCase();
	return PROJECT_ROLES.has(normalized) ? normalized : null;
}

export function createOnboardingAccessContext(context={}) {
	if ( typeof context === 'string' ) context = {role: context};
	if ( !context || typeof context !== 'object' ) context = {};
	let role = normalizeRole(context.role);
	let canEdit = typeof context.canEdit === 'boolean' ? context.canEdit : (role ? role !== 'GUEST' : null);
	let canAdmin = typeof context.canAdmin === 'boolean' ? context.canAdmin : (role ? role === 'ADMIN' : null);
	if ( canAdmin === true ) canEdit = true;
	return {role, canEdit, canAdmin};
}

export function createOnboardingStorageKey(userOrID) {
	let principal = normalizePrincipal(userOrID);
	return principal === null ? null : ONBOARDING_KEY_PREFIX + encodeURIComponent(principal);
}

export function isOnboardingCompleted(userOrID, storage=undefined) {
	let key = createOnboardingStorageKey(userOrID);
	let resolvedStorage = resolveStorage(storage);
	if ( !key || !resolvedStorage ) return false;
	try {
		let record = JSON.parse(resolvedStorage.getItem(key) || 'null');
		return !!(record && record.version === ONBOARDING_VERSION && record.completed === true);
	} catch (_error) {
		return false;
	}
}

export function markOnboardingCompleted(userOrID, storage=undefined) {
	let key = createOnboardingStorageKey(userOrID);
	let resolvedStorage = resolveStorage(storage);
	if ( !key || !resolvedStorage ) return false;
	try {
		resolvedStorage.setItem(key, JSON.stringify({version: ONBOARDING_VERSION, completed: true}));
		return true;
	} catch (_error) {
		return false;
	}
}

export default class YLOnboardingWizard {
	constructor(options={}) {
		this._document = options.documentObject || globalThis.document;
		this._window = options.windowObject || globalThis.window;
		this._storage = options.storage;
		this._showPerspective = typeof options.showPerspective === 'function' ? options.showPerspective : null;
		this._onPauseForProject = typeof options.onPauseForProject === 'function' ? options.onPauseForProject : null;
		this._onComplete = typeof options.onComplete === 'function' ? options.onComplete : null;
		this._onDismiss = typeof options.onDismiss === 'function' ? options.onDismiss : null;
		this._user = null;
		this._accessContext = createOnboardingAccessContext();
		this._steps = [];
		this._phase = null;
		this._contextRoot = null;
		this._currentStep = -1;
		this._active = false;
		this._target = null;
		this._retryTimer = null;
		this._previousFocus = null;
		this._boundKeyDown = (event) => this._handleKey(event);
		this._boundReposition = () => this._scheduleReposition();
		this._ui = this._buildUI();
	}

	setUser(user) {
		if ( normalizePrincipal(this._user) !== normalizePrincipal(user) ) this.setAccessContext();
		this._user = user || null;
	}

	/** Set the project role (GUEST / USER / ADMIN) for role-aware workspace steps. */
	setRole(role) {
		this.setAccessContext({role});
	}

	setAccessContext(context={}) {
		this._accessContext = createOnboardingAccessContext(context);
	}

	/** Returns the current project role, or null if not set. */
	get role() {
		return this._accessContext.role;
	}

	get accessContext() {
		return {...this._accessContext};
	}

	get isActive() {
		return this._active;
	}

	get phase() {
		return this._phase;
	}

	start({phase='projects', force=false, role=undefined, accessContext=undefined}={}) {
		if ( this._active || !this._document || !this._document.body ) return false;
		if ( !force && isOnboardingCompleted(this._user, this._storage) ) return false;
		this._contextRoot = null;
		this._phase = phase === 'workspace' ? 'workspace' : 'projects';
		if ( accessContext !== undefined ) this.setAccessContext(accessContext);
		else if ( role !== undefined ) this.setRole(role);
		this._steps = this._createSteps(this._phase);
		return this._startActive();
	}

	startComponentHelp({root=null, steps=[], accessContext=undefined}={}) {
		if ( this._active || !this._document || !this._document.body || !root
			|| typeof root.querySelector !== 'function' ) return false;
		if ( accessContext !== undefined ) this.setAccessContext(accessContext);
		let validSteps = Array.isArray(steps) ? steps.filter((step) => {
			if ( !step || typeof step.id !== 'string' || step.id.length === 0
				|| typeof step.titleKey !== 'string' || typeof step.descriptionKey !== 'string'
				|| (step.selector != null && typeof step.selector !== 'string') ) return false;
			try { return step.selector == null || !!root.querySelector(step.selector); }
			catch (_error) { return false; }
		}) : [];
		if ( validSteps.length === 0 ) return false;
		if ( this._accessContext.canEdit === false && typeof root.getClientRects === 'function'
			&& !validSteps.some((step) => step.id === 'readonly') ) {
			validSteps.unshift({
				id: 'readonly', selector: null, icon: 'fas fa-eye',
				titleKey: 'onboarding.component.readonly.title',
				descriptionKey: 'onboarding.component.readonly.desc'
			});
		}
		this._phase = 'component-help';
		this._contextRoot = root;
		this._steps = validSteps.map((step) => ({...step}));
		return this._startActive();
	}

	updateLanguage() {
		if ( this._active && this._currentStep >= 0 ) this._renderCurrentStep();
	}

	goNext() {
		if ( !this._active ) return;
		let step = this._steps[this._currentStep];
		if ( step && step.pauseForProject ) {
			this._stop('project');
			if ( this._onPauseForProject ) this._onPauseForProject();
			return;
		}
		this._advance();
	}

	_startActive() {
		this._currentStep = -1;
		this._active = true;
		this._previousFocus = this._document.activeElement;
		this._document.body.appendChild(this._ui.overlay);
		this._document.body.classList.add('ylo-onboarding-active');
		this._document.addEventListener('keydown', this._boundKeyDown);
		this._window.addEventListener('resize', this._boundReposition);
		this._window.addEventListener('scroll', this._boundReposition, true);
		this._advance();
		return true;
	}

	goBack() {
		if ( !this._active || this._currentStep <= 0 ) return;
		this._currentStep--;
		this._renderCurrentStep();
	}

	dismiss() {
		if ( !this._active ) return;
		if ( this._phase !== 'component-help' ) markOnboardingCompleted(this._user, this._storage);
		this._stop('dismissed');
		if ( this._onDismiss ) this._onDismiss();
	}

	cancel() {
		if ( this._active ) this._stop('cancelled');
	}

	finish() {
		if ( !this._active ) return;
		if ( this._phase !== 'component-help' ) markOnboardingCompleted(this._user, this._storage);
		this._stop('completed');
		if ( this._onComplete ) this._onComplete();
	}

	_createSteps(phase) {
		if ( phase === 'projects' ) {
			return [
				{id: 'welcome', selector: '.projects-hero-card', perspective: 'projects', icon: 'fas fa-compass'},
				{id: 'projects', selector: '.projects-grid', perspective: 'projects', icon: 'fas fa-project-diagram', pauseForProject: true}
			];
		}
		let steps = [
			{id: 'edit', selector: '.edit-tab.yendaui-tab', perspective: 'edit', icon: 'fas fa-edit'},
			{id: 'groupbrowser', selector: 'button.groupbrowser-action', perspective: 'edit', icon: 'fas fa-folder-plus'},
			{id: 'search', selector: 'button.search-action', perspective: 'edit', icon: 'fas fa-search'},
			{id: 'tagexplorer', selector: 'button.tagexplorer-action', perspective: 'edit', icon: 'fas fa-tags'},
			{id: 'preview', selector: '.preview-tab.yendaui-tab', perspective: 'edit', icon: 'fas fa-eye'},
			{id: 'settings', selector: '.settings-tab.yendaui-tab', perspective: 'edit', icon: 'fas fa-cog'},
			{id: 'help', selector: '.ylcomponent-frame > .frame-titlebar > .frame-help:not([hidden])', perspective: 'edit', icon: 'far fa-question-circle'}
		];
		let access = this._accessContext;
		if ( access.canEdit === false ) {
			for ( let id of ['edit', 'groupbrowser', 'search', 'tagexplorer', 'settings'] ) {
				let step = steps.find((candidate) => candidate.id === id);
				step.titleKey = `onboarding.step.${id}.readonly.title`;
				step.descriptionKey = `onboarding.step.${id}.readonly.desc`;
			}
		} else if ( access.canAdmin === true ) {
			let settings = steps.find((step) => step.id === 'settings');
			settings.titleKey = 'onboarding.step.settings.admin.title';
			settings.descriptionKey = 'onboarding.step.settings.admin.desc';
		} else if ( access.canEdit === true ) {
			let settings = steps.find((step) => step.id === 'settings');
			settings.titleKey = 'onboarding.step.settings.user.title';
			settings.descriptionKey = 'onboarding.step.settings.user.desc';
		}

		return steps;
	}

	_advance() {
		this._currentStep++;
		if ( this._currentStep >= this._steps.length ) {
			this.finish();
			return;
		}
		this._renderCurrentStep();
	}

	_renderCurrentStep() {
		if ( !this._active ) return;
		this._clearRetry();
		let step = this._steps[this._currentStep];
		if ( step.perspective && this._showPerspective ) this._showPerspective(step.perspective);
		this._resolveTarget(step, 0);
	}

	_resolveTarget(step, attempt) {
		if ( !this._active || this._steps[this._currentStep] !== step ) return;
		let target = null;
		try {
			target = this._contextRoot
				? (step.selector ? this._contextRoot.querySelector(step.selector) : this._contextRoot)
				: this._document.querySelector(step.selector);
		} catch (_error) {
			this._advance();
			return;
		}
		if ( target && target.getClientRects().length > 0 ) {
			this._target = target;
			this._populate(step);
			this._position();
			this._focusPrimaryAction();
			return;
		}
		if ( attempt < 20 ) {
			this._retryTimer = this._window.setTimeout(() => this._resolveTarget(step, attempt + 1), 100);
			return;
		}
		this._advance();
	}

	_buildUI() {
		let overlay = this._document.createElement('div');
		overlay.className = 'ylo-onboarding-overlay';
		overlay.setAttribute('role', 'dialog');
		overlay.setAttribute('aria-modal', 'true');
		overlay.setAttribute('aria-labelledby', 'ylo-onboarding-title');
		overlay.setAttribute('aria-describedby', 'ylo-onboarding-description');

		let shades = {};
		for ( let side of ['top', 'left', 'right', 'bottom'] ) {
			let shade = this._document.createElement('div');
			shade.className = 'ylo-onboarding-shade ylo-onboarding-shade-' + side;
			overlay.appendChild(shade);
			shades[side] = shade;
		}

		let spotlight = this._document.createElement('div');
		spotlight.className = 'ylo-onboarding-spotlight';
		overlay.appendChild(spotlight);

		let tooltip = this._document.createElement('section');
		tooltip.className = 'ylo-onboarding-tooltip';
		tooltip.innerHTML = '<div class="ylo-onboarding-icon" aria-hidden="true"></div>'
			+ '<div class="ylo-onboarding-kicker"></div>'
			+ '<h2 id="ylo-onboarding-title" class="ylo-onboarding-title"></h2>'
			+ '<p id="ylo-onboarding-description" class="ylo-onboarding-description"></p>'
			+ '<div class="ylo-onboarding-progress" aria-hidden="true"></div>'
			+ '<div class="ylo-onboarding-actions"></div>';
		overlay.appendChild(tooltip);
		return {overlay, shades, spotlight, tooltip};
	}

	_populate(step) {
		let current = this._currentStep + 1;
		let total = this._steps.length;
		let tooltip = this._ui.tooltip;
		tooltip.querySelector('.ylo-onboarding-icon').innerHTML = '<i class="' + (step.icon || 'fas fa-info-circle') + '"></i>';
		let componentHelp = this._phase === 'component-help';
		tooltip.querySelector('.ylo-onboarding-kicker').textContent = t(componentHelp ? 'onboarding.component.progress' : 'onboarding.progress', {current, total});
		tooltip.querySelector('.ylo-onboarding-title').textContent = t(step.titleKey || ('onboarding.step.' + step.id + '.title'));
		tooltip.querySelector('.ylo-onboarding-description').textContent = t(step.descriptionKey || ('onboarding.step.' + step.id + '.desc'));
		tooltip.querySelector('.ylo-onboarding-progress').innerHTML = this._steps.map((_item, index) =>
			'<span class="' + (index <= this._currentStep ? 'active' : '') + '"></span>'
		).join('');

		let actions = tooltip.querySelector('.ylo-onboarding-actions');
		actions.replaceChildren();
		let skip = this._button('ylo-onboarding-btn-skip btn btn-sm btn-link', t(componentHelp ? 'onboarding.component.close' : 'onboarding.skip'), () => this.dismiss());
		actions.appendChild(skip);
		if ( this._currentStep > 0 ) {
			actions.appendChild(this._button('ylo-onboarding-btn-secondary btn btn-sm btn-outline-light', t('onboarding.back'), () => this.goBack()));
		}
		let isLast = this._currentStep === this._steps.length - 1;
		let actionKey = step.pauseForProject ? 'onboarding.chooseProject' : (isLast ? 'onboarding.done' : 'onboarding.next');
		actions.appendChild(this._button('ylo-onboarding-btn-primary btn btn-sm btn-primary', t(actionKey), () => isLast && !step.pauseForProject ? this.finish() : this.goNext()));
	}

	_button(className, label, action) {
		let button = this._document.createElement('button');
		button.type = 'button';
		button.className = className;
		button.textContent = label;
		button.addEventListener('click', action);
		return button;
	}

	_position() {
		if ( !this._active || !this._target ) return;
		let rect = this._target.getBoundingClientRect();
		let pad = 8;
		let left = Math.max(4, rect.left - pad);
		let top = Math.max(4, rect.top - pad);
		let right = Math.min(this._window.innerWidth - 4, rect.right + pad);
		let bottom = Math.min(this._window.innerHeight - 4, rect.bottom + pad);
		this._setRect(this._ui.spotlight, left, top, right - left, bottom - top);
		this._setRect(this._ui.shades.top, 0, 0, this._window.innerWidth, top);
		this._setRect(this._ui.shades.left, 0, top, left, bottom - top);
		this._setRect(this._ui.shades.right, right, top, Math.max(0, this._window.innerWidth - right), bottom - top);
		this._setRect(this._ui.shades.bottom, 0, bottom, this._window.innerWidth, Math.max(0, this._window.innerHeight - bottom));
		this._positionTooltip({left, top, right, bottom});
	}

	_setRect(element, left, top, width, height) {
		Object.assign(element.style, {left: left + 'px', top: top + 'px', width: width + 'px', height: height + 'px'});
	}

	_positionTooltip(target) {
		let tooltip = this._ui.tooltip;
		let gap = 16;
		let margin = 12;
		let tooltipWidth = Math.min(380, this._window.innerWidth - margin * 2);
		tooltip.style.width = tooltipWidth + 'px';
		tooltip.style.left = margin + 'px';
		tooltip.style.top = margin + 'px';
		let tooltipHeight = tooltip.getBoundingClientRect().height;
		let left = target.right + gap;
		let top = target.top + (target.bottom - target.top - tooltipHeight) / 2;
		let placement = 'right';
		if ( left + tooltipWidth > this._window.innerWidth - margin ) {
			left = target.left - tooltipWidth - gap;
			placement = 'left';
		}
		if ( left < margin ) {
			left = Math.min(Math.max(margin, target.left), this._window.innerWidth - tooltipWidth - margin);
			top = target.bottom + gap;
			placement = 'bottom';
		}
		if ( top + tooltipHeight > this._window.innerHeight - margin ) {
			top = target.top - tooltipHeight - gap;
			placement = 'top';
		}
		top = Math.min(Math.max(margin, top), Math.max(margin, this._window.innerHeight - tooltipHeight - margin));
		Object.assign(tooltip.style, {left: left + 'px', top: top + 'px'});
		tooltip.dataset.placement = placement;
	}

	_scheduleReposition() {
		if ( !this._active ) return;
		this._window.requestAnimationFrame(() => this._position());
	}

	_focusPrimaryAction() {
		this._window.requestAnimationFrame(() => {
			let primary = this._ui.tooltip.querySelector('.ylo-onboarding-btn-primary');
			if ( primary ) primary.focus({preventScroll: true});
		});
	}

	_handleKey(event) {
		if ( !this._active ) return;
		if ( event.key === 'Escape' ) {
			event.preventDefault();
			this.dismiss();
			return;
		}
		if ( event.key === 'ArrowRight' ) {
			event.preventDefault();
			this.goNext();
			return;
		}
		if ( event.key === 'ArrowLeft' ) {
			event.preventDefault();
			this.goBack();
			return;
		}
		if ( event.key !== 'Tab' ) return;
		let focusable = Array.from(this._ui.tooltip.querySelectorAll('button:not([disabled])'));
		if ( focusable.length === 0 ) return;
		let first = focusable[0];
		let last = focusable[focusable.length - 1];
		if ( event.shiftKey && this._document.activeElement === first ) {
			event.preventDefault();
			last.focus();
		} else if ( !event.shiftKey && this._document.activeElement === last ) {
			event.preventDefault();
			first.focus();
		}
	}

	_stop(_reason) {
		this._active = false;
		this._clearRetry();
		this._document.removeEventListener('keydown', this._boundKeyDown);
		this._window.removeEventListener('resize', this._boundReposition);
		this._window.removeEventListener('scroll', this._boundReposition, true);
		this._document.body.classList.remove('ylo-onboarding-active');
		if ( this._ui.overlay.parentElement ) this._ui.overlay.parentElement.removeChild(this._ui.overlay);
		this._target = null;
		this._contextRoot = null;
		if ( this._previousFocus && typeof this._previousFocus.focus === 'function' ) this._previousFocus.focus({preventScroll: true});
		this._previousFocus = null;
	}

	_clearRetry() {
		if ( this._retryTimer !== null ) this._window.clearTimeout(this._retryTimer);
		this._retryTimer = null;
	}
}
