import YLFlexMetadataSet from './YLFlexMetadataSet.js';

/**
 * @author Jens-Martin Loebel
 */
export default class YLFlexMetadataTemplate  {
	constructor(model) {
		this.model = model;
		
		this._entries = model.entries.map(entry => new YLFlexMetadataSet(entry));
	}
	
	get id() {
		return this.model.id;
	}

	get namespacePrefix() {
		return this.model.namespacePrefix;
	}
	set namespacePrefix(namespacePrefix) {
		this.model.namespacePrefix = namespacePrefix;
	}
	
	get namespaceURI() {
		return this.model.namespaceURI;
	}
	set namespaceURI(namespaceURI) {
		this.model.namespaceURI = namespaceURI;
	}

	get namespaceURL() {
		return this.model.namespaceURL;
	}
	set namespaceURL(namespaceURL) {
		this.model.namespaceURL = namespaceURL;
	}

	get sortOrder() {
		return this.model.sortOrder;
	}
	set sortOrder(sortOrder) {
		this.model.sortOrder = sortOrder;
	}

	get entries() {
		return this._entries;
	}
	set entries(entries) {
		this._entries = entries;
	}
}
