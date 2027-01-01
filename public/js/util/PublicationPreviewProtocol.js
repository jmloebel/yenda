import {t} from './Localization.js';

export const PUBLICATION_PREVIEW_MESSAGE_TYPE = 'yenda:publication-preview';

export const PUBLICATION_PREVIEW_STATES = Object.freeze({
	NO_PROJECT: 'no-project',
	MISSING_TOKEN: 'missing-token',
	LOADING: 'loading',
	READY: 'ready',
	ERROR: 'error'
});

const MESSAGE_STATES = new Set([
	PUBLICATION_PREVIEW_STATES.LOADING,
	PUBLICATION_PREVIEW_STATES.READY,
	PUBLICATION_PREVIEW_STATES.ERROR
]);

export function normalizePublicationPreviewMessage(data, expectedProjectID, expectedSession='') {
	if ( !data || typeof data !== 'object' || data.type !== PUBLICATION_PREVIEW_MESSAGE_TYPE ) return null;
	if ( !MESSAGE_STATES.has(data.status) ) return null;

	let projectID = Number(data.projectId);
	if ( !Number.isInteger(projectID) || projectID <= 0 || projectID !== Number(expectedProjectID) ) return null;

	let session = data.session == null ? '' : String(data.session);
	if ( String(expectedSession || '') !== session ) return null;

	return {
		status: data.status,
		projectID: projectID,
		session: session,
		message: typeof data.message === 'string' ? data.message.trim().substring(0, 500) : ''
	};
}

export function getPublicationPreviewPresentation(state, detail='') {
	let presentations = {
		[PUBLICATION_PREVIEW_STATES.NO_PROJECT]: {
			label: t('preview.state.noProject.label'),
			title: t('preview.state.noProject.title'),
			detail: t('preview.state.noProject.detail'),
			icon: 'fas fa-folder-open'
		},
		[PUBLICATION_PREVIEW_STATES.MISSING_TOKEN]: {
			label: t('preview.state.missingToken.label'),
			title: t('preview.state.missingToken.title'),
			detail: t('preview.state.missingToken.detail'),
			icon: 'fas fa-key'
		},
		[PUBLICATION_PREVIEW_STATES.LOADING]: {
			label: t('preview.state.loading.label'),
			title: t('preview.state.loading.title'),
			detail: t('preview.state.loading.detail'),
			icon: 'fas fa-circle-notch fa-spin'
		},
		[PUBLICATION_PREVIEW_STATES.READY]: {
			label: t('preview.state.ready.label'),
			title: t('preview.state.ready.title'),
			detail: t('preview.state.ready.detail'),
			icon: 'fas fa-check-circle'
		},
		[PUBLICATION_PREVIEW_STATES.ERROR]: {
			label: t('preview.state.error.label'),
			title: t('preview.state.error.title'),
			detail: t('preview.state.error.detail'),
			icon: 'fas fa-exclamation-triangle'
		}
	};

	let presentation = presentations[state] || presentations[PUBLICATION_PREVIEW_STATES.ERROR];
	return Object.assign({}, presentation, detail ? {detail: String(detail)} : {});
}
