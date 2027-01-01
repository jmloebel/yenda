import YendaPerspective from './YendaPerspective.js';
import {t} from '../../util/Localization.js';

/**
 * @author Jens-Martin Loebel
 */
export default class YLEditPerspective extends YendaPerspective {
	constructor() {
		super('edit');
		
		this.initPerspective();
	}
	
	get searchButton() {
		return this._ui.element.find('button.search-action');
	}
	
	get groupbrowserButton() {
		return this._ui.element.find('button.groupbrowser-action');
	}

	get tagexplorerButton() {
		return this._ui.element.find('button.tagexplorer-action');
	}
	
	get taskbar() {
		return this._ui.element.find('.editor-tasklist');
	}
	
	initPerspective() {
		this._ui = {};
		this._ui.template = '<div class="yleditor-perspective yleditor-editpane invisible"><div class="taskbar-pane"><nav class="taskbar-area navbar navbar-expand-sm navbar-dark bg-dark"><div class="btn-group" role="group"><button class="yendaui-action search-action btn btn-sm btn-dark text-white"><i class="fas fa-search"></i></button><button class="yendaui-action groupbrowser-action btn btn-sm btn-dark text-white"><i class="fas fa-folder-plus"></i></button><button class="yendaui-action tagexplorer-action btn btn-sm btn-dark text-white"><i class="fas fa-tags"></i></button></div><hr class="taskbar-divider" /><div class="editor-tasklist-wrapper collapse navbar-collapse"><ul class="navbar-nav me-auto editor-tasklist"></ul></div></nav></div></div>';
		this._ui.element = $(this._ui.template);
		this._ui.buttonTemplate = '<button class="'+this._name+'-tab yendaui-tab btn btn-sm btn-dark"><i class="fas fa-edit"></i></button>';
		this._ui.button = $(this._ui.buttonTemplate);
		this.updateLanguage();
	}

	updateLanguage() {
		this._ui.button.attr({title: t('shell.edit'), 'aria-label': t('shell.edit')});
		this.searchButton.attr({title: t('shell.search'), 'aria-label': t('shell.search')});
		this.groupbrowserButton.attr({title: t('shell.groupBrowser'), 'aria-label': t('shell.groupBrowser')});
		this.tagexplorerButton.attr({title: t('shell.tagExplorer'), 'aria-label': t('shell.tagExplorer')});
	}

}
