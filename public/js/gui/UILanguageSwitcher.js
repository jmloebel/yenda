import {
	SUPPORTED_UI_LOCALES,
	getUILocale,
	setUILocale,
	subscribeUILocale,
	t
} from '../util/Localization.js';

let languageSwitcherSequence = 0;

export default class UILanguageSwitcher {
	constructor({compact = false} = {}) {
		this._compact = !!compact;
		this._open = false;
		this._pinnedOpen = false;
		this._showTimer = null;
		this._hideTimer = null;
		this._suppressFocusOpen = false;
		this._eventNamespace = '.yendaLanguageSwitcher' + (++languageSwitcherSequence);
		this._ui = {};
		this._ui.element = $('<div class="yenda-language-switcher"></div>');
		this._ui.element.toggleClass('compact', this._compact);
		this._ui.options = $('<div class="yenda-language-options"></div>');
		this._ui.status = $('<span class="visually-hidden" aria-live="polite"></span>');

		if ( this._compact ) {
			this._ui.trigger = $('<button type="button" class="yenda-language-trigger" aria-haspopup="menu" aria-expanded="false"></button>');
			this._ui.icon = $('<i class="fas fa-globe" aria-hidden="true"></i>');
			this._ui.current = $('<span class="yenda-language-current" aria-hidden="true"></span>');
			this._ui.trigger.append(this._ui.icon, this._ui.current);
			this._ui.options.attr({role: 'menu', 'aria-hidden': 'true'});
			this._ui.element.append(this._ui.trigger, this._ui.options, this._ui.status);
		} else {
			this._ui.element.attr('role', 'group');
			this._ui.icon = $('<i class="fas fa-globe" aria-hidden="true"></i>');
			this._ui.element.append(this._ui.icon, this._ui.options, this._ui.status);
		}

		for ( let locale of SUPPORTED_UI_LOCALES ) {
			let button = $('<button type="button" class="yenda-language-option"></button>');
			button.attr('data-locale', locale);
			if ( this._compact ) {
				button.addClass('yenda-language-menu-option').attr('role', 'menuitemradio');
				button.append(
					$('<span class="yenda-language-code" aria-hidden="true"></span>').text(locale.toUpperCase()),
					$('<span class="yenda-language-name"></span>')
				);
			} else {
				button.text(locale.toUpperCase());
			}
			button.on('click', () => {
				setUILocale(locale);
				if ( this._compact ) this._finishCompactSelection();
			});
			this._ui.options.append(button);
		}

		if ( this._compact ) this._bindCompactInteractions();
		this._unsubscribe = subscribeUILocale(() => this.updateLanguage(true));
		this.updateLanguage(false);
	}

	get element() {
		return this._ui.element;
	}

	updateLanguage(announce = false) {
		let locale = getUILocale();
		let label = t('language.selector');
		let activeLanguage = t('language.native.' + locale);
		if ( this._compact ) {
			this._ui.trigger
				.attr('aria-label', label + ': ' + activeLanguage)
				.attr('title', label + ': ' + activeLanguage);
			this._ui.current.text(locale.toUpperCase());
			this._ui.options.attr('aria-label', label);
		} else {
			this._ui.element.attr('aria-label', label).attr('title', label);
		}
		this._ui.element.find('.yenda-language-option').each((index, element) => {
			let button = $(element);
			let buttonLocale = String(button.attr('data-locale') || '');
			let active = buttonLocale === locale;
			let languageName = t('language.native.' + buttonLocale);
			button.attr('aria-label', languageName).toggleClass('active', active);
			if ( this._compact ) {
				button.attr('aria-checked', active ? 'true' : 'false');
				button.find('.yenda-language-name').text(languageName);
			} else {
				button.attr('aria-pressed', active ? 'true' : 'false');
			}
		});
		this._ui.status.text(announce ? t('language.changed', {language: activeLanguage}) : '');
	}

