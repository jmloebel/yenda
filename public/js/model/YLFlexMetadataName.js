/**
 * @author Jens-Martin Loebel
 */
export default class YLFlexMetadataName  {
	constructor(model) {
		this.model = model;
	}
	
	get id() {
		return this.model.id;
	}
	
	get displayName() {
		return this.model.displayName;
	}
	set displayName(displayName) {
		this.model.displayName = displayName;
	}
	
	get language() {
		return this.model.language;
	}
	set language(language) {
		this.model.language = language;
	}	
}