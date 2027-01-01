import YLComponent from './YLComponent.js';
import YLProjectUsersManagerController from './YLProjectUsersManagerController.js';
import ProjectUsersManagerView from '../gui/views/ProjectUsersManagerView.js';
import MetadataHelper from '../util/MetadataHelper.js';
import {t} from '../util/Localization.js';

export default class YLProjectUsersManager extends YLComponent {
	constructor() {
		super(t('projectUsers.componentTitle'), t('projectUsers.menuTitle'), 'projectusersmanager');
		this._project = null;
		this._view = new ProjectUsersManagerView();
		this._controller = new YLProjectUsersManagerController({
			view: this._view,
			sender: this,
			contextUpdatedHandler: ({project, footer}) => {
				this._project = project || null;
				this.footer = footer || '';
			}
		});
		this._views.push(this._view);
		this.initViews();
		void this._controller.reloadUsers(false);
	}

	handleViewIntent(intent, payload, sourceView) {
		let handled = this._controller.handleViewIntent(intent, payload, sourceView);
		if ( handled !== undefined ) return handled;
		return super.handleViewIntent(intent, payload, sourceView);
	}

	receiveMessage(message, base) {
		this._controller.handleMessage(message, base);
	}

	updateLanguage() {
		super.updateLanguage();
		this.title = t('projectUsers.componentTitle');
		this.taskbarTitle = t('projectUsers.menuTitle');
		this.footer = this._project ? t('projectUsers.footer', {project: MetadataHelper.getProjectTitle(this._project)}) : '';
	}
}
