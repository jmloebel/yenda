function decodeBase64Url(value) {
	let normalized = String(value || '').replace(/-/g, '+').replace(/_/g, '/');
	normalized += '='.repeat((4 - normalized.length % 4) % 4);
	let binary = atob(normalized);
	let bytes = new Uint8Array(binary.length);
	for ( let index = 0; index < binary.length; ++index ) bytes[index] = binary.charCodeAt(index);
	return bytes;
}

function encodeBase64Url(value) {
	let bytes = value instanceof ArrayBuffer ? new Uint8Array(value)
		: new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
	let binary = '';
	for ( let index = 0; index < bytes.length; index += 0x8000 ) {
		binary += String.fromCharCode(...bytes.subarray(index, Math.min(index + 0x8000, bytes.length)));
	}
	return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function creationOptionsFromJSON(options) {
	if ( typeof PublicKeyCredential.parseCreationOptionsFromJSON === 'function' ) {
		return PublicKeyCredential.parseCreationOptionsFromJSON(options);
	}
	let copy = structuredClone(options);
	copy.challenge = decodeBase64Url(copy.challenge);
	copy.user.id = decodeBase64Url(copy.user.id);
	copy.excludeCredentials = (copy.excludeCredentials || []).map((credential) => ({
		...credential,
		id: decodeBase64Url(credential.id)
	}));
	return copy;
}

function requestOptionsFromJSON(options) {
	if ( typeof PublicKeyCredential.parseRequestOptionsFromJSON === 'function' ) {
		return PublicKeyCredential.parseRequestOptionsFromJSON(options);
	}
	let copy = structuredClone(options);
	copy.challenge = decodeBase64Url(copy.challenge);
	copy.allowCredentials = (copy.allowCredentials || []).map((credential) => ({
		...credential,
		id: decodeBase64Url(credential.id)
	}));
	return copy;
}

function credentialToJSON(credential) {
	if ( credential && typeof credential.toJSON === 'function' ) return credential.toJSON();
	let response = credential.response;
	let serializedResponse = {
		clientDataJSON: encodeBase64Url(response.clientDataJSON)
	};
	let attestationResponse = typeof AuthenticatorAttestationResponse !== 'undefined'
		? response instanceof AuthenticatorAttestationResponse
		: !!(response && response.attestationObject);
	if ( attestationResponse ) {
		serializedResponse.attestationObject = encodeBase64Url(response.attestationObject);
		serializedResponse.transports = typeof response.getTransports === 'function' ? response.getTransports() : [];
	}
	else {
		serializedResponse.authenticatorData = encodeBase64Url(response.authenticatorData);
		serializedResponse.signature = encodeBase64Url(response.signature);
		serializedResponse.userHandle = response.userHandle ? encodeBase64Url(response.userHandle) : null;
	}
	return {
		id: credential.id,
		rawId: encodeBase64Url(credential.rawId),
		type: credential.type,
		authenticatorAttachment: credential.authenticatorAttachment || null,
		response: serializedResponse,
		clientExtensionResults: credential.getClientExtensionResults ? credential.getClientExtensionResults() : {}
	};
}

export function isPasskeySupported() {
	return typeof window !== 'undefined'
		&& window.isSecureContext === true
		&& typeof navigator !== 'undefined'
		&& navigator.credentials
		&& typeof navigator.credentials.create === 'function'
		&& typeof navigator.credentials.get === 'function'
		&& typeof PublicKeyCredential !== 'undefined';
}

export async function createPasskey(publicKey) {
	if ( !isPasskeySupported() ) throw Object.assign(new Error('Passkeys are not supported.'), {code: 'unsupported'});
	let credential = await navigator.credentials.create({publicKey: creationOptionsFromJSON(publicKey)});
	if ( !(credential instanceof PublicKeyCredential) ) throw new Error('No passkey credential was created.');
	return credentialToJSON(credential);
}

export async function requestPasskey(publicKey) {
	if ( !isPasskeySupported() ) throw Object.assign(new Error('Passkeys are not supported.'), {code: 'unsupported'});
	let credential = await navigator.credentials.get({publicKey: requestOptionsFromJSON(publicKey)});
	if ( !(credential instanceof PublicKeyCredential) ) throw new Error('No passkey credential was returned.');
	return credentialToJSON(credential);
}

export function isPasskeyCancellation(error) {
	return !!(error && (error.name === 'NotAllowedError' || error.name === 'AbortError'));
}

export const PasskeyEncoding = Object.freeze({decodeBase64Url, encodeBase64Url});
