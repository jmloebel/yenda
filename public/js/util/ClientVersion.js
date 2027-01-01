export const CLIENT_VERSION = '3.87.40';
export const CLIENT_BUILD = 387;

export function getClientVersionLabel() {
	return `v${CLIENT_VERSION} · Build ${CLIENT_BUILD}`;
}
