import YLBase from './YLBase.js';
/**
 * @author Jens-Martin Loebel
 */
export default class YLURL extends YLBase  {
	constructor(model) {
		super(model)
		this.model = model;		
	}

	get title() {
		return this.model.title;
	}
	set title(title) {
		this.model.title = title;
	}

	get url() {
		return this.model.url;
	}
	set url(url) {
		this.model.url = url;
	}

	get lastAccess() {
		return this.model.lastAccess;
	}
	set lastAccess(lastAccess) {
		this.model.lastAccess = lastAccess;
	}
}