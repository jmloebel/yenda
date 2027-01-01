/**
 * @author Jens-Martin Loebel
 */
export default class YendaPerspective {
	constructor(perspectivename) {
		this._visible = false;
		this._enabled = true;
		this._name = perspectivename;
	}
	
	get ui() {
		return this._ui.element;
	}
	
	get visible() {
		return this._visible;
	}
	set visible(visible) {
		if ( visible == this._visible ) return;
		this._visible = visible;
		if ( visible ) {
			this._ui.element.removeClass('invisible');
			this._ui.button.addClass('selected');
			this.becameVisible();
		} else {
			this._ui.element.addClass('invisible');
			this._ui.button.removeClass('selected');
			this.becameHidden();
		}
	}
	
	get button() {
		return this._ui.button;
	}
	
	get name() {
		return this._name;
	}
	
	get enabled() {
		return this._enabled;
	}
	set enabled(enabled) {
		if ( this._enabled == enabled ) return;
		this._enabled = enabled;
		this.button.prop('disabled', !enabled);
		if ( !enabled && this.visible ) this.visible = false;
	}
	
	becameVisible() {
		// implemented in subclass
	}
	
	becameHidden() {
		// implemented in subclass
	}

	async requestClose() {
		return true;
	}

	receiveMessage(message, base) {
		// implemented in subclass
	}
	
	initPerspective() {
		// implemented in subclass
		this._ui = {
			template: '<div class="yleditor-perspective"></div>',
			buttonTemplate: '<button class="'+this._name+'-tab yendaui-tab btn btn-sm btn-dark"><i class="fas fa-question-circle"></i></button>'
		};
		this._ui.element = $(this._ui.template);
		
	}

}
