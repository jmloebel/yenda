export const RESEARCH_NAVIGATION_SCHEMA_VERSION = 1;
export const RESEARCH_NAVIGATION_STORAGE_PREFIX = 'yenda.research-navigation';
export const RESEARCH_NAVIGATION_MAX_SAVED_SEARCHES = 20;
export const RESEARCH_NAVIGATION_MAX_RECENT_ITEMS = 20;

const MAX_SERIALIZED_LENGTH = 64 * 1024;
const MAX_NAME_LENGTH = 80;
const MAX_QUERY_LENGTH = 1000;
const MAX_FIELD_LENGTH = 180;
const MAX_LANGUAGE_LENGTH = 24;
const MAX_FILTER_VALUES = 32;
const SEARCH_TYPES = new Set(['HIObject', 'HIGroup', 'HIInscription', 'HILayer', 'HIText', 'HIURL', 'HILightTable', 'HIView']);
const SEARCH_ACTIONS = new Set(['search', 'simpleSearch', 'fieldSearch']);

function normalizePrincipalID(value) {
	if ( value && typeof value === 'object' && 'id' in value ) value = value.id;
	if ( typeof value !== 'string' && typeof value !== 'number' ) return null;
	let normalized = String(value).trim();
	if ( normalized.length === 0 || normalized.length > 128 ) return null;
	return normalized;
}

function normalizePositiveID(value) {
	let numeric = Number(value);
	return Number.isSafeInteger(numeric) && numeric > 0 ? numeric : null;
}

function normalizeTimestamp(value, now=Date.now()) {
	let numeric = Number(value);
	if ( !Number.isFinite(numeric) || numeric < 0 ) return Math.max(0, Math.round(now));
	return Math.min(Math.round(numeric), Math.max(0, Math.round(now)));
}

function normalizeString(value, maximumLength) {
	return typeof value === 'string' ? value.slice(0, maximumLength) : '';
}

function unique(values, normalize, maximum=MAX_FILTER_VALUES) {
	let retained = [];
	let seen = new Set();
	for ( let value of Array.isArray(values) ? values : [] ) {
		let normalized = normalize(value);
		if ( normalized == null || seen.has(String(normalized)) ) continue;
		seen.add(String(normalized));
		retained.push(normalized);
		if ( retained.length >= maximum ) break;
	}
	return retained;
}

export function normalizeResearchSearchCriteria(criteria={}) {
	let filters = criteria && criteria.filters && typeof criteria.filters === 'object' ? criteria.filters : {};
	return {
		simpleQuery: normalizeString(criteria.simpleQuery, MAX_QUERY_LENGTH),
		fieldQuery: normalizeString(criteria.fieldQuery, MAX_QUERY_LENGTH),
		field: normalizeString(criteria.field, MAX_FIELD_LENGTH) || 'id',
		language: normalizeString(criteria.language, MAX_LANGUAGE_LENGTH) || 'all',
		filters: {
			types: unique(filters.types, (value) => typeof value === 'string' && SEARCH_TYPES.has(value) ? value : null),
			groups: unique(filters.groups, normalizePositiveID),
			tags: unique(filters.tags, normalizePositiveID)
		},
		action: SEARCH_ACTIONS.has(criteria.action) ? criteria.action : 'search'
	};
}

function normalizeSavedSearch(value, now) {
	if ( !value || typeof value !== 'object' ) return null;
	let id = typeof value.id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(value.id) ? value.id : null;
	let name = normalizeString(value.name, MAX_NAME_LENGTH).trim();
	if ( !id || name.length === 0 ) return null;
	let createdAt = normalizeTimestamp(value.createdAt, now);
	return {
		id,
		name,
		criteria: normalizeResearchSearchCriteria(value.criteria),
		createdAt,
		lastUsedAt: Math.max(createdAt, normalizeTimestamp(value.lastUsedAt, now))
	};
}

function normalizeRecentItem(value, now) {
	if ( !value || typeof value !== 'object' ) return null;
	let baseID = normalizePositiveID(value.baseID);
	if ( baseID == null ) return null;
	return {baseID, viewedAt: normalizeTimestamp(value.viewedAt, now)};
}

