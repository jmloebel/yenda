const STATUS_STATES = new Set(['healthy', 'degraded', 'unavailable', 'unknown']);
const CHECK_IDS = new Set([
	'application', 'database', 'mediaStorage', 'exportQueue', 'exportWorker', 'notifications', 'recentIncidents',
	'backupEvidence', 'restoreDrillEvidence', 'mediaFixityEvidence'
]);
const ASSURANCE_IDS = new Set(['backupEvidence', 'restoreDrillEvidence', 'mediaFixityEvidence']);
const EXTENSION_IDS = new Set(['searchIndex', 'iiif', 'researchAssistance']);
const INCIDENT_CATEGORIES = new Set(['application', 'database', 'resource', 'exportPublication', 'exportPetal']);
const INCIDENT_SEVERITIES = new Set(['warning', 'error', 'critical']);
const INCIDENT_SOURCES = new Set(['request', 'background']);
const CORRELATION_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const SOURCE_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;

const STATE_PRESENTATION = Object.freeze({
	healthy: {label: 'In Ordnung', icon: 'fa-circle-check'},
	degraded: {label: 'Beeinträchtigt', icon: 'fa-triangle-exclamation'},
	unavailable: {label: 'Nicht verfügbar', icon: 'fa-circle-xmark'},
	unknown: {label: 'Unbekannt', icon: 'fa-circle-question'}
});

const CHECK_LABELS = Object.freeze({
	application: 'Anwendung',
	database: 'Datenbank',
	mediaStorage: 'Medienspeicher',
	exportQueue: 'Exportwarteschlange',
	exportWorker: 'Exportdienst',
	notifications: 'Benachrichtigungsdienst',
	recentIncidents: 'Aktuelle Störungen',
	backupEvidence: 'Datensicherungsnachweis',
	restoreDrillEvidence: 'Wiederherstellungstest',
	mediaFixityEvidence: 'Medienintegritätsprüfung',
	searchIndex: 'Forschungssuchindex',
	iiif: 'IIIF-Bereitstellung',
	researchAssistance: 'Forschungsassistenz'
});

const INCIDENT_LABELS = Object.freeze({
	application: 'Anwendungsfehler',
	database: 'Datenbankstörung',
	resource: 'Ressourcenengpass',
	exportPublication: 'Publikationsexport',
	exportPetal: 'PeTAL-Export'
});

export function operationalStatePresentation(state) {
	return STATE_PRESENTATION[state] || STATE_PRESENTATION.unknown;
}

export function operationalCheckLabel(id) {
	return CHECK_LABELS[id] || id;
}

export function operationalIncidentLabel(category) {
	return INCIDENT_LABELS[category] || category;
}

export function formatOperationalDate(value) {
	let date = new Date(value);
	return Number.isNaN(date.getTime()) ? 'Keine verlässliche Zeitangabe' : date.toLocaleString('de-DE', {dateStyle: 'medium', timeStyle: 'medium'});
}

export function formatOperationalAge(value) {
	let seconds = Number(value);
	if ( !Number.isFinite(seconds) || seconds < 0 ) return 'unbekannt';
	if ( seconds < 60 ) return 'gerade eben';
	if ( seconds < 3600 ) return `vor ${Math.floor(seconds / 60)} Min.`;
	if ( seconds < 86400 ) return `vor ${Math.floor(seconds / 3600)} Std.`;
	return `vor ${Math.floor(seconds / 86400)} Tagen`;
}

export function operationalCheckDetail(check) {
	let data = check.data || {};
	if ( ASSURANCE_IDS.has(check.id) ) {
		if ( !check.configured ) return 'Für diesen externen Nachweis ist keine Quelle konfiguriert.';
		if ( check.evidence === 'invalid_configuration' ) return 'Die konfigurierte Nachweisquelle ist ungültig.';
		let source = data.source || '–';
		if ( check.evidence === 'recent' ) return `Aktueller erfolgreicher Nachweis durch „${source}“.`;
		if ( check.evidence === 'stale' ) return `Der letzte erfolgreiche Nachweis durch „${source}“ ist zu alt.`;
		if ( check.evidence === 'failed' ) return `Der letzte Versuch durch „${source}“ ist fehlgeschlagen.`;
		return `Von „${source}“ liegt kein gültiger Nachweis vor.`;
	}
	if ( check.id === 'application' ) return `Service ${data.serviceVersion || '–'} · Release ${data.release || '–'} · ${data.environment || '–'} · PHP ${data.phpVersion || '–'}`;
	if ( check.id === 'database' ) return 'Verbindung und einfache Leseabfrage der Yenda-Datenbank.';
	if ( check.id === 'mediaStorage' ) return 'Lese- und Schreibzugriff auf den konfigurierten Medienspeicher.';
	if ( check.id === 'exportQueue' ) {
		let counts = data.counts || {};
		return `${Number(counts.queued) || 0} wartend · ${Number(counts.running) || 0} aktiv · ${Number(counts.complete) || 0} abgeschlossen · ${Number(counts.failed) || 0} fehlgeschlagen · ${Number(data.stalled) || 0} blockiert`;
	}
	if ( check.id === 'recentIncidents' ) return `${Number(data.count) || 0} redigierte Störungsmeldungen innerhalb von ${Number(data.retentionDays) || 0} Tagen.`;
	if ( check.id === 'exportWorker' || check.id === 'notifications' ) {
		if ( check.evidence === 'recent' ) return 'Der letzte Betriebsnachweis ist aktuell.';
		if ( check.evidence === 'stale' ) return 'Der letzte Betriebsnachweis ist veraltet.';
		if ( check.evidence === 'invalid' ) return 'Der Betriebsnachweis ist ungültig.';
		return 'Noch kein Betriebsnachweis vorhanden.';
	}
	return 'Kein weiterer Detailnachweis verfügbar.';
}

