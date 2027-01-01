/**
 * @author Jens-Martin Loebel
 */
export default class YLPreference {
	constructor(model) {
		this.model = model;		
	}

	get id() {
		return this.model.id;
	}
	
	get key() {
		return this.model.key;
	}
	set key(key) {
		this.model.key = key;
	}
	
	get value() {
		return this.model.value;
	}
	set value(value) {
		this.model.value = value;
	}
}
