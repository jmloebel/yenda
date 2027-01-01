/**
 * @author Jens-Martin Loebel
 * Lightweight helper for building context menus consistently.
 */
export default class YLContextMenu {
	constructor(options = {}) {
		this._ui = {};
		this._ui.element = options.element ? options.element : $('<div class="yl-context-menu dropdown-menu"></div>');
		this._onAction = options.onAction || null;
		let bindEvents = options.bindEvents !== false;
		if (bindEvents) {
			let menu = this;
			this._ui.element.on('click', 'button.dropdown-item:not(.disabled)', function(e) {
				let action = $(this).data('action');
				if (menu._onAction) menu._onAction(action, e, $(this));
				e.stopPropagation();
			});
		}
	}

	get ui() {
		return this._ui.element;
	}

	onAction(handler) {
		this._onAction = handler;
	}

	addItem(label, action = null, options = {}) {
		let item = $('<button type="button" class="dropdown-item"></button>');
		if (options.html) item.html(options.html);
		else item.text(label || '');
		if (action) item.data('action', action);
		if (options.className) item.addClass(options.className);
		if (options.disabled) this.setItemEnabled(item, false);
		this._ui.element.append(item);
		return item;
	}

	addCheckItem(label, action = null, options = {}) {
		let item = $('<button type="button" class="dropdown-item"><span class="yl-context-check">&#10003;</span><span class="yl-context-label"></span></button>');
		item.find('.yl-context-label').text(label || '');
		if (action) item.data('action', action);
		if (options.className) item.addClass(options.className);
		if (options.disabled) this.setItemEnabled(item, false);
		if (options.checked) this.setItemChecked(item, true);
		this._ui.element.append(item);
		return item;
	}

	addSeparator() {
		let sep = $('<div class="dropdown-divider"></div>');
		this._ui.element.append(sep);
		return sep;
	}

	addSubmenu(label, options = {}) {
		let wrapper = $('<div class="yl-context-submenu"></div>');
		let toggle = $('<div class="dropdown-item yl-context-submenu-toggle"></div>');
		if (options.html) toggle.html(options.html);
		else toggle.append($('<span class="yl-context-label"></span>').text(label || ''));
		toggle.append('<span class="yl-context-caret" aria-hidden="true"></span>');
		if (options.disabled) toggle.addClass('disabled');
		let menu = $('<div class="dropdown-menu"></div>');
		wrapper.append(toggle);
		wrapper.append(menu);
		this._ui.element.append(wrapper);
		let submenu = new YLContextMenu({element: menu, bindEvents: false});
		return { wrapper: wrapper, toggle: toggle, menu: menu, submenu: submenu };
	}

	setItemEnabled(item, enabled) {
		if (!item) return;
		item.toggleClass('disabled', !enabled);
		item.prop('disabled', !enabled);
	}

	setItemVisible(item, visible) {
		if (!item) return;
		item.toggleClass('d-none', !visible);
	}

	setItemChecked(item, checked) {
		if (!item) return;
		item.toggleClass('checked', !!checked);
		let check = item.find('.yl-context-check');
		if (check.length) check.toggleClass('visible', !!checked);
	}

	register() {
		if (typeof YLEditor !== 'undefined' && YLEditor.gui && typeof YLEditor.gui.registerContextMenu === 'function') {
			YLEditor.gui.registerContextMenu(this._ui.element);
		} else {
			$(document.body).append(this._ui.element);
		}
	}

	showAt(x, y) {
		if (typeof YLEditor !== 'undefined' && YLEditor.gui && typeof YLEditor.gui.showContextMenu === 'function')
			YLEditor.gui.showContextMenu(this._ui.element, {x: x, y: y});
		else
			this._ui.element.css({left: x, top: y, display: 'block'});
	}

	hide() {
		if (typeof YLEditor !== 'undefined' && YLEditor.gui && typeof YLEditor.gui.hideContextMenu === 'function')
			YLEditor.gui.hideContextMenu(this._ui.element);
		else
			this._ui.element.hide();
	}
}
