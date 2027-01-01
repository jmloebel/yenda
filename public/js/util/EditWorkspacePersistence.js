export const EDIT_WORKSPACE_SCHEMA_VERSION = 1;
export const EDIT_WORKSPACE_STORAGE_PREFIX = 'yenda.edit-workspace';
export const EDIT_WORKSPACE_MAX_WINDOWS = 32;

const MAX_SERIALIZED_LENGTH = 256 * 1024;
const MIN_FRAME_WIDTH = 200;
const MIN_FRAME_HEIGHT = 150;
const MAX_FRAME_DIMENSION = 10000;
const MAX_QUERY_LENGTH = 1000;
const MAX_FIELD_LENGTH = 180;
const MAX_LANGUAGE_LENGTH = 24;
const MAX_SEARCH_FILTER_VALUES = 32;
const SEARCH_RESULT_TYPES = new Set(['HIObject', 'HIGroup', 'HIInscription', 'HILayer', 'HIText', 'HIURL', 'HILightTable', 'HIView']);

const WORKSPACE_WINDOW_TYPES = new Set([
	'group-browser',
	'tag-explorer',
	'search',
	'metadata-editor',
	'object-editor',
	'layer-editor',
	'light-table-editor'
]);

function asFiniteNumber(value, fallback=0) {
	let numeric = Number(value);
	return Number.isFinite(numeric) ? numeric : fallback;
}

function asPositiveID(value) {
	let numeric = Number(value);
	return Number.isSafeInteger(numeric) && numeric > 0 ? numeric : null;
}

function asShortString(value, maximumLength) {
	return typeof value === 'string' ? value.slice(0, maximumLength) : '';
}

function clamp(value, minimum, maximum) {
	return Math.min(Math.max(value, minimum), maximum);
}

function normalizePrincipalID(value) {
	if ( value && typeof value === 'object' && 'id' in value ) value = value.id;
	if ( typeof value !== 'string' && typeof value !== 'number' ) return null;
	let normalized = String(value).trim();
	if ( normalized.length === 0 || normalized.length > 128 ) return null;
	return normalized;
}

function normalizeFrameState(frame={}) {
	return {
		x: clamp(Math.round(asFiniteNumber(frame.x)), 0, MAX_FRAME_DIMENSION),
		y: clamp(Math.round(asFiniteNumber(frame.y)), 0, MAX_FRAME_DIMENSION),
		width: clamp(Math.round(asFiniteNumber(frame.width, MIN_FRAME_WIDTH)), MIN_FRAME_WIDTH, MAX_FRAME_DIMENSION),
		height: clamp(Math.round(asFiniteNumber(frame.height, MIN_FRAME_HEIGHT)), MIN_FRAME_HEIGHT, MAX_FRAME_DIMENSION),
		minimized: frame.minimized === true,
		maximized: frame.maximized === true,
		metadataVisible: frame.metadataVisible !== false
	};
}

function normalizeSearchFilters(filters={}) {
	let unique = (values, normalize) => {
		let retained = [];
		let seen = new Set();
		for ( let value of Array.isArray(values) ? values : [] ) {
			let normalized = normalize(value);
			if ( normalized == null || seen.has(String(normalized)) ) continue;
			seen.add(String(normalized));
			retained.push(normalized);
			if ( retained.length >= MAX_SEARCH_FILTER_VALUES ) break;
		}
		return retained;
	};
	return {
		types: unique(filters.types, (value) => typeof value === 'string' && SEARCH_RESULT_TYPES.has(value) ? value : null),
		groups: unique(filters.groups, asPositiveID),
		tags: unique(filters.tags, asPositiveID)
	};
}

function normalizeWindowState(type, state={}) {
	switch (type) {
	case 'group-browser':
		return {groupID: asPositiveID(state.groupID)};
	case 'tag-explorer':
		return {tagID: asPositiveID(state.tagID)};
	case 'search':
		return {
			simpleQuery: asShortString(state.simpleQuery, MAX_QUERY_LENGTH),
			fieldQuery: asShortString(state.fieldQuery, MAX_QUERY_LENGTH),
			field: asShortString(state.field, MAX_FIELD_LENGTH) || 'id',
			language: asShortString(state.language, MAX_LANGUAGE_LENGTH),
			action: ['simpleSearch', 'fieldSearch', 'search'].includes(state.action) ? state.action : 'search',
			executed: state.executed === true,
			page: clamp(Math.round(asFiniteNumber(state.page, 1)), 1, 1000000),
			filters: normalizeSearchFilters(state.filters)
		};
	case 'metadata-editor':
		return {baseID: asPositiveID(state.baseID)};
	case 'object-editor':
		return {baseID: asPositiveID(state.baseID), contentID: asPositiveID(state.contentID)};
	case 'layer-editor':
		return {viewID: asPositiveID(state.viewID), layerID: asPositiveID(state.layerID)};
	case 'light-table-editor':
		return {lightTableID: asPositiveID(state.lightTableID)};
	default:
		return null;
	}
}

