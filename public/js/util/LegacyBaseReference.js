/**
 * Normalizes a persisted legacy base reference for REST lookups only.
 *
 * Rich-text and PeTAL imports may retain fragment-qualified UUIDs (`#uuid`),
 * PeTAL URLs or Java-style references with a trailing slash. Callers must keep
 * the persisted value untouched and use this normalized value only when
 * resolving the referenced base through the service.
 */
export function normalizeLegacyBaseReference(reference) {
	if ( typeof reference === 'number' ) return reference;
	if ( reference == null ) return '';

	let normalized = String(reference).trim().replace(/^petal:\/\//i, '');
	while ( normalized.endsWith('/') ) normalized = normalized.substring(0, normalized.length - 1);

	let fragmentIndex = normalized.lastIndexOf('#');
	if ( fragmentIndex >= 0 && fragmentIndex < normalized.length - 1 ) {
		normalized = normalized.substring(fragmentIndex + 1);
	} else {
		let pathIndex = normalized.lastIndexOf('/');
		if ( pathIndex >= 0 ) normalized = normalized.substring(pathIndex + 1);
		if ( normalized.startsWith('#') ) normalized = normalized.substring(1);
	}

	return normalized.trim();
}
