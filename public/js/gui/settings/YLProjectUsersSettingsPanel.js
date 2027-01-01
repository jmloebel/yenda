import YLProjectUsersManagerController from '../../components/YLProjectUsersManagerController.js';
import ProjectUsersManagerView from '../views/ProjectUsersManagerView.js';
import {t} from '../../util/Localization.js';

export default class YLProjectUsersSettingsPanel {
	constructor() {
		this._project = null;
		this._initUI();
		this._view = new ProjectUsersManagerView();
		this._view.component = this;
		this._view.ui.addClass('project-users-settings-view');
		this._controller = new YLProjectUsersManagerController({
			view: this._view,
			sender: this,
			contextUpdatedHandler: ({project}) => {
				this._project = project || null;
			}
		});
		this._ui.host.append(this._view.ui);
		this.updateLanguage();
		void this._controller.reloadUsers(false);
	}

	get element() {
		return this._ui.element;
	}

	handleViewIntent(intent, payload, sourceView) {
		return this._controller.handleViewIntent(intent, payload, sourceView);
	}

	handleMessage(message, base) {
		this._controller.handleMessage(message, base);
	}

	setProject(project) {
		this._project = project || null;
		void this._controller.reloadUsers(false);
	}

	refreshRuntimeState() {
		this._controller.refreshRuntimeState();
	}

	updateLanguage() {
		this._ui.kicker.text(t('projectUsers.settingsKicker'));
		this._ui.title.text(t('projectUsers.settingsTitle'));
		this._view.updateLanguage();
	}

	_initUI() {
		this._ui = {};
		this._ui.element = $(
			'<section class="settings-section-panel project-users-settings-panel">'
				+'<div class="project-users-settings-grid">'
					+'<section class="settings-card project-users-settings-card">'
						+'<div class="settings-card-kicker"></div>'
						+'<h2 class="settings-card-title"></h2>'
						+'<div class="project-users-settings-host"></div>'
					+'</section>'
				+'</div>'
			+'</section>'
		);

		this._ui.host = this._ui.element.find('.project-users-settings-host');
		this._ui.kicker = this._ui.element.find('.settings-card-kicker');
		this._ui.title = this._ui.element.find('.settings-card-title');
	}
}
