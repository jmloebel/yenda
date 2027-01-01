import YLBase from './YLBase.js';
/**
 * @author Jens-Martin Loebel
 */
export default class YLGroup extends YLBase  {
	constructor(model) {
		super(model)
		this.model = model;		
	}
	
	get sortOrder() {
		return this.model.sortOrder;
	}
	set sortOrder(sortOrder) {
		this.model.sortOrder = sortOrder;
	}
	
	get type() {
		switch (this.model.type) {
			case 0: return "regular";
			case 1: return "import";
			case 2: return "trash";
			case 3: return "tag";
		}
		return this.model.type;
	}
	set type(type) {
		switch (type) {
			case "regular": type = 0;break;
			case "import": type = 1;break;
			case "trash": type = 2;break;
			case "tag": type = 3;break;
		}
		this.model.type = type;
	}
	
}
	