export function normalizeOperationalStatus(response) {
	if ( !response || response.schemaVersion !== 1 || response.scope !== 'system' ) return null;
	let checks = Array.isArray(response.checks)
		? response.checks.map(normalizeCheck).filter(Boolean)
		: [];
	if ( checks.length === 0 ) return null;
	return {
		schemaVersion: 1,
		scope: 'system',
		generatedAt: typeof response.generatedAt === 'string' ? response.generatedAt : '',
		overall: STATUS_STATES.has(response.overall) ? response.overall : 'unknown',
		checks,
		incidentLog: normalizeIncidentLog(response.incidentLog),
		extensions: Array.isArray(response.extensions)
			? response.extensions.map(normalizeExtension).filter(Boolean)
			: []
	};
}

function normalizeCheck(check) {
	if ( !check || !CHECK_IDS.has(check.id) ) return null;
	return {
		id: check.id,
		state: STATUS_STATES.has(check.state) ? check.state : 'unknown',
		required: check.required === true,
		configured: check.configured !== false,
		observedAt: typeof check.observedAt === 'string' ? check.observedAt : null,
		ageSeconds: Number.isFinite(Number(check.ageSeconds)) ? Math.max(0, Number(check.ageSeconds)) : null,
		evidence: typeof check.evidence === 'string' ? check.evidence : 'missing',
		data: normalizeCheckData(check)
	};
}

function normalizeCheckData(check) {
	let data = check.data && typeof check.data === 'object' && !Array.isArray(check.data) ? check.data : {};
	if ( ASSURANCE_IDS.has(check.id) ) return {
		source: SOURCE_ID_PATTERN.test(data.source || '') ? data.source : null,
		lastOutcome: ['success', 'failure'].includes(data.lastOutcome) ? data.lastOutcome : null,
		lastAttemptAt: typeof data.lastAttemptAt === 'string' ? data.lastAttemptAt : null,
		maxAgeSeconds: Number.isFinite(Number(data.maxAgeSeconds)) ? Math.max(0, Number(data.maxAgeSeconds)) : null
	};
	if ( check.id === 'application' ) return {
		serviceVersion: String(data.serviceVersion || '').slice(0, 32),
		release: String(data.release || '').slice(0, 80),
		environment: String(data.environment || '').slice(0, 16),
		phpVersion: String(data.phpVersion || '').slice(0, 16)
	};
	if ( check.id === 'exportQueue' ) {
		let counts = data.counts && typeof data.counts === 'object' ? data.counts : {};
		return {
			counts: Object.fromEntries(['queued', 'running', 'complete', 'failed', 'cancelled'].map((key) => [key, Math.max(0, Number(counts[key]) || 0)])),
			stalled: Math.max(0, Number(data.stalled) || 0)
		};
	}
	if ( check.id === 'recentIncidents' ) return {
		count: Math.max(0, Number(data.count) || 0),
		retentionDays: Math.max(0, Number(data.retentionDays) || 0)
	};
	return {};
}

function normalizeIncidentLog(value) {
	let fallback = {available: false, retentionDays: 7, total: 0, truncated: false, items: []};
	if ( !value || typeof value !== 'object' || Array.isArray(value) ) return fallback;
	let items = Array.isArray(value.items) ? value.items.map(normalizeIncident).filter(Boolean).slice(0, 50) : [];
	let total = Number.isFinite(Number(value.total)) ? Math.max(items.length, Math.min(500, Math.floor(Number(value.total)))) : items.length;
	return {
		available: value.available === true,
		retentionDays: Number.isFinite(Number(value.retentionDays)) ? Math.max(1, Math.min(365, Math.floor(Number(value.retentionDays)))) : 7,
		total,
		truncated: value.truncated === true,
		items
	};
}

function normalizeIncident(item) {
	if ( !item || !CORRELATION_ID_PATTERN.test(item.correlationId || '') ) return null;
	if ( !INCIDENT_CATEGORIES.has(item.category) || !INCIDENT_SEVERITIES.has(item.severity) || !INCIDENT_SOURCES.has(item.source) ) return null;
	if ( typeof item.occurredAt !== 'string' || Number.isNaN(Date.parse(item.occurredAt)) ) return null;
	let projectID = Number(item.projectId);
	return {
		correlationId: item.correlationId,
		category: item.category,
		severity: item.severity,
		source: item.source,
		occurredAt: item.occurredAt,
		projectId: Number.isSafeInteger(projectID) && projectID > 0 ? projectID : null
	};
}

function normalizeExtension(extension) {
	if ( !extension || !EXTENSION_IDS.has(extension.id) || extension.configured !== false ) return null;
	return {id: extension.id, configured: false};
}

export {ASSURANCE_IDS};
