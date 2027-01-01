import YLFlexMetadataName from './YLFlexMetadataName.js';

/**
 * @author Jens-Martin Loebel
 */
export default class YLFlexMetadataSet  {
	constructor(model) {
		this.model = model;
		
		this._displayNames = model.displayNames.map(names => new YLFlexMetadataName(names));
	}
	
	get id() {
		return this.model.id;
	}

	get richText() {
		return this.model.richText;
	}
	set richText(richText) {
		this.model.richText = richText;
	}

	get tagname() {
		return this.model.tagname;
	}
	set tagname(tagname) {
		this.model.tagname = tagname;
	}

	get displayNames() {
		return this._displayNames;
	}
	set displayNames(displayNames) {
		this._displayNames = displayNames;
	}

}
