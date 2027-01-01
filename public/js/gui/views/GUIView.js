/**
 * @author Jens-Martin Loebel
 */
export default class GUIView {
	
	constructor(title, color='#FBFBFB') {
		this._title = title;
		this._component = null;
		this._ui = {
			color: color
		};
		this.initView(title);
	}
	
	get title() {
		return this._title;
	}
	
	set title(title) {
		this._title = title;
		this._ui.title.html(title);
	}
	
	get preferredDimensions() {
		let dimensions = {
			width: 125,
			height: 50,
		};
		if ( this._preferredGutter ) dimensions.gutter = this._preferredGutter;
		if ( this._preferredWidth ) dimensions.width = this._preferredWidth;
		else if ( this._ui.element && this._ui.element.css('min-width') ) dimensions.width = this._ui.element.css('min-width');
		if ( this._preferredHeight ) dimensions.height = this._preferredHeight;
		else if ( this._ui.element && this._ui.element.css('min-height') ) dimensions.height = this._ui.element.css('min-height');

		return dimensions;
	}
	
	get ui() {
		return this._ui.element;
	}

	get component() {
		return this._component;
	}

	set component(component) {
		this._component = component;
	}
	
	emitIntent(intent, payload={}) {
		if (!this._component || typeof this._component.handleViewIntent !== 'function') return undefined;
		return this._component.handleViewIntent(intent, payload, this);
	}

	updateContent() {
		// do nothing
	}
	
	updateUI() {
		// implemented in subclasses
	}
	
	initView(title) {
		this._ui.template = '<div class="frame-view"><div class="frame-view-titlebar"><span class="frame-view-title"></span></div><div class="frame-view-content"></div><div class="frame-view-toolbar"></div></div>';
		this._ui.element = $(this._ui.template);
		this._ui.title = this._ui.element.find('.frame-view-title');
		this._ui.content = this._ui.element.find('.frame-view-content');
		this._ui.toolbar = this._ui.element.find('.frame-view-toolbar');
		this._ui.title.text(this._title);
		// FORCE MENU COLOR
		this._ui.color = '#FAFAFA';
		this._ui.element.find('.frame-view-titlebar').css('background-color', this._ui.color);
	}

	updateLanguage() {
		// implemented in subclasses
	}
	
	setDisplayPanel(content) {
		this._ui.content.empty().append(content);
	}
}
