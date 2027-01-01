import YLKeyValue from './YLKeyValue.js';

/**
 * @author Jens-Martin Loebel
 */
export default class YLFlexMetadataRecord  {
	constructor(model) {
		this.model = model;
		this._contents = model.contents.map(content => new YLKeyValue(content));
	}

	// A rollback must rebind the typed contents to the restored wire model.
	// Otherwise a retry edits detached key/value objects and submits old data.
	restoreModel(snapshot) {
		for (const key of Object.keys(this.model)) delete this.model[key];
		Object.assign(this.model, snapshot);
		this._contents = this.model.contents.map(content => new YLKeyValue(content));
	}
	
	get id() {
		return this.model.id;
	}
	
	get language() {
		return this.model.language;
	}
	set language(language) {
		this.model.language = language;
	}

	get contents() {
		return this._contents;
	}
	set contents(contents) {
		this._contents = contents;
	}
	
}
