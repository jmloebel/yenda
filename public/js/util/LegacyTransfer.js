export const LEGACY_TRANSFER_MIME = 'application/x-yltransfer';
export const LEGACY_QUICK_INFO_MIME = 'application/x-ylquickinfo';
export const LEGACY_PROJECT_USER_MIME = 'application/x-yl-project-user';

const MAX_TRANSFER_BYTES = 1024 * 1024;
const MAX_TRANSFER_ITEMS = 5000;
const ALLOWED_DRAG_EFFECTS = new Set(['none', 'copy', 'copyLink', 'copyMove', 'link', 'linkMove', 'move', 'all', 'uninitialized']);
const activeLegacyTransfers = new WeakMap();
const activeProjectUserTransfers = new WeakMap();
let activeLegacyTransfer = null;
let activeProjectUserTransfer = null;
const TYPE_ALIASES = Object.freeze({
	YLGroup: 'HIGroup',
	YLInscription: 'HIInscription',
	YLLayer: 'HILayer',
	YLLightTable: 'HILightTable',
	YLObject: 'HIObject',
	YLText: 'HIText',
	YLURL: 'HIURL',
	YLView: 'HIView'
});

function _readDataTransfer(source) {
	if ( !source ) return null;
	if ( source.originalEvent && source.originalEvent.dataTransfer ) return source.originalEvent.dataTransfer;
	if ( source.dataTransfer ) return source.dataTransfer;
	return typeof source.getData === 'function' ? source : null;
}

function _safeGetData(dataTransfer, mimeType) {
	try {
		let value = dataTransfer.getData(mimeType);
		return typeof value === 'string' ? value : '';
	} catch (error) {
		return '';
	}
}

function _hasTransferType(dataTransfer, mimeType) {
	let types = dataTransfer && dataTransfer.types;
	if ( !types ) return false;
	try {
		if ( typeof types.contains === 'function' ) return types.contains(mimeType);
		return Array.from(types).includes(mimeType);
	} catch (error) {
		return false;
	}
}

function _clearActiveTransfers() {
	activeLegacyTransfer = null;
	activeProjectUserTransfer = null;
}

if ( typeof document !== 'undefined' && typeof document.addEventListener === 'function' ) {
	// Reset before a new drag writes its envelope and after the drop has reached
	// its target. WebKit can expose different DataTransfer wrappers for the same
	// drag, so the lifecycle also bounds the guarded module-level fallback.
	document.addEventListener('dragstart', _clearActiveTransfers, true);
	document.addEventListener('dragend', _clearActiveTransfers, true);
	document.addEventListener('drop', _clearActiveTransfers, false);
}

function _positiveID(value) {
	let id = Number(value);
	return Number.isSafeInteger(id) && id > 0 ? id : null;
}

function _boundedString(value, maxLength) {
	if ( value == null ) return '';
	let result = String(value).trim();
	return result.length <= maxLength ? result : null;
}

export function normalizeLegacyTransferType(type) {
	let normalized = _boundedString(type, 64);
	if ( normalized == null ) return null;
	return TYPE_ALIASES[normalized] || normalized;
}

export function normalizeLegacyTransferItem(item) {
	if ( !item || typeof item !== 'object' || Array.isArray(item) ) return null;
	let baseID = _positiveID(item.baseID != null ? item.baseID : item.id);
	let type = normalizeLegacyTransferType(item.type);
	let uuid = _boundedString(item.uuid, 128);
	let title = _boundedString(item.title, 4096);
	if ( baseID == null || type == null || uuid == null || title == null ) return null;

	let normalized = {baseID, type};
	let relatedID = _positiveID(item.relatedID);
	if ( relatedID != null ) normalized.relatedID = relatedID;
	if ( uuid.length > 0 ) normalized.uuid = uuid;
	if ( title.length > 0 ) normalized.title = title;
	return normalized;
}

