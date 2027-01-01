import GUIView from './GUIView.js';
import {t, tp} from '../../util/Localization.js';

export default class ProjectUsersManagerView extends GUIView {
	constructor() {
		super(t('projectUsers.viewTitle'));
		this._preferredWidth = 980;
		this._preferredHeight = 620;
		this._activeCandidateIndex = -1;
		this._candidatePopupDismissed = false;
		this._state = {
			project: null,
			busy: false,
			busyMessageKey: null,
			busyUserID: null,
			canManage: false,
			members: [],
			currentUserID: null,
			loadFailed: false,
			search: {
				query: '',
				candidates: [],
				busy: false,
				errorKey: null,
				selectedUserID: null
			}
		};
		this._initUI();
		this.updateUI();
	}

	_initUI() {
		this._ui.element.addClass('project-users-manager-surface');
		this._ui.shell = $('<div class="project-users-manager-shell"></div>');
		this._ui.status = $('<div class="project-users-manager-status" role="status" aria-live="polite"></div>');

		this._ui.addSection = $(
			'<section class="project-users-add-card">'
				+'<div class="project-users-section-heading">'
					+'<div><h3 class="project-users-add-title"></h3><p class="project-users-add-help"></p></div>'
					+'<span class="project-users-privacy-badge"><i class="fas fa-user-shield" aria-hidden="true"></i><span></span></span>'
				+'</div>'
				+'<div class="project-users-add-grid">'
					+'<div class="project-users-search-field">'
						+'<label for="project-users-candidate-search"></label>'
						+'<div class="project-users-combobox-wrap">'
							+'<i class="fas fa-search" aria-hidden="true"></i>'
							+'<input id="project-users-candidate-search" class="form-control project-users-candidate-search" type="search" autocomplete="off" maxlength="254" role="combobox" aria-autocomplete="list" aria-haspopup="listbox" aria-expanded="false" aria-controls="project-users-candidate-list" />'
							+'<span class="project-users-search-spinner" hidden><i class="fas fa-circle-notch fa-spin" aria-hidden="true"></i></span>'
						+'</div>'
						+'<div id="project-users-candidate-list" class="project-users-candidate-list" role="listbox" hidden></div>'
					+'</div>'
					+'<div class="project-users-add-role-field"><label for="project-users-add-role"></label><select id="project-users-add-role" class="form-select project-users-add-role"></select></div>'
					+'<button type="button" class="btn btn-primary project-users-add-button"><i class="fas fa-user-plus" aria-hidden="true"></i><span></span></button>'
				+'</div>'
				+'<div class="project-users-search-status" role="status" aria-live="polite" hidden></div>'
			+'</section>'
		);

		this._ui.membersSection = $(
			'<section class="project-users-members-card">'
				+'<div class="project-users-section-heading">'
					+'<div><h3 class="project-users-members-title"></h3><p class="project-users-members-help"></p></div>'
					+'<span class="project-users-member-count badge rounded-pill"></span>'
				+'</div>'
				+'<div class="project-users-table-wrap">'
					+'<table class="project-users-table">'
						+'<thead><tr><th scope="col" class="project-users-column-person"></th><th scope="col" class="project-users-column-role"></th><th scope="col" class="project-users-column-action"></th></tr></thead>'
						+'<tbody></tbody>'
					+'</table>'
					+'<div class="project-users-members-empty" hidden></div>'
				+'</div>'
			+'</section>'
		);

		this._ui.searchInput = this._ui.addSection.find('.project-users-candidate-search');
		this._ui.searchSpinner = this._ui.addSection.find('.project-users-search-spinner');
		this._ui.candidateList = this._ui.addSection.find('.project-users-candidate-list');
		this._ui.searchStatus = this._ui.addSection.find('.project-users-search-status');
		this._ui.addRole = this._ui.addSection.find('.project-users-add-role');
		this._ui.addButton = this._ui.addSection.find('.project-users-add-button');
		this._ui.memberCount = this._ui.membersSection.find('.project-users-member-count');
		this._ui.memberBody = this._ui.membersSection.find('tbody');
		this._ui.membersEmpty = this._ui.membersSection.find('.project-users-members-empty');

		this._ui.searchInput.on('input', () => {
			let query = String(this._ui.searchInput.val() || '');
			this._state.search.query = query;
			this._state.search.selectedUserID = null;
			this._activeCandidateIndex = -1;
			this._candidatePopupDismissed = false;
			this.emitIntent('project-users:search', {query});
			this._renderCandidateSearch();
		});
		this._ui.searchInput.on('keydown', (event) => this._handleSearchKeyDown(event));
		this._ui.searchInput.on('focus', () => {
			this._candidatePopupDismissed = false;
			this._renderCandidateSearch();
		});
		this._ui.addButton.on('click', () => {
			let userID = this._state.search.selectedUserID;
			if ( userID == null || this._state.busy ) return;
			void Promise.resolve(this.emitIntent('project-users:add', {userID, role: this._ui.addRole.val()}));
		});

		this._ui.shell.append(this._ui.status, this._ui.addSection, this._ui.membersSection);
		this.setDisplayPanel(this._ui.shell);

		this._ui.toolbar.addClass('project-users-manager-toolbar');
		this._ui.refreshButton = $('<button type="button" class="btn btn-sm btn-light"><i class="fas fa-sync-alt" aria-hidden="true"></i><span></span></button>');
		this._ui.refreshButton.on('click', () => {
			if ( !this._state.busy ) this.emitIntent('project-users:refresh');
		});
		this._ui.toolbar.append(this._ui.refreshButton);
		this.updateLanguage();
	}

