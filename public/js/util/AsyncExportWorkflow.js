import {t} from './Localization.js';

export const ASYNC_EXPORT_STATUSES = Object.freeze({
	QUEUED: 'queued',
	RUNNING: 'running',
	COMPLETE: 'complete',
	FAILED: 'failed',
	CANCELLED: 'cancelled'
});

const ACTIVE_STATUSES = new Set([ASYNC_EXPORT_STATUSES.QUEUED, ASYNC_EXPORT_STATUSES.RUNNING]);

export function normalizeAsyncExportJob(value) {
	if ( !value || typeof value !== 'object' ) return null;
	let id = typeof value.id === 'string' ? value.id.trim().toLowerCase() : '';
	if ( !/^[0-9a-f]{32}$/.test(id) ) return null;

	let status = Object.values(ASYNC_EXPORT_STATUSES).includes(value.status)
		? value.status
		: ASYNC_EXPORT_STATUSES.FAILED;
	let progress = Number(value.progress);
	if ( !Number.isFinite(progress) ) progress = 0;
	progress = Math.max(0, Math.min(100, Math.round(progress)));

	return Object.freeze({
		id,
		type: value.type === 'petal' ? 'petal' : 'publication',
		typeLabel: typeof value.typeLabel === 'string' && value.typeLabel.trim().length > 0
			? value.typeLabel.trim()
			: (value.type === 'petal' ? 'PeTAL-3.0-Paket' : 'Publikation / Backup'),
		projectId: Number(value.projectId) || 0,
		filename: typeof value.filename === 'string' && value.filename.trim().length > 0 ? value.filename.trim() : 'export.zip',
		status,
		phase: typeof value.phase === 'string' ? value.phase : '',
		message: typeof value.message === 'string' ? value.message.trim() : '',
		error: typeof value.error === 'string' && value.error.trim().length > 0 ? value.error.trim() : null,
		progress,
		processedItems: Math.max(0, Number(value.processedItems) || 0),
		totalItems: Math.max(1, Number(value.totalItems) || 1),
		createdAt: normalizeDate(value.createdAt),
		updatedAt: normalizeDate(value.updatedAt),
		completedAt: normalizeDate(value.completedAt),
		expiresAt: normalizeDate(value.expiresAt),
		canCancel: ACTIVE_STATUSES.has(status) && value.canCancel !== false,
		canDownload: status === ASYNC_EXPORT_STATUSES.COMPLETE && value.canDownload !== false
	});
}

export function normalizeAsyncExportJobs(values) {
	if ( !Array.isArray(values) ) return [];
	return values
		.map(normalizeAsyncExportJob)
		.filter((job) => job != null)
		.sort((left, right) => dateValue(right.createdAt) - dateValue(left.createdAt));
}

export function mergeAsyncExportJob(jobs, value) {
	let job = normalizeAsyncExportJob(value);
	if ( !job ) return normalizeAsyncExportJobs(jobs);
	let merged = [job];
	for ( let candidate of normalizeAsyncExportJobs(jobs) ) {
		if ( candidate.id !== job.id ) merged.push(candidate);
	}
	return normalizeAsyncExportJobs(merged);
}

export function shouldPollAsyncExportJobs(jobs) {
	return normalizeAsyncExportJobs(jobs).some((job) => ACTIVE_STATUSES.has(job.status));
}

export function getAsyncExportJobPresentation(jobValue) {
	let job = normalizeAsyncExportJob(jobValue);
	if ( !job ) return {label: t('export.jobs.state.unknown'), tone: 'danger', icon: 'fas fa-exclamation-triangle'};

	switch (job.status) {
		case ASYNC_EXPORT_STATUSES.QUEUED:
			return {label: t('export.jobs.state.queued'), tone: 'queued', icon: 'fas fa-clock'};
		case ASYNC_EXPORT_STATUSES.RUNNING:
			return {label: t('export.jobs.state.running'), tone: 'running', icon: 'fas fa-spinner fa-spin'};
		case ASYNC_EXPORT_STATUSES.COMPLETE:
			return {label: t('export.jobs.state.complete'), tone: 'success', icon: 'fas fa-check-circle'};
		case ASYNC_EXPORT_STATUSES.CANCELLED:
			return {label: t('export.jobs.state.cancelled'), tone: 'muted', icon: 'fas fa-ban'};
		default:
			return {label: t('export.jobs.state.failed'), tone: 'danger', icon: 'fas fa-exclamation-triangle'};
	}
}

export function getAsyncExportJobTypeLabel(jobValue) {
	let job = normalizeAsyncExportJob(jobValue);
	if ( !job ) return t('export.jobs.type.publication');
	return t(job.type === 'petal' ? 'export.jobs.type.petal' : 'export.jobs.type.publication');
}

export function getAsyncExportJobMessage(jobValue) {
	let job = normalizeAsyncExportJob(jobValue);
	if ( !job ) return t('export.jobs.state.unknown');
	if ( job.status === ASYNC_EXPORT_STATUSES.FAILED ) return t('export.jobs.message.failed');
	if ( job.status === ASYNC_EXPORT_STATUSES.CANCELLED ) return t('export.jobs.message.cancelled');
	if ( job.status === ASYNC_EXPORT_STATUSES.COMPLETE ) return t('export.jobs.message.ready');
	if ( job.phase === 'preparing' ) return t('export.jobs.message.preparing');
	if ( job.phase === 'media' ) return t(job.type === 'petal' ? 'export.jobs.message.petalMedia' : 'export.jobs.message.publicationMedia');
	return t('export.jobs.message.queued');
}

function normalizeDate(value) {
	if ( value instanceof Date && Number.isFinite(value.getTime()) ) return value;
	if ( typeof value !== 'string' || value.length === 0 ) return null;
	let date = new Date(value);
	return Number.isFinite(date.getTime()) ? date : null;
}

function dateValue(value) {
	return value instanceof Date && Number.isFinite(value.getTime()) ? value.getTime() : 0;
}