export function normalizeLegacyTransferPayload(payload, options={}) {
	if ( !payload || typeof payload !== 'object' || Array.isArray(payload) || !Array.isArray(payload.items) ) return null;
	let maxItems = Number.isSafeInteger(options.maxItems) && options.maxItems > 0 ? options.maxItems : MAX_TRANSFER_ITEMS;
	if ( payload.items.length === 0 || payload.items.length > maxItems ) return null;

	let source = _boundedString(payload.source, 96);
	if ( source == null || (options.requireSource === true && source.length === 0) ) return null;
	let allowedSources = Array.isArray(options.allowedSources) ? options.allowedSources : null;
	if ( allowedSources && !allowedSources.includes(source) ) return null;

	let items = payload.items.map(normalizeLegacyTransferItem);
	if ( items.some((item) => item == null) ) return null;
	let itemIDs = items.map((item) => item.baseID);
	if ( new Set(itemIDs).size !== itemIDs.length ) return null;

	let allowedTypes = Array.isArray(options.allowedTypes)
		? options.allowedTypes.map(normalizeLegacyTransferType).filter((type) => type != null)
		: null;
	if ( allowedTypes && items.some((item) => !allowedTypes.includes(item.type)) ) return null;
	if ( Number.isSafeInteger(options.exactItems) && items.length !== options.exactItems ) return null;

	let projectID = _positiveID(payload.projectID);
	let expectedProjectID = _positiveID(options.expectedProjectID);
	if ( projectID != null && expectedProjectID != null && projectID !== expectedProjectID ) return null;

	let normalized = {source, items};
	if ( projectID != null ) normalized.projectID = projectID;
	for ( let key of ['sourceGroupID', 'objectID', 'sourceObjectID'] ) {
		let id = _positiveID(payload[key]);
		if ( id != null ) normalized[key] = id;
	}
	for ( let key of ['sourceGroupType', 'effectAllowed'] ) {
		let value = _boundedString(payload[key], 64);
		if ( value ) normalized[key] = value;
	}
	return normalized;
}

export function createLegacyTransferPayload(source, items, context={}) {
	return normalizeLegacyTransferPayload({...context, source, items}, {requireSource: true});
}

export function writeLegacyTransfer(source, payload, options={}) {
	let dataTransfer = _readDataTransfer(source);
	let normalized = normalizeLegacyTransferPayload(payload, {requireSource: true});
	if ( !dataTransfer || !normalized || typeof dataTransfer.setData !== 'function' ) return false;
	// Invalid effect names are silently ignored by browsers. Refuse them before
	// writing an envelope rather than leaving an unintended native operation.
	if ( options.effectAllowed !== undefined && !ALLOWED_DRAG_EFFECTS.has(options.effectAllowed) ) return false;
	try {
		dataTransfer.setData(LEGACY_TRANSFER_MIME, JSON.stringify(normalized));
		if ( options.writePlainText !== false ) dataTransfer.setData('text/plain', String(normalized.items[0].baseID));
		if ( typeof options.effectAllowed === 'string' && options.effectAllowed.length > 0 ) dataTransfer.effectAllowed = options.effectAllowed;
		// Safari intentionally hides custom transfer data during dragenter and
		// dragover. Keep the already validated envelope for this drag lifecycle so
		// drop targets can negotiate an effect without trusting browser text.
		activeLegacyTransfers.set(dataTransfer, normalized);
		activeLegacyTransfer = normalized;
		return true;
	} catch (error) {
		return false;
	}
}

export function readLegacyTransfer(source, options={}) {
	let dataTransfer = _readDataTransfer(source);
	if ( !dataTransfer ) return null;
	let raw = _safeGetData(dataTransfer, LEGACY_TRANSFER_MIME);
	if ( raw.length === 0 && options.allowQuickInfo !== false ) raw = _safeGetData(dataTransfer, LEGACY_QUICK_INFO_MIME);
	if ( raw.length === 0 ) {
		let activePayload = activeLegacyTransfers.get(dataTransfer)
			|| (_hasTransferType(dataTransfer, LEGACY_TRANSFER_MIME) ? activeLegacyTransfer : null);
		return activePayload ? normalizeLegacyTransferPayload(activePayload, options) : null;
	}
	if ( raw.length > MAX_TRANSFER_BYTES ) return null;
	try {
		return normalizeLegacyTransferPayload(JSON.parse(raw), options);
	} catch (error) {
		return null;
	}
}

