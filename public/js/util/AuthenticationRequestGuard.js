const AUTHENTICATION_RATE_LIMIT_POLICY = 'authentication';

function getResponseHeader(request, name) {
	if ( !request || typeof request.getResponseHeader !== 'function' ) return '';
	let value = request.getResponseHeader(name);
	return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

export function isAuthenticationRejection(request) {
	let status = Number(request && request.status);
	if ( status === 401 ) return true;
	return status === 429
		&& getResponseHeader(request, 'X-Yenda-RateLimit-Policy') === AUTHENTICATION_RATE_LIMIT_POLICY;
}

/**
 * Stops an authentication failure from cascading through the parallel
 * requests used to construct a project workspace. Both the legacy Basic path
 * and the browser session/CSRF path recover through the same guarded flow.
 */
export default class AuthenticationRequestGuard {
	constructor(onAuthenticationRequired=null) {
		this._onAuthenticationRequired = onAuthenticationRequired;
		this._blocked = false;
		this._pending = new Set();
		this._installed = false;
	}

	install(jqueryObject) {
		if ( this._installed || !jqueryObject || typeof jqueryObject.ajaxPrefilter !== 'function' ) return false;
		this._installed = true;
		jqueryObject.ajaxPrefilter((options, originalOptions, request) => {
			if ( !this._isProtectedRequest(options) ) return;

			if ( this._blocked ) {
				this._cancel(request);
				return;
			}

			this._pending.add(request);
			if ( request && typeof request.always === 'function' ) {
				request.always(() => this._pending.delete(request));
			}
			if ( request && typeof request.fail === 'function' ) {
				request.fail((failure) => this._handleFailure(failure || request));
			}
		});
		return true;
	}

	get blocked() {
		return this._blocked;
	}

	reset() {
		this._blocked = false;
		this._pending.clear();
	}

	_isProtectedRequest(options) {
		let url = String(options && options.url || '');
		let headers = options && options.headers ? options.headers : {};
		let authorization = String(headers.Authorization || headers.authorization || '');
		let csrfToken = String(headers['X-Yenda-CSRF-Token'] || headers['x-yenda-csrf-token'] || '');
		if ( !/\/api\/legacy(?:\/|$)/.test(url) || (!/^Basic\s+/i.test(authorization) && csrfToken.length === 0) ) return false;
		return !/\/api\/legacy\/authenticate(?:[/?#]|$)/.test(url);
	}

	_handleFailure(failure) {
		if ( !isAuthenticationRejection(failure) ) return;
		failure.yendaAuthenticationFailure = true;
		if ( this._blocked ) return;

		this._blocked = true;
		for ( let request of Array.from(this._pending) ) {
			if ( request === failure ) continue;
			this._cancel(request);
		}

		if ( typeof this._onAuthenticationRequired === 'function' ) {
			this._onAuthenticationRequired(failure);
		}
	}

	_cancel(request) {
		if ( !request ) return;
		request.yendaAuthenticationCancelled = true;
		if ( typeof request.abort === 'function' ) request.abort('authentication-required');
	}
}
