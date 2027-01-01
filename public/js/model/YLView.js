import YLObjectContent from './YLObjectContent.js';
import YLLayer from './YLLayer.js';
/**
 * @author Jens-Martin Loebel
 */
export default class YLView extends YLObjectContent  {
	constructor(model) {
		super(model)
		this.model = model;
		
		let layers = Array.isArray(model && model.layers) ? model.layers : [];
		this._layers = layers.map(layer => new YLLayer(layer));
	}
	
	get layers() {
		return this._layers;
	}
	set layers(layers) {
		this._layers = layers;
	}
	
	get sortOrder() {
		return this.model.sortOrder;
	}
	set sortOrder(sortOrder) {
		this.model.sortOrder = sortOrder;
	}
	
	get hash() {
		return this.model.hash;
	}
	set hash(hash) {
		this.model.hash = hash;
	}

	get filename() {
		return this.model.filename;
	}
	set filename(filename) {
		this.model.filename = filename;
	}

	get mimeType() {
		return this.model.mimeType;
	}
	set mimeType(mimeType) {
		this.model.mimeType = mimeType;
	}

	get repositoryID() {
		return this.model.repositoryID;
	}
	set repositoryID(repositoryID) {
		this.model.repositoryID = repositoryID;
	}

	get width() {
		return this.model.width;
	}
	set width(width) {
		this.model.width = width;
	}

	get height() {
		return this.model.height;
	}
	set height(height) {
		this.model.height = height;
	}
	
}
