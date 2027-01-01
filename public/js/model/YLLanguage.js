/**
 * @author Jens-Martin Loebel
 */
export default class YLLanguage {
	constructor(model) {
		this.model = model;		
	}
	
	get id() {
		return this.model.id;
	}
	
	get languageId() {
		return this.model.languageId;
	}
	set languageId(languageId) {
		this.model.languageId = languageId;
	}
	
}