/**
 * @author Jens-Martin Loebel
 */
export default class YLTextFieldControl {
	constructor(title) {
		this._title = ( title != null ) ? title : '';
		this._text = '';
		this._ui = {
			element: null
		};
	}
	
	get text() {
		return this._text;
	}
	set text(text) {
		this._text = text;
	}
	
	get ui() {
		return this._ui.element;
	}

	
	updateTitle(title) {
		// implemented in subclasses
	}
	
	setEditable(editable) {
		// implemented in subclasses
	}
}
