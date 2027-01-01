import YLMessageTypes from '../events/YLMessageTypes.js';
import MetadataHelper from '../util/MetadataHelper.js';
import {getUILocale, t} from '../util/Localization.js';

export default class YLProjectUsersManagerController {
	constructor({view=null, sender=null, contextUpdatedHandler=null}={}) {
		this._view = view;
		this._sender = sender;
		this._project = null;
		this._members = [];
		this._reloadToken = 0;
		this._searchToken = 0;
		this._searchTimer = null;
		this._contextUpdatedHandler = typeof contextUpdatedHandler === 'function' ? contextUpdatedHandler : null;
	}

	get project() {
		return this._project;
	}

	setSender(sender) {
		this._sender = sender || null;
	}

	setContextUpdatedHandler(handler) {
		this._contextUpdatedHandler = typeof handler === 'function' ? handler : null;
	}

	handleViewIntent(intent, payload) {
		switch (intent) {
		case 'project-users:refresh':
			void this.reloadUsers(true);
			return true;
		case 'project-users:search':
			this.queueCandidateSearch(payload ? payload.query : '');
			return true;
		case 'project-users:add':
			return this.addCandidate(payload ? payload.userID : null, payload ? payload.role : null);
		case 'project-users:role':
			return this.changeRole(payload ? payload.userID : null, payload ? payload.role : null);
		case 'project-users:remove':
			return this.removeMember(payload ? payload.userID : null);
		default:
			return undefined;
		}
	}

	handleMessage(message, base) {
		if ( message !== YLMessageTypes.PROJECT_USERS_CHANGED ) return;
		let baseProjectID = base && Number.isFinite(Number(base.id)) ? Number(base.id) : null;
		if ( this._project && baseProjectID != null && Number(this._project.id) !== baseProjectID ) return;
		void this.reloadUsers(true);
	}

	refreshRuntimeState() {
		void this.reloadUsers(false);
	}

	queueCandidateSearch(query) {
		let normalizedQuery = String(query == null ? '' : query).trim().replace(/\s+/g, ' ');
		if ( this._searchTimer != null ) clearTimeout(this._searchTimer);
		this._searchTimer = null;
		let searchToken = ++this._searchToken;

		if ( !this._project || normalizedQuery.length < 3 ) {
			this._setSearchState({query: normalizedQuery, candidates: [], busy: false, errorKey: null});
			return;
		}

		this._setSearchState({query: normalizedQuery, candidates: [], busy: true, errorKey: null});
		this._searchTimer = setTimeout(() => {
			this._searchTimer = null;
			void this.searchCandidates(normalizedQuery, searchToken);
		}, 280);
	}

	async searchCandidates(query, searchToken=++this._searchToken) {
		let editor = this._getEditor();
		let manager = editor && editor.manager ? editor.manager : null;
		let project = this._activeProject(manager);
		let normalizedQuery = String(query == null ? '' : query).trim().replace(/\s+/g, ' ');
		if ( !manager || !project || normalizedQuery.length < 3 ) {
			this._setSearchState({query: normalizedQuery, candidates: [], busy: false, errorKey: null});
			return [];
		}

		try {
			let candidates = await manager.searchProjectUserCandidates(normalizedQuery, project);
			if ( searchToken !== this._searchToken || !this._isActiveProject(project) ) return null;
			let sortedCandidates = this._sortUsers((candidates || []).filter((user) => !this._isSysopUser(user)));
			this._setSearchState({query: normalizedQuery, candidates: sortedCandidates, busy: false, errorKey: null});
			return sortedCandidates;
		} catch (error) {
			if ( searchToken !== this._searchToken || !this._isActiveProject(project) ) return null;
			this._setSearchState({
				query: normalizedQuery,
				candidates: [],
				busy: false,
				errorKey: Number(error && error.status) === 429 ? 'projectUsers.search.limited' : 'projectUsers.search.failed'
			});
			return false;
		}
	}

	async addCandidate(userID, role) {
		let normalizedRole = this._normalizeRole(role);
		return this._mutateMember(userID, async (manager, project) => {
			let success = await manager.addUserToProject(userID, normalizedRole, project);
			if ( success && this._view && typeof this._view.clearCandidateSearch === 'function' ) this._view.clearCandidateSearch();
			return success;
		}, {
			role: normalizedRole,
			busyMessageKey: 'projectUsers.busy.adding'
		});
	}