	setData(data={}) {
		this._state = {
			...this._state,
			...data,
			members: Array.isArray(data.members) ? data.members.slice() : this._state.members,
			search: this._state.search
		};
		this.updateUI();
	}

	setCandidateSearchState(state={}) {
		this._state.search = {
			...this._state.search,
			...state,
			candidates: Array.isArray(state.candidates) ? state.candidates.slice() : this._state.search.candidates
		};
		if ( Object.prototype.hasOwnProperty.call(state, 'query') && String(this._ui.searchInput.val() || '').trim() !== String(state.query || '') ) {
			this._ui.searchInput.val(state.query || '');
		}
		this._activeCandidateIndex = -1;
		this._renderCandidateSearch();
	}

	clearCandidateSearch() {
		this._state.search = {query: '', candidates: [], busy: false, errorKey: null, selectedUserID: null};
		this._activeCandidateIndex = -1;
		this._candidatePopupDismissed = false;
		this._ui.searchInput.val('');
		this._renderCandidateSearch();
	}

	updateUI() {
		this._ui.shell.toggleClass('busy', !!this._state.busy).attr('aria-busy', this._state.busy ? 'true' : 'false');
		this._ui.status.text(this._getStatusText());
		this._ui.refreshButton.prop('disabled', this._state.busy || !this._state.project || !this._state.canManage);
		this._ui.addSection.prop('hidden', !this._state.project || !this._state.canManage || this._state.loadFailed);
		this._renderCandidateSearch();
		this._renderMembers();
	}

	_renderCandidateSearch() {
		let search = this._state.search;
		let candidates = Array.isArray(search.candidates) ? search.candidates : [];
		let selectedUser = candidates.find((user) => user && Number(user.id) === Number(search.selectedUserID)) || null;
		let disabled = this._state.busy || !this._state.project || !this._state.canManage || this._state.loadFailed;
		this._ui.searchInput.prop('disabled', disabled).attr('aria-busy', search.busy ? 'true' : 'false');
		this._ui.searchSpinner.prop('hidden', !search.busy);
		this._ui.addRole.prop('disabled', disabled || !selectedUser);
		this._ui.addButton.prop('disabled', disabled || !selectedUser);

		let statusKey = null;
		if ( selectedUser ) statusKey = 'projectUsers.search.selected';
		else if ( search.errorKey ) statusKey = search.errorKey;
		else if ( search.busy ) statusKey = 'projectUsers.search.loading';
		else if ( String(search.query || '').trim().length >= 3 && candidates.length === 0 ) statusKey = 'projectUsers.search.empty';
		else if ( candidates.length > 0 ) statusKey = 'projectUsers.search.results';
		let statusText = statusKey ? (selectedUser
			? t(statusKey, {user: this._getUserDisplayText(selectedUser)})
			: (statusKey === 'projectUsers.search.results' ? tp(statusKey, candidates.length) : t(statusKey))
		) : '';
		this._ui.searchStatus.text(statusText).prop('hidden', statusText.length === 0);

		this._ui.candidateList.empty();
		for ( let [index, user] of candidates.entries() ) {
			let optionID = 'project-users-candidate-'+String(user.id);
			let option = $('<button type="button" class="project-users-candidate-option"></button>');
			option.attr({id: optionID, role: 'option', 'aria-selected': index === this._activeCandidateIndex ? 'true' : 'false'});
			option.toggleClass('active', index === this._activeCandidateIndex);
			option.append($('<span class="project-users-candidate-name"></span>').text(this._getUserName(user)));
			option.append($('<span class="project-users-candidate-username"></span>').text('@'+String(user.userName || '')));
			option.on('mousedown', (event) => event.preventDefault());
			option.on('click', () => this._selectCandidate(user));
			this._ui.candidateList.append(option);
		}

		let showCandidates = !this._candidatePopupDismissed && !selectedUser && !search.busy && !search.errorKey && candidates.length > 0;
		this._ui.candidateList.prop('hidden', !showCandidates);
		this._ui.searchInput.attr('aria-expanded', showCandidates ? 'true' : 'false');
		if ( showCandidates && this._activeCandidateIndex >= 0 && candidates[this._activeCandidateIndex] ) {
			this._ui.searchInput.attr('aria-activedescendant', 'project-users-candidate-'+String(candidates[this._activeCandidateIndex].id));
		} else {
			this._ui.searchInput.removeAttr('aria-activedescendant');
		}
	}