export function normalizeEditWorkspaceWindow(windowState) {
	if ( !windowState || typeof windowState !== 'object' || !WORKSPACE_WINDOW_TYPES.has(windowState.type) ) return null;
	let state = normalizeWindowState(windowState.type, windowState.state);
	if ( !state ) return null;
	if ( windowState.type === 'metadata-editor' && !state.baseID ) return null;
	if ( windowState.type === 'object-editor' && !state.baseID ) return null;
	if ( windowState.type === 'layer-editor' && !state.viewID ) return null;
	if ( windowState.type === 'light-table-editor' && !state.lightTableID ) return null;
	return {
		type: windowState.type,
		state,
		frame: normalizeFrameState(windowState.frame)
	};
}

export function normalizeEditWorkspaceSnapshot(snapshot) {
	if ( !snapshot || typeof snapshot !== 'object' || Number(snapshot.schemaVersion) !== EDIT_WORKSPACE_SCHEMA_VERSION ) return null;
	let sourceWindows = Array.isArray(snapshot.windows) ? snapshot.windows : [];
	let firstRetainedIndex = Math.max(0, sourceWindows.length - EDIT_WORKSPACE_MAX_WINDOWS);
	let normalizedEntries = sourceWindows
		.slice(firstRetainedIndex)
		.map((windowState, index) => ({sourceIndex: firstRetainedIndex + index, windowState: normalizeEditWorkspaceWindow(windowState)}))
		.filter((entry) => entry.windowState != null);
	let windows = normalizedEntries.map((entry) => entry.windowState);
	let requestedActiveWindow = Number.isInteger(snapshot.activeWindow) ? snapshot.activeWindow : sourceWindows.length - 1;
	let activeWindow = normalizedEntries.findIndex((entry) => entry.sourceIndex === requestedActiveWindow);
	if ( activeWindow < 0 ) activeWindow = windows.length - 1;
	return {
		schemaVersion: EDIT_WORKSPACE_SCHEMA_VERSION,
		savedAt: Math.max(0, Math.round(asFiniteNumber(snapshot.savedAt, Date.now()))),
		activeWindow,
		windows
	};
}

export function createEditWorkspaceSnapshot(windows=[], activeWindow=-1, now=Date.now()) {
	return normalizeEditWorkspaceSnapshot({
		schemaVersion: EDIT_WORKSPACE_SCHEMA_VERSION,
		savedAt: now,
		activeWindow,
		windows
	});
}

export function getEditWorkspaceStorageKey(userOrID, projectOrID) {
	let userID = normalizePrincipalID(userOrID);
	let projectID = normalizePrincipalID(projectOrID);
	if ( userID == null || projectID == null ) return null;
	return EDIT_WORKSPACE_STORAGE_PREFIX + '.v' + EDIT_WORKSPACE_SCHEMA_VERSION
		+ '.user.' + encodeURIComponent(userID)
		+ '.project.' + encodeURIComponent(projectID);
}

export function getDefaultEditWorkspaceStorage(windowObject=typeof window !== 'undefined' ? window : null) {
	try {
		return windowObject && windowObject.localStorage ? windowObject.localStorage : null;
	} catch (error) {
		return null;
	}
}

export function readEditWorkspaceSnapshot(storage, userOrID, projectOrID) {
	let key = getEditWorkspaceStorageKey(userOrID, projectOrID);
	if ( !storage || !key ) return null;
	try {
		let serialized = storage.getItem(key);
		if ( typeof serialized !== 'string' || serialized.length === 0 || serialized.length > MAX_SERIALIZED_LENGTH ) return null;
		return normalizeEditWorkspaceSnapshot(JSON.parse(serialized));
	} catch (error) {
		return null;
	}
}

export function writeEditWorkspaceSnapshot(storage, userOrID, projectOrID, snapshot) {
	let key = getEditWorkspaceStorageKey(userOrID, projectOrID);
	let normalized = normalizeEditWorkspaceSnapshot(snapshot);
	if ( !storage || !key || !normalized ) return false;
	try {
		let serialized = JSON.stringify(normalized);
		if ( serialized.length > MAX_SERIALIZED_LENGTH ) return false;
		storage.setItem(key, serialized);
		return true;
	} catch (error) {
		return false;
	}
}

export function fitEditWorkspaceFrameToBounds(frame, bounds={}) {
	let normalized = normalizeFrameState(frame);
	let boundsWidth = Math.max(MIN_FRAME_WIDTH, Math.round(asFiniteNumber(bounds.width, normalized.width)));
	let boundsHeight = Math.max(MIN_FRAME_HEIGHT, Math.round(asFiniteNumber(bounds.height, normalized.height)));
	let width = Math.min(normalized.width, boundsWidth);
	let height = Math.min(normalized.height, boundsHeight);
	return {
		...normalized,
		width,
		height,
		x: clamp(normalized.x, 0, Math.max(0, boundsWidth - width)),
		y: clamp(normalized.y, 0, Math.max(0, boundsHeight - height))
	};
}
