export const CLIENT_VERSION = '3.87.51';
export const CLIENT_BUILD = 398;

export function getClientVersionLabel() {
	return `v${CLIENT_VERSION} · Build ${CLIENT_BUILD}`;
}
