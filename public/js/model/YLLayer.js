import YLBase from './YLBase.js';
import YLQuickInfo from './YLQuickInfo.js';
/**
 * @author Jens-Martin Loebel
 */
export default class YLLayer extends YLBase  {
	constructor(model) {
		super(model)
		this.model = model;

		this._linkInfo = ( this.model.linkInfo ) ? new YLQuickInfo(this.model.linkInfo) : null;
	}
	

	get linkInfo() {
		return this._linkInfo;
	}
	set linkInfo(linkInfo) {
		this._linkInfo = linkInfo;
	}
	
	get red() {
		return this.model.red;
	}
	set red(red) {
		this.model.red = red;
	}
	
	get green() {
		return this.model.green;
	}
	set green(green) {
		this.model.green = green;
	}

	get blue() {
		return this.model.blue;
	}
	set blue(blue) {
		this.model.blue = blue;
	}

	get opacity() {
		return this.model.opacity;
	}
	set opacity(opacity) {
		this.model.opacity = opacity;
	}

	get polygons() {
		return this.model.polygons;
	}
	set polygons(polygons) {
		this.model.polygons = polygons;
	}

}
