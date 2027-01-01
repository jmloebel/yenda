import YLFlexMetadataRecord from '../model/YLFlexMetadataRecord.js';

function cloneMetadataModel(model) {
	if ( model == null || typeof model !== 'object' ) return null;
	return JSON.parse(JSON.stringify(model));
}

export function createMetadataSavepoint(records) {
	if ( !Array.isArray(records) ) return [];
	return records.map((record) => cloneMetadataModel(record && record.model));
}

export function restoreMetadataSavepoint(records, savepoint) {
	if ( !Array.isArray(records) || !Array.isArray(savepoint) || records.length !== savepoint.length ) return false;

	for ( let index = 0; index < records.length; index++ ) {
		let target = records[index] && records[index].model;
		let source = savepoint[index];
		if ( target == null || typeof target !== 'object' || source == null || typeof source !== 'object' ) return false;
		if (records[index] instanceof YLFlexMetadataRecord && (!Array.isArray(source.contents)
			|| source.contents.some(content => content == null || typeof content !== 'object'))) return false;
	}

	for ( let index = 0; index < records.length; index++ ) {
		let target = records[index].model;
		let source = cloneMetadataModel(savepoint[index]);
		if (records[index] instanceof YLFlexMetadataRecord) {
			records[index].restoreModel(source);
			continue;
		}
		for ( let key of Object.keys(target) ) delete target[key];
		Object.assign(target, source);
	}
	return true;
}
