export const PUBLICATION_EDITOR_STAGES = Object.freeze([
	Object.freeze({id: 'content', number: 1, labelKey: 'publication.stage.content'}),
	Object.freeze({id: 'rights', number: 2, labelKey: 'publication.stage.rights'}),
	Object.freeze({id: 'publish', number: 3, labelKey: 'publication.stage.publish'})
]);

export function publicationLabel(publication, fallback='Untitled publication') {
	let labels = publication && publication.text && publication.text.labels;
	if ( labels && typeof labels === 'object' ) {
		for ( let value of Object.values(labels) ) {
			if ( typeof value === 'string' && value.trim() ) return value.trim();
		}
	}
	return fallback;
}

export function publicationConflict(error) {
	if ( !error || error.reason !== 'publication_draft_version_conflict' ) return null;
	return {
		reason: error.reason,
		submittedDraftVersion: Number.isInteger(error.submittedDraftVersion) ? error.submittedDraftVersion : null,
		currentDraftVersion: Number.isInteger(error.currentDraftVersion) ? error.currentDraftVersion : null
	};
}

export function rightsConfigurationFromForm(values, language) {
	let present = (value) => typeof value === 'string' && value.trim() !== '';
	let statementPresent = values.statementState === 'REVIEWED_PRESENT';
	let providerPresent = values.providerState === 'REVIEWED_PRESENT';
	let homepagePresent = values.homepageState === 'REVIEWED_PRESENT';
	return {
		inheritanceMode: values.inheritanceMode || 'OVERRIDE',
		rightsReviewState: values.rightsReviewState || 'UNREVIEWED',
		rightsUri: values.rightsReviewState === 'REVIEWED_WITH_RIGHTS' ? (values.rightsUri || null) : null,
		requiredStatement: {
			reviewState: values.statementState || 'UNREVIEWED',
			label: statementPresent && present(values.statementLabel) ? {[language]: values.statementLabel.trim()} : {},
			value: statementPresent && present(values.statementValue) ? {[language]: values.statementValue.trim()} : {}
		},
		provider: {
			reviewState: values.providerState || 'UNREVIEWED',
			id: providerPresent && present(values.providerId) ? values.providerId.trim() : null,
			label: providerPresent && present(values.providerLabel) ? {[language]: values.providerLabel.trim()} : {},
			homepages: providerPresent && present(values.providerHomepage) ? [{url: values.providerHomepage.trim(), label: {[language]: values.providerLabel.trim()}}] : []
		},
		homepages: {
			reviewState: values.homepageState || 'UNREVIEWED',
			items: homepagePresent && present(values.homepageUrl) ? [{url: values.homepageUrl.trim(), label: {[language]: (values.homepageLabel || values.homepageUrl).trim()}}] : []
		}
	};
}

export function safeReasonCode(error, fallback='publication_editor_request_failed') {
	let reason = error && typeof error.reason === 'string' ? error.reason : fallback;
	return /^[a-z0-9_]{3,64}$/.test(reason) ? reason : fallback;
}
