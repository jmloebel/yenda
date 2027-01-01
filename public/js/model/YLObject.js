import YLBase from './YLBase.js';
import YLView from './YLView.js';
import YLInscription from './YLInscription.js';
/**
 * @author Jens-Martin Loebel
 */
export default class YLObject extends YLBase  {
	constructor(model) {
		super(model)
		this.model = model;
		this._defaultView = null;
		
		this._views = model.views.map(content => {
			return ( content.base == 'YLView' ) ? new YLView(content) : new YLInscription(content);
		});
		
		if ( this.model.defaultView ) for (let view of this._views ) if ( this.model.defaultView.id == view.id ) this._defaultView = view;
	}
	
	get views() {
		return this._views;
	}
	set views(views) {
		this._views = views;
	}

	get defaultView() {
		return this._defaultView;
	}
	set defaultView(defaultView) {
		this._defaultView = defaultView;
	}
	
	get sortOrder() {
		return this.model.sortOrder;
	}
	set sortOrder(sortOrder) {
		this.model.sortOrder = sortOrder;
	}
	
}
	