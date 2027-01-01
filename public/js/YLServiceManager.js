import YLUser from './model/YLUser.js';
import YLBase from './model/YLBase.js';
import YLText from './model/YLText.js';
import YLGroup from './model/YLGroup.js';
import YLObject from './model/YLObject.js';
import YLView from './model/YLView.js';
import YLInscription from './model/YLInscription.js';
import YLLayer from './model/YLLayer.js';
import YLLightTable from './model/YLLightTable.js';
import YLURL from './model/YLURL.js';
import YLQuickInfo from './model/YLQuickInfo.js';
import YLProject from './model/YLProject.js';
import YLLanguage from './model/YLLanguage.js';
import YLProjectMetadata from './model/YLProjectMetadata.js';
import YLPreference from './model/YLPreference.js';
import YLFlexMetadataTemplate from './model/YLFlexMetadataTemplate.js';
import YLFlexMetadataSet from './model/YLFlexMetadataSet.js';
import YLFlexMetadataRecord from './model/YLFlexMetadataRecord.js';
import AuthenticationRequestGuard from './util/AuthenticationRequestGuard.js';
import {normalizeAuthenticationFailure} from './util/AuthenticationFeedback.js';
import MetadataHelper from './util/MetadataHelper.js';
import {extractLightTableRootMetadata} from './lighttable/YLLightTableXML.js';
import {normalizeLegacyBaseReference} from './util/LegacyBaseReference.js';
import LegacyNotificationConnection from './util/LegacyNotificationConnection.js';
import {createPasskey, isPasskeyCancellation, isPasskeySupported, requestPasskey} from './util/PasskeyClient.js';

const BROWSER_SESSION_HEARTBEAT_MS = 10 * 60 * 1000;

/**
 *
 * @author Jens-Martin Loebel <loebel@bitgilde.de>
 *
 * Implements a Yenda REST to HI bridge for the HyperImage web client
 * v3.0.x
 */
export default class YLServiceManager {

	constructor (serverURL) {
		const minimumVersionID = '0.6.0';

		this._minimumVersionID = minimumVersionID;
		this._state = 0;
		this._thumbnailCache = new Map();
		this._project = null;
		this._projectColors = [];
		this._projectPolygons = [];
		this._projects = null;
		this._projectRoles = new Map();
		this._role = null;
		this._systemUsers = null;
		this._projectUsers = new Map();
		this._projectUserRoles = new Map();
		this._curUser = null;
		this._username = '';
		this._password = '';
		this._browserSessionActive = false;
		this._browserSessionCSRFToken = '';
		this._browserNotificationToken = '';
		this._pendingMfaChallenge = null;
		this._pendingMfaContext = null;
		this._logoutPromise = null;
		this._lastAuthenticationFailure = null;
		this._reauthenticationRequired = false;
		this._reauthenticationUsername = '';
		this._authenticationRecoveryHandler = null;
		this._browserSessionHeartbeatTimer = null;
		this._browserSessionRefreshPromise = null;
		this._authenticationRequestGuard = new AuthenticationRequestGuard((failure) => this._handleProtectedAuthenticationFailure(failure));
		if ( typeof jQuery !== 'undefined' ) this._authenticationRequestGuard.install(jQuery);
		if ( typeof document !== 'undefined' && typeof document.addEventListener === 'function' ) {
			document.addEventListener('visibilitychange', () => {
				if ( document.visibilityState === 'visible' && this._browserSessionActive ) void this._refreshBrowserSession();
			});
		}
		this._notificationConnection = null;
		this._importGroup = null;
		this._trashGroup = null;

		this.IN_PROJECT = 2;

		if ( !serverURL.endsWith('/') ) serverURL = serverURL + "/";
		this._browserSessionURL = serverURL + 'api/browser/session';
		this._accountRecoveryURL = serverURL + 'api/browser/account-recovery';
		this._browserMfaURL = serverURL + 'api/browser/mfa';
		this._browserPasskeyURL = serverURL + 'api/browser/passkeys';
		this._publicationEditorURL = serverURL + 'api/editor/projects/';
		this._researchAssistanceURL = serverURL + 'api/editor/assistance/projects/';
		this._researchAssistanceConfigurations = new Map();
		this._serverURL = serverURL + 'api/legacy/';

		// set up notification service
		this._notificationURL = this._buildNotificationUrl();

		let versionID = this.getVersionID();

		console.log("Server Version: " + versionID);
		if ( versionID < this._minimumVersionID ) {
			console.log("FATAL ERROR: Server Yenda Legacy HI-WebService Version outdated!\n\nReported: " + versionID + "\nNeeded: " + minimumVersionID);
		}


	}

	throwError(msg) {
		console.log("STATE ERROR: current="+this._state);
	}

	_asBooleanResponse(data) {
		return data === true || data === 'true' || data === 1 || data === '1' || data === '';
	}

	_normalizeNumericResponse(data, fallback = 0) {
		let numeric = Number(data);
		return Number.isFinite(numeric) ? numeric : fallback;
	}

	_normalizeNumericIDList(values = []) {
		if ( !Array.isArray(values) ) return [];

		let normalized = [];
		for ( let entry of values ) {
			let candidate = null;
			if ( entry != null && entry !== '' ) {
				let numericEntry = Number(entry);
				if ( Number.isFinite(numericEntry) ) candidate = numericEntry;
				else if ( typeof entry === 'object' ) {
					if ( Number.isFinite(Number(entry.id)) ) candidate = Number(entry.id);
					else {
						for ( let value of Object.values(entry) ) {
							let numericValue = Number(value);
							if ( Number.isFinite(numericValue) ) {
								candidate = numericValue;
								break;
							}
						}
					}
				}
			}

			if ( Number.isFinite(candidate) && normalized.indexOf(candidate) < 0 ) normalized.push(candidate);
		}

		return normalized;
	}

