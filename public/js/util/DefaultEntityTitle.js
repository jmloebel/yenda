import MetadataHelper from './MetadataHelper.js';

const DEFAULT_TITLE_PREFIXES = Object.freeze({
	group: Object.freeze({de: 'Gruppe', en: 'Group'}),
	layer: Object.freeze({de: 'Ebene', en: 'Layer'})
});

function normalizeLanguageID(languageID) {
	let normalized = String(languageID || '').trim().toLowerCase().replace('_', '-');
	return normalized.split('-')[0] || 'en';
}

function normalizeTitle(title) {
	return String(title || '').trim().replace(/\s+/g, ' ').toLocaleLowerCase();
}

export function getDefaultTitlePrefix(entityType, languageID) {
	let prefixes = DEFAULT_TITLE_PREFIXES[entityType];
	if (!prefixes) throw new TypeError('Unsupported default-title entity type: '+String(entityType));
	let language = normalizeLanguageID(languageID);
	return prefixes[language] || prefixes.en;
}

export function getNextDefaultEntityTitle(entityType, entities, languageID) {
	let prefix = getDefaultTitlePrefix(entityType, languageID);
	let existingTitles = new Set();
	for (let entity of Array.isArray(entities) ? entities : []) {
		let record = MetadataHelper.getDefaultMetadataRecord(entity, languageID);
		let title = MetadataHelper.findValue('HIBase', 'title', record);
		if (typeof title === 'string' && title.trim().length > 0) existingTitles.add(normalizeTitle(title));
	}

	for (let number = 1; number <= existingTitles.size + 1; number++) {
		let candidate = prefix+' '+number;
		if (!existingTitles.has(normalizeTitle(candidate))) return candidate;
	}

	return prefix+' '+String(existingTitles.size + 1);
}

export function prepareDefaultEntityTitle(entity, entityType, existingEntities, languageID) {
	let record = MetadataHelper.getDefaultMetadataRecord(entity, languageID);
	if (!record) return null;
	let title = getNextDefaultEntityTitle(entityType, existingEntities, languageID);
	if (!MetadataHelper.setValue('HIBase', 'title', title, record)) return null;
	return {record, title};
}