	async changeRole(userID, role) {
		let normalizedRole = this._normalizeRole(role);
		let member = this._findMember(userID);
		if ( !member || member.currentUser || normalizedRole == null ) return false;
		if ( member.role === normalizedRole ) return true;

		return this._mutateMember(userID, (manager, project) => manager.setProjectRole(userID, normalizedRole, project), {
			role: normalizedRole,
			busyMessageKey: 'projectUsers.busy.role'
		});
	}

	async removeMember(userID) {
		let member = this._findMember(userID);
		if ( !member || member.currentUser ) return false;

		let editor = this._getEditor();
		if ( !editor || !editor.gui || typeof editor.gui.displayUserYesNoDialog !== 'function' ) return false;
		let confirmed = await editor.gui.displayUserYesNoDialog(
			t('projectUsers.remove.confirmTitle'),
			t('projectUsers.remove.confirmQuestion', {user: this._escapeHTML(this._getUserDisplayText(member.user))})
		);
		if ( !confirmed ) return false;

		return this._mutateMember(userID, (manager, project) => manager.removeUserFromProject(userID, project), {
			busyMessageKey: 'projectUsers.busy.removing'
		});
	}

	async _mutateMember(userID, mutation, {role=null, busyMessageKey='projectUsers.busy.saving'}={}) {
		let editor = this._getEditor();
		let manager = editor && editor.manager ? editor.manager : null;
		let project = this._activeProject(manager);
		let numericUserID = Number(userID);
		if ( !project || !manager || !Number.isFinite(numericUserID) || typeof mutation !== 'function' ) return false;
		if ( !this._canManageUsers(false) ) return false;
		if ( role !== null && this._normalizeRole(role) == null ) return false;

		this._setBusy(true, busyMessageKey, numericUserID);
		try {
			let success = await mutation(manager, project);
			if ( !success ) {
				this._displaySaveFailure(editor);
				await this.reloadUsers(true);
				return false;
			}

			await this.reloadUsers(true);
			this._broadcastUsersChanged(project);
			return true;
		} catch (error) {
			await this.reloadUsers(true);
			if ( editor && editor.gui && typeof editor.gui.reportError === 'function' ) editor.gui.reportError(error, project, this._sender);
			return false;
		}
	}

	_canManageUsers(silent=true) {
		let editor = this._getEditor();
		let manager = editor && editor.manager ? editor.manager : null;
		let canManage = !!(manager && typeof manager.canAdministrateProject === 'function' && manager.canAdministrateProject());
		if ( canManage || silent ) return canManage;
		if ( editor && editor.gui && typeof editor.gui.checkAdminAbility === 'function' ) return editor.gui.checkAdminAbility(false);
		return false;
	}

	async reloadUsers(reload=false) {
		let editor = this._getEditor();
		let manager = editor && editor.manager ? editor.manager : null;
		let project = this._activeProject(manager);
		this._updateContext(project || null);
		this._cancelCandidateSearch();

		if ( !this._view ) return null;
		if ( !project || !this._canManageUsers(true) ) {
			this._members = [];
			this._view.setData({
				project: project || null,
				busy: false,
				busyMessageKey: null,
				busyUserID: null,
				canManage: false,
				members: [],
				currentUserID: null,
				loadFailed: false
			});
			return null;
		}

		let reloadToken = ++this._reloadToken;
		this._view.setData({
			project,
			busy: true,
			busyMessageKey: 'projectUsers.status.loading',
			busyUserID: null,
			canManage: true,
			loadFailed: false
		});

		try {
			let assignments = await manager.getProjectMemberAssignments(project, reload);
			if ( reloadToken !== this._reloadToken ) return null;
			let currentUser = typeof manager.getCurrentUser === 'function' ? manager.getCurrentUser() : null;
			let currentUserID = currentUser && Number.isFinite(Number(currentUser.id)) ? Number(currentUser.id) : null;
			let members = (assignments || []).map((assignment) => {
				let user = assignment ? assignment.user : null;
				return {
					user,
					role: this._normalizeRole(assignment ? assignment.role : null),
					currentUser: !!(assignment && assignment.currentUser) || (user && Number(user.id) === currentUserID)
				};
			}).filter((member) => member.user && member.role != null && !this._isSysopUser(member.user));
			this._members = this._sortMembers(members);

			this._view.setData({
				project,
				busy: false,
				busyMessageKey: null,
				busyUserID: null,
				canManage: true,
				members: this._members,
				currentUserID,
				loadFailed: false
			});
			return true;
		} catch (error) {
			if ( reloadToken !== this._reloadToken ) return null;
			this._members = [];
			this._view.setData({
				project,
				busy: false,
				busyMessageKey: null,
				busyUserID: null,
				canManage: true,
				members: [],
				currentUserID: null,
				loadFailed: true
			});
			if ( editor && editor.gui && typeof editor.gui.reportError === 'function' ) editor.gui.reportError(error, project, this._sender);
			return false;
		}
	}