	_buildLegacyUrl(path = '') {
		let base = this._serverURL || '/api/legacy/';
		let suffix = String(path || '');
		if ( !base.endsWith('/') && suffix.length > 0 && !suffix.startsWith('/') ) base += '/';

		if ( /^https?:\/\//i.test(base) ) return base + suffix;
		if ( base.startsWith('//') ) {
			let protocol = (typeof window !== 'undefined' && window.location && window.location.protocol)
				? window.location.protocol
				: 'http:';
			return protocol + base + suffix;
		}
		if ( !base.startsWith('/') ) {
			let looksLikeHost = /^(localhost|127\.0\.0\.1)(:\d+)?\//i.test(base)
				|| /^[^/]+\.[^/]+\//.test(base);
			if ( looksLikeHost ) {
				let protocol = (typeof window !== 'undefined' && window.location && window.location.protocol)
					? window.location.protocol
					: 'http:';
				return protocol + '//' + base + suffix;
			}
			base = '/' + base;
		}

		return base + suffix;
	}

	/**
	 * Public base URL contract for browser features that need to construct a
	 * legacy API or project URI without depending on manager internals.
	 */
	getLegacyAPIBaseURL() {
		return this._buildLegacyUrl('');
	}

	_buildNotificationUrl() {
		let normalized = String(this._buildLegacyUrl('notification') || '');
		if ( /^https?:\/\//i.test(normalized) ) return normalized.replace(/^http/i, 'ws');
		if ( normalized.startsWith('//') ) {
			let protocol = (typeof window !== 'undefined' && window.location && window.location.protocol === 'http:') ? 'ws:' : 'wss:';
			return protocol + normalized;
		}
		let basePath = normalized;
		if ( !basePath.startsWith('/') ) basePath = '/' + basePath;
		let protocol = (typeof window !== 'undefined' && window.location && window.location.protocol === 'http:') ? 'ws:' : 'wss:';
		let host = (typeof window !== 'undefined' && window.location && window.location.host) ? window.location.host : 'localhost';
		return protocol + '//' + host + basePath;
	}

	_normalizePublicationExportUUIDs(values = []) {
		if ( !Array.isArray(values) ) return [];
		let uuids = [];
		for ( let value of values ) {
			if ( typeof value !== 'string' ) continue;
			let uuid = value.trim();
			if ( uuid.length === 0 || uuids.indexOf(uuid) >= 0 ) continue;
			uuids.push(uuid);
		}
		return uuids;
	}

	_normalizePeTALExportAssetPath(path = '') {
		let normalized = (typeof path === 'string') ? path.trim().replace(/\\+/g, '/') : '';
		while ( normalized.startsWith('/') ) normalized = normalized.substring(1);
		if ( normalized.length === 0 ) return '';

		let segments = [];
		for ( let segment of normalized.split('/') ) {
			segment = (typeof segment === 'string') ? segment.trim() : '';
			if ( segment.length === 0 || segment === '.' ) continue;
			if ( segment === '..' ) return '';
			segments.push(segment);
		}

		normalized = segments.join('/');
		return normalized.startsWith('img/') ? normalized : '';
	}

	_normalizePeTALExportImageEntries(values = []) {
		if ( !Array.isArray(values) ) return [];

		let entries = [];
		let seen = new Set();
		for ( let value of values ) {
			let baseID = Number(value && value.baseID);
			let path = this._normalizePeTALExportAssetPath(value && value.path);
			if ( !Number.isFinite(baseID) || baseID <= 0 || path.length === 0 ) continue;
			let dedupeKey = baseID + '::' + path;
			if ( seen.has(dedupeKey) ) continue;
			seen.add(dedupeKey);
			entries.push({baseID: baseID, path: path});
		}

		return entries;
	}

	_extractDownloadFilename(jqXHR, fallback = 'download.bin') {
		if ( !jqXHR || typeof jqXHR.getResponseHeader !== 'function' ) return fallback;
		let disposition = jqXHR.getResponseHeader('Content-Disposition');
		if ( typeof disposition !== 'string' || disposition.length === 0 ) return fallback;

		let utf8Match = disposition.match(/filename\*=UTF-8''([^;]+)/i);
		if ( utf8Match && utf8Match[1] ) {
			try {
				return decodeURIComponent(utf8Match[1]);
			} catch (error) {
				return utf8Match[1];
			}
		}

		let plainMatch = disposition.match(/filename="?([^";]+)"?/i);
		if ( plainMatch && plainMatch[1] ) return plainMatch[1];
		return fallback;
	}

	_buildPublicationExportGroupEntry(group, defaultLanguageID) {
		if ( !(group instanceof YLGroup) || typeof group.uuid !== 'string' || group.uuid.length === 0 ) return null;
		let record = MetadataHelper.getDefaultMetadataRecord(group, defaultLanguageID);
		let title = MetadataHelper.findValue('HIBase', 'title', record);
		if ( typeof title !== 'string' || title.trim().length === 0 ) {
			for ( let metadataRecord of (group.metadata || []) ) {
				title = MetadataHelper.findValue('HIBase', 'title', metadataRecord);
				if ( typeof title === 'string' && title.trim().length > 0 ) break;
			}
		}

		let label = (typeof title === 'string' && title.trim().length > 0) ? title.trim() : group.uuid;
		let typeLabel = (group.type === 'import') ? 'Importgruppe' : 'Gruppe';
		return {
			id: group.id,
			uuid: group.uuid,
			type: 'YLGroup',
			label: label,
			detail: typeLabel + ' G' + group.id,
			groupType: group.type
		};
	}

	_addPublicationExportContentEntry(targetMap, info, typeLabel) {
		if ( !(targetMap instanceof Map) || !info || typeof info.uuid !== 'string' || info.uuid.length === 0 ) return;
		if ( targetMap.has(info.uuid) ) return;
		let label = (typeof info.title === 'string' && info.title.trim().length > 0) ? info.title.trim() : info.uuid;
		targetMap.set(info.uuid, {
			id: Number.isFinite(info.baseID) ? info.baseID : null,
			uuid: info.uuid,
			type: info.type,
			label: label,
			detail: Number.isFinite(info.baseID) ? typeLabel + ' ' + info.baseID : typeLabel
		});
	}

	_comparePublicationExportEntries(left, right) {
		let leftLabel = left && typeof left.label === 'string' ? left.label : '';
		let rightLabel = right && typeof right.label === 'string' ? right.label : '';
		let labelComparison = leftLabel.localeCompare(rightLabel, 'de', {sensitivity: 'base'});
		if ( labelComparison !== 0 ) return labelComparison;
		let leftID = left && Number.isFinite(left.id) ? left.id : Number.MAX_SAFE_INTEGER;
		let rightID = right && Number.isFinite(right.id) ? right.id : Number.MAX_SAFE_INTEGER;
		return leftID - rightID;
	}

	get credentials() {
		return btoa(this._username + ":" + this._password);
	}

	get notificationCredentials() {
		if ( this._browserSessionActive && this._browserNotificationToken ) {
			return 'session:' + this._browserNotificationToken;
		}
		return this._username + ":" + this._password;
	}

	requestHeaders() {
		if ( this._browserSessionActive && this._browserSessionCSRFToken ) {
			return {'X-Yenda-CSRF-Token': this._browserSessionCSRFToken};
		}
		if ( this._username || this._password ) {
			return {'Authorization': 'Basic ' + this.credentials};
		}
		return {};
	}

	isBrowserSessionActive() {
		return this._browserSessionActive === true;
	}

	get importGroup() {
		return this._importGroup;
	}

	get trashGroup() {
		return this._trashGroup;
	}

	get state() {
		return this._state;
	}

	// ---------------------------------------------------------
	// Notification Service
	// ---------------------------------------------------------

	get notificationSocket() {
		return this._notificationConnection?.socket || null;
	}

	receiveNotification(notificationEvent) {
		try {
			let notification = JSON.parse(notificationEvent.data);
			YLEditor.gui.dispatchNotification(notification);
		} catch(e) { }
	}

	sendNotification(type, projectID=0, data=null) {
		if ( !this._notificationConnection ) this._notificationConnection = new LegacyNotificationConnection({
			url: this._notificationURL,
			credentials: () => {
				if ( this._state < 2 || this._reauthenticationRequired || !(this._project instanceof YLProject) ) return null;
				if ( this._browserSessionActive ) return this._browserNotificationToken ? this.notificationCredentials : null;
				return this._username ? this.notificationCredentials : null;
			},
			receive: event => this.receiveNotification(event)
		});
		return this._notificationConnection.send(type, projectID, data);
	}

	// ---------------------------------------------------------

	getVersionID() {
		let versionID = 'ERROR';
		jQuery.ajax({
			async: false,
			url:this._serverURL+"getVersionID",
			type:"GET",
		}).done(function(data) {
			versionID = data;
		})
		.fail(function(e) {
			console.log( "error", e );
		});

		return versionID;
	}

	// ---------------------------------------------------------

	_ajaxResult(options) {
		return new Promise(function(resolve) {
			jQuery.ajax(options).done(function(data, textStatus, request) {
				resolve({ok: true, data, request});
			}).fail(function(error) {
				resolve({ok: false, error});
			});
		});
	}

	/**
	 * Closed, browser-session-only transport for the private Publication editor.
	 * It intentionally never falls back to the legacy Basic credentials used by
	 * old Java-compatible routes.
	 */
	async publicationEditorRequest(projectID, path='', {method='GET', payload=null, query=null}={}) {
		return this.projectEditorRequest(projectID, 'publications' + String(path || ''), {method, payload, query});
	}

	/** Session/CSRF-only transport for additive Project editor capabilities. */
	async projectEditorRequest(projectID, path='', {method='GET', payload=null, query=null}={}) {
		let normalizedProjectID = Number(projectID && projectID.id != null ? projectID.id : projectID);
		if ( !this._browserSessionActive || !Number.isInteger(normalizedProjectID) || normalizedProjectID < 1 ) {
			let error = new Error('publication_editor_browser_session_required');
			error.reason = 'browser_session_required';
			throw error;
		}
		let normalizedMethod = String(method || 'GET').toUpperCase();
		let normalizedPath = String(path || '').replace(/^\/+/, '');
		let url = this._publicationEditorURL + normalizedProjectID + '/' + normalizedPath;
		if ( query && typeof query === 'object' ) {
			let params = new URLSearchParams();
			for ( let [key, value] of Object.entries(query) ) {
				if ( value == null || value === '' ) continue;
				params.set(key, String(value));
			}
			let encoded = params.toString();
			if ( encoded ) url += '?' + encoded;
		}
		let options = {url, type: normalizedMethod, cache: false, dataType: 'json'};
		if ( !['GET', 'HEAD', 'OPTIONS'].includes(normalizedMethod) ) {
			if ( !this._browserSessionCSRFToken ) {
				let error = new Error('publication_editor_csrf_required');
				error.reason = 'csrf_validation_failed';
				throw error;
			}
			options.contentType = 'application/json; charset=utf-8';
			options.headers = {'X-Yenda-CSRF-Token': this._browserSessionCSRFToken};
			options.data = JSON.stringify(payload == null ? {} : payload);
		}
		let result = await this._ajaxResult(options);
		if ( result.ok ) return result.data;
		let error = result.error || new Error('publication_editor_request_failed');
		let response = error.responseJSON;
		if ( response && typeof response === 'object' ) {
			error.reason = response.error || 'publication_editor_request_failed';
			error.submittedDraftVersion = response.submittedDraftVersion;
			error.currentDraftVersion = response.currentDraftVersion;
			error.currentVersion = response.currentVersion;
		}
		throw error;
	}

	/** Session/CSRF-only transport for the private bounded assistance API. */
	async researchAssistanceRequest(projectID, path='', {method='GET', payload=null}={}) {
		let normalizedProjectID = Number(projectID && projectID.id != null ? projectID.id : projectID);
		if ( !this._browserSessionActive || !Number.isInteger(normalizedProjectID) || normalizedProjectID < 1 ) {
			let error = new Error('research_assistance_browser_session_required');
			error.reason = 'browser_session_required';
			throw error;
		}
		let normalizedMethod = String(method || 'GET').toUpperCase();
		let normalizedPath = String(path || '').replace(/^\/+/, '');
		let options = {
			url: this._researchAssistanceURL + normalizedProjectID + '/' + normalizedPath,
			type: normalizedMethod,
			cache: false,
			dataType: 'json',
			headers: this.requestHeaders()
		};
		if ( !['GET', 'HEAD', 'OPTIONS'].includes(normalizedMethod) ) {
			options.contentType = 'application/json; charset=utf-8';
			options.data = JSON.stringify(payload == null ? {} : payload);
		}
		let result = await this._ajaxResult(options);
		if ( result.ok ) return result.data;
		let error = result.error || new Error('research_assistance_request_failed');
		if ( error.responseJSON && typeof error.responseJSON === 'object' ) error.reason = error.responseJSON.error || 'research_assistance_request_failed';
		throw error;
	}

	_publishResearchAssistanceConfiguration(project, configuration) {
		let projectID = Number(project && project.id != null ? project.id : project);
		if (!Number.isInteger(projectID) || projectID < 1 || !configuration || typeof configuration !== 'object') return configuration;
		this._researchAssistanceConfigurations.set(projectID, configuration);
		if (typeof document !== 'undefined' && typeof CustomEvent === 'function') {
			document.dispatchEvent(new CustomEvent('yenda:research-assistance-configuration', {detail: {projectID, configuration}}));
		}
		return configuration;
	}

	async getResearchAssistanceConfiguration(project) {
		let configuration = await this.researchAssistanceRequest(project, 'configuration');
		return this._publishResearchAssistanceConfiguration(project, configuration);
	}

	async configureResearchAssistance(project, enabled) {
		let configuration = await this.researchAssistanceRequest(project, 'configuration', {method: 'PATCH', payload: {enabled: enabled === true}});
		return this._publishResearchAssistanceConfiguration(project, configuration);
	}

	registerPolygonSuggestion(project, payload) {
		return this.researchAssistanceRequest(project, 'polygon-suggestions', {method: 'POST', payload});
	}

	adoptPolygonSuggestion(project, suggestionID, finalValue, adoptionToken=null) {
		let payload = {finalValue};
		if ( adoptionToken ) payload.adoptionToken = adoptionToken;
		return this.researchAssistanceRequest(project, 'suggestions/' + encodeURIComponent(suggestionID) + '/adoption', {method: 'POST', payload});
	}

	rejectPolygonSuggestion(project, suggestionID, reason='user_rejected') {
		return this.researchAssistanceRequest(project, 'suggestions/' + encodeURIComponent(suggestionID) + '/rejection', {method: 'POST', payload: {reason}});
	}

	getPolygonSuggestionStatus(project, suggestionID) {
		return this.researchAssistanceRequest(project, 'suggestions/' + encodeURIComponent(suggestionID));
	}

	getTranscriptionAssistanceConfiguration(project) {
		return this.researchAssistanceRequest(project, 'transcription-configuration').then((configuration) => this._publishTranscriptionAssistanceConfiguration(project, configuration));
	}

	configureTranscriptionAssistance(project, enabled) {
		return this.researchAssistanceRequest(project, 'transcription-configuration', {method: 'PATCH', payload: {enabled: enabled === true}}).then((configuration) => this._publishTranscriptionAssistanceConfiguration(project, configuration));
	}

	getMetadataAssistanceConfiguration(project) {
		return this.researchAssistanceRequest(project, 'metadata-configuration').then((configuration) => this._publishMetadataAssistanceConfiguration(project, configuration));
	}

	configureMetadataAssistance(project, enabled) {
		return this.researchAssistanceRequest(project, 'metadata-configuration', {method: 'PATCH', payload: {enabled: enabled === true}}).then((configuration) => this._publishMetadataAssistanceConfiguration(project, configuration));
	}

	_publishMetadataAssistanceConfiguration(project, configuration) {
		let projectID = Number(project && project.id != null ? project.id : project);
		if (Number.isInteger(projectID) && projectID > 0 && configuration && typeof document !== 'undefined' && typeof CustomEvent === 'function') {
			document.dispatchEvent(new CustomEvent('yenda:research-assistance-metadata-configuration', {detail:{projectID, configuration}}));
		}
		return configuration;
	}

	requestMetadataValueSuggestion(project, payload) {
		return this.researchAssistanceRequest(project, 'metadata-value-suggestions', {method:'POST', payload});
	}

	adoptMetadataValueSuggestion(project, suggestionID, reviewedValue, finalValue, mode, adoptionToken=null) {
		let payload={reviewedValue,finalValue,mode};
		if (adoptionToken) payload.adoptionToken=adoptionToken;
		return this.researchAssistanceRequest(project, 'suggestions/' + encodeURIComponent(suggestionID) + '/metadata-adoption', {method:'POST', payload});
	}

	rejectMetadataValueSuggestion(project, suggestionID, reason='user_rejected') {
		return this.researchAssistanceRequest(project, 'suggestions/' + encodeURIComponent(suggestionID) + '/rejection', {method:'POST', payload:{reason}});
	}

	_publishTranscriptionAssistanceConfiguration(project, configuration) {
		let projectID = Number(project && project.id != null ? project.id : project);
		if (Number.isInteger(projectID) && projectID > 0 && configuration && typeof document !== 'undefined' && typeof CustomEvent === 'function') {
			document.dispatchEvent(new CustomEvent('yenda:research-assistance-transcription-configuration', {detail:{projectID, configuration}}));
		}
		return configuration;
	}

	requestTranscriptionSuggestion(project, payload) {
		return this.researchAssistanceRequest(project, 'transcription-jobs', {method: 'POST', payload});
	}

	getTranscriptionSuggestionStatus(project, suggestionID) {
		return this.researchAssistanceRequest(project, 'suggestions/' + encodeURIComponent(suggestionID));
	}

	adoptTranscriptionSuggestion(project, suggestionID, reviewedText, finalValue, mode, adoptionToken=null) {
		let payload = {reviewedText, finalValue, mode};
		if (adoptionToken) payload.adoptionToken = adoptionToken;
		return this.researchAssistanceRequest(project, 'suggestions/' + encodeURIComponent(suggestionID) + '/transcription-adoption', {method: 'POST', payload});
	}

	cancelTranscriptionSuggestion(project, suggestionID) {
		return this.researchAssistanceRequest(project, 'suggestions/' + encodeURIComponent(suggestionID) + '/cancellation', {method: 'POST', payload: {}});
	}

	getPublicationAuthorityMappings(project) {
		return this.projectEditorRequest(project, 'authority-mappings');
	}

	updatePublicationAuthorityMappings(project, expectedVersion, mappings) {
		return this.projectEditorRequest(project, 'authority-mappings', {
			method: 'PUT', payload: {expectedVersion, mappings}
		});
	}

	listPublicationDrafts(project, includeDiscarded=false) {
		return this.publicationEditorRequest(project, '', {query: {includeDiscarded: includeDiscarded ? 1 : null}});
	}

	createPublicationDraft(project, label) {
		return this.publicationEditorRequest(project, '', {method: 'POST', payload: {label}});
	}

	getPublicationDraft(project, publicationUuid) {
		return this.publicationEditorRequest(project, '/' + encodeURIComponent(publicationUuid));
	}

	mutatePublicationDraft(project, publicationUuid, suffix, method, payload) {
		return this.publicationEditorRequest(project, '/' + encodeURIComponent(publicationUuid) + suffix, {method, payload});
	}

	_isBrowserSessionEndpointUnavailable(error) {
		let status = Number(error && error.status);
		return status === 404 || status === 405 || status === 501;
	}

	_applyBrowserSessionPayload(payload, fallbackUsername='') {
		if ( !payload || payload.authenticated !== true || !payload.user
			|| typeof payload.csrfToken !== 'string' || payload.csrfToken.length === 0
			|| typeof payload.notificationToken !== 'string' || payload.notificationToken.length === 0
		) return null;

		let user = new YLUser(payload.user);
		let previousNotificationToken = this._browserNotificationToken;
		this._browserSessionActive = true;
		this._browserSessionCSRFToken = payload.csrfToken;
		this._browserNotificationToken = payload.notificationToken;
		this._username = (typeof user.userName === 'string' && user.userName.length > 0) ? user.userName : fallbackUsername;
		this._password = '';
		this._scheduleBrowserSessionHeartbeat();
		if ( previousNotificationToken && previousNotificationToken !== this._browserNotificationToken ) {
			this._reconnectNotificationSocket();
		}
		return user;
	}

	_clearBrowserSessionCredentials() {
		this._stopBrowserSessionHeartbeat();
		this._browserSessionActive = false;
		this._browserSessionCSRFToken = '';
		this._browserNotificationToken = '';
	}

	_stopBrowserSessionHeartbeat() {
		if ( this._browserSessionHeartbeatTimer != null && typeof window !== 'undefined' ) {
			window.clearTimeout(this._browserSessionHeartbeatTimer);
		}
		this._browserSessionHeartbeatTimer = null;
	}

	_scheduleBrowserSessionHeartbeat() {
		this._stopBrowserSessionHeartbeat();
		if ( !this._browserSessionActive || typeof window === 'undefined' || typeof window.setTimeout !== 'function' ) return;
		this._browserSessionHeartbeatTimer = window.setTimeout(() => {
			this._browserSessionHeartbeatTimer = null;
			void this._refreshBrowserSession();
		}, BROWSER_SESSION_HEARTBEAT_MS);
	}

	_reconnectNotificationSocket() {
		this._notificationConnection?.stop();
		if ( this._state >= 2 && !this._reauthenticationRequired && this._project instanceof YLProject ) {
			this.sendNotification('subscribe-project', this._project.id);
		}
	}

	async _refreshBrowserSession(authenticationFailure=null) {
		if ( !this._browserSessionActive || !this._browserSessionURL ) return false;
		if ( this._browserSessionRefreshPromise ) return this._browserSessionRefreshPromise;

		let operation = (async () => {
			let result = await this._ajaxResult({
				url: this._browserSessionURL,
				type: 'GET',
				cache: false,
				dataType: 'json'
			});
			if ( result.ok && result.data && result.data.authenticated === true ) {
				let user = this._applyBrowserSessionPayload(result.data, this._username);
				if ( user instanceof YLUser && (!(this._curUser instanceof YLUser) || this._curUser.id === user.id) ) {
					this._curUser = user;
					if ( this._authenticationRequestGuard ) this._authenticationRequestGuard.reset();
					return true;
				}
				this._requireReauthentication(authenticationFailure || {status: 401});
				return false;
			}

			let status = Number(result.error && result.error.status);
			if ( result.ok || status === 401 || status === 403 ) {
				this._requireReauthentication(authenticationFailure || result.error || {status: 401});
				return false;
			}

			// A deploy/reload or short connection outage must not discard valid local
			// session state. The failed operation can be retried after the guard opens.
			if ( this._authenticationRequestGuard ) this._authenticationRequestGuard.reset();
			this._scheduleBrowserSessionHeartbeat();
			if ( typeof console !== 'undefined' && typeof console.warn === 'function' ) {
				console.warn('Yenda browser session check was temporarily unavailable; keeping the active session.', result.error);
			}
			return false;
		})();
		this._browserSessionRefreshPromise = operation;
		try {
			return await operation;
		} finally {
			if ( this._browserSessionRefreshPromise === operation ) this._browserSessionRefreshPromise = null;
		}
	}

	_handleProtectedAuthenticationFailure(failure) {
		if ( this._browserSessionActive ) {
			void this._refreshBrowserSession(failure);
			return;
		}
		this._requireReauthentication(failure);
	}

	async _authenticateWithBrowserSession(username, password) {
		if ( typeof this._browserSessionURL !== 'string' || this._browserSessionURL.length === 0 ) {
			return {supported: false, user: null, failure: null};
		}

		let bootstrap = await this._ajaxResult({
			url: this._browserSessionURL,
			type: 'GET',
			cache: false,
			dataType: 'json'
		});
		if ( !bootstrap.ok ) {
			return this._isBrowserSessionEndpointUnavailable(bootstrap.error)
				? {supported: false, user: null, failure: null}
				: {supported: true, user: null, failure: normalizeAuthenticationFailure(bootstrap.error)};
		}
		if ( !bootstrap.data || typeof bootstrap.data.csrfToken !== 'string' || bootstrap.data.csrfToken.length === 0 ) {
			return {supported: true, user: null, failure: normalizeAuthenticationFailure({status: 500})};
		}
		this._browserSessionCSRFToken = bootstrap.data.csrfToken;

		let login = await this._ajaxResult({
			url: this._browserSessionURL,
			type: 'POST',
			contentType: 'application/json; charset=utf-8',
			dataType: 'json',
			data: JSON.stringify({username, password}),
			headers: {'X-Yenda-CSRF-Token': bootstrap.data.csrfToken}
		});
		if ( !login.ok ) {
			return {supported: true, user: null, failure: normalizeAuthenticationFailure(login.error)};
		}
		if ( login.data && login.data.mfaRequired === true
			&& typeof login.data.challengeId === 'string'
			&& typeof login.data.csrfToken === 'string'
		) {
			this._browserSessionCSRFToken = login.data.csrfToken;
			return {
				supported: true,
				user: null,
				failure: null,
				mfaChallenge: {
					challengeId: login.data.challengeId,
					expiresAt: Number(login.data.expiresAt) || 0,
					username: String(username || '')
				}
			};
		}

		try {
			let loginUser = this._applyBrowserSessionPayload(login.data, username);
			if ( !(loginUser instanceof YLUser) ) throw new Error('Invalid browser session login payload.');

			// Confirm that the rotated HttpOnly session is readable before callers
			// fan out into protected project requests. This also gives the server a
			// deterministic hand-off boundary on multi-worker production systems.
			let confirmation = await this._ajaxResult({
				url: this._browserSessionURL,
				type: 'GET',
				cache: false,
				dataType: 'json'
			});
			if ( !confirmation.ok || !confirmation.data || confirmation.data.authenticated !== true ) {
				this._clearBrowserSessionCredentials();
				return {
					supported: true,
					user: null,
					failure: normalizeAuthenticationFailure(confirmation.error || {status: 500})
				};
			}

			let confirmedUser = this._applyBrowserSessionPayload(confirmation.data, username);
			if ( !(confirmedUser instanceof YLUser) || confirmedUser.id !== loginUser.id ) {
				throw new Error('Browser session confirmation did not match the authenticated user.');
			}
			return {supported: true, user: confirmedUser, failure: null};
		} catch (error) {
			this._clearBrowserSessionCredentials();
			return {supported: true, user: null, failure: normalizeAuthenticationFailure({status: 500})};
		}
	}

	async _authenticateWithLegacyBasic(username, password) {
		this._username = username;
		this._password = password;
		let result = await this._ajaxResult({
			url: this._serverURL + 'authenticate',
			type: 'GET',
			contentType: 'application/json; charset=utf-8',
			dataType: 'json',
			headers: {'Authorization': 'Basic ' + this.credentials}
		});
		if ( !result.ok ) return {user: null, failure: normalizeAuthenticationFailure(result.error)};
		try {
			return {user: new YLUser(result.data.user), failure: null};
		} catch (error) {
			return {user: null, failure: normalizeAuthenticationFailure({status: 500})};
		}
	}

	async _authenticateCredentials(username, password) {
		this._clearBrowserSessionCredentials();
		this._username = '';
		this._password = '';
		let browserResult = await this._authenticateWithBrowserSession(username, password);
		if ( browserResult.supported ) return browserResult;
		let legacyResult = await this._authenticateWithLegacyBasic(username, password);
		return {supported: false, ...legacyResult};
	}

	async restoreBrowserSession() {
		if ( typeof this._browserSessionURL !== 'string' || this._browserSessionURL.length === 0 ) return false;
		let result = await this._ajaxResult({
			url: this._browserSessionURL,
			type: 'GET',
			cache: false,
			dataType: 'json'
		});
		if ( result.ok && result.data && typeof result.data.csrfToken === 'string' ) {
			this._browserSessionCSRFToken = result.data.csrfToken;
		}
		if ( !result.ok || !result.data || result.data.authenticated !== true ) return false;
		try {
			let user = this._applyBrowserSessionPayload(result.data);
			if ( !(user instanceof YLUser) ) return false;
			this._curUser = user;
			this._state = 1;
			this._lastAuthenticationFailure = null;
			this._reauthenticationRequired = false;
			this._reauthenticationUsername = '';
			if ( this._authenticationRequestGuard ) this._authenticationRequestGuard.reset();
			return true;
		} catch (error) {
			this._clearBrowserSessionCredentials();
			return false;
		}
	}

	async getPasskeyCapability() {
		if ( !isPasskeySupported() ) return {available: false, supported: false};
		let result = await this._ajaxResult({url: this._browserSessionURL, type: 'GET', cache: false, dataType: 'json'});
		if ( !result.ok || !result.data ) return {available: false, supported: true};
		if ( typeof result.data.csrfToken === 'string' ) this._browserSessionCSRFToken = result.data.csrfToken;
		return {available: result.data.passkeysAvailable === true, supported: true};
	}

	async _authenticateWithPasskey() {
		if ( !isPasskeySupported() ) return {user: null, failure: normalizeAuthenticationFailure({status: 501}), reason: 'unsupported'};
		let capability = await this.getPasskeyCapability();
		if ( !capability.available || !this._browserSessionCSRFToken ) {
			return {user: null, failure: normalizeAuthenticationFailure({status: 503}), reason: 'unavailable'};
		}
		let options = await this._ajaxResult({
			url: this._browserSessionURL + '/passkey/options', type: 'POST', dataType: 'json',
			contentType: 'application/json; charset=utf-8', data: '{}',
			headers: {'X-Yenda-CSRF-Token': this._browserSessionCSRFToken}
		});
		if ( !options.ok ) return {user: null, failure: normalizeAuthenticationFailure(options.error), reason: 'server'};
		let credential;
		try { credential = await requestPasskey(options.data.publicKey); }
		catch (error) {
			return isPasskeyCancellation(error)
				? {user: null, failure: null, reason: 'cancelled'}
				: {user: null, failure: normalizeAuthenticationFailure({status: 400}), reason: error && error.code === 'unsupported' ? 'unsupported' : 'browser'};
		}
		let login = await this._ajaxResult({
			url: this._browserSessionURL + '/passkey', type: 'POST', dataType: 'json',
			contentType: 'application/json; charset=utf-8',
			data: JSON.stringify({ceremonyId: options.data.ceremonyId, credential}),
			headers: {'X-Yenda-CSRF-Token': this._browserSessionCSRFToken}
		});
		if ( !login.ok ) return {user: null, failure: normalizeAuthenticationFailure(login.error), reason: 'invalid'};
		let loginUser = this._applyBrowserSessionPayload(login.data);
		if ( !(loginUser instanceof YLUser) ) {
			return {user: null, failure: normalizeAuthenticationFailure({status: 500}), reason: 'server'};
		}
		let confirmation = await this._ajaxResult({url: this._browserSessionURL, type: 'GET', cache: false, dataType: 'json'});
		if ( !confirmation.ok || !confirmation.data || confirmation.data.authenticated !== true ) {
			this._clearBrowserSessionCredentials();
			return {user: null, failure: normalizeAuthenticationFailure(confirmation.error || {status: 401}), reason: 'session'};
		}
		let user = this._applyBrowserSessionPayload(confirmation.data);
		if ( !(user instanceof YLUser) || user.id !== loginUser.id ) {
			this._clearBrowserSessionCredentials();
			return {user: null, failure: normalizeAuthenticationFailure({status: 401}), reason: 'session'};
		}
		return user instanceof YLUser
			? {user, failure: null, reason: ''}
			: {user: null, failure: normalizeAuthenticationFailure({status: 500}), reason: 'server'};
	}

	async loginWithPasskey() {
		this.cancelPendingMfaChallenge();
		this._lastAuthenticationFailure = null;
		this._reauthenticationRequired = false;
		this._reauthenticationUsername = '';
		if ( this._authenticationRequestGuard ) this._authenticationRequestGuard.reset();
		this._role = null;
		this._curUser = null;
		let result = await this._authenticateWithPasskey();
		if ( !(result.user instanceof YLUser) ) {
			this._lastAuthenticationFailure = result.failure;
			return {success: false, reason: result.reason};
		}
		this._curUser = result.user;
		this._state = 1;
		return {success: true, reason: ''};
	}

	async reauthenticateWithPasskey() {
		if ( !this._reauthenticationRequired ) return {success: false, resumed: false, reason: 'not_required'};
		let previousUser = this._curUser;
		let recoveryProject = this._project instanceof YLProject ? this._project : null;
		let result = await this._authenticateWithPasskey();
		if ( !(result.user instanceof YLUser) ) {
			this._lastAuthenticationFailure = result.failure;
			return {success: false, resumed: false, project: recoveryProject, reason: result.reason};
		}
		let resumed = previousUser instanceof YLUser && previousUser.id === result.user.id;
		if ( !resumed ) this._resetSessionState();
		this._curUser = result.user;
		if ( !resumed ) this._state = 1;
		this._lastAuthenticationFailure = null;
		this._reauthenticationRequired = false;
		this._reauthenticationUsername = '';
		if ( this._authenticationRequestGuard ) this._authenticationRequestGuard.reset();
		if ( resumed && recoveryProject instanceof YLProject ) this.sendNotification('subscribe-project', recoveryProject.id);
		return {success: true, resumed, project: resumed ? recoveryProject : null, reason: ''};
	}

	async getAccountRecoveryCapability() {
		if ( typeof this._accountRecoveryURL !== 'string' || this._accountRecoveryURL.length === 0 ) {
			return {available: false};
		}
		let result = await this._ajaxResult({
			url: this._accountRecoveryURL,
			type: 'GET',
			cache: false,
			dataType: 'json'
		});
		if ( !result.ok || !result.data ) return {available: false};
		if ( typeof result.data.csrfToken === 'string' && result.data.csrfToken.length > 0 ) {
			this._browserSessionCSRFToken = result.data.csrfToken;
		}
		return {
			available: result.data.available === true,
			expiresInSeconds: Number(result.data.expiresInSeconds) || 0,
			minimumPasswordLength: Number(result.data.minimumPasswordLength) || 6
		};
	}

	async _ensureAccountRecoveryCSRFToken() {
		if ( this._browserSessionCSRFToken ) return true;
		await this.getAccountRecoveryCapability();
		return this._browserSessionCSRFToken.length > 0;
	}

	async requestAccountRecovery(identifier) {
		if ( !(await this._ensureAccountRecoveryCSRFToken()) ) throw {status: 503};
		let result = await this._ajaxResult({
			url: this._accountRecoveryURL + '/request',
			type: 'POST',
			contentType: 'application/json; charset=utf-8',
			dataType: 'json',
			data: JSON.stringify({identifier: String(identifier || '').trim()}),
			headers: {'X-Yenda-CSRF-Token': this._browserSessionCSRFToken}
		});
		if ( !result.ok ) throw result.error;
		return result.data && result.data.status === 'accepted';
	}

	async resetAccountPassword(token, password) {
		if ( !(await this._ensureAccountRecoveryCSRFToken()) ) throw {status: 503};
		let result = await this._ajaxResult({
			url: this._accountRecoveryURL + '/reset',
			type: 'POST',
			contentType: 'application/json; charset=utf-8',
			dataType: 'json',
			data: JSON.stringify({token: String(token || ''), password: String(password || '')}),
			headers: {'X-Yenda-CSRF-Token': this._browserSessionCSRFToken}
		});
		if ( !result.ok ) throw result.error;
		return result.data && result.data.status === 'password_changed';
	}

	getAccountSecurityEvents() {
		if ( this._state < 1 || !this.isSysopUser() ) return Promise.reject(new Error('Sysop access required.'));
		let manager = this;
		return new Promise(function(resolve, reject) {
			jQuery.ajax({
				url: manager._serverURL + 'account-security/events',
				type: 'GET',
				dataType: 'json',
				headers: manager.requestHeaders()
			}).done(resolve).fail(reject);
		});
	}

	getAccountRecoveryStatuses() {
		if ( this._state < 1 || !this.isSysopUser() ) return Promise.reject(new Error('Sysop access required.'));
		let manager = this;
		return new Promise(function(resolve, reject) {
			jQuery.ajax({
				url: manager._serverURL + 'account-security/recovery',
				type: 'GET',
				dataType: 'json',
				headers: manager.requestHeaders()
			}).done(resolve).fail(reject);
		});
	}

	requestUserAccountRecovery(userID) {
		if ( this._state < 1 || !this.isSysopUser() ) return Promise.reject(new Error('Sysop access required.'));
		let manager = this;
		return new Promise(function(resolve, reject) {
			jQuery.ajax({
				url: manager._serverURL + 'account-security/recovery/' + encodeURIComponent(userID),
				type: 'POST',
				contentType: 'application/json; charset=utf-8',
				dataType: 'json',
				data: '{}',
				headers: manager.requestHeaders()
			}).done(resolve).fail(reject);
		});
	}

	async getBrowserMfaStatus() {
		if ( !this._browserSessionActive ) return {available: false, enabled: false, recoveryCodesRemaining: 0};
		let result = await this._ajaxResult({
			url: this._browserMfaURL,
			type: 'GET',
			cache: false,
			dataType: 'json',
			headers: this.requestHeaders()
		});
		if ( !result.ok ) throw result.error;
		return result.data;
	}

	async beginBrowserMfaEnrollment(password) {
		return this._browserMfaMutation('/enrollment', 'POST', {password: String(password || '')});
	}

	async confirmBrowserMfaEnrollment(enrollmentId, code) {
		return this._browserMfaMutation('/enrollment/confirm', 'POST', {
			enrollmentId: String(enrollmentId || ''),
			code: String(code || '').trim()
		});
	}

	async regenerateBrowserMfaRecoveryCodes(password, credential) {
		return this._browserMfaMutation('/recovery-codes', 'POST', {
			password: String(password || ''),
			credential: String(credential || '').trim()
		});
	}

	async disableBrowserMfa(password, credential) {
		return this._browserMfaMutation('', 'DELETE', {
			password: String(password || ''),
			credential: String(credential || '').trim()
		});
	}

	async _browserMfaMutation(path, method, payload) {
		if ( !this._browserSessionActive ) throw {status: 401};
		let result = await this._ajaxResult({
			url: this._browserMfaURL + path,
			type: method,
			contentType: 'application/json; charset=utf-8',
			dataType: 'json',
			data: JSON.stringify(payload),
			headers: this.requestHeaders()
		});
		if ( !result.ok ) throw result.error;
		if ( result.data && result.data.session ) this._applyRefreshedBrowserSession(result.data.session);
		return result.data;
	}

	async getBrowserPasskeyStatus() {
		if ( !this._browserSessionActive || !isPasskeySupported() ) return {available: false, credentials: []};
		let result = await this._ajaxResult({
			url: this._browserPasskeyURL,
			type: 'GET', cache: false, dataType: 'json', headers: this.requestHeaders()
		});
		if ( !result.ok ) throw result.error;
		return result.data;
	}

	async registerBrowserPasskey(name, password) {
		if ( !this._browserSessionActive || !isPasskeySupported() ) throw {status: 503};
		let options = await this._browserPasskeyMutation('/registration/options', 'POST', {
			name: String(name || '').trim(), password: String(password || '')
		});
		let credential;
		try { credential = await createPasskey(options.publicKey); }
		catch (error) {
			if ( isPasskeyCancellation(error) ) throw {passkeyCancelled: true};
			throw error;
		}
		return this._browserPasskeyMutation('/registration', 'POST', {
			ceremonyId: options.ceremonyId, credential
		});
	}

	async removeBrowserPasskey(credentialId, password) {
		return this._browserPasskeyMutation('/credential', 'DELETE', {
			credentialId: String(credentialId || ''), password: String(password || '')
		});
	}

	async _browserPasskeyMutation(path, method, payload) {
		if ( !this._browserSessionActive ) throw {status: 401};
		let result = await this._ajaxResult({
			url: this._browserPasskeyURL + path,
			type: method, contentType: 'application/json; charset=utf-8', dataType: 'json',
			data: JSON.stringify(payload), headers: this.requestHeaders()
		});
		if ( !result.ok ) throw result.error;
		if ( result.data && result.data.session ) this._applyRefreshedBrowserSession(result.data.session);
		return result.data;
	}

	_applyRefreshedBrowserSession(session) {
		if ( !session || typeof session.csrfToken !== 'string' || typeof session.notificationToken !== 'string' ) {
			throw new Error('Invalid refreshed browser session.');
		}
		this._browserSessionActive = true;
		this._browserSessionCSRFToken = session.csrfToken;
		this._browserNotificationToken = session.notificationToken;
		this._reconnectNotificationSocket();
	}

	getAccountMfaStatuses() {
		if ( this._state < 1 || !this.isSysopUser() ) return Promise.reject(new Error('Sysop access required.'));
		let manager = this;
		return new Promise(function(resolve, reject) {
			jQuery.ajax({
				url: manager._serverURL + 'account-security/mfa',
				type: 'GET',
				dataType: 'json',
				headers: manager.requestHeaders()
			}).done(resolve).fail(reject);
		});
	}

	resetUserBrowserMfa(userID, confirmation) {
		if ( this._state < 1 || !this.isSysopUser() ) return Promise.reject(new Error('Sysop access required.'));
		let manager = this;
		return new Promise(function(resolve, reject) {
			jQuery.ajax({
				url: manager._serverURL + 'account-security/mfa/' + encodeURIComponent(userID),
				type: 'DELETE',
				contentType: 'application/json; charset=utf-8',
				dataType: 'json',
				data: JSON.stringify({confirmation: String(confirmation || '')}),
				headers: manager.requestHeaders()
			}).done(resolve).fail(reject);
		});
	}

	getAccountPasskeyStatuses() {
		if ( this._state < 1 || !this.isSysopUser() ) return Promise.reject(new Error('Sysop access required.'));
		let manager = this;
		return new Promise(function(resolve, reject) {
			jQuery.ajax({
				url: manager._serverURL + 'account-security/passkeys', type: 'GET', dataType: 'json',
				headers: manager.requestHeaders()
			}).done(resolve).fail(reject);
		});
	}

	resetUserBrowserPasskeys(userID, confirmation) {
		if ( this._state < 1 || !this.isSysopUser() ) return Promise.reject(new Error('Sysop access required.'));
		let manager = this;
		return new Promise(function(resolve, reject) {
			jQuery.ajax({
				url: manager._serverURL + 'account-security/passkeys/' + encodeURIComponent(userID),
				type: 'DELETE', contentType: 'application/json; charset=utf-8', dataType: 'json',
				data: JSON.stringify({confirmation: String(confirmation || '')}), headers: manager.requestHeaders()
			}).done(resolve).fail(reject);
		});
	}

	async login(username, password) {
		this.cancelPendingMfaChallenge();
		this._lastAuthenticationFailure = null;
		this._reauthenticationRequired = false;
		this._reauthenticationUsername = '';
		if ( this._authenticationRequestGuard ) this._authenticationRequestGuard.reset();
        	this._role = null;
		this._curUser = null;

		let result = await this._authenticateCredentials(username, password);
		if ( !(result.user instanceof YLUser) ) {
			if ( result.mfaChallenge ) {
				this._pendingMfaChallenge = result.mfaChallenge;
				this._pendingMfaContext = {mode: 'login'};
				this._username = '';
				this._password = '';
				return false;
			}
			this._lastAuthenticationFailure = result.failure;
			this._username = '';
			this._password = '';
			this._clearBrowserSessionCredentials();
			return false;
		}

		this._curUser = result.user;
		this._lastAuthenticationFailure = null;
		this._state = 1;
		return true;
	}

	hasPendingMfaChallenge() {
		return !!(this._pendingMfaChallenge && typeof this._pendingMfaChallenge.challengeId === 'string');
	}

	getPendingMfaChallenge() {
		return this.hasPendingMfaChallenge() ? {...this._pendingMfaChallenge} : null;
	}

	cancelPendingMfaChallenge() {
		this._pendingMfaChallenge = null;
		this._pendingMfaContext = null;
	}

	async completeMfaChallenge(credential) {
		if ( !this.hasPendingMfaChallenge() || !this._browserSessionCSRFToken ) {
			return {success: false, failure: normalizeAuthenticationFailure({status: 400})};
		}
		let challenge = this._pendingMfaChallenge;
		let context = this._pendingMfaContext || {mode: 'login'};
		let result = await this._ajaxResult({
			url: this._browserSessionURL + '/mfa',
			type: 'POST',
			contentType: 'application/json; charset=utf-8',
			dataType: 'json',
			data: JSON.stringify({challengeId: challenge.challengeId, credential: String(credential || '').trim()}),
			headers: {'X-Yenda-CSRF-Token': this._browserSessionCSRFToken}
		});
		if ( !result.ok ) {
			let failure = normalizeAuthenticationFailure(result.error);
			let reason = result.error && result.error.responseJSON && typeof result.error.responseJSON.error === 'string'
				? result.error.responseJSON.error
				: '';
			this._lastAuthenticationFailure = failure;
			if ( reason === 'mfa_challenge_expired'
				|| Number(result.error && result.error.status) === 429
				|| Number(result.error && result.error.status) >= 500
			) {
				this.cancelPendingMfaChallenge();
			}
			return {success: false, failure, reason};
		}
		let user = this._applyBrowserSessionPayload(result.data, challenge.username);
		if ( !(user instanceof YLUser) ) {
			this.cancelPendingMfaChallenge();
			return {success: false, failure: normalizeAuthenticationFailure({status: 500})};
		}

		this.cancelPendingMfaChallenge();
		this._curUser = user;
		this._lastAuthenticationFailure = null;
		if ( context.mode === 'reauthentication' ) {
			let resumed = context.previousUser instanceof YLUser && context.previousUser.id === user.id;
			if ( !resumed ) this._resetSessionState();
			this._curUser = user;
			if ( !resumed ) this._state = 1;
			this._reauthenticationRequired = false;
			this._reauthenticationUsername = '';
			if ( this._authenticationRequestGuard ) this._authenticationRequestGuard.reset();
			if ( resumed && context.project instanceof YLProject ) this.sendNotification('subscribe-project', context.project.id);
			return {success: true, resumed, project: resumed ? context.project : null};
		}

		this._state = 1;
		return {success: true, resumed: false, project: null};
	}

	getLastAuthenticationFailure() {
		return this._lastAuthenticationFailure;
	}

	setAuthenticationRecoveryHandler(handler) {
		this._authenticationRecoveryHandler = typeof handler === 'function' ? handler : null;
	}

	requiresReauthentication() {
		return this._reauthenticationRequired;
	}

	getReauthenticationUsername() {
		return this._reauthenticationUsername;
	}

	async reauthenticate(username, password) {
		if ( !this._reauthenticationRequired ) return {success: false, resumed: false};
		this.cancelPendingMfaChallenge();

		let previousUser = this._curUser;
		let recoveryProject = this._project instanceof YLProject ? this._project : null;
		let result = await this._authenticateCredentials(username, password);

		if ( !(result.user instanceof YLUser) ) {
			if ( result.mfaChallenge ) {
				this._pendingMfaChallenge = result.mfaChallenge;
				this._pendingMfaContext = {
					mode: 'reauthentication',
					previousUser,
					project: recoveryProject
				};
				this._username = '';
				this._password = '';
				return {success: false, resumed: false, mfaRequired: true, project: recoveryProject};
			}
			this._lastAuthenticationFailure = result.failure;
			this._username = '';
			this._password = '';
			return {success: false, resumed: false, project: recoveryProject};
		}

		let resumed = previousUser instanceof YLUser && previousUser.id === result.user.id;
		if ( !resumed ) this._resetSessionState();
		if ( !this._browserSessionActive ) {
			this._username = username;
			this._password = password;
		}
		this._curUser = result.user;
		if ( !resumed ) this._state = 1;
		this._lastAuthenticationFailure = null;
		this._reauthenticationRequired = false;
		this._reauthenticationUsername = '';
		if ( this._authenticationRequestGuard ) this._authenticationRequestGuard.reset();
		if ( resumed && recoveryProject instanceof YLProject ) this.sendNotification('subscribe-project', recoveryProject.id);

		return {success: true, resumed, project: resumed ? recoveryProject : null};
	}

	_requireReauthentication(failure) {
		if ( this._reauthenticationRequired ) return;
		this._reauthenticationRequired = true;
		this._reauthenticationUsername = this._username;
		this._username = '';
		this._password = '';
		this._clearBrowserSessionCredentials();
		this._notificationConnection?.stop();
		this._lastAuthenticationFailure = normalizeAuthenticationFailure(failure);
		if ( typeof this._authenticationRecoveryHandler === 'function' ) {
			this._authenticationRecoveryHandler(this._lastAuthenticationFailure);
		}
	}

	_resetSessionState() {
		this._state = 0;
		this._curUser = null;
		this._project = null;
		this._projects = null;
		this._projectRoles.clear();
		this._systemUsers = null;
		this._projectUsers.clear();
		this._projectUserRoles.clear();
		this._importGroup = null;
		this._trashGroup = null;
		this._role = null;
		this._thumbnailCache.clear();
		this._notificationConnection?.stop();
	}

	// ---------------------------------------------------------

	getProject() {
		if ( this._state < 2 ) return this.throwError();
		return this._project;
	}

	getProjectColors() {
		if ( this._state < 2 ) return this.throwError();
		return this._projectColors;
	}

	getProjectPolygons() {
		if ( this._state < 2 ) return this.throwError();
		return this._projectPolygons;
	}

	getCurrentUser() {
		return this._curUser;
	}

	getCurrentRole() {
		return this._role;
	}

	isSysopUser() {
		return this._curUser != null
			&& typeof this._curUser.userName === 'string'
			&& this._curUser.userName.localeCompare('sysop', undefined, { sensitivity: 'accent' }) === 0;
	}

	canEditProject() {
		return this._state >= this.IN_PROJECT && (this.isSysopUser() || (this._role != null && this._role !== 'GUEST'));
	}

	canAdministrateProject() {
		return this._state >= this.IN_PROJECT && (this.isSysopUser() || this._role === 'ADMIN');
	}

	getOperationalStatus() {
		if ( this._state < 1 || !this.isSysopUser() ) return Promise.reject(new Error('Sysop access required.'));

		let manager = this;
		return new Promise(function(resolve, reject) {
			jQuery.ajax({
				url: manager._serverURL + 'operations/status',
				type: 'GET',
				contentType: 'application/json; charset=utf-8',
				dataType: 'json',
				headers: manager.requestHeaders()
			}).done(function(data) {
				resolve(data);
			}).fail(function(error) {
				reject(error);
			});
		});
	}

	getCachedProjectRole(projectOrId) {
		let projectID = projectOrId;
		if ( projectOrId && typeof projectOrId === 'object' ) projectID = projectOrId.id;
		if ( !Number.isFinite(projectID) ) return null;
		if ( this.isSysopUser() ) return 'ADMIN';
		if ( this._project && this._project.id === projectID && this._role != null ) return this._role;
		return this._projectRoles.has(projectID) ? this._projectRoles.get(projectID) : null;
	}

	getProjectRole(projectOrId, reload=false) {
		if ( this._state < 1 ) return this.throwError();
		let projectID = projectOrId;
		if ( projectOrId && typeof projectOrId === 'object' ) projectID = projectOrId.id;
		if ( !Number.isFinite(projectID) ) return Promise.resolve(null);
		if ( this.isSysopUser() ) {
			this._projectRoles.set(projectID, 'ADMIN');
			if ( this._project && this._project.id === projectID ) this._role = 'ADMIN';
			return Promise.resolve('ADMIN');
		}

		if ( !reload ) {
			if ( this._project && this._project.id === projectID && this._role != null ) return Promise.resolve(this._role);
			if ( this._projectRoles.has(projectID) ) return Promise.resolve(this._projectRoles.get(projectID));
		}

		let manager = this;
		return new Promise(function(resolve, reject) {
			jQuery.ajax({
				url:manager._serverURL+"getCurrentRole/"+projectID,
				type:"GET",
				headers: manager.requestHeaders()
			}).done(function(data) {
				manager._projectRoles.set(projectID, data);
				if ( manager._project && manager._project.id === projectID ) manager._role = data;
				resolve(data);
			}).fail(function(e) {
				if ( e.status == 404 || e.statusText == 404 || e.statusText == '404' ) {
					manager._projectRoles.set(projectID, null);
					if ( manager._project && manager._project.id === projectID ) manager._role = null;
					resolve(null);
				}
				else reject(e);
			});
		});
	}

	async getProjectRoles(projects=[], reload=false) {
		let roleEntries = await Promise.all((projects || []).map(async (project) => {
			try {
				return [project.id, await this.getProjectRole(project, reload)];
			} catch (error) {
				console.log('YLServiceManager::getProjectRoles:fail', project ? project.id : null, error);
				return [project.id, null];
			}
		}));
		return new Map(roleEntries);
	}

	_getUserID(userOrId) {
		let userID = userOrId;
		if ( userOrId instanceof YLUser ) userID = userOrId.id;
		else if ( userOrId && typeof userOrId === 'object' && Number.isFinite(userOrId.id) ) userID = userOrId.id;
		userID = Number(userID);
		return Number.isFinite(userID) ? userID : null;
	}

	_getResolvedProjectID(projectOrId=this._project) {
		let projectID = projectOrId;
		if ( projectOrId instanceof YLProject ) projectID = projectOrId.id;
		else if ( projectOrId && typeof projectOrId === 'object' && Number.isFinite(projectOrId.id) ) projectID = projectOrId.id;
		if ( projectID == null && this._project instanceof YLProject ) projectID = this._project.id;
		projectID = Number(projectID);
		return Number.isFinite(projectID) ? projectID : null;
	}

	_normalizeUserRole(role) {
		let normalizedRole = role;
		if ( normalizedRole && typeof normalizedRole === 'object' ) {
			if ( typeof normalizedRole.value === 'string' ) normalizedRole = normalizedRole.value;
			else if ( typeof normalizedRole.type === 'string' ) normalizedRole = normalizedRole.type;
		}
		if ( typeof normalizedRole !== 'string' ) return null;
		normalizedRole = normalizedRole.trim().toUpperCase();
		if ( normalizedRole !== 'ADMIN' && normalizedRole !== 'USER' && normalizedRole !== 'GUEST' ) return null;
		return normalizedRole;
	}

	_mapUsers(data=[]) {
		if ( !Array.isArray(data) ) return [];
		return data.map((user) => (user instanceof YLUser) ? user : new YLUser(user && user.model ? user.model : user));
	}

	_getProjectUserRoleCacheKey(projectID, userID) {
		return `${projectID}:${userID}`;
	}

	_invalidateProjectUserCache(projectID) {
		if ( !Number.isFinite(projectID) ) return;
		this._projectUsers.delete(projectID);
		for ( let cacheKey of Array.from(this._projectUserRoles.keys()) ) {
			if ( cacheKey.startsWith(`${projectID}:`) ) this._projectUserRoles.delete(cacheKey);
		}
	}

	_applyToCachedUsers(userID, applyMutation) {
		if ( !Number.isFinite(userID) || typeof applyMutation !== 'function' ) return;

		let applyToUser = function(user) {
			if ( !(user instanceof YLUser) || user.id !== userID ) return;
			applyMutation(user);
		};

		applyToUser(this._curUser);
		if ( Array.isArray(this._systemUsers) ) {
			for ( let user of this._systemUsers ) applyToUser(user);
		}
		for ( let users of this._projectUsers.values() ) {
			if ( !Array.isArray(users) ) continue;
			for ( let user of users ) applyToUser(user);
		}
	}

	_updateUserMetadataCache(userID, firstName, lastName, email) {
		this._applyToCachedUsers(userID, function(user) {
			user.firstName = firstName;
			user.lastName = lastName;
			user.email = email;
		});
	}

	_resolveUserProfileUpdate(userOrId=this._curUser, firstName=null, lastName=null, email=null) {
		let resolvedUserOrId = userOrId;
		let resolvedFirstName = firstName;
		let resolvedLastName = lastName;
		let resolvedEmail = email;

		if ( this._getUserID(resolvedUserOrId) == null ) {
			resolvedEmail = lastName;
			resolvedLastName = firstName;
			resolvedFirstName = userOrId;
			resolvedUserOrId = this._curUser;
		}

		let userID = this._getUserID(resolvedUserOrId);
		if ( !Number.isFinite(userID) ) return null;

		if ( resolvedFirstName == null && resolvedLastName == null && resolvedEmail == null && resolvedUserOrId && typeof resolvedUserOrId === 'object' ) {
			resolvedFirstName = resolvedUserOrId.firstName;
			resolvedLastName = resolvedUserOrId.lastName;
			resolvedEmail = resolvedUserOrId.email;
		}

		if ( resolvedFirstName == null || resolvedLastName == null || resolvedEmail == null ) return null;

		return {
			userID: userID,
			firstName: String(resolvedFirstName),
			lastName: String(resolvedLastName),
			email: String(resolvedEmail)
		};
	}

	_resolveUserPasswordUpdate(userOrId=this._curUser, password='') {
		let resolvedUserOrId = userOrId;
		let resolvedPassword = password;

		if ( this._getUserID(resolvedUserOrId) == null ) {
			resolvedPassword = userOrId;
			resolvedUserOrId = this._curUser;
		}

		let userID = this._getUserID(resolvedUserOrId);
		if ( !Number.isFinite(userID) || resolvedPassword == null ) return null;

		return {
			userID: userID,
			password: String(resolvedPassword)
		};
	}

	_leaveCurrentProjectContext(projectID=null) {
		let normalizedProjectID = Number(projectID);
		if ( !Number.isFinite(normalizedProjectID) && this._project instanceof YLProject ) normalizedProjectID = this._project.id;
		if ( Number.isFinite(normalizedProjectID) ) {
			this._projectRoles.delete(normalizedProjectID);
			this._invalidateProjectUserCache(normalizedProjectID);
		}
		this._project = null;
		this._importGroup = null;
		this._trashGroup = null;
		this._role = null;
		this._projectColors.length = 0;
		this._projectPolygons.length = 0;
		this._projects = null;
		this._state = 1;
		this._thumbnailCache.clear();
	}

	leaveProject() {
		if ( this._state < 1 ) return false;
		let projectID = this._project instanceof YLProject ? this._project.id : null;
		if ( Number.isFinite(projectID) ) this.sendNotification('subscribe-project', 0);
		this._leaveCurrentProjectContext(projectID);
		return true;
	}

	_getUsersList(path, reload=false) {
		let manager = this;
		return new Promise(function(resolve, reject) {
			if ( manager._systemUsers != null && reload == false ) {
				resolve(manager._systemUsers);
				return manager._systemUsers;
			}

			jQuery.ajax({
				url:manager._serverURL+path,
				type:'GET',
				contentType:'application/json; charset=utf-8',
				dataType:'json',
				headers: manager.requestHeaders()
			}).done(function(data) {
				manager._systemUsers = manager._mapUsers(data);
				resolve(manager._systemUsers);
				return manager._systemUsers;
			}).fail(function(e) { reject(e); });
		});
	}

	_getProjectUsersList(path, projectOrId=this._project, reload=false) {
		let projectID = this._getResolvedProjectID(projectOrId);
		if ( !Number.isFinite(projectID) ) return Promise.resolve([]);

		let manager = this;
		return new Promise(function(resolve, reject) {
			if ( manager._projectUsers.has(projectID) && reload == false ) {
				resolve(manager._projectUsers.get(projectID));
				return manager._projectUsers.get(projectID);
			}

			jQuery.ajax({
				url:manager._serverURL+path+projectID,
				type:'GET',
				contentType:'application/json; charset=utf-8',
				dataType:'json',
				headers: manager.requestHeaders()
			}).done(function(data) {
				let users = manager._mapUsers(data);
				manager._projectUsers.set(projectID, users);
				resolve(users);
				return users;
			}).fail(function(e) { reject(e); });
		});
	}

	getUsers(reload=false) {
		if ( this._state < 1 ) return this.throwError();
		return this._getUsersList('sysopGetUsers', reload);
	}

	createUser(firstName, lastName, userName, password, email='') {
		if ( this._state < 1 ) return this.throwError();

		let payload = {
			firstName: String(firstName == null ? '' : firstName).trim(),
			lastName: String(lastName == null ? '' : lastName).trim(),
			userName: String(userName == null ? '' : userName).trim(),
			password: String(password == null ? '' : password),
			email: String(email == null ? '' : email).trim()
		};
		if ( payload.lastName.length === 0 || payload.userName.length === 0 || payload.password.length < 6 ) return Promise.resolve(null);

		let manager = this;
		return new Promise(function(resolve, reject) {
			jQuery.ajax({
				url: manager._serverURL+'sysopCreateUser',
				type: 'POST',
				data: JSON.stringify(payload),
				contentType: 'application/json; charset=utf-8',
				dataType: 'json',
				headers: manager.requestHeaders()
			}).done(function(data) {
				let user = new YLUser(data);
				manager._systemUsers = null;
				resolve(user);
				return user;
			}).fail(function(e) { reject(e); });
		});
	}

	deleteUser(userOrId) {
		if ( this._state < 1 ) return this.throwError();
		let userID = this._getUserID(userOrId);
		if ( !Number.isFinite(userID) ) return Promise.resolve(false);

		let manager = this;
		return new Promise(function(resolve, reject) {
			jQuery.ajax({
				url: manager._serverURL+'sysopDeleteUser/'+userID,
				type: 'DELETE',
				dataType: 'text',
				headers: manager.requestHeaders()
			}).done(function(data) {
				let success = manager._asBooleanResponse(data);
				if ( success ) {
					manager._systemUsers = null;
					manager._projectUsers.clear();
					for ( let key of Array.from(manager._projectUserRoles.keys()) ) {
						if ( key.endsWith(':'+userID) ) manager._projectUserRoles.delete(key);
					}
				}
				resolve(success);
				return success;
			}).fail(function(e) { reject(e); });
		});
	}

	getUsersAsAdmin(reload=false) {
		if ( this._state < 1 ) return this.throwError();
		return this._getUsersList('adminGetUsers', reload);
	}

	getProjectUsers(reload=false) {
		if ( this._state < 2 ) return this.throwError();
		return this._getProjectUsersList('adminGetProjectUsers/', this._project, reload);
	}

	getProjectMemberAssignments(projectOrId=this._project) {
		if ( this._state < 2 ) return this.throwError();

		let projectID = this._getResolvedProjectID(projectOrId);
		if ( !Number.isFinite(projectID) ) return Promise.resolve([]);

		let manager = this;
		return new Promise(function(resolve, reject) {
			jQuery.ajax({
				url: manager._serverURL+'project-users/'+projectID,
				type: 'GET',
				dataType: 'json',
				headers: manager.requestHeaders()
			}).done(function(data) {
				let members = Array.isArray(data && data.members) ? data.members : [];
				resolve(members.map(function(entry) {
					return {
						user: entry instanceof YLUser ? entry : new YLUser(entry || {}),
						role: manager._normalizeUserRole(entry && entry.role),
						currentUser: !!(entry && entry.currentUser)
					};
				}).filter((entry) => entry.role != null && Number.isFinite(Number(entry.user.id))));
			}).fail(function(error) { reject(error); });
		});
	}

	searchProjectUserCandidates(query, projectOrId=this._project) {
		if ( this._state < 2 ) return this.throwError();

		let projectID = this._getResolvedProjectID(projectOrId);
		let normalizedQuery = String(query == null ? '' : query).trim().replace(/\s+/g, ' ');
		if ( !Number.isFinite(projectID) || normalizedQuery.length < 3 ) return Promise.resolve([]);

		let manager = this;
		return new Promise(function(resolve, reject) {
			jQuery.ajax({
				url: manager._serverURL+'project-users/'+projectID+'/candidates',
				type: 'GET',
				data: {q: normalizedQuery},
				dataType: 'json',
				headers: manager.requestHeaders()
			}).done(function(data) {
				resolve(manager._mapUsers(Array.isArray(data && data.candidates) ? data.candidates : []));
			}).fail(function(error) { reject(error); });
		});
	}

	getUsersForProject(projectOrId, reload=false) {
		if ( this._state < 1 ) return this.throwError();
		return this._getProjectUsersList('sysopGetUsersForProject/', projectOrId, reload);
	}

	getRoleInProject(userOrId, projectOrId=this._project, reload=false) {
		if ( this._state < 1 ) return this.throwError();

		let userID = this._getUserID(userOrId);
		let projectID = this._getResolvedProjectID(projectOrId);
		if ( !Number.isFinite(userID) || !Number.isFinite(projectID) ) return Promise.resolve(null);
		if ( this._curUser instanceof YLUser && this._curUser.id === userID ) return this.getProjectRole(projectID, reload);

		let cacheKey = this._getProjectUserRoleCacheKey(projectID, userID);
		if ( !reload && this._projectUserRoles.has(cacheKey) ) return Promise.resolve(this._projectUserRoles.get(cacheKey));

		let manager = this;
		return new Promise(function(resolve, reject) {
			jQuery.ajax({
				url:manager._serverURL+'adminGetRoleInProject/user/'+userID+'/project/'+projectID,
				type:'GET',
				dataType:'text',
				headers: manager.requestHeaders()
			}).done(function(data) {
				let normalizedRole = manager._normalizeUserRole(data);
				manager._projectUserRoles.set(cacheKey, normalizedRole);
				resolve(normalizedRole);
				return normalizedRole;
			}).fail(function(e) {
				if ( e.status == 404 || e.statusText == 404 || e.statusText == '404' ) {
					manager._projectUserRoles.set(cacheKey, null);
					resolve(null);
					return null;
				}
				reject(e);
			});
		});
	}

	addUserToProject(userOrId, role='USER', projectOrId=this._project) {
		if ( this._state < 1 ) return this.throwError();

		let userID = this._getUserID(userOrId);
		let projectID = this._getResolvedProjectID(projectOrId);
		let normalizedRole = this._normalizeUserRole(role);
		if ( !Number.isFinite(userID) || !Number.isFinite(projectID) || normalizedRole == null ) return Promise.resolve(false);

		let manager = this;
		let useCurrentProjectRoute = manager._project instanceof YLProject && manager._project.id === projectID;
		let path = (useCurrentProjectRoute ? 'adminAddUserToProject/project/' : 'sysopAddUserToProject/project/')
			+ projectID + '/user/' + userID + '/role/' + encodeURIComponent(normalizedRole);
		return new Promise(function(resolve, reject) {
			jQuery.ajax({
				url:manager._serverURL+path,
				type:'POST',
				dataType:'text',
				headers: manager.requestHeaders()
			}).done(function(data) {
				let success = manager._asBooleanResponse(data);
				if ( success ) {
					manager._invalidateProjectUserCache(projectID);
					manager._projectUserRoles.set(manager._getProjectUserRoleCacheKey(projectID, userID), normalizedRole);
					if ( manager._curUser instanceof YLUser && manager._curUser.id === userID ) {
						manager._projectRoles.set(projectID, normalizedRole);
						if ( manager._project instanceof YLProject && manager._project.id === projectID ) manager._role = normalizedRole;
						manager._projects = null;
					}
				}
				resolve(success);
				return success;
			}).fail(function(e) { reject(e); });
		});
	}

	removeUserFromProject(userOrId, projectOrId=this._project) {
		if ( this._state < 1 ) return this.throwError();

		let userID = this._getUserID(userOrId);
		let projectID = this._getResolvedProjectID(projectOrId);
		if ( !Number.isFinite(userID) || !Number.isFinite(projectID) ) return Promise.resolve(false);

		let manager = this;
		let useCurrentProjectRoute = manager._project instanceof YLProject && manager._project.id === projectID;
		let path = (useCurrentProjectRoute ? 'adminRemoveUserFromProject/project/' : 'sysopRemoveUserFromProject/project/')
			+ projectID + '/user/' + userID;
		return new Promise(function(resolve, reject) {
			jQuery.ajax({
				url:manager._serverURL+path,
				type:'DELETE',
				dataType:'text',
				headers: manager.requestHeaders()
			}).done(function(data) {
				let success = manager._asBooleanResponse(data);
				if ( success ) {
					manager._invalidateProjectUserCache(projectID);
					manager._projectUserRoles.set(manager._getProjectUserRoleCacheKey(projectID, userID), null);
					if ( manager._curUser instanceof YLUser && manager._curUser.id === userID ) {
						if ( manager._project instanceof YLProject && manager._project.id === projectID ) manager._leaveCurrentProjectContext(projectID);
						else {
							manager._projectRoles.delete(projectID);
							manager._projects = null;
						}
					}
				}
				resolve(success);
				return success;
			}).fail(function(e) { reject(e); });
		});
	}

	setProjectRole(userOrId, role, projectOrId=this._project) {
		if ( this._state < 1 ) return this.throwError();

		let userID = this._getUserID(userOrId);
		let projectID = this._getResolvedProjectID(projectOrId);
		let normalizedRole = this._normalizeUserRole(role);
		if ( !Number.isFinite(userID) || !Number.isFinite(projectID) || normalizedRole == null ) return Promise.resolve(false);

		let manager = this;
		return new Promise(function(resolve, reject) {
			jQuery.ajax({
				url:manager._serverURL+'adminSetProjectRole/project/'+projectID+'/user/'+userID+'/role/'+encodeURIComponent(normalizedRole),
				type:'PATCH',
				dataType:'text',
				headers: manager.requestHeaders()
			}).done(function(data) {
				let success = manager._asBooleanResponse(data);
				if ( success ) {
					manager._invalidateProjectUserCache(projectID);
					manager._projectUserRoles.set(manager._getProjectUserRoleCacheKey(projectID, userID), normalizedRole);
					if ( manager._curUser instanceof YLUser && manager._curUser.id === userID ) {
						manager._projectRoles.set(projectID, normalizedRole);
						if ( manager._project instanceof YLProject && manager._project.id === projectID ) manager._role = normalizedRole;
						manager._projects = null;
					}
				}
				resolve(success);
				return success;
			}).fail(function(e) { reject(e); });
		});
	}

	updateUser(userOrId=this._curUser, firstName=null, lastName=null, email=null) {
		if ( this._state < 1 ) return this.throwError();

		let payload = this._resolveUserProfileUpdate(userOrId, firstName, lastName, email);
		if ( payload == null ) return Promise.resolve(false);

		let manager = this;
		return new Promise(function(resolve, reject) {
			jQuery.ajax({
				url:manager._serverURL+'updateUser',
				type:'PATCH',
				data: JSON.stringify({
					id: payload.userID,
					firstName: payload.firstName,
					lastName: payload.lastName,
					email: payload.email
				}),
				contentType:'application/json; charset=utf-8',
				dataType:'text',
				headers: manager.requestHeaders()
			}).done(function(data) {
				let success = manager._asBooleanResponse(data);
				if ( success ) manager._updateUserMetadataCache(payload.userID, payload.firstName, payload.lastName, payload.email);
				resolve(success);
				return success;
			}).fail(function(e) { reject(e); });
		});
	}

	updateUserPassword(userOrId=this._curUser, password='') {
		if ( this._state < 1 ) return this.throwError();

		let payload = this._resolveUserPasswordUpdate(userOrId, password);
		if ( payload == null || payload.password.length === 0 ) return Promise.resolve(false);

		let manager = this;
		return new Promise(function(resolve, reject) {
			jQuery.ajax({
				url:manager._serverURL+'updateUserPassword/'+payload.userID,
				type:'PATCH',
				data: JSON.stringify(payload.password),
				contentType:'application/json; charset=utf-8',
				dataType:'text',
				headers: manager.requestHeaders()
			}).done(function(data) {
				let success = manager._asBooleanResponse(data);
				if ( success && !manager._browserSessionActive && manager._curUser instanceof YLUser && manager._curUser.id === payload.userID ) manager._password = payload.password;
				resolve(success);
				return success;
			}).fail(function(e) { reject(e); });
		});
	}

	// ---------------------------------------------------------

	getProjects(reload=false) {
		if ( this._state < 1 ) return this.throwError();

		let manager = this;
		return new Promise(function(resolve, reject) {
			if ( manager._projects != null && reload == false ) { resolve(manager._projects); return manager._projects };

			jQuery.ajax({
				url:manager._serverURL+"getProjects",
				type:"GET",
				contentType:"application/json; charset=utf-8",
				dataType:"json",
				headers: manager.requestHeaders()
				}).done(function(data) {
					manager._projects = data.map(project => new YLProject(project));
					resolve(manager._projects);
				}).fail(function(e) { reject(e); }
			);
		});
	}

	getProjectsForUser(userOrId) {
		if ( this._state < 1 ) return this.throwError();
		let userID = this._getUserID(userOrId);
		if ( !Number.isFinite(userID) ) return Promise.resolve([]);

		let manager = this;
		return new Promise(function(resolve, reject) {
			jQuery.ajax({
				url: manager._serverURL+'sysopGetProjectsForUser/'+userID,
				type: 'GET',
				dataType: 'json',
				headers: manager.requestHeaders()
			}).done(function(data) {
				resolve(Array.isArray(data) ? data.map((project) => new YLProject(project)) : []);
			}).fail(function(e) { reject(e); });
		});
	}

	createProject(adminUserOrName, defaultLanguage='de') {
		if ( this._state < 1 ) return this.throwError();
		let adminUsername = adminUserOrName instanceof YLUser ? adminUserOrName.userName : adminUserOrName;
		adminUsername = String(adminUsername == null ? '' : adminUsername).trim();
		let language = String(defaultLanguage == null ? '' : defaultLanguage).trim().toLowerCase();
		if ( adminUsername.length === 0 || !/^[a-z]{2,3}(?:-[a-z0-9]{2,8})?$/.test(language) ) return Promise.resolve(null);

		let manager = this;
		return new Promise(function(resolve, reject) {
			jQuery.ajax({
				url: manager._serverURL+'sysopCreateProject/'+encodeURIComponent(adminUsername)+'/language/'+encodeURIComponent(language),
				type: 'POST',
				dataType: 'json',
				headers: manager.requestHeaders()
			}).done(function(data) {
				let project = new YLProject(data);
				manager._projects = null;
				resolve(project);
				return project;
			}).fail(function(e) { reject(e); });
		});
	}

	updateProjectQuota(projectOrId, quota) {
		if ( this._state < 1 ) return this.throwError();
		let projectID = this._getResolvedProjectID(projectOrId);
		let normalizedQuota = Number(quota);
		if ( !Number.isFinite(projectID) || !Number.isSafeInteger(normalizedQuota) || normalizedQuota < 0 || normalizedQuota > 2147483647 ) return Promise.resolve(false);

		let manager = this;
		return new Promise(function(resolve, reject) {
			jQuery.ajax({
				url: manager._serverURL+'sysopUpdateProjectQuota/project/'+projectID+'/quota/'+normalizedQuota,
				type: 'POST',
				dataType: 'json',
				headers: manager.requestHeaders()
			}).done(function() {
				let project = manager._projects && manager._projects.find((candidate) => candidate.id === projectID);
				if ( project ) project.quota = normalizedQuota;
				resolve(true);
			}).fail(function(e) { reject(e); });
		});
	}

	deleteProject(projectOrId) {
		if ( this._state < 1 ) return this.throwError();
		let projectID = this._getResolvedProjectID(projectOrId);
		if ( !Number.isFinite(projectID) ) return Promise.resolve(false);

		let manager = this;
		return new Promise(function(resolve, reject) {
			jQuery.ajax({
				url: manager._serverURL+'sysopDeleteProject/'+projectID,
				type: 'DELETE',
				dataType: 'text',
				headers: manager.requestHeaders()
			}).done(function(data) {
				let success = manager._asBooleanResponse(data);
				if ( success ) {
					manager._projects = null;
					manager._projectRoles.delete(projectID);
					manager._invalidateProjectUserCache(projectID);
					if ( manager._project instanceof YLProject && manager._project.id === projectID ) manager._leaveCurrentProjectContext(projectID);
				}
				resolve(success);
				return success;
			}).fail(function(e) { reject(e); });
		});
	}

	_updateProjectMetadataCache(project, languageID, title) {
		if ( !(project instanceof YLProject) || typeof languageID !== 'string' || languageID.length === 0 ) return;
		let metadata = Array.isArray(project.metadata) ? project.metadata : [];
		let record = metadata.find((entry) => entry && entry.lang === languageID);
		if ( record ) record.title = title;
		else metadata.push(new YLProjectMetadata({lang: languageID, title: title}));

		if ( project.model ) {
			if ( !Array.isArray(project.model.metadata) ) project.model.metadata = [];
			let modelRecord = project.model.metadata.find((entry) => entry && entry.lang === languageID);
			if ( modelRecord ) modelRecord.title = title;
			else project.model.metadata.push({lang: languageID, title: title});
		}
	}

	updateProjectMetadata(projectID, languageID, title='') {
		if ( this._state < 2 ) return this.throwError();
		if ( projectID instanceof YLProject ) projectID = projectID.id;
		if ( !Number.isFinite(projectID) && this._project instanceof YLProject ) projectID = this._project.id;

		let manager = this;
		return new Promise(function(resolve, reject) {
			jQuery.ajax({
				url:manager._serverURL+'updateProjectMetadata/'+projectID,
				type:'PATCH',
				data: JSON.stringify({
					languageID: languageID,
					title: title
				}),
				contentType:'application/json; charset=utf-8',
				dataType:'text',
				headers: manager.requestHeaders()
			}).done(function(data) {
				let success = manager._asBooleanResponse(data);
				if ( success ) {
					if ( manager._project instanceof YLProject && manager._project.id === projectID ) manager._updateProjectMetadataCache(manager._project, languageID, title);
					if ( Array.isArray(manager._projects) ) {
						for ( let project of manager._projects ) {
							if ( project instanceof YLProject && project.id === projectID ) manager._updateProjectMetadataCache(project, languageID, title);
						}
					}
				}
				resolve(success);
				return success;
			}).fail(function(e) { reject(e); });
		});
	}

	_updateProjectLanguageCache(project, languageID, addLanguage=true) {
		if ( !(project instanceof YLProject) || typeof languageID !== 'string' || languageID.length === 0 ) return;

		if ( addLanguage ) {
			let hasLanguage = Array.isArray(project.languages) && project.languages.some((entry) => entry && entry.languageId === languageID);
			if ( !hasLanguage ) {
				project.languages.push(new YLLanguage({id: null, languageId: languageID}));
				if ( project.model ) {
					if ( !Array.isArray(project.model.languages) ) project.model.languages = [];
					project.model.languages.push({id: null, languageId: languageID});
				}
			}
			this._updateProjectMetadataCache(project, languageID, '');
			return;
		}

		project.languages = (project.languages || []).filter((entry) => entry && entry.languageId !== languageID);
		project.metadata = (project.metadata || []).filter((entry) => entry && entry.lang !== languageID);
		if ( project.model ) {
			project.model.languages = (project.model.languages || []).filter((entry) => entry && entry.languageId !== languageID);
			project.model.metadata = (project.model.metadata || []).filter((entry) => entry && entry.lang !== languageID);
		}
	}

	_updateProjectDefaultLanguageCache(project, languageID) {
		if ( !(project instanceof YLProject) || typeof languageID !== 'string' || languageID.length === 0 ) return;

		let normalizedLanguageID = languageID.toLowerCase();
		let language = Array.isArray(project.languages)
			? project.languages.find((entry) => entry && typeof entry.languageId === 'string' && entry.languageId.toLowerCase() === normalizedLanguageID)
			: null;
		if ( !(language instanceof YLLanguage) ) {
			let model = language && language.model
				? language.model
				: (language && typeof language === 'object' ? language : {id: null, languageId: languageID});
			language = new YLLanguage(model);
		}
		project.defLang = language;
		if ( project.model ) project.model.defLang = language.model;
	}

	_updateProjectStartObjectCache(project, startObjectInfo) {
		if ( !(project instanceof YLProject) ) return;

		let info = null;
		if ( startObjectInfo instanceof YLQuickInfo ) info = startObjectInfo;
		else if ( startObjectInfo && typeof startObjectInfo === 'object' ) info = new YLQuickInfo(startObjectInfo.model ? startObjectInfo.model : startObjectInfo);
		project.startObjectInfo = info;
		if ( project.model ) project.model.startObjectInfo = info ? info.model : null;
	}

	_clearProjectStartObjectCacheForBase(projectID, baseID) {
		if ( !Number.isFinite(projectID) || !Number.isFinite(baseID) ) return;

		let manager = this;
		let clearIfMatching = function(project) {
			if ( !(project instanceof YLProject) || project.id !== projectID ) return;
			if ( !project.startObjectInfo || !Number.isFinite(project.startObjectInfo.baseID) ) return;
			if ( project.startObjectInfo.baseID !== baseID ) return;
			manager._updateProjectStartObjectCache(project, null);
		};

		clearIfMatching(this._project);
		if ( Array.isArray(this._projects) ) {
			for ( let project of this._projects ) clearIfMatching(project);
		}
	}

	_serializeTemplatePayload(template) {
		let normalizedTemplate = template instanceof YLFlexMetadataTemplate
			? template
			: new YLFlexMetadataTemplate(template && template.model ? template.model : template);

		return {
			namespacePrefix: normalizedTemplate.namespacePrefix || '',
			namespaceURI: normalizedTemplate.namespaceURI || '',
			namespaceURL: normalizedTemplate.namespaceURL || '',
			entries: (normalizedTemplate.entries || []).map((entry) => {
				let normalizedEntry = entry instanceof YLFlexMetadataSet
					? entry
					: new YLFlexMetadataSet(entry && entry.model ? entry.model : entry);
				return {
					tagname: normalizedEntry.tagname || '',
					richText: !!normalizedEntry.richText,
					displayNames: (normalizedEntry.displayNames || []).map((name) => ({
						language: name.language || '',
						displayName: name.displayName || ''
					}))
				};
			})
		};
		}

	_getTemplateSortOrderTemplates(project=this._project, moveHiInternalLast=false) {
		if ( !(project instanceof YLProject) || !Array.isArray(project.templates) ) return [];

		let templates = project.templates.filter((template) => template && template.namespacePrefix !== 'HIBase');
		if ( !moveHiInternalLast ) return templates;

		let hiInternalIndex = templates.findIndex((template) => String(template.namespacePrefix || '').toLowerCase() === 'hiinternal');
		if ( hiInternalIndex < 0 ) return templates;

		templates = templates.slice();
		let hiInternalTemplate = templates[hiInternalIndex];
		templates.splice(hiInternalIndex, 1);
		templates.push(hiInternalTemplate);
		return templates;
	}

	_normalizeProjectTemplateSortOrder(project=this._project, sortOrder='', moveHiInternalLast=false) {
		let templates = this._getTemplateSortOrderTemplates(project, moveHiInternalLast);
		if ( templates.length === 0 ) return '';

		let availableIDs = templates.map((template) => template.id).filter((templateID) => Number.isFinite(templateID));
		let availableIDSet = new Set(availableIDs);
		let normalizedIDs = [];
		let seenIDs = new Set();

		if ( typeof sortOrder === 'string' && sortOrder.length > 0 ) {
			for ( let templateIDString of sortOrder.split(',') ) {
				let templateID = Number(templateIDString);
				if ( !Number.isFinite(templateID) || !availableIDSet.has(templateID) || seenIDs.has(templateID) ) continue;
				normalizedIDs.push(templateID);
				seenIDs.add(templateID);
			}
		}

		for ( let templateID of availableIDs ) {
			if ( seenIDs.has(templateID) ) continue;
			normalizedIDs.push(templateID);
			seenIDs.add(templateID);
		}

		return normalizedIDs.join(',');
	}

	async _ensureProjectTemplateSortOrderPreference(project=this._project, persist=this.canAdministrateProject()) {
		if ( !(project instanceof YLProject) ) return '';

		let pref = MetadataHelper.findPreference(project, 'templateSortOrder');
		let sortOrder = this._normalizeProjectTemplateSortOrder(project, pref ? pref.value : '', pref == null);
		if ( pref == null ) {
			if ( !persist ) return sortOrder;
			try {
				await this.createPreference('templateSortOrder', sortOrder);
			} catch (error) {
				console.log('YLServiceManager::_ensureProjectTemplateSortOrderPreference:createPreference:fail', error);
			}
			return sortOrder;
		}

		if ( pref.value === sortOrder ) return sortOrder;

		pref.value = sortOrder;
		if ( !persist ) return sortOrder;

		try {
			await this.updatePreference(pref, sortOrder);
		} catch (error) {
			console.log('YLServiceManager::_ensureProjectTemplateSortOrderPreference:updatePreference:fail', error);
		}

		return sortOrder;
	}

	async refreshCurrentProject() {
		if ( !(this._project instanceof YLProject) ) return null;
		let currentProjectID = this._project.id;
		let currentUserID = this._curUser && this._curUser.id;
		let projects = await this.getProjects(true);
		// A late refresh must not switch a newer session/project back to its old context.
		if ( !this._project || this._project.id !== currentProjectID || (this._curUser && this._curUser.id) !== currentUserID ) return null;
		let refreshedProject = Array.isArray(projects) ? projects.find((project) => project && project.id === currentProjectID) : null;
		if ( !(refreshedProject instanceof YLProject) ) return null;
		await this.setProject(refreshedProject);
		return this._project;
	}

	updateProjectDefaultLanguage(projectID, languageID) {
		if ( this._state < 2 ) return this.throwError();
		if ( projectID instanceof YLProject ) projectID = projectID.id;
		if ( !Number.isFinite(projectID) && this._project instanceof YLProject ) projectID = this._project.id;

		let manager = this;
		return new Promise(function(resolve, reject) {
			jQuery.ajax({
				url:manager._serverURL+'updateProjectDefaultLanguage/project/'+projectID+'/language/'+encodeURIComponent(languageID),
				type:'PATCH',
				dataType:'text',
				headers: manager.requestHeaders()
			}).done(function(data) {
				let success = manager._asBooleanResponse(data);
				if ( success ) {
					if ( manager._project instanceof YLProject && manager._project.id === projectID ) manager._updateProjectDefaultLanguageCache(manager._project, languageID);
					if ( Array.isArray(manager._projects) ) {
						for ( let project of manager._projects ) {
							if ( project instanceof YLProject && project.id === projectID ) manager._updateProjectDefaultLanguageCache(project, languageID);
						}
					}
				}
				resolve(success);
				return success;
			}).fail(function(e) {
				if ( e && e.status === 409 ) {
					resolve(false);
					return false;
				}
				reject(e);
			});
		});
	}

	async updateProjectStartElement(projectID, baseID) {
		if ( this._state < 2 ) return this.throwError();
		if ( projectID instanceof YLProject ) projectID = projectID.id;
		if ( !Number.isFinite(projectID) && this._project instanceof YLProject ) projectID = this._project.id;

		if ( baseID instanceof YLQuickInfo ) baseID = baseID.baseID;
		else if ( baseID instanceof YLBase ) baseID = baseID.id;
		else if ( baseID && typeof baseID === 'object' && Number.isFinite(baseID.baseID) ) baseID = baseID.baseID;
		else if ( baseID && typeof baseID === 'object' && Number.isFinite(baseID.id) ) baseID = baseID.id;

		baseID = Number(baseID);
		if ( !Number.isFinite(baseID) || baseID <= 0 ) return false;

		let manager = this;
		let success = await new Promise(function(resolve, reject) {
			jQuery.ajax({
				url:manager._serverURL+'updateProjectStartElement/project/'+projectID+'/base/'+encodeURIComponent(baseID),
				type:'PATCH',
				dataType:'text',
				headers: manager.requestHeaders()
			}).done(function(data) {
				resolve(manager._asBooleanResponse(data));
				return data;
			}).fail(function(e) {
				if ( e && e.status === 409 ) {
					resolve(false);
					return false;
				}
				reject(e);
			});
		});

		if ( !success ) return false;

		let info = await this.getBaseQuickInfo(baseID);
		if ( manager._project instanceof YLProject && manager._project.id === projectID ) manager._updateProjectStartObjectCache(manager._project, info);
		if ( Array.isArray(manager._projects) ) {
			for ( let project of manager._projects ) {
				if ( project instanceof YLProject && project.id === projectID ) manager._updateProjectStartObjectCache(project, info);
			}
		}

		return info;
	}

	addLanguageToProject(projectID, languageID) {
		if ( this._state < 2 ) return this.throwError();
		if ( projectID instanceof YLProject ) projectID = projectID.id;
		if ( !Number.isFinite(projectID) && this._project instanceof YLProject ) projectID = this._project.id;

		let manager = this;
		return new Promise(function(resolve, reject) {
			jQuery.ajax({
				url:manager._serverURL+'adminAddLanguageToProject/project/'+projectID+'/language/'+encodeURIComponent(languageID),
				type:'POST',
				dataType:'text',
				headers: manager.requestHeaders()
			}).done(function(data) {
				let success = manager._asBooleanResponse(data);
				if ( success ) {
					if ( manager._project instanceof YLProject && manager._project.id === projectID ) manager._updateProjectLanguageCache(manager._project, languageID, true);
					if ( Array.isArray(manager._projects) ) {
						for ( let project of manager._projects ) {
							if ( project instanceof YLProject && project.id === projectID ) manager._updateProjectLanguageCache(project, languageID, true);
						}
					}
				}
				resolve(success);
				return success;
			}).fail(function(e) {
				if ( e && e.status === 409 ) {
					resolve(false);
					return false;
				}
				reject(e);
			});
		});
	}

	removeLanguageFromProject(projectID, languageID) {
		if ( this._state < 2 ) return this.throwError();
		if ( projectID instanceof YLProject ) projectID = projectID.id;
		if ( !Number.isFinite(projectID) && this._project instanceof YLProject ) projectID = this._project.id;

		let manager = this;
		return new Promise(function(resolve, reject) {
			jQuery.ajax({
				url:manager._serverURL+'adminRemoveLanguageFromProject/project/'+projectID+'/language/'+encodeURIComponent(languageID),
				type:'DELETE',
				dataType:'text',
				headers: manager.requestHeaders()
			}).done(function(data) {
				let success = manager._asBooleanResponse(data);
				if ( success ) {
					if ( manager._project instanceof YLProject && manager._project.id === projectID ) manager._updateProjectLanguageCache(manager._project, languageID, false);
					if ( Array.isArray(manager._projects) ) {
						for ( let project of manager._projects ) {
							if ( project instanceof YLProject && project.id === projectID ) manager._updateProjectLanguageCache(project, languageID, false);
						}
					}
				}
				resolve(success);
				return success;
			}).fail(function(e) {
				if ( e && e.status === 409 ) {
					resolve(false);
					return false;
				}
				reject(e);
			});
		});
	}

	// ---------------------------------------------------------

	getImportGroup() {
		if ( this._state < 1 ) return this.throwError();

		let manager = this;
		return new Promise(function(resolve, reject) {
			if ( manager._importGroup != null ) {
				resolve(manager._importGroup);
				return manager._importGroup;
			}
			jQuery.ajax({
				url:manager._serverURL+"getImportGroup/"+manager._project.id,
				type:"GET",
				contentType:"application/json; charset=utf-8",
				dataType:"json",
				headers: manager.requestHeaders()
				}).done(function(data) {
					let group = new YLGroup(data);
					resolve(group);
					return group;
				}).fail(function(e) { reject(e); return null;}
			);
		});
	}

	// ---------------------------------------------------------

	getTrashGroup() {
		if ( this._state < 1 ) return this.throwError();

		let manager = this;
		return new Promise(function(resolve, reject) {
			if ( manager._trashGroup != null ) {
				resolve(manager._trashGroup);
				return manager._trashGroup;
			}
			jQuery.ajax({
				url:manager._serverURL+"getTrashGroup/"+manager._project.id,
				type:"GET",
				contentType:"application/json; charset=utf-8",
				dataType:"json",
				headers: manager.requestHeaders()
				}).done(function(data) {
					resolve(new YLGroup(data));
				}).fail(function(e) { reject(e); return null;}
			);
		});
	}

	// ---------------------------------------------------------

	refreshCurrentRole() {
		if ( this._state < 1 || this._project == null ) return Promise.resolve(null);
		let manager = this;
		if ( this.isSysopUser() ) {
			manager._role = 'ADMIN';
			manager._projectRoles.set(manager._project.id, manager._role);
			return Promise.resolve(manager._role);
		}
		manager._role = null;
		return new Promise(function(resolve, reject) {
			jQuery.ajax({
				url:manager._serverURL+"getCurrentRole/"+manager._project.id,
				type:"GET",
				headers: manager.requestHeaders()
				}).done(function(data) {
					manager._role = data;
					resolve(manager._role);
				}).fail(function(e) {
					if ( e.status == 404 || e.statusText == 404 || e.statusText == '404' ) {
						manager._role = null;
						resolve(null);
					}
					else reject(e);
					return null;
				}
			);
		});
	}


	// ---------------------------------------------------------

	async setProject(project) {
		if ( this._state < 1 ) return this.throwError();
		if ( !(project instanceof YLProject) ) return false;

		let previousContext = {
			state: this._state,
			project: this._project,
			role: this._role,
			importGroup: this._importGroup,
			trashGroup: this._trashGroup,
			projectColors: this._projectColors.slice(),
			projectPolygons: this._projectPolygons.slice(),
			projectRoles: new Map(this._projectRoles)
		};

		try {
			this._invalidateProjectUserCache(project.id);
			this._project = project;
			this._importGroup = null;
			this._trashGroup = null;
			this._role = await this.refreshCurrentRole();
			this._projectRoles.set(project.id, this._role);
			this._importGroup = await this.getImportGroup();
			this._trashGroup = await this.getTrashGroup();
			this._state = 2;
			this._thumbnailCache.clear();
			// find project color pref
			let projColors = MetadataHelper.findPreferenceValue(project, "colors");
			this._projectColors.length = 0;
			let parsedColors = this._parseProjectColorsPreference(projColors);
			for ( let color of parsedColors ) this._projectColors.push(color);

			// find project polygon pref
			let projPolygons = MetadataHelper.findPreferenceValue(project, "polygons");
			this._projectPolygons.length = 0;
			let parsedPolygons = this._parseProjectPolygonsPreference(projPolygons);
			for ( let polygon of parsedPolygons ) this._projectPolygons.push(polygon);

			// find project template sort order pref
			let tempSortOrder = await this._ensureProjectTemplateSortOrderPreference(project);

			// sort templates
			if ( tempSortOrder.length > 0 ) this.sortTemplates(tempSortOrder);

			// sort project template sets
			for ( let template of project.templates ) this.sortTemplate(template);

			// send notification only after the complete project context is usable
			this.sendNotification('subscribe-project', project.id);
			return true;
		} catch (error) {
			this._state = previousContext.state;
			this._project = previousContext.project;
			this._role = previousContext.role;
			this._importGroup = previousContext.importGroup;
			this._trashGroup = previousContext.trashGroup;
			this._projectColors.splice(0, this._projectColors.length, ...previousContext.projectColors);
			this._projectPolygons.splice(0, this._projectPolygons.length, ...previousContext.projectPolygons);
			this._projectRoles.clear();
			for ( let [projectID, role] of previousContext.projectRoles ) this._projectRoles.set(projectID, role);
			this._thumbnailCache.clear();
			throw error;
		}
	}

	// ---------------------------------------------------------

	sortTemplate(template) {
		if ( template == null || template.sortOrder == null ) return;

		let sortOrder = template.sortOrder.split(',');
		let index = 0;
		for ( let setIDString of sortOrder ) {
			let setID = Number(setIDString);
			if ( !Number.isFinite(setID) ) continue;
			let setIndex = template.entries.findIndex((entry) => entry && entry.id === setID);
			if ( setIndex < 0 ) continue;
			if ( setIndex !== index ) {
				let set = template.entries[setIndex];
				template.entries.splice(setIndex, 1);
				template.entries.splice(index, 0, set);
			}
			index += 1;
		}
	}

	// ---------------------------------------------------------

	sortTemplates(order) {
		if ( this._project == null || order == null || order.length == 0 ) return;

		let sortOrder = order.split(',');
		let index = 0;
		for ( let templateIDString of sortOrder ) {
			let templateID = Number(templateIDString);
			if ( !Number.isFinite(templateID) ) continue;
			let templateIndex = this._project.templates.findIndex((template) => template && template.id === templateID);
			if ( templateIndex < 0 ) continue;
			if ( templateIndex !== index ) {
				let template = this._project.templates[templateIndex];
				this._project.templates.splice(templateIndex, 1);
				this._project.templates.splice(index, 0, template);
			}
			index += 1;
		}
	}

	// ---------------------------------------------------------

	addProjectColor(color) {
		if ( this._state < 2 ) return this.throwError();
		let normalized = this._normalizeProjectColor(color);
		if ( !normalized ) return Promise.resolve(false);
		for ( let projColor of this._projectColors ) {
			let existing = this._normalizeProjectColor(projColor);
			if ( existing && existing.red === normalized.red && existing.green === normalized.green && existing.blue === normalized.blue )
				return Promise.resolve(false);
		}
		let previousColors = this._cloneProjectColors();
		this._projectColors.push(normalized);
		let manager = this;
		return this.persistProjectColors().then(()=>true).catch((error) => {
			manager._projectColors.length = 0;
			for ( let previousColor of previousColors ) manager._projectColors.push(previousColor);
			throw error;
		});
	}

	updateProjectColorAt(index, color) {
		if ( this._state < 2 ) return this.throwError();
		if ( !Number.isInteger(index) || index < 0 || index >= this._projectColors.length ) return Promise.resolve(false);
		let normalized = this._normalizeProjectColor(color);
		if ( !normalized ) return Promise.resolve(false);
		let current = this._normalizeProjectColor(this._projectColors[index]);
		if ( current && current.red === normalized.red && current.green === normalized.green && current.blue === normalized.blue ) return Promise.resolve(false);
		let previousColors = this._cloneProjectColors();
		this._projectColors.splice(index, 1, normalized);
		let manager = this;
		return this.persistProjectColors().then(()=>true).catch((error) => {
			manager._projectColors.length = 0;
			for ( let previousColor of previousColors ) manager._projectColors.push(previousColor);
			throw error;
		});
	}

	removeProjectColorAt(index) {
		if ( this._state < 2 ) return this.throwError();
		if ( !Number.isInteger(index) || index < 0 || index >= this._projectColors.length ) return Promise.resolve(false);
		let previousColors = this._cloneProjectColors();
		this._projectColors.splice(index, 1);
		let manager = this;
		return this.persistProjectColors().then(()=>true).catch((error) => {
			manager._projectColors.length = 0;
			for ( let previousColor of previousColors ) manager._projectColors.push(previousColor);
			throw error;
		});
	}

	addProjectPolygon(polygonModel) {
		if ( this._state < 2 ) return this.throwError();
		let normalized = this._normalizeProjectPolygonModel(polygonModel);
		if ( !normalized ) return Promise.resolve(false);
		if ( this._projectPolygons.includes(normalized) ) return Promise.resolve(false);
		this._projectPolygons.push(normalized);
		return this.persistProjectPolygons().then(()=>true);
	}

	removeProjectPolygonAt(index) {
		if ( this._state < 2 ) return this.throwError();
		if ( !Number.isInteger(index) || index < 0 || index >= this._projectPolygons.length ) return Promise.resolve(false);
		let previousPolygons = this._cloneProjectPolygons();
		this._projectPolygons.splice(index, 1);
		let manager = this;
		return this.persistProjectPolygons().then(()=>true).catch((error) => {
			manager._projectPolygons.length = 0;
			for ( let previousPolygon of previousPolygons ) manager._projectPolygons.push(previousPolygon);
			throw error;
		});
	}

	persistProjectColors(colors = this._projectColors) {
		if ( this._state < 2 ) return this.throwError();
		if ( colors && colors !== this._projectColors ) {
			this._projectColors.length = 0;
			for ( let color of colors ) this._projectColors.push(color);
			colors = this._projectColors;
		}
		let value = this._serializeProjectColorsPreference(colors);
		let pref = MetadataHelper.findPreference(this._project, "colors");
		if ( pref ) {
			pref.value = value;
			return this.updatePreference(pref);
		}
		return this.createPreference("colors", value);
	}

	persistProjectPolygons(polygons = this._projectPolygons) {
		if ( this._state < 2 ) return this.throwError();
		let normalizedPolygons = [];
		for ( let polygon of polygons || [] ) {
			let normalized = this._normalizeProjectPolygonModel(polygon);
			if ( normalized && !normalizedPolygons.includes(normalized) ) normalizedPolygons.push(normalized);
		}
		this._projectPolygons.length = 0;
		for ( let polygon of normalizedPolygons ) this._projectPolygons.push(polygon);
		let value = this._serializeProjectPolygonsPreference(this._projectPolygons);
		let pref = MetadataHelper.findPreference(this._project, "polygons");
		if ( pref ) {
			pref.value = value;
			return this.updatePreference(pref);
		}
		return this.createPreference("polygons", value);
	}

	_cloneProjectColors(colors = this._projectColors) {
		let clone = [];
		for ( let color of colors || [] ) {
			let normalized = this._normalizeProjectColor(color);
			if ( normalized ) clone.push(normalized);
		}
		return clone;
	}

	_cloneProjectPolygons(polygons = this._projectPolygons) {
		let clone = [];
		for ( let polygon of polygons || [] ) {
			let normalized = this._normalizeProjectPolygonModel(polygon);
			if ( normalized ) clone.push(normalized);
		}
		return clone;
	}

	_parseProjectColorsPreference(value) {
		let colors = [];
		if ( value == null || value.length === 0 ) return colors;
		let chunks = value.split(':');
		let hadError = false;
		for ( let chunk of chunks ) {
			if ( !chunk ) continue;
			let parts = chunk.split(',');
			if ( parts.length < 3 ) { hadError = true; break; }
			let red = parseInt(parts[0], 10);
			let green = parseInt(parts[1], 10);
			let blue = parseInt(parts[2], 10);
			if ( Number.isNaN(red) || Number.isNaN(green) || Number.isNaN(blue) ) { hadError = true; break; }
			colors.push({red: red, green: green, blue: blue});
		}
		if ( hadError ) return [];
		return colors;
	}

	_parseProjectPolygonsPreference(value) {
		let polygons = [];
		if ( value == null || value.length === 0 ) return polygons;
		for ( let chunk of value.split(':') ) {
			if ( !chunk ) continue;
			let normalized = this._normalizeProjectPolygonModel(chunk);
			if ( !normalized ) return [];
			if ( !polygons.includes(normalized) ) polygons.push(normalized);
		}
		return polygons;
	}

	_serializeProjectColorsPreference(colors = this._projectColors) {
		let serialized = '';
		for ( let color of colors ) {
			let normalized = this._normalizeProjectColor(color);
			if ( !normalized ) continue;
			let colorString = normalized.red+','+normalized.green+','+normalized.blue;
			if ( serialized.length === 0 ) serialized = colorString;
			else serialized = serialized+':'+colorString;
		}
		return serialized;
	}

	_serializeProjectPolygonsPreference(polygons = this._projectPolygons) {
		let serialized = '';
		for ( let polygon of polygons ) {
			let normalized = this._normalizeProjectPolygonModel(polygon);
			if ( !normalized ) continue;
			if ( serialized.length === 0 ) serialized = normalized;
			else serialized = serialized+':'+normalized;
		}
		return serialized;
	}

	_normalizeProjectColor(color) {
		if ( color == null ) return null;
		if ( Array.isArray(color) && color.length >= 3 ) {
			let red = parseInt(color[0], 10);
			let green = parseInt(color[1], 10);
			let blue = parseInt(color[2], 10);
			if ( Number.isNaN(red) || Number.isNaN(green) || Number.isNaN(blue) ) return null;
			return {red: red, green: green, blue: blue};
		}
		if ( typeof color === 'object' ) {
			if ( 'red' in color && 'green' in color && 'blue' in color ) {
				let red = parseInt(color.red, 10);
				let green = parseInt(color.green, 10);
				let blue = parseInt(color.blue, 10);
				if ( Number.isNaN(red) || Number.isNaN(green) || Number.isNaN(blue) ) return null;
				return {red: red, green: green, blue: blue};
			}
			if ( 'r' in color && 'g' in color && 'b' in color ) {
				let red = parseInt(color.r, 10);
				let green = parseInt(color.g, 10);
				let blue = parseInt(color.b, 10);
				if ( Number.isNaN(red) || Number.isNaN(green) || Number.isNaN(blue) ) return null;
				return {red: red, green: green, blue: blue};
			}
		}
		return null;
	}

	_normalizeProjectPolygonModel(polygonModel) {
		if ( typeof polygonModel !== 'string' ) return null;
		let normalized = polygonModel.trim();
		if ( normalized.length === 0 ) return null;
		if ( normalized.length === 1 ) return 'U';
		return 'U'+normalized.substring(1);
	}

	// ---------------------------------------------------------

	getTagCountForElement(base) {
		let baseID = (base instanceof YLBase) ? base.id : base;
		let manager = this;
		return new Promise(function(resolve, reject) {
			if ( !baseID || baseID <= 0 ) { resolve(0); return 0; }
			jQuery.ajax({
				url:manager._serverURL+"getTagCountForBase/"+baseID,
				type:"GET",
				headers: manager.requestHeaders()
				}).done(function(data) {
					resolve(manager._normalizeNumericResponse(data, 0));
				}).fail(function(e) { reject(e); return 0;}
			);
		});
	}

	// ---------------------------------------------------------

	getTagIDsForBase(base) {
		if ( this._state < 1 ) return this.throwError();
		let baseID = (base instanceof YLBase) ? base.id : Number(base);

		let manager = this;
		return new Promise(function(resolve, reject) {
			if ( !Number.isFinite(baseID) || baseID <= 0 ) {
				resolve([]);
				return [];
			}
			jQuery.ajax({
				url:manager._serverURL+'getTagIDsForBase/'+baseID,
				type:'GET',
				contentType:'application/json; charset=utf-8',
				dataType:'json',
				headers: manager.requestHeaders()
			}).done(function(data) {
				resolve(manager._normalizeNumericIDList(data));
				return data;
			}).fail(function(e) { reject(e); });
		});
	}

	// ---------------------------------------------------------

	getGroups() {
		if ( this._state < 1 ) return this.throwError();

		let manager = this;
		return new Promise(function(resolve, reject) {
			jQuery.ajax({
				url:manager._serverURL+"getGroups/"+manager._project.id,
				type:"GET",
				contentType:"application/json; charset=utf-8",
				dataType:"json",
				headers: manager.requestHeaders()
				}).done(function(data) {
					let groups = manager.sortGroups( data.map(group => new YLGroup(group)) );
					resolve(groups);
					return groups;
				}).fail(function(e) { reject(e); }
			);
		});
	}

	// ---------------------------------------------------------

	getTagGroups(projectID = this._project ? this._project.id : null) {
		if ( this._state < 1 ) return this.throwError();
		if ( !Number.isFinite(projectID) && this._project instanceof YLProject ) projectID = this._project.id;

		let manager = this;
		return new Promise(function(resolve, reject) {
			jQuery.ajax({
				url:manager._serverURL+'getTagGroups/'+projectID,
				type:'GET',
				contentType:'application/json; charset=utf-8',
				dataType:'json',
				headers: manager.requestHeaders()
			}).done(function(data) {
				let groups = data.map(group => new YLGroup(group));
				resolve(groups);
				return groups;
			}).fail(function(e) { reject(e); });
		});
	}

	// ---------------------------------------------------------

	createGroup(uuid = MetadataHelper.create_UUIDv4()) {
		if ( this._state < 2 ) return this.throwError();

		let manager = this;
		return new Promise(function(resolve, reject) {
			jQuery.ajax({
				url:manager._serverURL+"createGroup/project/"+manager._project.id+'/uuid/'+uuid,
				type:"POST",
				data: '',
				contentType:"application/json; charset=utf-8",
				dataType:"json",
				headers: manager.requestHeaders()
				}).done(function(data) {
					let group = new YLGroup(data);
					resolve(group);
					return group;
				}).fail(function(e) { reject(e); }
			);
		});
	}

	// ---------------------------------------------------------

	createTagGroup(uuid = MetadataHelper.create_UUIDv4()) {
		if ( this._state < 2 ) return this.throwError();

		let manager = this;
		return new Promise(function(resolve, reject) {
			jQuery.ajax({
				url:manager._serverURL+'createTagGroup/project/'+manager._project.id+'/uuid/'+uuid,
				type:'POST',
				data: '',
				contentType:'application/json; charset=utf-8',
				dataType:'json',
				headers: manager.requestHeaders()
			}).done(function(data) {
				let group = new YLGroup(data);
				resolve(group);
				return group;
			}).fail(function(e) { reject(e); });
		});
	}

	// ---------------------------------------------------------

	createObject(uuid = MetadataHelper.create_UUIDv4()) {
		if ( this._state < 2 ) return this.throwError();

		let manager = this;
		return new Promise(function(resolve, reject) {
			jQuery.ajax({
				url:manager._serverURL+'createObject/project/'+manager._project.id+'/uuid/'+uuid,
				type:'POST',
				data: '',
				contentType:'application/json; charset=utf-8',
				dataType:'json',
				headers: manager.requestHeaders()
			}).done(function(data) {
				let object = new YLObject(data);
				resolve(object);
				return object;
			}).fail(function(e) { reject(e); });
		});
	}

	// ---------------------------------------------------------

	createView(objectID, filename, repositoryIDString, file, uuid = MetadataHelper.create_UUIDv4(), options = {}) {
		if ( this._state < 2 ) return this.throwError();
		if ( objectID instanceof YLObject ) objectID = objectID.id;

		let manager = this;
		return new Promise(function(resolve, reject) {
			let formData = new FormData();
			formData.append('file', file);
			// Preserve the exact provenance in the multipart body. A PeTAL
			// companion commonly has a nested path (for example img/view.png),
			// while Apache rejects an encoded slash in a route segment before
			// Symfony can handle the otherwise valid legacy request.
			formData.append('repositoryIDString', String(repositoryIDString || ''));
			let routeRepositoryID = String(repositoryIDString || '')
				.replace(/[\\/]+/g, ' - ')
				.slice(0, 240)
				.trim() || 'Yenda client upload';
			let cleanupQuery = options && options.discardEmptyObjectOnFailure === true
				? '?discardEmptyObjectOnFailure=1'
				: '';
			jQuery.ajax({
				url: manager._serverURL + 'createView/object/' + objectID + '/filename/' + encodeURIComponent(filename) + '/repository/' + encodeURIComponent(routeRepositoryID) + '/uuid/' + uuid + cleanupQuery,
				type: 'POST',
				data: formData,
				processData: false,
				contentType: false,
				dataType: 'json',
				headers: manager.requestHeaders()
			}).done(function(data) {
				try {
					let view = new YLView(data);
					resolve(view);
					return view;
				} catch (error) {
					reject(error);
					return null;
				}
			}).fail(function(e) { reject(e); });
		});
	}

	// ---------------------------------------------------------

	createInscription(objectID, uuid = MetadataHelper.create_UUIDv4()) {
		if ( this._state < 2 ) return this.throwError();
		if ( objectID instanceof YLObject ) objectID = objectID.id;

		let manager = this;
		return new Promise(function(resolve, reject) {
			jQuery.ajax({
				url:manager._serverURL+'createInscription/object/'+objectID+'/uuid/'+uuid,
				type:'POST',
				data: '',
				contentType:'application/json; charset=utf-8',
				dataType:'json',
				headers: manager.requestHeaders()
			}).done(function(data) {
				let inscription = new YLInscription(data);
				resolve(inscription);
				return inscription;
			}).fail(function(e) { reject(e); });
		});
	}

	// ---------------------------------------------------------

	createURL(url = '', title = '', lastAccess = '', uuid = MetadataHelper.create_UUIDv4()) {
		if ( this._state < 2 ) return this.throwError();

		let manager = this;
		return new Promise(function(resolve, reject) {
			jQuery.ajax({
				url:manager._serverURL+'createURL/'+manager._project.id,
				type:'POST',
				data: JSON.stringify({
					base: 'YLURL',
					url: url,
					title: title,
					lastAccess: lastAccess,
					uuid: uuid
				}),
				contentType:'application/json; charset=utf-8',
				dataType:'json',
				headers: manager.requestHeaders()
			}).done(function(data) {
				let createdURL = new YLURL(data);
				resolve(createdURL);
				return createdURL;
			}).fail(function(e) { reject(e); });
		});
	}

	// ---------------------------------------------------------

	createText(uuid = MetadataHelper.create_UUIDv4()) {
		if ( this._state < 2 ) return this.throwError();

		let manager = this;
		return new Promise(function(resolve, reject) {
			jQuery.ajax({
				url:manager._serverURL+'createText/project/'+manager._project.id+'/uuid/'+uuid,
				type:'POST',
				data: '',
				contentType:'application/json; charset=utf-8',
				dataType:'json',
				headers: manager.requestHeaders()
			}).done(function(data) {
				let text = new YLText(data);
				resolve(text);
				return text;
			}).fail(function(e) { reject(e); });
		});
	}

	// ---------------------------------------------------------

	createLightTable(title = '', xml = '', uuid = MetadataHelper.create_UUIDv4()) {
		if ( this._state < 2 ) return this.throwError();

		let effectiveUUID = (typeof uuid === 'string' && uuid.trim().length > 0) ? uuid.trim() : MetadataHelper.create_UUIDv4();
		let providedXML = (typeof xml === 'string') ? xml.trim() : '';
		let rootMetadata = extractLightTableRootMetadata(providedXML);
		let effectiveTimestamp = (Number.isFinite(rootMetadata.timestampValue) && rootMetadata.timestampValue > 0) ? rootMetadata.timestampValue : Date.now();
		let normalizedXML = providedXML.length > 0 ? providedXML : MetadataHelper.getDefaultLightTableXML(effectiveUUID, effectiveTimestamp);

		let manager = this;
		return new Promise(function(resolve, reject) {
			jQuery.ajax({
				url:manager._serverURL+'createLightTable/'+manager._project.id,
				type:'POST',
				data: JSON.stringify({
					base: 'YLLightTable',
					title: title,
					xml: normalizedXML,
					uuid: effectiveUUID,
					timestamp: effectiveTimestamp
				}),
				contentType:'application/json; charset=utf-8',
				dataType:'json',
				headers: manager.requestHeaders()
			}).done(function(data) {
				let lightTable = new YLLightTable(data);
				resolve(lightTable);
				return lightTable;
			}).fail(function(e) { reject(e); });
		});
	}

	// ---------------------------------------------------------

	deleteGroup(groupID) {
		if ( this._state < 2 ) return this.throwError();
		if ( groupID instanceof YLGroup ) groupID = groupID.id;

		let manager = this;
		let projectID = manager._project instanceof YLProject ? manager._project.id : null;
		return new Promise(function(resolve, reject) {
			jQuery.ajax({
				url:manager._serverURL+"deleteGroup/"+groupID,
				type:"DELETE",
				headers: manager.requestHeaders()
				}).done(function(success) {
					if ( manager._asBooleanResponse(success) ) manager._clearProjectStartObjectCacheForBase(projectID, groupID);
					resolve(success);
					return success;
				}).fail(function(e) { reject(e); }
			);
		});
	}

	// ---------------------------------------------------------

	deleteTagGroup(groupID) {
		if ( this._state < 2 ) return this.throwError();
		if ( groupID instanceof YLGroup ) groupID = groupID.id;

		let manager = this;
		return new Promise(function(resolve, reject) {
			jQuery.ajax({
				url:manager._serverURL+'deleteTagGroup/'+groupID,
				type:'DELETE',
				headers: manager.requestHeaders()
				}).done(function(success) {
					resolve(manager._asBooleanResponse(success));
					return success;
				}).fail(function(e) { reject(e); }
			);
		});
	}

	// ---------------------------------------------------------

	sortGroups(groups) {
		let sortOrder = MetadataHelper.findPreferenceValue(this._project, "groupSortOrder");
		if ( groups == null || sortOrder == null ) return groups;

		sortOrder = sortOrder.split(',').map(Number);
		if ( sortOrder.length == 1 && sortOrder[0] === 0 ) sortOrder = [];
		groups.sort(function ( a, b ) {
			if ( sortOrder.indexOf(a.id) < sortOrder.indexOf(b.id) ) return -1;
			if ( sortOrder.indexOf(a.id) > sortOrder.indexOf(b.id) ) return 1;
			return 0;
		});

		return groups;
	}

	// ---------------------------------------------------------

	async updateProjectGroupSortOrder(sortOrder) {
		if ( this._state < 2 ) return this.throwError();
		let pref = MetadataHelper.findPreference(this._project, 'groupSortOrder');
		if ( pref == null ) {
			pref = await this.createPreference('groupSortOrder', sortOrder);
			return pref != null;
		}
		await this.updatePreference(pref, sortOrder);
		return true;
	}

	// ---------------------------------------------------------

	async updateProjectTemplateSortOrder(sortOrder) {
		if ( this._state < 2 ) return this.throwError();
		sortOrder = this._normalizeProjectTemplateSortOrder(this._project, sortOrder);
		let pref = MetadataHelper.findPreference(this._project, 'templateSortOrder');
		if ( pref == null ) {
			pref = await this.createPreference('templateSortOrder', sortOrder);
			if ( pref == null ) return false;
			this.sortTemplates(sortOrder);
			return true;
		}
		await this.updatePreference(pref, sortOrder);
		return true;
	}

	// ---------------------------------------------------------

	async updateTemplateFieldSortOrder(templateID, sortOrder) {
		if ( this._state < 2 ) return this.throwError();
		if ( templateID instanceof YLFlexMetadataTemplate ) templateID = templateID.id;
		if ( !Number.isFinite(templateID) || templateID <= 0 || typeof sortOrder !== 'string' ) return false;

		let manager = this;
		let success = await new Promise(function(resolve, reject) {
			jQuery.ajax({
				url: manager._serverURL + 'adminUpdateTemplateSortOrder/' + templateID,
				type: 'PATCH',
				data: JSON.stringify({sortOrder: sortOrder}),
				contentType: 'application/json; charset=utf-8',
				dataType: 'text',
				headers: manager.requestHeaders()
			}).done(function(data) {
				resolve(manager._asBooleanResponse(data));
				return data;
			}).fail(function(error) { reject(error); });
		});

		if ( !success ) return false;

		let template = this._project && Array.isArray(this._project.templates)
			? this._project.templates.find((entry) => entry && entry.id === templateID)
			: null;
		if ( template ) {
			template.sortOrder = sortOrder;
			this.sortTemplate(template);
		}

		return true;
	}

	// ---------------------------------------------------------

	async addTemplateToProject(template, projectID=this._project ? this._project.id : null) {
		if ( this._state < 2 ) return this.throwError();
		if ( projectID instanceof YLProject ) projectID = projectID.id;
		if ( !Number.isFinite(projectID) || projectID <= 0 || !template ) return false;

		let manager = this;
		let success = await new Promise(function(resolve, reject) {
			jQuery.ajax({
				url: manager._serverURL + 'adminAddTemplateToProject/project/' + projectID,
				type: 'POST',
				data: JSON.stringify(manager._serializeTemplatePayload(template)),
				contentType: 'application/json; charset=utf-8',
				dataType: 'text',
				headers: manager.requestHeaders()
			}).done(function(data) {
				resolve(manager._asBooleanResponse(data));
				return data;
			}).fail(function(error) { reject(error); });
		});

		if ( !success ) return false;
		return this.refreshCurrentProject();
	}

	// ---------------------------------------------------------

	async updateTemplate(templateID, namespaceURI='', namespaceURL='') {
		if ( this._state < 2 ) return this.throwError();
		if ( templateID instanceof YLFlexMetadataTemplate ) templateID = templateID.id;
		if ( !Number.isFinite(templateID) || templateID <= 0 ) return false;

		let manager = this;
		let success = await new Promise(function(resolve, reject) {
			jQuery.ajax({
				url: manager._serverURL + 'adminUpdateTemplate/' + templateID,
				type: 'PATCH',
				data: JSON.stringify({
					namespaceURI: namespaceURI || '',
					namespaceURL: namespaceURL || ''
				}),
				contentType: 'application/json; charset=utf-8',
				dataType: 'text',
				headers: manager.requestHeaders()
			}).done(function(data) {
				resolve(manager._asBooleanResponse(data));
				return data;
			}).fail(function(error) { reject(error); });
		});

		if ( !success ) return false;
		return this.refreshCurrentProject();
	}

	// ---------------------------------------------------------

	async removeTemplateFromProject(templateID) {
		if ( this._state < 2 ) return this.throwError();
		if ( templateID instanceof YLFlexMetadataTemplate ) templateID = templateID.id;
		if ( !Number.isFinite(templateID) || templateID <= 0 ) return false;

		let manager = this;
		let success = await new Promise(function(resolve, reject) {
			jQuery.ajax({
				url: manager._serverURL + 'adminRemoveTemplateFromProject/' + templateID,
				type: 'DELETE',
				dataType: 'text',
				headers: manager.requestHeaders()
			}).done(function(data) {
				resolve(manager._asBooleanResponse(data));
				return data;
			}).fail(function(error) { reject(error); });
		});

		if ( !success ) return false;
		return this.refreshCurrentProject();
	}

	// ---------------------------------------------------------

	async addSetToTemplate(templateID, tagname='', richText=false) {
		if ( this._state < 2 ) return this.throwError();
		if ( templateID instanceof YLFlexMetadataTemplate ) templateID = templateID.id;
		if ( !Number.isFinite(templateID) || templateID <= 0 || typeof tagname !== 'string' || tagname.length === 0 ) return false;

		let manager = this;
		let success = await new Promise(function(resolve, reject) {
			jQuery.ajax({
				url: manager._serverURL + 'adminAddSetToTemplate/template/' + templateID,
				type: 'POST',
				data: JSON.stringify({
					tagname: tagname,
					richText: !!richText
				}),
				contentType: 'application/json; charset=utf-8',
				dataType: 'json',
				headers: manager.requestHeaders()
			}).done(function(data) {
				resolve(!!data);
				return data;
			}).fail(function(error) { reject(error); });
		});

		if ( !success ) return false;
		return this.refreshCurrentProject();
	}

	// ---------------------------------------------------------

	async removeSetFromTemplate(setID) {
		if ( this._state < 2 ) return this.throwError();
		if ( setID instanceof YLFlexMetadataSet ) setID = setID.id;
		if ( !Number.isFinite(setID) || setID <= 0 ) return false;

		let manager = this;
		let success = await new Promise(function(resolve, reject) {
			jQuery.ajax({
				url: manager._serverURL + 'adminRemoveSetFromTemplate/' + setID,
				type: 'DELETE',
				dataType: 'text',
				headers: manager.requestHeaders()
			}).done(function(data) {
				resolve(manager._asBooleanResponse(data));
				return data;
			}).fail(function(error) { reject(error); });
		});

		if ( !success ) return false;
		return this.refreshCurrentProject();
	}


			async createSetDisplayName(setID, language, displayName='') {
				if ( this._state < 2 ) return this.throwError();
				if ( setID instanceof YLFlexMetadataSet ) setID = setID.id;
				if ( !Number.isFinite(setID) || setID <= 0 || typeof language !== 'string' || language.length === 0 ) return false;

				let manager = this;
				let success = await new Promise(function(resolve, reject) {
					jQuery.ajax({
						url: manager._serverURL + 'adminCreateSetDisplayName/set/' + setID,
						type: 'POST',
						data: JSON.stringify({
							language: language,
							displayName: displayName == null ? '' : String(displayName)
						}),
						contentType: 'application/json; charset=utf-8',
						dataType: 'json',
						headers: manager.requestHeaders()
					}).done(function(data) {
						resolve(!!data);
						return data;
					}).fail(function(error) { reject(error); });
				});

				if ( !success ) return false;
				return this.refreshCurrentProject();
			}

			// ---------------------------------------------------------

			async updateSetDisplayName(setID, language, displayName='') {
				if ( this._state < 2 ) return this.throwError();
				if ( setID instanceof YLFlexMetadataSet ) setID = setID.id;
				if ( !Number.isFinite(setID) || setID <= 0 || typeof language !== 'string' || language.length === 0 ) return false;

				let manager = this;
				let success = await new Promise(function(resolve, reject) {
					jQuery.ajax({
						url: manager._serverURL + 'adminUpdateSetDisplayName/set/' + setID,
						type: 'PATCH',
						data: JSON.stringify({
							language: language,
							displayName: displayName == null ? '' : String(displayName)
						}),
						contentType: 'application/json; charset=utf-8',
						dataType: 'json',
						headers: manager.requestHeaders()
					}).done(function(data) {
						resolve(!!data);
						return data;
					}).fail(function(error) { reject(error); });
				});

				if ( !success ) return false;
				return this.refreshCurrentProject();
			}

			// ---------------------------------------------------------
	// ---------------------------------------------------------

	updateGroupContentSortOrder(groupID, sortOrder) {
		if ( this._state < 2 ) return this.throwError();
		if ( groupID instanceof YLGroup ) groupID = groupID.id;
		sortOrder = typeof sortOrder === 'string' ? sortOrder : '';
		let manager = this;
		return new Promise(function(resolve, reject) {
			let url = manager._serverURL+'updateGroupSortOrder/group/'+groupID+'/sortorder';
			if ( sortOrder.length > 0 ) url += '/' + encodeURIComponent(sortOrder);
			jQuery.ajax({
				url:url,
				type:'PATCH',
				headers: manager.requestHeaders()
			}).done(function(data) {
				resolve(true);
				return true;
			}).fail(function(e) { reject(e); });
		});
	}

	// ---------------------------------------------------------

	getGroupContents(groupID) {
		if ( groupID instanceof YLGroup ) groupID = groupID.id;

		let manager = this;
		return new Promise(function(resolve, reject) {
			jQuery.ajax({
				url:manager._serverURL+"getGroupContentQuickInfo/"+groupID,
				type:"GET",
				contentType:"application/json; charset=utf-8",
				dataType:"json",
				headers: manager.requestHeaders()
				}).done(function(data) {
					let contents = data.map(content => new YLQuickInfo(content));
					resolve(contents);
					return contents;
				}).fail(function(e) { reject(e); }
			);
		});
	}

	// ---------------------------------------------------------

	async getPublicationExportOverview(projectOrId = this._project) {
		if ( this._state < 2 ) return this.throwError();

		let project = (projectOrId && typeof projectOrId === 'object') ? projectOrId : this._project;
		let projectID = (project && Number.isFinite(project.id)) ? project.id : projectOrId;
		if ( !Number.isFinite(projectID) || !this._project || this._project.id !== projectID ) {
			return {groups: [], texts: [], lightTables: []};
		}

		let defaultLanguageID = (project && project.defLang && typeof project.defLang.languageId === 'string')
			? project.defLang.languageId
			: 'de';
		let groups = await this.getGroups();
		let texts = new Map();
		let lightTables = new Map();

		let publicationGroups = (Array.isArray(groups) ? groups : []).filter((group) => (
			group instanceof YLGroup
			&& typeof group.uuid === 'string'
			&& group.uuid.length > 0
			&& group.type !== 'trash'
			&& group.type !== 'tag'
		));
		let exportableGroups = publicationGroups
			.map((group) => this._buildPublicationExportGroupEntry(group, defaultLanguageID))
			.filter((group) => group != null);

		await Promise.all(publicationGroups.map(async (group) => {
			let contents = [];
			try {
				contents = await this.getGroupContents(group.id);
			} catch (error) {
				contents = [];
			}

			for ( let info of (Array.isArray(contents) ? contents : []) ) {
				if ( !info ) continue;
				if ( info.type === 'YLText' || info.type === 'HIText' ) {
					this._addPublicationExportContentEntry(texts, info, 'Text');
					continue;
				}
				if ( info.type === 'YLLightTable' || info.type === 'HILightTable' ) {
					this._addPublicationExportContentEntry(lightTables, info, 'Lichttisch');
				}
			}
		}));

		return {
			groups: exportableGroups,
			texts: Array.from(texts.values()).sort((left, right) => this._comparePublicationExportEntries(left, right)),
			lightTables: Array.from(lightTables.values()).sort((left, right) => this._comparePublicationExportEntries(left, right))
		};
	}

	// ---------------------------------------------------------

	exportPublicationPackage(projectOrId = this._project, {metadata = [], groups = [], texts = [], lightTables = [], contentScope = null} = {}) {
		if ( this._state < 2 ) return this.throwError();
		let projectID = (projectOrId && typeof projectOrId === 'object') ? projectOrId.id : projectOrId;
		if ( !Number.isFinite(projectID) ) return this.throwError();

		let payload = {
			...(contentScope == null ? {} : {contentScope}),
			metadata: this._normalizePublicationExportUUIDs(metadata),
			groups: this._normalizePublicationExportUUIDs(groups),
			texts: this._normalizePublicationExportUUIDs(texts),
			lightTables: this._normalizePublicationExportUUIDs(lightTables)
		};

		let manager = this;
		return new Promise(function(resolve, reject) {
			jQuery.ajax({
				url: manager._buildLegacyUrl('publication/' + projectID + '/export'),
				type: 'POST',
				data: JSON.stringify(payload),
				contentType: 'application/json; charset=utf-8',
				processData: false,
				xhrFields: { responseType: 'blob' },
				headers: manager.requestHeaders()
			}).done(function(data, textStatus, jqXHR) {
				resolve({
					blob: data,
					filename: manager._extractDownloadFilename(jqXHR, 'HI-Export-' + projectID + '.zip')
				});
			}).fail(function(e) {
				reject(e);
			});
		});
	}

	// ---------------------------------------------------------

	exportPeTALProjectPackage(projectOrId = this._project, {projectXML = '', images = []} = {}) {
		if ( this._state < 2 ) return this.throwError();
		let projectID = (projectOrId && typeof projectOrId === 'object') ? projectOrId.id : projectOrId;
		if ( !Number.isFinite(projectID) ) return this.throwError();

		let normalizedXML = (typeof projectXML === 'string') ? projectXML : '';
		if ( normalizedXML.trim().length === 0 ) return Promise.reject(new Error('PeTAL-Export benoetigt eine gueltige project.xml.'));

		let payload = {
			projectXML: normalizedXML,
			images: this._normalizePeTALExportImageEntries(images)
		};

		let manager = this;
		return new Promise(function(resolve, reject) {
			jQuery.ajax({
				url: manager._buildLegacyUrl('project/' + projectID + '/petalExport'),
				type: 'POST',
				data: JSON.stringify(payload),
				contentType: 'application/json; charset=utf-8',
				processData: false,
				xhrFields: { responseType: 'blob' },
				headers: manager.requestHeaders()
			}).done(function(data, textStatus, jqXHR) {
				resolve({
					blob: data,
					filename: manager._extractDownloadFilename(jqXHR, 'HI-PeTAL-' + projectID + '.zip')
				});
			}).fail(function(e) {
				reject(e);
			});
		});
	}

	// ---------------------------------------------------------

	getAsyncExportJobs(projectOrId = this._project) {
		if ( this._state < 2 ) return this.throwError();
		let projectID = (projectOrId && typeof projectOrId === 'object') ? projectOrId.id : projectOrId;
		if ( !Number.isFinite(projectID) ) return this.throwError();

		return this._requestAsyncExportJob('export-jobs/project/' + projectID, 'GET');
	}

	// ---------------------------------------------------------

	createAsyncPublicationExportJob(projectOrId = this._project, {metadata = [], groups = [], texts = [], lightTables = [], contentScope = null} = {}) {
		if ( this._state < 2 ) return this.throwError();
		let projectID = (projectOrId && typeof projectOrId === 'object') ? projectOrId.id : projectOrId;
		if ( !Number.isFinite(projectID) ) return this.throwError();

		return this._requestAsyncExportJob('export-jobs/project/' + projectID + '/publication', 'POST', {
			...(contentScope == null ? {} : {contentScope}),
			metadata: this._normalizePublicationExportUUIDs(metadata),
			groups: this._normalizePublicationExportUUIDs(groups),
			texts: this._normalizePublicationExportUUIDs(texts),
			lightTables: this._normalizePublicationExportUUIDs(lightTables)
		});
	}

	// ---------------------------------------------------------

	createAsyncPeTALExportJob(projectOrId = this._project, {projectXML = '', images = []} = {}) {
		if ( this._state < 2 ) return this.throwError();
		let projectID = (projectOrId && typeof projectOrId === 'object') ? projectOrId.id : projectOrId;
		if ( !Number.isFinite(projectID) ) return this.throwError();

		let normalizedXML = (typeof projectXML === 'string') ? projectXML : '';
		if ( normalizedXML.trim().length === 0 ) return Promise.reject(new Error('PeTAL-Export benoetigt eine gueltige project.xml.'));

		return this._requestAsyncExportJob('export-jobs/project/' + projectID + '/petal', 'POST', {
			projectXML: normalizedXML,
			images: this._normalizePeTALExportImageEntries(images)
		});
	}

	// ---------------------------------------------------------

	advanceAsyncExportJob(jobID) {
		let normalizedID = this._normalizeAsyncExportJobID(jobID);
		if ( this._state < 2 || normalizedID.length === 0 ) return this.throwError();
		return this._requestAsyncExportJob('export-jobs/' + normalizedID + '/advance', 'POST', {});
	}

	// ---------------------------------------------------------

	cancelAsyncExportJob(jobID) {
		let normalizedID = this._normalizeAsyncExportJobID(jobID);
		if ( this._state < 2 || normalizedID.length === 0 ) return this.throwError();
		return this._requestAsyncExportJob('export-jobs/' + normalizedID + '/cancel', 'POST', {});
	}

	// ---------------------------------------------------------

	downloadAsyncExportJob(jobID, fallbackFilename = 'export.zip') {
		let normalizedID = this._normalizeAsyncExportJobID(jobID);
		if ( this._state < 2 || normalizedID.length === 0 ) return this.throwError();

		let manager = this;
		return new Promise(function(resolve, reject) {
			jQuery.ajax({
				url: manager._buildLegacyUrl('export-jobs/' + normalizedID + '/download'),
				type: 'GET',
				xhrFields: { responseType: 'blob' },
				headers: manager.requestHeaders()
			}).done(function(data, textStatus, jqXHR) {
				resolve({
					blob: data,
					filename: manager._extractDownloadFilename(jqXHR, fallbackFilename)
				});
			}).fail(function(error) {
				reject(error);
			});
		});
	}

	_normalizeAsyncExportJobID(jobID) {
		let normalized = (typeof jobID === 'string') ? jobID.trim().toLowerCase() : '';
		return /^[0-9a-f]{32}$/.test(normalized) ? normalized : '';
	}

	_requestAsyncExportJob(path, method, payload = null) {
		let manager = this;
		let options = {
			url: manager._buildLegacyUrl(path),
			type: method,
			headers: manager.requestHeaders()
		};
		if ( payload !== null ) {
			options.data = JSON.stringify(payload);
			options.contentType = 'application/json; charset=utf-8';
			options.processData = false;
		}

		return new Promise(function(resolve, reject) {
			jQuery.ajax(options).done(function(data) {
				resolve(data);
			}).fail(function(error) {
				reject(error);
			});
		});
	}

	// ---------------------------------------------------------

	researchSearch(criteria = {}) {
		if ( this._state < 2 ) return this.throwError();

		let payload = {
			q: typeof criteria.q === 'string' ? criteria.q.trim() : '',
			field: typeof criteria.field === 'string' ? criteria.field.trim() : '',
			language: typeof criteria.language === 'string' && criteria.language.length > 0
				? criteria.language
				: ((this._project && this._project.defLang) ? this._project.defLang.languageId : 'all'),
			types: Array.isArray(criteria.types) ? criteria.types : [],
			groups: Array.isArray(criteria.groups) ? criteria.groups : [],
			tags: Array.isArray(criteria.tags) ? criteria.tags : [],
			page: Number.isFinite(Number(criteria.page)) ? Math.max(1, Number(criteria.page)) : 1,
			pageSize: Number.isFinite(Number(criteria.pageSize)) ? Math.max(1, Math.min(80, Number(criteria.pageSize))) : 40
		};
		let manager = this;
		return new Promise(function(resolve, reject) {
			jQuery.ajax({
				url: manager._buildLegacyUrl('researchSearch/project/' + manager._project.id),
				type: 'POST',
				data: JSON.stringify(payload),
				contentType: 'application/json; charset=utf-8',
				dataType: 'json',
				headers: manager.requestHeaders()
			}).done(function(data) {
				if ( !data || typeof data !== 'object' || !Array.isArray(data.results) ) {
					reject({status: 502, responseJSON: 'Invalid research-search response'});
					return;
				}
				resolve({
					...data,
					results: data.results.map((content) => new YLQuickInfo(content))
				});
			}).fail(function(error) {
				reject(error);
			});
		});
	}

	_isUnsupportedResearchSearchEndpoint(error) {
		let status = Number(error && (error.status ?? (error.response && error.response.status)));
		return status === 404 || status === 405 || status === 501;
	}

	// ---------------------------------------------------------

	simpleSearch(text, language = null) {
		if ( this._state < 2 ) return this.throwError();

		let query = (typeof text === 'string') ? text.trim() : '';
		if ( query.length === 0 ) return Promise.resolve([]);

		let searchLanguage = (typeof language === 'string' && language.length > 0)
			? language
			: ((this._project && this._project.defLang) ? this._project.defLang.languageId : 'de');
		let manager = this;
		return new Promise(function(resolve, reject) {
			jQuery.ajax({
				url:manager._buildLegacyUrl('simpleSearch/project/'+manager._project.id+'/text/'+encodeURIComponent(query)+'/language/'+encodeURIComponent(searchLanguage)),
				type:'GET',
				contentType:'application/json; charset=utf-8',
				dataType:'json',
				headers: manager.requestHeaders()
			}).done(function(data) {
				let results = Array.isArray(data) ? data.map(content => new YLQuickInfo(content)) : [];
				resolve(results);
				return results;
			}).fail(function(e) { reject(e); });
		});
	}

	// ---------------------------------------------------------

	async fieldSearch(fields = [], contents = [], language = null) {
		if ( this._state < 2 ) return this.throwError();

		let criteria = this._normalizeFieldSearchCriteria(fields, contents);
		if ( criteria.length === 0 ) return Promise.resolve([]);

		let searchLanguage = (typeof language === 'string' && language.length > 0)
			? language
			: ((this._project && this._project.defLang) ? this._project.defLang.languageId : 'de');

		try {
			return await this._requestFieldSearch(criteria, searchLanguage);
		} catch (error) {
			if ( !this._isUnsupportedFieldSearchEndpoint(error) ) throw error;
			return this._fieldSearchLegacyFallback(criteria, searchLanguage);
		}
	}

	_requestFieldSearch(criteria, language) {
		let manager = this;
		return new Promise(function(resolve, reject) {
			jQuery.ajax({
				url: manager._buildLegacyUrl(
					'fieldSearch/project/'+manager._project.id+'/language/'+encodeURIComponent(language)
				),
				type: 'POST',
				data: JSON.stringify({
					fields: criteria.map((criterion) => criterion.field),
					contents: criteria.map((criterion) => criterion.content)
				}),
				contentType: 'application/json; charset=utf-8',
				dataType: 'json',
				headers: manager.requestHeaders()
			}).done(function(data) {
				resolve(Array.isArray(data) ? data.map((content) => new YLQuickInfo(content)) : []);
			}).fail(function(error) {
				reject(error);
			});
		});
	}

	_isUnsupportedFieldSearchEndpoint(error) {
		let status = Number(error && (error.status ?? (error.response && error.response.status)));
		return status === 404 || status === 405 || status === 501;
	}

	async _fieldSearchLegacyFallback(criteria, searchLanguage) {

		let resultSets = await Promise.all(criteria.map((criterion) => this.simpleSearch(criterion.content, searchLanguage)));
		let quickInfosById = new Map();
		let candidateIDs = null;
		for ( let resultSet of resultSets ) {
			let ids = new Set();
			for ( let info of (Array.isArray(resultSet) ? resultSet : []) ) {
				if ( info && Number.isFinite(info.baseID) ) {
					ids.add(info.baseID);
					if ( !quickInfosById.has(info.baseID) ) quickInfosById.set(info.baseID, info);
				}
			}
			candidateIDs = (candidateIDs == null)
				? ids
				: new Set(Array.from(candidateIDs).filter((baseID) => ids.has(baseID)));
		}

		if ( candidateIDs == null || candidateIDs.size === 0 ) return [];

		let recordsById = new Map();
		await Promise.all(Array.from(candidateIDs).map(async (baseID) => {
			try {
				recordsById.set(baseID, await this.getFlexMetadataRecords(baseID));
			} catch (error) {
				recordsById.set(baseID, []);
			}
		}));

		let filtered = [];
		for ( let baseID of candidateIDs ) {
			let info = quickInfosById.get(baseID);
			if ( !info ) continue;
			let records = recordsById.get(baseID) || [];
			if ( criteria.every((criterion) => this._matchesFieldSearchCriterion(info, records, criterion, searchLanguage)) ) {
				filtered.push(info);
			}
		}

		return filtered;
	}

	_normalizeFieldSearchCriteria(fields = [], contents = []) {
		let criteria = [];
		if ( Array.isArray(fields) && Array.isArray(contents) ) {
			let length = Math.min(fields.length, contents.length);
			for ( let index = 0; index < length; index++ ) {
				let field = (typeof fields[index] === 'string') ? fields[index].trim() : '';
				let content = (contents[index] == null) ? '' : String(contents[index]).trim();
				if ( field.length === 0 || content.length === 0 ) continue;
				criteria.push({field: field, content: content});
			}
		}
		return criteria;
	}

	_matchesFieldSearchCriterion(info, records, criterion, language) {
		if ( !criterion || typeof criterion.field !== 'string' ) return false;
		let needle = this._normalizeFieldSearchValue(criterion.content);
		if ( needle.length === 0 ) return true;

		if ( criterion.field.toLowerCase() === 'id' ) {
			return this._normalizeFieldSearchValue(info.baseID).includes(needle)
				|| this._normalizeFieldSearchValue(info.uuid).includes(needle);
		}

		if ( criterion.field.indexOf('.') < 0 ) return false;
		let fieldParts = criterion.field.split('.');
		let template = fieldParts.shift();
		let key = fieldParts.join('.');
		let candidateRecords = Array.isArray(records) ? records : [];
		if ( language !== 'all' ) candidateRecords = candidateRecords.filter((record) => record && record.language === language);

		for ( let record of candidateRecords ) {
			let value = MetadataHelper.findValue(template, key, record);
			if ( this._normalizeFieldSearchValue(value).includes(needle) ) return true;
		}

		return false;
	}

	_normalizeFieldSearchValue(value) {
		if ( value == null ) return '';
		return String(value).replace(/\s+/g, ' ').trim().toLowerCase();
	}

	// ---------------------------------------------------------

	moveToGroup(baseID, fromGroupID, toGroupID) {
		if ( this._state < 2 ) return this.throwError();
		if ( baseID instanceof YLBase ) baseID = baseID.id;
		if ( fromGroupID instanceof YLGroup ) fromGroupID = fromGroupID.id;
		if ( toGroupID instanceof YLGroup ) toGroupID = toGroupID.id;

		let manager = this;
		return new Promise(function(resolve, reject) {
			jQuery.ajax({
				url:manager._serverURL+'moveToGroup/'+baseID+'/from/'+fromGroupID+'/to/'+toGroupID,
				type:'GET',
				headers: manager.requestHeaders()
			}).done(function(data) {
				resolve(manager._asBooleanResponse(data));
				return data;
			}).fail(function(e) { reject(e); });
		});
	}

	// ---------------------------------------------------------

	copyToGroup(baseID, groupID) {
		if ( this._state < 2 ) return this.throwError();
		if ( baseID instanceof YLBase ) baseID = baseID.id;
		if ( groupID instanceof YLGroup ) groupID = groupID.id;

		let manager = this;
		return new Promise(function(resolve, reject) {
			jQuery.ajax({
				url:manager._serverURL+'copyToGroup/'+baseID+'/to/'+groupID,
				type:'GET',
				headers: manager.requestHeaders()
			}).done(function(data) {
				resolve(manager._asBooleanResponse(data));
				return data;
			}).fail(function(e) { reject(e); });
		});
	}

	// ---------------------------------------------------------

	addToGroup(baseID, groupID) {
		return this.copyToGroup(baseID, groupID);
	}

	// ---------------------------------------------------------

	moveToTrash(baseID) {
		if ( this._state < 2 ) return this.throwError();
		if ( baseID instanceof YLBase ) baseID = baseID.id;

		let manager = this;
		return new Promise(function(resolve, reject) {
			jQuery.ajax({
				url:manager._serverURL+'moveToTrash/'+baseID,
				type:'GET',
				headers: manager.requestHeaders()
			}).done(function(data) {
				resolve(manager._asBooleanResponse(data));
				return data;
			}).fail(function(e) { reject(e); });
		});
	}

	// ---------------------------------------------------------

	removeFromGroup(baseID, groupID) {
		if ( this._state < 2 ) return this.throwError();
		if ( baseID instanceof YLBase ) baseID = baseID.id;
		if ( groupID instanceof YLGroup ) groupID = groupID.id;

		let manager = this;
		return new Promise(function(resolve, reject) {
			jQuery.ajax({
				url:manager._serverURL+'removeFromGroup/'+baseID+'/group/'+groupID,
				type:'GET',
				headers: manager.requestHeaders()
			}).done(function(data) {
				resolve(manager._asBooleanResponse(data));
				return data;
			}).fail(function(e) { reject(e); });
		});
	}

	// ---------------------------------------------------------

	deleteFromProject(baseID, projectID=this._project ? this._project.id : null) {
		if ( this._state < 2 ) return this.throwError();
		if ( baseID instanceof YLBase ) baseID = baseID.id;
		if ( projectID instanceof YLProject ) projectID = projectID.id;

		let manager = this;
		return new Promise(function(resolve, reject) {
			jQuery.ajax({
				url:manager._serverURL+'deleteFromProject/project/'+projectID+'/base/'+baseID,
				type:'DELETE',
				headers: manager.requestHeaders()
			}).done(function(data) {
				let success = manager._asBooleanResponse(data);
				if ( success ) manager._clearProjectStartObjectCacheForBase(projectID, baseID);
				resolve(success);
				return data;
			}).fail(function(e) { reject(e); });
		});
	}

	// ---------------------------------------------------------

	createLayer(viewID, red, green, blue, opacity, uuid = MetadataHelper.create_UUIDv4()) {
		if ( this._state < 2 ) return this.throwError();

		let manager = this;
		return new Promise(function(resolve, reject) {
			jQuery.ajax({
				url:manager._serverURL+"createLayer/"+viewID,
				type:"POST",
				data: JSON.stringify({
					base: 'YLLayer',
					red: red,
					green: green,
					blue: blue,
					opacity: opacity,
					uuid: uuid
				}),
				contentType:"application/json; charset=utf-8",
				dataType:"json",
				headers: manager.requestHeaders()
				}).done(function(data) {
					let layer = new YLLayer(data);
					resolve(layer);
					return layer;
				}).fail(function(e) { reject(e); }
			);
		});
	}

	// ---------------------------------------------------------

	removeLayer(layerID) {
		if ( this._state < 2 ) return this.throwError();
		if ( layerID instanceof YLLayer ) layerID = layerID.id;

		let manager = this;
		return new Promise(function(resolve, reject) {
			jQuery.ajax({
				url:manager._serverURL+"removeLayer/"+layerID,
				type:'DELETE',
				headers: manager.requestHeaders()
			}).done(function(data) {
				resolve(manager._asBooleanResponse(data));
				return data;
			}).fail(function(e) { reject(e); });
		});
	}

	// ---------------------------------------------------------

	createPreference(key, value) {
		if ( this._state < 2 ) return this.throwError();
		let existing = MetadataHelper.findPreference(this._project, key);
		if ( existing ) return Promise.resolve(existing);

		let manager = this;
		return new Promise(function(resolve, reject) {
			jQuery.ajax({
				url:manager._serverURL+"createPreference/project/"+manager._project.id,
				type:"POST",
				data: JSON.stringify({
					key: key,
					value: value
				}),
				contentType:"application/json; charset=utf-8",
				dataType:"json",
				headers: manager.requestHeaders()
				}).done(function(data) {
					let pref = new YLPreference(data);
					if ( manager._project && manager._project.preferences ) {
						let existingPref = MetadataHelper.findPreference(manager._project, pref.key);
						if ( existingPref ) existingPref.value = pref.value;
						else manager._project.preferences.push(pref);
					}
					resolve(pref);
					return pref;
				}).fail(function(e) { reject(e); }
			);
		});
	}

	// ---------------------------------------------------------

	removeLayerLink(layerID) {
		if ( this._state < 2 ) return this.throwError();
		if ( layerID instanceof YLLayer ) layerID = layerID.id;

		let manager = this;
		return new Promise(function(resolve, reject) {
			jQuery.ajax({
				url:manager._serverURL+"removeLayerLink/"+layerID,
				type:"DELETE",
				headers: manager.requestHeaders()
				}).done(function(success) {
					resolve(success);
					return success;
				}).fail(function(e) { reject(e); }
			);
		});
	}

	// ---------------------------------------------------------

	setLayerLink(layerID, linkID) {
		if ( this._state < 2 ) return this.throwError();
		if ( layerID instanceof YLLayer ) layerID = layerID.id;

		let manager = this;
		return new Promise(function(resolve, reject) {
			jQuery.ajax({
				url:manager._serverURL+"setLayerLink/layer/"+layerID+"/link/"+linkID,
				type:"PATCH",
				headers: manager.requestHeaders()
				}).done(function(success) {
					resolve(success);
					return success;
				}).fail(function(e) { reject(e); }
			);
		});
	}

	// ---------------------------------------------------------

	getBaseQuickInfo(baseID) {
		if ( this._state < 2 ) return this.throwError();
		if ( baseID instanceof YLBase ) baseID = baseID.id;
		baseID = normalizeLegacyBaseReference(baseID);
		let call = 'getBaseQuickInfo/'+baseID;
		if ( baseID.length && baseID.length == 36 ) call = 'getBaseQuickInfoByUUID/project/'+this._project.id+"/uuid/"+baseID;

		let manager = this;
		return new Promise(function(resolve, reject) {
			if ( !baseID || baseID <= 0 ) { resolve(null); return null; }
			jQuery.ajax({
				url:manager._serverURL+call,
				type:"GET",
				headers: manager.requestHeaders()
				}).done(function(data) {
					let info = new YLQuickInfo(data);
					resolve(info);
					return info;
				}).fail(function(e) { reject(e); return null;}
			);
		});
	}

	// ---------------------------------------------------------

	getBaseElement(baseID) {
		if ( this._state < 2 ) return this.throwError();
		if ( baseID instanceof YLBase ) baseID = baseID.id;
		baseID = normalizeLegacyBaseReference(baseID);
		let call = 'getBaseElement/'+baseID;
		if ( baseID.length && baseID.length == 36 ) call = 'getBaseElementByUUID/project/'+this._project.id+'/uuid/'+baseID;

		let manager = this;
		return new Promise(function(resolve, reject) {
			if ( !baseID || baseID <= 0 ) { resolve(null); return null; }
			jQuery.ajax({
				url:manager._serverURL+call,
				type:"GET",
				headers: manager.requestHeaders()
				}).done(function(data) {
					let base = new YLBase(data);
					if ( data.base == 'YLObject' ) base = new YLObject(data);
					if ( data.base == 'YLGroup' ) base = new YLGroup(data);
					if ( data.base == 'YLText' ) base = new YLText(data);
					if ( data.base == 'YLView' ) base = new YLView(data);
					if ( data.base == 'YLInscription' ) base = new YLInscription(data);
					if ( data.base == 'YLLayer' ) base = new YLLayer(data);
					if ( data.base == 'YLLightTable' ) base = new YLLightTable(data);
					if ( data.base == 'YLURL' ) base = new YLURL(data);
					resolve(base);
					return base;
				}).fail(function(e) { reject(e); return null;}
			);
		});
	}

	// ---------------------------------------------------------

	getImage(baseID, size, cache=true) {
		let manager = this;
		return new Promise(function(resolve, reject) {
			if ( !baseID || baseID <= 0 ) { resolve(null); return null; }
			if ( cache && manager._thumbnailCache.has(baseID+'-'+size) ) {
				let bloburl = manager._thumbnailCache.get(baseID+'-'+size);
				resolve(bloburl);
				return bloburl;
			}
			jQuery.ajax({
				url:manager._serverURL+"getImage/"+baseID+'/'+size,
				xhrFields: { responseType: 'blob' },
				type:"GET",
				headers: manager.requestHeaders()
				}).done(function(data) {
					let url = window.URL || window.webkitURL;
					if ( data ) {
						let bloburl = url.createObjectURL(data);
						if ( cache && !manager._thumbnailCache.has(baseID+'-'+size) ) manager._thumbnailCache.set(baseID+'-'+size,bloburl);
						resolve(bloburl);
						return bloburl;
					} else {
						resolve(null);
						return null;
					}
				}).fail(function(e) {
					// The Java image loader treated unavailable media as an empty
					// preview. Keep that non-blocking workflow while preserving real
					// authentication, authorization and server failures.
					if ( e && Number(e.status) === 404 ) {
						resolve(null);
						return null;
					}
					reject(e);
					return null;
				}
			);
		});
	}

	// ---------------------------------------------------------

	getFlexMetadataRecords(base) {
		if ( this._state < 2 ) return this.throwError();
		let baseID = (base instanceof YLBase) ? base.id : Number(base);
		if ( !Number.isFinite(baseID) || baseID <= 0 ) return Promise.resolve([]);
		let manager = this;
		return new Promise(function(resolve, reject) {
			jQuery.ajax({
				url:manager._serverURL+'getFlexMetadataRecords/'+baseID,
				type:'GET',
				headers: manager.requestHeaders()
				}).done(function(data) {
					let records = Array.isArray(data) ? data.map(record => new YLFlexMetadataRecord(record)) : [];
					resolve(records);
					return records;
				}).fail(function(e) { reject(e); });
		});
	}

	createFlexMetadataRecord(base, language) {
		if ( this._state < 2 ) return this.throwError();
		let baseID = (base instanceof YLBase) ? base.id : Number(base);
		let languageID = String(language || '').trim();
		if ( !Number.isFinite(baseID) || baseID <= 0 || languageID.length === 0 ) return Promise.resolve(null);

		let manager = this;
		return new Promise(function(resolve, reject) {
			jQuery.ajax({
				url:manager._serverURL+'createFlexMetadataRecord/'+baseID+'/language/'+encodeURIComponent(languageID),
				type:'POST',
				dataType:'json',
				headers: manager.requestHeaders()
			}).done(function(data) {
				let record = data && typeof data === 'object' ? new YLFlexMetadataRecord(data) : null;
				resolve(record);
				return record;
			}).fail(function(e) { reject(e); });
		});
	}

	updateContentOwner(objectID, contentID) {
		if ( this._state < 2 ) return this.throwError();
		if ( objectID instanceof YLObject ) objectID = objectID.id;
		if ( contentID instanceof YLBase ) contentID = contentID.id;

		let manager = this;
		return new Promise(function(resolve, reject) {
			jQuery.ajax({
				url:manager._serverURL+'updateContentOwner/object/'+objectID+'/content/'+contentID,
				type:'PATCH',
				dataType:'text',
				headers: manager.requestHeaders()
			}).done(function(data) {
				resolve(manager._asBooleanResponse(data));
				return data;
			}).fail(function(e) {
				if ( e && e.status === 409 ) {
					resolve(false);
					return false;
				}
				reject(e);
			});
		});
	}

	updateFlexMetadataRecords(records, {adoptionToken=null}={}) {
		if ( this._state < 2 ) return this.throwError();
		if ( !Array.isArray(records) || records.length === 0 ) return Promise.resolve(false);
		let manager = this;
		let modelRecords = records.map(record => record instanceof YLFlexMetadataRecord ? record.model : record && record.model);
		if ( modelRecords.some(record => !record || typeof record !== 'object') ) return Promise.resolve(false);
		return new Promise(function(resolve, reject) {
			let headers = manager.requestHeaders();
			if (adoptionToken) headers['X-Yenda-Assistance-Adoption'] = adoptionToken;
			jQuery.ajax({
				url:manager._serverURL+"updateFlexMetadataRecords",
				type:"PATCH",
				data: JSON.stringify(modelRecords),
				contentType:"application/json; charset=utf-8",
				dataType:'text',
				headers
				}).done(function(data) {
					let success = manager._asBooleanResponse(data);
					resolve(success);
					return success;
				}).fail(function(e) {
					if ( e && e.status === 409 ) {
						resolve(false);
						return false;
					}
					reject(e);
				}
			);
		});
	}

	updateFlexMetadataRecord(record) {
		if ( this._state < 2 ) return this.throwError();
		let model = record instanceof YLFlexMetadataRecord ? record.model : record && record.model;
		if ( !model || typeof model !== 'object' ) return Promise.resolve(false);

		let manager = this;
		return new Promise(function(resolve, reject) {
			jQuery.ajax({
				url:manager._serverURL+'updateFlexMetadataRecord',
				type:'PATCH',
				data:JSON.stringify(model),
				contentType:'application/json; charset=utf-8',
				dataType:'json',
				headers: manager.requestHeaders()
			}).done(function(data) {
				let success = manager._asBooleanResponse(data);
				resolve(success);
				return success;
			}).fail(function(e) {
				if ( e && e.status === 409 ) {
					resolve(false);
					return false;
				}
				reject(e);
			});
		});
	}

	// ---------------------------------------------------------

	updatePreference(prefID, value) {
		if ( this._state < 2 ) return this.throwError();
		if ( prefID instanceof YLPreference ) {
			value = prefID.value;
			prefID = prefID.id;
		}
		let manager = this;
		return new Promise(function(resolve, reject) {
			jQuery.ajax({
				url:manager._serverURL+"updatePreference/pref/"+prefID,
				type:"PATCH",
				data: (value != null) ? value : '',
				contentType:"application/json; charset=utf-8",
				dataType:"text",
				headers: manager.requestHeaders()
				}).done(function(data) {
					if ( manager._project && manager._project.preferences ) {
						let pref = manager._project.preferences.find(pref => pref.id === prefID);
						if ( pref ) {
							pref.value = value;
							if ( pref.key === 'colors' ) {
								manager._projectColors.length = 0;
								let parsedColors = manager._parseProjectColorsPreference(value);
								for ( let color of parsedColors ) manager._projectColors.push(color);
							}
								if ( pref.key === 'polygons' ) {
									manager._projectPolygons.length = 0;
									let parsedPolygons = manager._parseProjectPolygonsPreference(value);
									for ( let polygon of parsedPolygons ) manager._projectPolygons.push(polygon);
								}
							if ( pref.key === 'templateSortOrder' ) manager.sortTemplates(value);
						}
					}
					resolve(data);
					return data;
				}).fail(function(e) { reject(e); }
			);
		});
	}

	// ---------------------------------------------------------

	updateLayerProperties(layerID, red, green, blue, opacity, polygons, options={}) {
		if ( this._state < 2 ) return this.throwError();
		if ( layerID instanceof YLLayer ) {
			let layer = layerID;
			layerID = layer.id;
			red = layer.red;
			green = layer.green;
			blue = layer.blue;
			opacity = layer.opacity;
			polygons = layer.polygons;
		}

		let manager = this;
		let headers = manager.requestHeaders();
		if ( options && typeof options.adoptionToken === 'string' && options.adoptionToken.length > 0 ) {
			headers = {...headers, 'X-Yenda-Assistance-Adoption': options.adoptionToken};
		}
		return new Promise(function(resolve, reject) {
			jQuery.ajax({
				url:manager._serverURL+"updateLayerProperties",
				type:"PATCH",
				data: JSON.stringify({
					id: layerID,
					red: red,
					green: green,
					blue: blue,
					opacity: opacity,
					polygons: polygons
				}),
				contentType:"application/json; charset=utf-8",
				dataType:"text",
				headers: headers
				}).done(function(data) {
					resolve(data);
					return data;
				}).fail(function(e) { reject(e); }
			);
		});
	}

	// ---------------------------------------------------------

	updateLightTable(lightTable) {
		if ( this._state < 2 ) return this.throwError();
		let manager = this;
		return new Promise(function(resolve, reject) {
			if ( !(lightTable instanceof YLLightTable) ) {
				manager.throwError();
				reject(false);
				return false;
			}
			jQuery.ajax({
				url:manager._serverURL+'updateLightTable',
				type:'PATCH',
				data: JSON.stringify(lightTable.model),
				contentType:'application/json; charset=utf-8',
				headers: manager.requestHeaders()
			}).done(function(data) {
				resolve(manager._asBooleanResponse(data));
				return data;
			}).fail(function(e) { reject(e); });
		});
	}

	// ---------------------------------------------------------

	updateURL(url) {
		if ( this._state < 2 ) return this.throwError();
		let manager = this;
		return new Promise(function(resolve, reject) {
			if ( !(url instanceof YLURL) ) {
				manager.throwError();
				reject(false);
				return false;
			}
			jQuery.ajax({
				url:manager._serverURL+"updateURL",
				type:"PATCH",
				data: JSON.stringify(url.model),
				contentType:"application/json; charset=utf-8",
				headers: manager.requestHeaders()
				}).done(function(data) {
					resolve(data);
					return data;
				}).fail(function(e) { reject(e); }
			);
		});
	}

	// ---------------------------------------------------------

	updateObjectSortOrder(objectID, sortOrder) {
		if ( this._state < 1 ) return this.throwError();
		if ( objectID instanceof YLObject ) objectID = objectID.id;
		sortOrder = typeof sortOrder === 'string' ? sortOrder : '';

		let manager = this;
		return new Promise(function(resolve, reject) {
			let url = manager._serverURL+'updateObjectSortOrder/object/'+objectID+'/sortorder';
			if ( sortOrder.length > 0 ) url += '/' + encodeURIComponent(sortOrder);
			jQuery.ajax({
				url:url,
				type:"PATCH",
				accept: "application/json; charset=utf-8",
				contentType:"application/json; charset=utf-8",
				headers: manager.requestHeaders()
				}).done(function(data) {
					resolve(data);
					return data;
				}).fail(function(e) { reject(e); }
			);
		});
	}


	// ---------------------------------------------------------

	setDefaultView(objectID, contentID) {
		if ( this._state < 1 ) return this.throwError();
		if ( objectID instanceof YLObject ) objectID = objectID.id;
		if ( contentID instanceof YLBase ) contentID = contentID.id;

		let manager = this;
		return new Promise(function(resolve, reject) {
			jQuery.ajax({
				url:manager._serverURL+'setDefaultView/object/'+objectID+'/content/'+contentID,
				type:'PATCH',
				headers: manager.requestHeaders()
				}).done(function(data) {
					resolve(manager._asBooleanResponse(data));
					return data;
				}).fail(function(e) { reject(e); }
			);
		});
	}

	// ---------------------------------------------------------

	removeDefaultView(objectID) {
		if ( this._state < 1 ) return this.throwError();
		if ( objectID instanceof YLObject ) objectID = objectID.id;

		let manager = this;
		return new Promise(function(resolve, reject) {
			jQuery.ajax({
				url:manager._serverURL+'removeDefaultView/object/'+objectID,
				type:'DELETE',
				headers: manager.requestHeaders()
				}).done(function(data) {
					resolve(manager._asBooleanResponse(data));
					return data;
				}).fail(function(e) { reject(e); }
			);
		});
	}

	// ---------------------------------------------------------

	updateViewSortOrder(viewID, sortOrder) {
		if ( this._state < 1 ) return this.throwError();
		if ( viewID instanceof YLView ) viewID = viewID.id;
		sortOrder = typeof sortOrder === 'string' ? sortOrder : '';

		let manager = this;
		return new Promise(function(resolve, reject) {
			let url = manager._serverURL+'updateViewSortOrder/view/'+viewID+'/sortorder';
			if ( sortOrder.length > 0 ) url += '/' + encodeURIComponent(sortOrder);
			jQuery.ajax({
				url:url,
				type:"PATCH",
				accept: "application/json; charset=utf-8",
				contentType:"application/json; charset=utf-8",
				headers: manager.requestHeaders()
				}).done(function(data) {
					resolve(data);
					return data;
				}).fail(function(e) { reject(e); }
			);
		});
	}

	// ---------------------------------------------------------

	async logout() {
		if ( this._logoutPromise ) {
			await this._logoutPromise;
			return true;
		}
		let sessionLogout = null;
		if ( this._browserSessionActive && this._browserSessionURL && this._browserSessionCSRFToken ) {
			sessionLogout = this._ajaxResult({
				url: this._browserSessionURL,
				type: 'DELETE',
				headers: {'X-Yenda-CSRF-Token': this._browserSessionCSRFToken}
			});
			this._logoutPromise = sessionLogout;
		}
		this._username = "";
		this._password = "";
		this._clearBrowserSessionCredentials();
		this._lastAuthenticationFailure = null;
		this._reauthenticationRequired = false;
		this._reauthenticationUsername = '';
		this.cancelPendingMfaChallenge();
		if ( this._authenticationRequestGuard ) this._authenticationRequestGuard.reset();
		this._resetSessionState();

		if ( sessionLogout ) await sessionLogout;
		this._logoutPromise = null;
		return true;
	}

	// ---------------------------------------------------------



}
