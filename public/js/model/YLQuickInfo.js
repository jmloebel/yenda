/**
 * @author Jens-Martin Loebel
 */
export default class YLQuickInfo  {
	constructor(model) {
		this.model = model;		
	}
	
	get baseID() {
		return this.model.baseID;
	}
	set baseID(baseID) {
		this.model.baseID = baseID;
	}
	
	get count() {
		return this.model.count;
	}
	set count(count) {
		this.model.count = count;
	}
	
	get preview() {
		return this.model.preview;
	}
	set preview(preview) {
		this.model.preview = preview;
	}

	get relatedID() {
		return this.model.relatedID;
	}
	set relatedID(relatedID) {
		this.model.relatedID = relatedID;
	}
	
	get title() {
		return this.model.title;
	}
	set title(title) {
		this.model.title = title;
	}
	
	get type() {
		return this.model.type;
	}
	set type(type) {
		this.model.type = type;
	}
	
	get uuid() {
		return this.model.uuid;
	}
	set uuid(uuid) {
		this.model.uuid = uuid;
	}

	get match() {
		return this.model.match || null;
	}
	set match(match) {
		this.model.match = match;
	}
}