	_setBusy(busy, busyMessageKey=null, busyUserID=null) {
		if ( !this._view ) return;
		this._view.setData({busy: !!busy, busyMessageKey, busyUserID, loadFailed: false});
	}

	_setSearchState(state) {
		if ( this._view && typeof this._view.setCandidateSearchState === 'function' ) this._view.setCandidateSearchState(state);
	}

	_cancelCandidateSearch() {
		if ( this._searchTimer != null ) clearTimeout(this._searchTimer);
		this._searchTimer = null;
		this._searchToken++;
		this._setSearchState({query: '', candidates: [], busy: false, errorKey: null});
	}

	_activeProject(manager) {
		return manager && manager.state >= manager.IN_PROJECT ? manager.getProject() : null;
	}

	_isActiveProject(project) {
		return !!(this._project && project && Number(this._project.id) === Number(project.id));
	}

	_getEditor() {
		return typeof YLEditor !== 'undefined' ? YLEditor : null;
	}

	_findMember(userID) {
		let numericUserID = Number(userID);
		return this._members.find((member) => member && member.user && Number(member.user.id) === numericUserID) || null;
	}

	_normalizeRole(role) {
		let normalizedRole = typeof role === 'string' ? role.trim().toUpperCase() : '';
		return ['ADMIN', 'USER', 'GUEST'].includes(normalizedRole) ? normalizedRole : null;
	}

	_updateContext(project) {
		this._project = project || null;
		if ( typeof this._contextUpdatedHandler !== 'function' ) return;
		this._contextUpdatedHandler({
			project: this._project,
			footer: this._project ? t('projectUsers.footer', {project: MetadataHelper.getProjectTitle(this._project)}) : ''
		});
	}

	_broadcastUsersChanged(project) {
		let editor = this._getEditor();
		if ( !editor || !editor.gui || typeof editor.gui.sendMessage !== 'function' ) return;
		editor.gui.sendMessage(YLMessageTypes.PROJECT_USERS_CHANGED, project || this._project || null, this._sender);
	}

	_displaySaveFailure(editor) {
		if ( editor && editor.gui && typeof editor.gui.displayInfoDialog === 'function' ) {
			editor.gui.displayInfoDialog(t('projectUsers.saveFailedTitle'), t('projectUsers.saveFailed'));
		}
	}

	_isSysopUser(user) {
		return !!(user && typeof user.userName === 'string' && user.userName.localeCompare('sysop', undefined, {sensitivity: 'accent'}) === 0);
	}

	_sortMembers(members=[]) {
		return members.slice().sort((left, right) => this._getUserDisplayText(left.user).localeCompare(
			this._getUserDisplayText(right.user), getUILocale(), {sensitivity: 'base'}
		));
	}

	_sortUsers(users=[]) {
		return users.slice().sort((left, right) => this._getUserDisplayText(left).localeCompare(
			this._getUserDisplayText(right), getUILocale(), {sensitivity: 'base'}
		));
	}

	_getUserDisplayText(user) {
		if ( !user ) return '';
		let lastName = typeof user.lastName === 'string' ? user.lastName.trim() : '';
		let firstName = typeof user.firstName === 'string' ? user.firstName.trim() : '';
		let userName = typeof user.userName === 'string' ? user.userName.trim() : '';
		if ( lastName.length > 0 && firstName.length > 0 ) return lastName+', '+firstName+' ('+userName+')';
		if ( lastName.length > 0 ) return lastName+' ('+userName+')';
		if ( firstName.length > 0 ) return firstName+' ('+userName+')';
		if ( userName.length > 0 ) return userName;
		return String(user.id || '');
	}

	_escapeHTML(text) {
		return String(text || '')
			.replaceAll('&', '&amp;')
			.replaceAll('<', '&lt;')
			.replaceAll('>', '&gt;')
			.replaceAll('"', '&quot;')
			.replaceAll("'", '&#39;');
	}
}
