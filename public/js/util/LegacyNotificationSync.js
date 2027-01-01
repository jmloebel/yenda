import YLMessageTypes from '../events/YLMessageTypes.js';
import YLBase from '../model/YLBase.js';
import YLGroup from '../model/YLGroup.js';
import YLInscription from '../model/YLInscription.js';
import YLLayer from '../model/YLLayer.js';
import YLLightTable from '../model/YLLightTable.js';
import YLObject from '../model/YLObject.js';
import YLText from '../model/YLText.js';
import YLURL from '../model/YLURL.js';
import YLView from '../model/YLView.js';

const ENTITY_DESCRIPTOR_TYPE = 'legacy-entity';
const MAX_LABEL_LENGTH = 256;

const BASE_TO_TYPE = Object.freeze({
	YLGroup: 'HIGroup',
	YLInscription: 'HIInscription',
	YLLayer: 'HILayer',
	YLLightTable: 'HILightTable',
	YLObject: 'HIObject',
	YLText: 'HIText',
	YLURL: 'HIURL',
	YLView: 'HIView'
});

const ACTION_PRESENTATIONS = Object.freeze({
	'create-element': {tone: 'text-bg-success', icon: 'fa-plus', messageKey: 'notifications.elementCreated'},
	'update-element': {tone: 'text-bg-warning', icon: 'fa-edit', messageKey: 'notifications.elementUpdated'},
	'delete-element': {tone: 'text-bg-danger', icon: 'fa-trash-alt', messageKey: 'notifications.elementDeleted'},
	'add-content': {tone: 'text-bg-success', icon: 'fa-plus', messageKey: 'notifications.elementUpdated'},
	'add-group': {tone: 'text-bg-info', icon: 'fa-folder-plus', messageKey: 'notifications.groupContentsUpdated'},
	'remove-group': {tone: 'text-bg-info', icon: 'fa-folder-minus', messageKey: 'notifications.groupContentsUpdated'},
	'add-trash': {tone: 'text-bg-secondary', icon: 'fa-trash-alt', messageKey: 'notifications.elementTrashed'},
	'add-user': {tone: 'text-bg-info', icon: 'fa-user-plus', messageKey: 'notifications.projectSettingsUpdated'},
	'add-language': {tone: 'text-bg-info', icon: 'fa-language', messageKey: 'notifications.projectSettingsUpdated'},
	'remove-language': {tone: 'text-bg-info', icon: 'fa-language', messageKey: 'notifications.projectSettingsUpdated'},
	'update-project-language': {tone: 'text-bg-info', icon: 'fa-language', messageKey: 'notifications.projectSettingsUpdated'},
	'add-template': {tone: 'text-bg-info', icon: 'fa-list-alt', messageKey: 'notifications.projectSettingsUpdated'},
	'update-template': {tone: 'text-bg-info', icon: 'fa-list-alt', messageKey: 'notifications.projectSettingsUpdated'},
	'remove-template': {tone: 'text-bg-info', icon: 'fa-list-alt', messageKey: 'notifications.projectSettingsUpdated'},
	'create-project-preference': {tone: 'text-bg-info', icon: 'fa-cog', messageKey: 'notifications.projectSettingsUpdated'},
	'update-project-preference': {tone: 'text-bg-info', icon: 'fa-cog', messageKey: 'notifications.projectSettingsUpdated'},
	'delete-project-preference': {tone: 'text-bg-info', icon: 'fa-cog', messageKey: 'notifications.projectSettingsUpdated'},
	'update-project': {tone: 'text-bg-info', icon: 'fa-cog', messageKey: 'notifications.projectSettingsUpdated'},
	'update-project-start': {tone: 'text-bg-info', icon: 'fa-home', messageKey: 'notifications.projectSettingsUpdated'}
});

function positiveID(value) {
	let id = Number(value);
	return Number.isSafeInteger(id) && id > 0 ? id : null;
}

function boundedText(value, maxLength=MAX_LABEL_LENGTH) {
	if ( value == null ) return '';
	let result = String(value).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
	return result.substring(0, maxLength);
}

function normalizeBaseName(value) {
	let base = boundedText(value, 32);
	if ( base.startsWith('HI') ) {
		let match = Object.entries(BASE_TO_TYPE).find((entry) => entry[1] === base);
		return match ? match[0] : 'YLBase';
	}
	return Object.prototype.hasOwnProperty.call(BASE_TO_TYPE, base) ? base : 'YLBase';
}

function normalizeGroupType(value) {
	if ( ['regular', 'import', 'trash', 'tag'].includes(value) ) return value;
	return {0: 'regular', 1: 'import', 2: 'trash', 3: 'tag'}[Number(value)] || 'regular';
}

