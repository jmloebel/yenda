import YLBase from './YLBase.js';

/**
 * @author Jens-Martin Loebel
 */
export default class YLLightTable extends YLBase {
	constructor(model) {
		super(model);
		this.model = model;
	}

	get title() {
		return this.model.title;
	}
	set title(title) {
		this.model.title = title;
	}

	get xml() {
		return this.model.xml;
	}
	set xml(xml) {
		this.model.xml = xml;
	}
}