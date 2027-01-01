export const CLIENT_VERSION = '3.87.43';
export const CLIENT_BUILD = 390;

export function getClientVersionLabel() {
	return `v${CLIENT_VERSION} · Build ${CLIENT_BUILD}`;
}
