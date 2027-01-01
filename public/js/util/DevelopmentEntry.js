export function isLoopbackHostname(hostname) {
	let normalizedHostname = String(hostname || '').trim().toLowerCase();
	return normalizedHostname === 'localhost' || normalizedHostname === '127.0.0.1';
}

export function getDebugAutoLogin(system, runtimeConfig, hostname) {
	if ( !system || system.debug !== true || !isLoopbackHostname(hostname) ) return null;

	let candidate = runtimeConfig && runtimeConfig.debugAutoLogin;
	if ( !candidate || typeof candidate !== 'object' ) return null;

	let username = typeof candidate.username === 'string' ? candidate.username.trim() : '';
	let password = typeof candidate.password === 'string' ? candidate.password : '';
	if ( username.length === 0 || password.length === 0 ) return null;

	return Object.freeze({username, password});
}
