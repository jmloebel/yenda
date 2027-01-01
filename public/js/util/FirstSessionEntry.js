export const FIRST_SESSION_ENTRY_VERSION = 1;

const KEY_PREFIX = `yenda.firstSession.v${FIRST_SESSION_ENTRY_VERSION}`;

function resolveStorage(storage) {
	if ( storage !== undefined ) return storage;
	try { return globalThis.localStorage || null; }
	catch (_error) { return null; }
}

function principal(user) {
	if ( !user || typeof user !== 'object' ) return null;
	if ( user.id !== undefined && user.id !== null && String(user.id).trim() !== '' ) return String(user.id);
	if ( typeof user.userName === 'string' && user.userName.trim() !== '' ) return `name:${user.userName.trim().toLowerCase()}`;
	return null;
}

function projectIdentity(project) {
	if ( !project || !Number.isSafeInteger(Number(project.id)) || Number(project.id) <= 0 ) return null;
	return String(Number(project.id));
}

export function createFirstSessionEntryKey(user, project) {
	let userKey = principal(user);
	let projectKey = projectIdentity(project);
	if ( !userKey || !projectKey ) return null;
	return `${KEY_PREFIX}.user.${encodeURIComponent(userKey)}.project.${encodeURIComponent(projectKey)}`;
}

export function readFirstSessionEntry(user, project, storage=undefined) {
	let key = createFirstSessionEntryKey(user, project);
	let resolvedStorage = resolveStorage(storage);
	if ( !key || !resolvedStorage ) return null;
	try {
		let record = JSON.parse(resolvedStorage.getItem(key) || 'null');
		if ( !record || record.version !== FIRST_SESSION_ENTRY_VERSION || record.completed !== true ) return null;
		return {
			version: record.version,
			completed: true,
			choice: typeof record.choice === 'string' ? record.choice : 'dismissed'
		};
	} catch (_error) {
		return null;
	}
}

export function markFirstSessionEntry(user, project, choice='dismissed', storage=undefined) {
	let key = createFirstSessionEntryKey(user, project);
	let resolvedStorage = resolveStorage(storage);
	if ( !key || !resolvedStorage ) return false;
	let normalizedChoice = ['start', 'import', 'demo', 'dismissed'].includes(choice) ? choice : 'dismissed';
	try {
		resolvedStorage.setItem(key, JSON.stringify({
			version: FIRST_SESSION_ENTRY_VERSION,
			completed: true,
			choice: normalizedChoice
		}));
		return true;
	} catch (_error) {
		return false;
	}
}

export function shouldShowFirstSessionEntry({selfHosting=false, user=null, project=null, force=false, storage=undefined}={}) {
	if ( selfHosting !== true || !principal(user) || !projectIdentity(project) ) return false;
	return force === true || readFirstSessionEntry(user, project, storage) === null;
}
