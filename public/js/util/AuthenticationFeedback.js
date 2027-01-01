import {t} from './Localization.js';

export const AUTHENTICATION_FAILURE_KINDS = Object.freeze({
	CREDENTIALS: 'credentials',
	RATE_LIMITED: 'rate-limited',
	FORBIDDEN: 'forbidden',
	NETWORK: 'network',
	SERVER: 'server',
	UNKNOWN: 'unknown'
});

export function normalizeAuthenticationFailure(error) {
	let status = Number(error && error.status);
	if ( !Number.isFinite(status) ) status = 0;

	let kind = AUTHENTICATION_FAILURE_KINDS.UNKNOWN;
	if ( status === 0 ) kind = AUTHENTICATION_FAILURE_KINDS.NETWORK;
	else if ( status === 401 ) kind = AUTHENTICATION_FAILURE_KINDS.CREDENTIALS;
	else if ( status === 429 ) kind = AUTHENTICATION_FAILURE_KINDS.RATE_LIMITED;
	else if ( status === 403 ) kind = AUTHENTICATION_FAILURE_KINDS.FORBIDDEN;
	else if ( status >= 500 ) kind = AUTHENTICATION_FAILURE_KINDS.SERVER;

	return Object.freeze({kind, status});
}

export function getAuthenticationFailureMessage(failure) {
	let kind = failure && failure.kind ? failure.kind : AUTHENTICATION_FAILURE_KINDS.UNKNOWN;
	switch (kind) {
	case AUTHENTICATION_FAILURE_KINDS.CREDENTIALS:
		return t('login.failure.credentials');
	case AUTHENTICATION_FAILURE_KINDS.RATE_LIMITED:
		return t('login.failure.rateLimited');
	case AUTHENTICATION_FAILURE_KINDS.FORBIDDEN:
		return t('login.failure.forbidden');
	case AUTHENTICATION_FAILURE_KINDS.NETWORK:
		return t('login.failure.network');
	case AUTHENTICATION_FAILURE_KINDS.SERVER:
		return t('login.failure.server');
	default:
		return t('login.failure.unknown');
	}
}
