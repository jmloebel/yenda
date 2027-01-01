const DOMAINS = Object.freeze({
	source: 'YENDA-ASSISTANCE-SOURCE\0',
	targetBefore: 'YENDA-ASSISTANCE-TARGET-BEFORE\0',
	value: 'YENDA-ASSISTANCE-VALUE\0'
});

/** RFC 8785/JCS subset shared with the server integrity profile. */
export function canonicalizeAssistanceValue(value) {
	if (value === null) return 'null';
	if (typeof value === 'boolean') return value ? 'true' : 'false';
	if (typeof value === 'number') {
		if (!Number.isSafeInteger(value)) throw new TypeError('Assistance fingerprints permit safe integers only.');
		return String(value);
	}
	if (typeof value === 'string') return JSON.stringify(value);
	if (Array.isArray(value)) return '[' + value.map(canonicalizeAssistanceValue).join(',') + ']';
	if (!value || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype) {
		throw new TypeError('Unsupported assistance fingerprint value.');
	}
	let keys = Object.keys(value).sort();
	return '{' + keys.map(key => JSON.stringify(key) + ':' + canonicalizeAssistanceValue(value[key])).join(',') + '}';
}

export function assistanceFingerprintBytes(kind, material) {
	let domain = DOMAINS[kind];
	if (!domain) throw new TypeError('Unknown assistance fingerprint domain.');
	let payload = kind === 'value' ? {value: String(material)} : material;
	return new TextEncoder().encode(domain + canonicalizeAssistanceValue(payload));
}

export async function assistanceFingerprintHex(kind, material) {
	if (!globalThis.crypto?.subtle) throw new Error('Web Crypto is required for assistance fingerprints.');
	let digest = await globalThis.crypto.subtle.digest('SHA-256', assistanceFingerprintBytes(kind, material));
	return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}