function extractLegacyEntityLabel(data) {
	let direct = boundedText(data && (data.label != null ? data.label : data.title));
	if ( direct !== '' ) return direct;
	let records = data && Array.isArray(data.metadata) ? data.metadata : [];
	for ( let record of records ) {
		let entries = record && Array.isArray(record.contents) ? record.contents : [];
		for ( let entry of entries ) {
			let key = entry && (entry.key != null ? entry.key : entry.keyname);
			if ( key === 'HIBase.title' || key === 'dc.title' ) {
				let label = boundedText(entry.value);
				if ( label !== '' ) return label;
			}
		}
	}
	return boundedText(data && (data.filename != null ? data.filename : data.url));
}

export function getLegacyNotificationEntity(notification) {
	let data = notification && notification.data;
	if ( !data || typeof data !== 'object' || Array.isArray(data) ) return null;
	let id = positiveID(data.id != null ? data.id : data.baseID);
	if ( id == null ) return null;

	let base = normalizeBaseName(data.base != null ? data.base : data.type);
	let descriptor = {
		id,
		base,
		type: BASE_TO_TYPE[base] || 'HIBase',
		projectID: positiveID(data.projectID != null ? data.projectID : notification.projectID),
		relatedID: positiveID(data.relatedID),
		uuid: boundedText(data.uuid, 128),
		label: extractLegacyEntityLabel(data),
		groupType: base === 'YLGroup' ? normalizeGroupType(data.groupType != null ? data.groupType : data.type) : '',
		raw: data,
		isDescriptor: data._type === ENTITY_DESCRIPTOR_TYPE
	};
	if ( descriptor.label === '' ) descriptor.label = descriptor.uuid || `#${descriptor.id}`;
	return descriptor;
}

export function getLegacyNotificationPresentation(notification) {
	return ACTION_PRESENTATIONS[notification && notification.message] || null;
}

export function getLegacyNotificationEntityTypeKey(descriptor) {
	if ( !descriptor ) return 'notifications.entityType.element';
	return {
		YLGroup: 'notifications.entityType.group',
		YLObject: 'notifications.entityType.object',
		YLView: 'notifications.entityType.view',
		YLInscription: 'notifications.entityType.inscription',
		YLLayer: 'notifications.entityType.layer',
		YLText: 'notifications.entityType.text',
		YLURL: 'notifications.entityType.url',
		YLLightTable: 'notifications.entityType.lightTable'
	}[descriptor.base] || 'notifications.entityType.element';
}

function createFallbackEntity(descriptor) {
	if ( !descriptor ) return null;
	let model = {
		id: descriptor.id,
		uuid: descriptor.uuid || '',
		base: descriptor.base,
		projectID: descriptor.projectID,
		timestamp: 0,
		metadata: []
	};
	if ( descriptor.base === 'YLGroup' ) Object.assign(model, {type: descriptor.groupType || 'regular', sortOrder: ''});
	if ( descriptor.base === 'YLObject' ) Object.assign(model, {views: [], defaultView: null, sortOrder: ''});
	if ( descriptor.base === 'YLView' ) Object.assign(model, {layers: [], sortOrder: '', filename: descriptor.label, hash: '', repositoryID: '', width: 0, height: 0});
	if ( descriptor.base === 'YLLayer' ) Object.assign(model, {red: 0, green: 0, blue: 0, opacity: 0, polygons: '', linkInfo: null});
	if ( descriptor.base === 'YLLightTable' ) Object.assign(model, {title: descriptor.label, xml: ''});
	if ( descriptor.base === 'YLURL' ) Object.assign(model, {title: descriptor.label, url: '', lastAccess: ''});

	if ( descriptor.base === 'YLGroup' ) return new YLGroup(model);
	if ( descriptor.base === 'YLObject' ) return new YLObject(model);
	if ( descriptor.base === 'YLView' ) return new YLView(model);
	if ( descriptor.base === 'YLInscription' ) return new YLInscription(model);
	if ( descriptor.base === 'YLLayer' ) return new YLLayer(model);
	if ( descriptor.base === 'YLLightTable' ) return new YLLightTable(model);
	if ( descriptor.base === 'YLText' ) return new YLText(model);
	if ( descriptor.base === 'YLURL' ) return new YLURL(model);
	return new YLBase(model);
}

async function fetchBase(manager, id, {isCurrent, projectID}) {
	if ( !isCurrent() || !manager || typeof manager.getBaseElement !== 'function' || positiveID(id) == null ) return null;
	try {
		const base = await manager.getBaseElement(id);
		if ( !isCurrent() || !(base instanceof YLBase) || positiveID(base.id) !== positiveID(id) ) return null;
		if ( positiveID(base.projectID) != null && positiveID(base.projectID) !== projectID ) return null;
		return base;
	} catch (_error) {
		return null;
	}
}

