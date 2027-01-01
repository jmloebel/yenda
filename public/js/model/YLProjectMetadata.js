/**
 * @author Jens-Martin Loebel
 */
export default class YLProjectMetadata {
	constructor(model) {
		this.model = model;		
	}
	
	get title() {
		return this.model.title;
	}
	set title(title) {
		this.model.title = title;
	}
	
	get lang() {
		return this.model.lang;
	}
	set lang(lang) {
		this.model.lang = lang;
	}
	
}