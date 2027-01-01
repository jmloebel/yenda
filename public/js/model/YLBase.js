import YLFlexMetadataRecord from './YLFlexMetadataRecord.js';

/**
 * @author Jens-Martin Loebel
 */
export default class YLBase  {
	constructor(model) {
		this.model = model;
		let metadata = Array.isArray(model && model.metadata) ? model.metadata : [];
		this._metadata = metadata.map(md => new YLFlexMetadataRecord(md));
		
	}
	
	get id() {
		return this.model.id;
	}
	
	get uuid() {
		return this.model.uuid;
	}

	get base() {
		return this.model.base;
	}

	get timestamp() {
		return this.model.timestamp;
	}
	set timestamp(timestamp) {
		this.model.timestamp = timestamp;
	}

	get projectID() {
		return this.model.projectID;
	}
	set projectID(projectID) {
		this.model.projectID = projectID;
	}

	get metadata() {
		return this._metadata;
	}
	set metadata(metadata) {
		this._metadata = metadata;
	}

	
}