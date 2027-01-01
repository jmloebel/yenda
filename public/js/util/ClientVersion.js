export const CLIENT_VERSION = '3.87.50';
export const CLIENT_BUILD = 397;

export function getClientVersionLabel() {
	return `v${CLIENT_VERSION} · Build ${CLIENT_BUILD}`;
}