	_renderMembers() {
		let members = Array.isArray(this._state.members) ? this._state.members : [];
		this._ui.memberBody.empty();
		this._ui.memberCount.text(tp('projectUsers.count', members.length));
		this._ui.membersEmpty.prop('hidden', members.length > 0).text(t('projectUsers.empty.members'));

		for ( let member of members ) {
			if ( !member || !member.user ) continue;
			let user = member.user;
			let roleVisual = this._getMemberRoleVisual(member.role);
			let row = $('<tr class="project-users-member-row"></tr>').attr({
				'data-user-id': String(user.id),
				'data-project-role': roleVisual.role
			});
			let isCurrentUser = !!member.currentUser || Number(user.id) === Number(this._state.currentUserID);
			let rowBusy = this._state.busy && Number(this._state.busyUserID) === Number(user.id);
			row.toggleClass('is-current-user', isCurrentUser).toggleClass('is-busy', rowBusy);

			let personCell = $('<td class="project-users-member-person"></td>');
			let personLayout = $('<div class="project-users-member-person-layout"></div>');
			let avatar = $('<span class="project-users-member-avatar" aria-hidden="true"></span>')
				.addClass(roleVisual.avatarClass)
				.append($('<i class="fas"></i>').addClass(roleVisual.iconClass));
			let identity = $('<span class="project-users-member-identity"></span>');
			let nameLine = $('<span class="project-users-member-name"></span>').text(this._getUserName(user));
			if ( isCurrentUser ) nameLine.append($('<span class="project-users-self-badge"></span>').text(t('projectUsers.self')));
			identity.append(nameLine, $('<span class="project-users-member-username"></span>').text('@'+String(user.userName || '')));
			personLayout.append(avatar, identity);
			personCell.append(personLayout);

			let roleCell = $('<td class="project-users-member-role"></td>');
			let roleLabel = $('<label class="visually-hidden"></label>').attr('for', 'project-users-role-'+String(user.id)).text(
				t('projectUsers.role.forUser', {user: this._getUserDisplayText(user)})
			);
			let roleLayout = $('<div class="project-users-member-role-layout"></div>');
			let roleSelect = $('<select class="form-select form-select-sm project-users-role-select"></select>').attr('id', 'project-users-role-'+String(user.id));
			this._appendRoleOptions(roleSelect, member.role);
			roleSelect.prop('disabled', this._state.busy || !this._state.canManage || isCurrentUser);
			if ( isCurrentUser ) roleSelect.attr('title', t('projectUsers.self.protected'));
			roleSelect.on('change', () => {
				void Promise.resolve(this.emitIntent('project-users:role', {userID: user.id, role: roleSelect.val()}));
			});
			roleLayout.append(roleLabel, roleSelect);
			roleCell.append(roleLayout);

			let actionCell = $('<td class="project-users-member-action"></td>');
			let remove = $('<button type="button" class="btn btn-sm btn-outline-danger project-users-remove-button"><i class="fas fa-user-minus" aria-hidden="true"></i><span></span></button>');
			remove.find('span').text(t('projectUsers.remove'));
			remove.prop('disabled', this._state.busy || !this._state.canManage || isCurrentUser);
			remove.attr('aria-label', t('projectUsers.remove.forUser', {user: this._getUserDisplayText(user)}));
			if ( isCurrentUser ) remove.attr('title', t('projectUsers.self.protected'));
			remove.on('click', () => void Promise.resolve(this.emitIntent('project-users:remove', {userID: user.id})));
			actionCell.append(remove);

			row.append(personCell, roleCell, actionCell);
			this._ui.memberBody.append(row);
		}
	}