export function createProjectUserTransferPayload(projectID, sourceListID, userID) {
	let normalizedProjectID = _positiveID(projectID);
	let normalizedUserID = _positiveID(userID);
	let normalizedListID = _boundedString(sourceListID, 32);
	if ( normalizedProjectID == null || normalizedUserID == null || !['system', 'project', 'guests'].includes(normalizedListID) ) return null;
	return {projectID: normalizedProjectID, listID: normalizedListID, userID: normalizedUserID};
}

export function writeProjectUserTransfer(source, payload) {
	let dataTransfer = _readDataTransfer(source);
	let normalized = payload && createProjectUserTransferPayload(payload.projectID, payload.listID, payload.userID);
	if ( !dataTransfer || !normalized || typeof dataTransfer.setData !== 'function' ) return false;
	try {
		dataTransfer.setData(LEGACY_PROJECT_USER_MIME, JSON.stringify(normalized));
		dataTransfer.setData('text/plain', String(normalized.userID));
		dataTransfer.effectAllowed = 'move';
		activeProjectUserTransfers.set(dataTransfer, normalized);
		activeProjectUserTransfer = normalized;
		return true;
	} catch (error) {
		return false;
	}
}

export function readProjectUserTransfer(source, expectedProjectID=null) {
	let dataTransfer = _readDataTransfer(source);
	if ( !dataTransfer ) return null;
	let raw = _safeGetData(dataTransfer, LEGACY_PROJECT_USER_MIME);
	if ( raw.length === 0 ) {
		let activePayload = activeProjectUserTransfers.get(dataTransfer)
			|| (_hasTransferType(dataTransfer, LEGACY_PROJECT_USER_MIME) ? activeProjectUserTransfer : null);
		let expected = _positiveID(expectedProjectID);
		return activePayload && (expected == null || activePayload.projectID === expected) ? {...activePayload} : null;
	}
	if ( raw.length > MAX_TRANSFER_BYTES ) return null;
	try {
		let parsed = JSON.parse(raw);
		let normalized = createProjectUserTransferPayload(parsed && parsed.projectID, parsed && parsed.listID, parsed && parsed.userID);
		let projectID = _positiveID(expectedProjectID);
		return normalized && (projectID == null || normalized.projectID === projectID) ? normalized : null;
	} catch (error) {
		return null;
	}
}

export function normalizeCompleteIDOrder(candidateIDs, currentIDs) {
	if ( !Array.isArray(candidateIDs) || !Array.isArray(currentIDs) || candidateIDs.length !== currentIDs.length ) return null;
	let candidate = candidateIDs.map(_positiveID);
	let current = currentIDs.map(_positiveID);
	if ( candidate.some((id) => id == null) || current.some((id) => id == null) ) return null;
	if ( new Set(candidate).size !== candidate.length || new Set(current).size !== current.length ) return null;
	let currentSet = new Set(current);
	return candidate.every((id) => currentSet.has(id)) ? candidate : null;
}

export function moveIDInCompleteOrder(currentIDs, movingID, offset) {
	let order = normalizeCompleteIDOrder(currentIDs, currentIDs);
	let id = _positiveID(movingID);
	let delta = Number(offset);
	if ( !order || id == null || !Number.isInteger(delta) || delta === 0 ) return null;
	let currentIndex = order.indexOf(id);
	let targetIndex = currentIndex + delta;
	if ( currentIndex < 0 || targetIndex < 0 || targetIndex >= order.length ) return null;
	order.splice(currentIndex, 1);
	order.splice(targetIndex, 0, id);
	return order;
}
