const FULLSCREEN_CHANGE_EVENTS = Object.freeze(['fullscreenchange', 'webkitfullscreenchange']);

function isFunction(value) {
	return typeof value === 'function';
}

export function getFullscreenElement(documentObject=globalThis.document) {
	if ( !documentObject ) return null;
	return documentObject.fullscreenElement || documentObject.webkitFullscreenElement || null;
}

export function isFullscreenSupported(documentObject=globalThis.document, targetElement=null) {
	if ( !documentObject ) return false;
	let target = targetElement || documentObject.documentElement;
	if ( !target ) return false;
	let nativeSupported = documentObject.fullscreenEnabled !== false
		&& isFunction(target.requestFullscreen)
		&& isFunction(documentObject.exitFullscreen);
	let webkitSupported = documentObject.webkitFullscreenEnabled !== false
		&& isFunction(target.webkitRequestFullscreen)
		&& isFunction(documentObject.webkitExitFullscreen);
	return nativeSupported || webkitSupported;
}

/**
 * Keeps the shell's fullscreen state synchronized with the browser, including
 * exits initiated by Escape or browser chrome. The prefixed path remains for
 * older Safari installations while current browsers use the standard API.
 */
export default class FullscreenController {
	constructor({documentObject=globalThis.document, targetElement=null, onChange=null}={}) {
		this._document = documentObject || null;
		this._target = targetElement || (this._document ? this._document.documentElement : null);
		this._onChange = typeof onChange === 'function' ? onChange : null;
		this._boundChange = () => this._notify();
		if ( this._document && isFunction(this._document.addEventListener) ) {
			for ( let eventName of FULLSCREEN_CHANGE_EVENTS ) this._document.addEventListener(eventName, this._boundChange);
		}
	}

	get supported() {
		return isFullscreenSupported(this._document, this._target);
	}

	get active() {
		return getFullscreenElement(this._document) != null;
	}

	async toggle() {
		if ( !this.supported ) {
			this._notify();
			return false;
		}

		try {
			if ( this.active ) await this._exit();
			else await this._enter();
			this._notify();
			return true;
		} catch (_error) {
			// Browsers may reject fullscreen because of policy, user settings, or
			// a lost user activation. The convenience control must remain usable.
			this._notify();
			return false;
		}
	}

	destroy() {
		if ( this._document && isFunction(this._document.removeEventListener) ) {
			for ( let eventName of FULLSCREEN_CHANGE_EVENTS ) this._document.removeEventListener(eventName, this._boundChange);
		}
		this._onChange = null;
	}

	_enter() {
		if ( this._document.fullscreenEnabled !== false && isFunction(this._target.requestFullscreen) ) {
			return Promise.resolve(this._target.requestFullscreen());
		}
		return Promise.resolve(this._target.webkitRequestFullscreen());
	}

	_exit() {
		if ( this._document.fullscreenElement && isFunction(this._document.exitFullscreen) ) {
			return Promise.resolve(this._document.exitFullscreen());
		}
		if ( this._document.webkitFullscreenElement && isFunction(this._document.webkitExitFullscreen) ) {
			return Promise.resolve(this._document.webkitExitFullscreen());
		}
		if ( isFunction(this._document.exitFullscreen) ) return Promise.resolve(this._document.exitFullscreen());
		return Promise.resolve(this._document.webkitExitFullscreen());
	}

	_notify() {
		if ( !this._onChange ) return;
		try {
			this._onChange({supported: this.supported, active: this.active});
		} catch (_error) {
			// A stale UI callback must not affect browser fullscreen state.
		}
	}
}