	_handleSearchKeyDown(event) {
		let candidates = Array.isArray(this._state.search.candidates) ? this._state.search.candidates : [];
		if ( event.key === 'Escape' ) {
			this._candidatePopupDismissed = true;
			this._activeCandidateIndex = -1;
			this._renderCandidateSearch();
			return;
		}
		if ( candidates.length === 0 || !['ArrowDown', 'ArrowUp', 'Enter'].includes(event.key) ) return;
		if ( event.key === 'Enter' ) {
			if ( this._activeCandidateIndex >= 0 && candidates[this._activeCandidateIndex] ) {
				event.preventDefault();
				this._selectCandidate(candidates[this._activeCandidateIndex]);
			}
			return;
		}

		event.preventDefault();
		this._candidatePopupDismissed = false;
		let delta = event.key === 'ArrowDown' ? 1 : -1;
		if ( this._activeCandidateIndex < 0 ) this._activeCandidateIndex = delta > 0 ? 0 : candidates.length - 1;
		else this._activeCandidateIndex = (this._activeCandidateIndex + delta + candidates.length) % candidates.length;
		this._renderCandidateSearch();
	}

	_selectCandidate(user) {
		if ( !user ) return;
		this._state.search.selectedUserID = Number(user.id);
		this._activeCandidateIndex = -1;
		this._candidatePopupDismissed = true;
		this._ui.searchInput.val(this._getUserDisplayText(user));
		this._renderCandidateSearch();
		this._ui.addRole.trigger('focus');
	}

	_appendRoleOptions(select, selectedRole='USER') {
		select.empty();
		for ( let role of ['ADMIN', 'USER', 'GUEST'] ) {
			select.append($('<option></option>').attr('value', role).prop('selected', role === selectedRole).text(t('projectUsers.role.'+role.toLowerCase())));
		}
	}

	_getStatusText() {
		if ( !this._state.project ) return t('projectUsers.status.noProject');
		if ( this._state.busy ) return this._state.busyMessageKey ? t(this._state.busyMessageKey) : t('projectUsers.status.loading');
		if ( this._state.loadFailed ) return t('projectUsers.status.loadFailed');
		if ( !this._state.canManage ) return t('projectUsers.status.noPermission');
		return tp('projectUsers.status.ready', this._state.members.length);
	}

	_getUserName(user) {
		let lastName = typeof user.lastName === 'string' ? user.lastName.trim() : '';
		let firstName = typeof user.firstName === 'string' ? user.firstName.trim() : '';
		if ( lastName && firstName ) return firstName+' '+lastName;
		if ( lastName || firstName ) return lastName || firstName;
		return String(user.userName || t('projectUsers.userFallback', {id: String(user.id || '')}));
	}

	_getUserDisplayText(user) {
		let name = this._getUserName(user);
		let userName = typeof user.userName === 'string' ? user.userName.trim() : '';
		return userName && name !== userName ? name+' (@'+userName+')' : name;
	}

	_getMemberRoleVisual(role) {
		switch (String(role || '').trim().toUpperCase()) {
		case 'ADMIN':
			return {role: 'ADMIN', avatarClass: 'role-admin', iconClass: 'fa-user-shield'};
		case 'GUEST':
			return {role: 'GUEST', avatarClass: 'role-guest', iconClass: 'fa-user-tag'};
		case 'USER':
			return {role: 'USER', avatarClass: 'role-user', iconClass: 'fa-user'};
		default:
			return {role: 'UNKNOWN', avatarClass: 'role-unknown', iconClass: 'fa-user'};
		}
	}

	updateLanguage() {
		this.title = t('projectUsers.viewTitle');
		this._ui.refreshButton.find('span').text(t('projectUsers.refresh'));
		this._ui.refreshButton.attr('aria-label', t('projectUsers.refresh'));
		this._ui.addSection.find('.project-users-add-title').text(t('projectUsers.add.title'));
		this._ui.addSection.find('.project-users-add-help').text(t('projectUsers.add.help'));
		this._ui.addSection.find('.project-users-privacy-badge span').text(t('projectUsers.privacy.badge'));
		this._ui.addSection.find('label[for="project-users-candidate-search"]').text(t('projectUsers.search.label'));
		this._ui.searchInput.attr('placeholder', t('projectUsers.search.placeholder')).attr('aria-label', t('projectUsers.search.label'));
		this._ui.addSection.find('label[for="project-users-add-role"]').text(t('projectUsers.add.role'));
		this._appendRoleOptions(this._ui.addRole, String(this._ui.addRole.val() || 'USER'));
		this._ui.addButton.find('span').text(t('projectUsers.add.action'));
		this._ui.membersSection.find('.project-users-members-title').text(t('projectUsers.members.title'));
		this._ui.membersSection.find('.project-users-members-help').text(t('projectUsers.members.help'));
		this._ui.membersSection.find('.project-users-column-person').text(t('projectUsers.column.person'));
		this._ui.membersSection.find('.project-users-column-role').text(t('projectUsers.column.role'));
		this._ui.membersSection.find('.project-users-column-action').text(t('projectUsers.column.action'));
		this.updateUI();
	}
}