export function normalizeResearchNavigationState(value, now=Date.now()) {
	if ( !value || typeof value !== 'object' || Number(value.schemaVersion) !== RESEARCH_NAVIGATION_SCHEMA_VERSION ) {
		return {schemaVersion: RESEARCH_NAVIGATION_SCHEMA_VERSION, savedSearches: [], recentItems: []};
	}

	let savedIDs = new Set();
	let savedSearches = [];
	for ( let candidate of Array.isArray(value.savedSearches) ? value.savedSearches : [] ) {
		let normalized = normalizeSavedSearch(candidate, now);
		if ( !normalized || savedIDs.has(normalized.id) ) continue;
		savedIDs.add(normalized.id);
		savedSearches.push(normalized);
		if ( savedSearches.length >= RESEARCH_NAVIGATION_MAX_SAVED_SEARCHES ) break;
	}

	let recentIDs = new Set();
	let recentItems = [];
	for ( let candidate of Array.isArray(value.recentItems) ? value.recentItems : [] ) {
		let normalized = normalizeRecentItem(candidate, now);
		if ( !normalized || recentIDs.has(normalized.baseID) ) continue;
		recentIDs.add(normalized.baseID);
		recentItems.push(normalized);
		if ( recentItems.length >= RESEARCH_NAVIGATION_MAX_RECENT_ITEMS ) break;
	}

	return {schemaVersion: RESEARCH_NAVIGATION_SCHEMA_VERSION, savedSearches, recentItems};
}

export function getResearchNavigationStorageKey(userOrID, projectOrID) {
	let userID = normalizePrincipalID(userOrID);
	let projectID = normalizePrincipalID(projectOrID);
	if ( userID == null || projectID == null ) return null;
	return RESEARCH_NAVIGATION_STORAGE_PREFIX + '.v' + RESEARCH_NAVIGATION_SCHEMA_VERSION
		+ '.user.' + encodeURIComponent(userID)
		+ '.project.' + encodeURIComponent(projectID);
}

export function getDefaultResearchNavigationStorage(windowObject=typeof window !== 'undefined' ? window : null) {
	try { return windowObject && windowObject.localStorage ? windowObject.localStorage : null; }
	catch (_error) { return null; }
}

export default class ResearchNavigationStore {
	constructor({storage=getDefaultResearchNavigationStorage(), windowObject=typeof window !== 'undefined' ? window : null, now=()=>Date.now(), idFactory=null}={}) {
		this._storage = storage;
		this._window = windowObject;
		this._now = typeof now === 'function' ? now : () => Date.now();
		this._idFactory = typeof idFactory === 'function' ? idFactory : () => this._createID();
		this._memory = new Map();
		this._listeners = new Set();
		this._storageListener = (event) => {
			if ( !event || typeof event.key !== 'string' || !event.key.startsWith(RESEARCH_NAVIGATION_STORAGE_PREFIX + '.') ) return;
			this._memory.delete(event.key);
			this._emit(event.key, 'external');
		};
		if ( this._window && typeof this._window.addEventListener === 'function' ) this._window.addEventListener('storage', this._storageListener);
	}

	dispose() {
		if ( this._window && typeof this._window.removeEventListener === 'function' ) this._window.removeEventListener('storage', this._storageListener);
		this._listeners.clear();
	}

	subscribe(listener) {
		if ( typeof listener !== 'function' ) return () => {};
		this._listeners.add(listener);
		return () => this._listeners.delete(listener);
	}

	getState(userOrID, projectOrID) {
		let key = getResearchNavigationStorageKey(userOrID, projectOrID);
		if ( !key ) return normalizeResearchNavigationState(null, this._now());
		if ( this._memory.has(key) ) return normalizeResearchNavigationState(this._memory.get(key), this._now());
		let parsed = null;
		try {
			let serialized = this._storage ? this._storage.getItem(key) : null;
			if ( typeof serialized === 'string' && serialized.length > 0 && serialized.length <= MAX_SERIALIZED_LENGTH ) parsed = JSON.parse(serialized);
		} catch (_error) { parsed = null; }
		return normalizeResearchNavigationState(parsed, this._now());
	}

	saveSearch(userOrID, projectOrID, name, criteria) {
		let key = getResearchNavigationStorageKey(userOrID, projectOrID);
		name = normalizeString(name, MAX_NAME_LENGTH).trim();
		if ( !key || name.length === 0 ) return null;
		let state = this.getState(userOrID, projectOrID);
		let now = this._now();
		let existingIndex = state.savedSearches.findIndex((entry) => entry.name.localeCompare(name, undefined, {sensitivity: 'accent'}) === 0);
		let existing = existingIndex >= 0 ? state.savedSearches.splice(existingIndex, 1)[0] : null;
		let entry = {
			id: existing ? existing.id : this._createUniqueID(state.savedSearches),
			name,
			criteria: normalizeResearchSearchCriteria(criteria),
			createdAt: existing ? existing.createdAt : now,
			lastUsedAt: now
		};
		state.savedSearches.unshift(entry);
		state.savedSearches = state.savedSearches.slice(0, RESEARCH_NAVIGATION_MAX_SAVED_SEARCHES);
		return this._write(key, state, 'saved') ? {...entry, criteria: normalizeResearchSearchCriteria(entry.criteria)} : null;
	}

