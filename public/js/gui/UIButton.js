/**
 * @author Jens-Martin Loebel
 */
export default class UIButton {
	constructor(type, action = null, classes = '') {
		this._type = type;
		if ( !action ) this._action = type;
		this._template = '<button type="button" class="ylbutton ylbutton-'+type+' '+classes+'"><div></div></button>';
//		this._ui = (ui instanceof HTMLElement) ? $(ui) : ui;
		this._ui = $(this._template);
	}
	
	get ui() {
		return this._ui;
	}
	
	get enabled() {
		return !this._ui.prop('disabled');
	}

	get action() {
		return this._action;
	}
	
	setEnabled(enabled) {
		this._ui.prop('disabled', !enabled);
	}
}
