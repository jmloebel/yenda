import YLURL from '../model/YLURL.js';

/**
 * @author Jens-Martin Loebel
 */
export default class YLComponentTaskbarItem {
	constructor (component) {
		this._component = component;
		this._ui = {
			template: '<li class="taskbar-item btn btn-sm"><div class="task-close-widget"><i class="fas fa-times-circle"></i></div><i class="task-type-icon"></i> <span class="task-title"></span></li>',
		};
		this._ui.element = $(this._ui.template);
		this._ui.closeWidget = this._ui.element.find('.task-close-widget');
		this._ui.title = this._ui.element.find('.task-title');
		this._ui.typeIcon = this._ui.element.find('.task-type-icon');
		
		// set type
		if ( component.constructor.name == 'YLGroupBrowser' ) this._ui.typeIcon.addClass('fas fa-folder-open');
		else if ( component.constructor.name == 'YLTagExplorer' ) this._ui.typeIcon.addClass('fas fa-tags');
		else if ( component.constructor.name == 'YLSearchModule' ) this._ui.typeIcon.addClass('fas fa-search');
		else if ( component.constructor.name == 'YLProjectUsersManager' ) this._ui.typeIcon.addClass('fas fa-users-cog');
		else if ( component.constructor.name == 'YLGenericMetadataEditor' ) {
			if ( component.baseElement instanceof YLURL ) this._ui.typeIcon.addClass('fas fa-link');
			else this._ui.typeIcon.addClass('fas fa-book');
		} else if ( component.constructor.name == 'YLObjectEditor' ) this._ui.typeIcon.addClass('fas fa-clone');
		else if ( component.constructor.name == 'YLLayerEditor' ) this._ui.typeIcon.addClass('fas fa-draw-polygon');
		else this._ui.typeIcon.addClass('fas fa-cube');
		this.setSelected(false);
		
		// attach listeners
		this._ui.element.on('click', component, function(event) {
			component.setMinimized(false);
			YLEditor.gui.focusComponent(component);
		});
		
		this.updateUI();
	}
	
	get ui() {
		return this._ui.element;
	}
	get closeUI() {
		return this._ui.closeWidget;
	}
	
	setSelected(selected) {
		this._ui.element.removeClass('btn-secondary').removeClass('btn-light').removeClass('active');
		if ( selected ) this._ui.element.addClass('active').addClass('btn-light');
		else this._ui.element.addClass('btn-secondary');
	}
	
	updateUI() {
		this._ui.title.text(this._component.taskbarTitle);
		this._ui.title.attr('title', this._component.title);
	}
	
	
}