	touchSavedSearch(userOrID, projectOrID, searchID) {
		let key = getResearchNavigationStorageKey(userOrID, projectOrID);
		if ( !key || typeof searchID !== 'string' ) return null;
		let state = this.getState(userOrID, projectOrID);
		let index = state.savedSearches.findIndex((entry) => entry.id === searchID);
		if ( index < 0 ) return null;
		let entry = state.savedSearches.splice(index, 1)[0];
		entry.lastUsedAt = this._now();
		state.savedSearches.unshift(entry);
		return this._write(key, state, 'saved') ? {...entry, criteria: normalizeResearchSearchCriteria(entry.criteria)} : null;
	}

	deleteSavedSearch(userOrID, projectOrID, searchID) {
		return this._remove(userOrID, projectOrID, 'savedSearches', (entry) => entry.id === searchID, 'saved');
	}

	clearSavedSearches(userOrID, projectOrID) {
		return this._clear(userOrID, projectOrID, 'savedSearches', 'saved');
	}

	recordRecentItem(userOrID, projectOrID, contentOrID) {
		let key = getResearchNavigationStorageKey(userOrID, projectOrID);
		let baseID = normalizePositiveID(contentOrID && typeof contentOrID === 'object' ? (contentOrID.baseID ?? contentOrID.id) : contentOrID);
		if ( !key || baseID == null ) return false;
		let explicitProjectID = contentOrID && typeof contentOrID === 'object' ? normalizePositiveID(contentOrID.projectID ?? (contentOrID.model && contentOrID.model.projectID)) : null;
		let contextProjectID = normalizePositiveID(projectOrID && typeof projectOrID === 'object' ? projectOrID.id : projectOrID);
		if ( explicitProjectID != null && contextProjectID != null && explicitProjectID !== contextProjectID ) return false;
		let state = this.getState(userOrID, projectOrID);
		state.recentItems = state.recentItems.filter((entry) => entry.baseID !== baseID);
		state.recentItems.unshift({baseID, viewedAt: this._now()});
		state.recentItems = state.recentItems.slice(0, RESEARCH_NAVIGATION_MAX_RECENT_ITEMS);
		return this._write(key, state, 'recent');
	}

	removeRecentItem(userOrID, projectOrID, baseID) {
		baseID = normalizePositiveID(baseID);
		if ( baseID == null ) return false;
		return this._remove(userOrID, projectOrID, 'recentItems', (entry) => entry.baseID === baseID, 'recent');
	}

	retainRecentItems(userOrID, projectOrID, baseIDs) {
		let retained = new Set(unique(baseIDs, normalizePositiveID, RESEARCH_NAVIGATION_MAX_RECENT_ITEMS));
		return this._remove(userOrID, projectOrID, 'recentItems', (entry) => !retained.has(entry.baseID), 'recent');
	}

	clearRecentItems(userOrID, projectOrID) {
		return this._clear(userOrID, projectOrID, 'recentItems', 'recent');
	}

	_clear(userOrID, projectOrID, property, section) {
		let key = getResearchNavigationStorageKey(userOrID, projectOrID);
		if ( !key ) return false;
		let state = this.getState(userOrID, projectOrID);
		if ( state[property].length === 0 ) return true;
		state[property] = [];
		return this._write(key, state, section);
	}

	_remove(userOrID, projectOrID, property, predicate, section) {
		let key = getResearchNavigationStorageKey(userOrID, projectOrID);
		if ( !key ) return false;
		let state = this.getState(userOrID, projectOrID);
		let retained = state[property].filter((entry) => !predicate(entry));
		if ( retained.length === state[property].length ) return false;
		state[property] = retained;
		return this._write(key, state, section);
	}

	_write(key, state, section) {
		let normalized = normalizeResearchNavigationState(state, this._now());
		let serialized = JSON.stringify(normalized);
		if ( serialized.length > MAX_SERIALIZED_LENGTH ) return false;
		this._memory.set(key, normalized);
		try { if ( this._storage ) this._storage.setItem(key, serialized); }
		catch (_error) { /* In-memory state keeps the feature usable for this tab. */ }
		this._emit(key, section);
		return true;
	}

	_emit(key, section) {
		for ( let listener of [...this._listeners] ) {
			try { listener({key, section}); }
			catch (_error) { /* One observer must not break navigation persistence. */ }
		}
	}

	_normalizeGeneratedID(value) {
		let normalized = String(value || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64);
		return normalized || ('saved-' + this._now().toString(36));
	}

	_createUniqueID(savedSearches) {
		let used = new Set(savedSearches.map((entry) => entry.id));
		let base = this._normalizeGeneratedID(this._idFactory());
		let candidate = base;
		let suffix = 2;
		while ( used.has(candidate) ) {
			let appendix = '-' + suffix++;
			candidate = base.slice(0, 64 - appendix.length) + appendix;
		}
		return candidate;
	}

	_createID() {
		try {
			if ( globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function' ) return globalThis.crypto.randomUUID();
		} catch (_error) { /* A stable local identifier does not require Web Crypto. */ }
		return 'saved-' + this._now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
	}
}