	_bindCompactInteractions() {
		this._ui.element.on('mouseenter', () => {
			this._clearHideTimer();
			this._scheduleCompactOpen();
		});
		this._ui.element.on('mouseleave', () => {
			this._clearShowTimer();
			if ( !this._pinnedOpen ) this._scheduleCompactClose();
		});
		this._ui.element.on('focusin', () => {
			if ( this._suppressFocusOpen ) return;
			this._clearShowTimer();
			this._clearHideTimer();
			this._setCompactOpen(true);
		});
		this._ui.element.on('focusout', (event) => {
			if ( event.relatedTarget && this._ui.element[0].contains(event.relatedTarget) ) return;
			this._pinnedOpen = false;
			this._scheduleCompactClose(0);
		});
		this._ui.trigger.on('click', (event) => {
			event.preventDefault();
			this._clearShowTimer();
			this._clearHideTimer();
			if ( this._open && this._pinnedOpen ) {
				this._pinnedOpen = false;
				this._setCompactOpen(false);
				return;
			}
			this._pinnedOpen = true;
			this._setCompactOpen(true);
		});
		this._ui.trigger.on('keydown', (event) => {
			if ( event.key === 'ArrowRight' || event.key === 'ArrowDown' ) {
				event.preventDefault();
				this._pinnedOpen = true;
				this._setCompactOpen(true);
				this._focusCompactOption(0);
			} else if ( event.key === 'Escape' ) {
				this._closeCompactAndFocusTrigger();
			}
		});
		this._ui.options.on('keydown', (event) => {
			let buttons = this._ui.options.find('.yenda-language-menu-option').toArray();
			let currentIndex = buttons.indexOf(event.target);
			if ( event.key === 'Escape' ) {
				event.preventDefault();
				this._closeCompactAndFocusTrigger();
			} else if ( currentIndex >= 0 && (event.key === 'ArrowDown' || event.key === 'ArrowRight') ) {
				event.preventDefault();
				this._focusCompactOption((currentIndex + 1) % buttons.length);
			} else if ( currentIndex >= 0 && (event.key === 'ArrowUp' || event.key === 'ArrowLeft') ) {
				event.preventDefault();
				this._focusCompactOption((currentIndex - 1 + buttons.length) % buttons.length);
			}
		});
		$(document).on('pointerdown' + this._eventNamespace, (event) => {
			if ( this._open && !this._ui.element[0].contains(event.target) ) {
				this._pinnedOpen = false;
				this._setCompactOpen(false);
			}
		});
	}

	_setCompactOpen(open) {
		this._open = !!open;
		this._ui.element.toggleClass('open', this._open);
		this._ui.trigger.attr('aria-expanded', this._open ? 'true' : 'false');
		this._ui.options.attr('aria-hidden', this._open ? 'false' : 'true');
	}

	_scheduleCompactOpen(delay = 100) {
		this._clearShowTimer();
		this._showTimer = setTimeout(() => {
			this._showTimer = null;
			this._setCompactOpen(true);
		}, delay);
	}

	_scheduleCompactClose(delay = 160) {
		this._clearHideTimer();
		this._hideTimer = setTimeout(() => {
			this._hideTimer = null;
			if ( !this._pinnedOpen ) this._setCompactOpen(false);
		}, delay);
	}

	_clearHideTimer() {
		if ( this._hideTimer == null ) return;
		clearTimeout(this._hideTimer);
		this._hideTimer = null;
	}

	_clearShowTimer() {
		if ( this._showTimer == null ) return;
		clearTimeout(this._showTimer);
		this._showTimer = null;
	}

	_focusCompactOption(index) {
		let buttons = this._ui.options.find('.yenda-language-menu-option').toArray();
		if ( buttons.length === 0 ) return;
		$(buttons[Math.max(0, Math.min(index, buttons.length - 1))]).trigger('focus');
	}

	_closeCompactAndFocusTrigger() {
		this._pinnedOpen = false;
		this._suppressFocusOpen = true;
		this._setCompactOpen(false);
		this._ui.trigger.trigger('focus');
		setTimeout(() => { this._suppressFocusOpen = false; }, 0);
	}

	_finishCompactSelection() {
		this._closeCompactAndFocusTrigger();
	}

	destroy() {
		this._clearShowTimer();
		this._clearHideTimer();
		$(document).off(this._eventNamespace);
		if ( typeof this._unsubscribe === 'function' ) this._unsubscribe();
		this._ui.element.remove();
	}
}