function emit(sendMessage, message, base) {
	if ( typeof sendMessage === 'function' ) sendMessage(message, base, null);
}

async function emitRelatedParent(fetch, sendMessage, descriptor, childMessage=null) {
	if ( !descriptor || descriptor.relatedID == null ) return null;
	let parent = await fetch(descriptor.relatedID);
	if ( !parent ) return null;
	emit(sendMessage, YLMessageTypes.ENTITY_CHANGED, parent);
	if ( childMessage ) emit(sendMessage, childMessage, parent);
	return parent;
}

/**
 * Translate one server notification into the same typed message bus used by
 * local editor operations. Fetch failures are deliberately best effort: the
 * visible notification remains useful and later component loads stay canonical.
 */
export async function synchronizeLegacyNotification(notification, {manager=null, sendMessage=null, isCurrent=()=>true}={}) {
	if ( !isCurrent() || !notification || typeof notification.message !== 'string' ) return false;
	let action = notification.message;
	let descriptor = getLegacyNotificationEntity(notification);
	const projectID = positiveID(notification.projectID);
	if ( descriptor && descriptor.projectID !== projectID ) return false;
	const fetch = id => fetchBase(manager, id, {isCurrent, projectID});
	const sink = sendMessage;
	sendMessage = (...args) => {if ( isCurrent() && typeof sink === 'function' ) sink(...args);};
	let fallback = createFallbackEntity(descriptor);
	let entity = null;

	if ( action === 'create-element' || action === 'update-element' || action === 'add-content' ) {
		entity = descriptor ? await fetch(descriptor.id) : null;
		// A descriptor identifies an event, not a replacement research record.
		// Failed reads must never blank metadata, children or polygon geometry.
		if ( entity ) emit(sendMessage, action === 'create-element' ? YLMessageTypes.ENTITY_ADDED : YLMessageTypes.ENTITY_CHANGED, entity);
		if ( entity instanceof YLGroup && action === 'update-element' ) emit(sendMessage, YLMessageTypes.GROUP_CONTENTS_CHANGED, entity);
		if ( entity && descriptor && descriptor.groupType === 'tag' ) {
			emit(sendMessage, action === 'create-element' ? YLMessageTypes.TAG_ADDED : YLMessageTypes.TAG_MODIFIED, entity);
		}
		const parent = await emitRelatedParent(fetch, sendMessage, descriptor, action === 'create-element' ? YLMessageTypes.CHILD_ADDED : null);
		return isCurrent() && !!(entity || parent);
	}

	if ( action === 'delete-element' ) {
		if ( fallback ) emit(sendMessage, YLMessageTypes.ENTITY_REMOVED, fallback);
		if ( descriptor && descriptor.groupType === 'tag' ) emit(sendMessage, YLMessageTypes.TAG_REMOVED, fallback);
		await emitRelatedParent(fetch, sendMessage, descriptor, YLMessageTypes.CHILD_REMOVED);
		emit(sendMessage, YLMessageTypes.CONTENT_MOVED_TO_TRASH, fallback);
		return true;
	}

	if ( action === 'add-group' || action === 'remove-group' ) {
		entity = descriptor ? await fetch(descriptor.id) : null;
		if ( entity ) {
			emit(sendMessage, YLMessageTypes.GROUP_CONTENTS_CHANGED, entity);
			emit(sendMessage, YLMessageTypes.ENTITY_CHANGED, entity);
		}
		return isCurrent() && !!entity;
	}

	if ( action === 'add-trash' ) {
		emit(sendMessage, YLMessageTypes.MOVED_TO_TRASH, fallback);
		emit(sendMessage, YLMessageTypes.CONTENT_MOVED_TO_TRASH, fallback);
		await emitRelatedParent(fetch, sendMessage, descriptor, YLMessageTypes.CHILD_REMOVED);
		return true;
	}

	if ( action === 'add-user' ) emit(sendMessage, YLMessageTypes.PROJECT_USERS_CHANGED, null);
	else if ( action === 'add-language' ) emit(sendMessage, YLMessageTypes.LANGUAGE_ADDED, null);
	else if ( action === 'remove-language' ) emit(sendMessage, YLMessageTypes.LANGUAGE_REMOVED, null);
	else if ( action === 'update-project-language' ) emit(sendMessage, YLMessageTypes.DEFAULT_LANGUAGE_CHANGED, null);
	else if ( ['add-template', 'update-template', 'remove-template'].includes(action) ) emit(sendMessage, YLMessageTypes.TEMPLATE_CHANGED, null);
	else if ( ['create-project-preference', 'update-project-preference', 'delete-project-preference'].includes(action) ) emit(sendMessage, YLMessageTypes.PREFERENCE_MODIFIED, null);
	else return false;
	return true;
}
