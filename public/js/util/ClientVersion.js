export const CLIENT_VERSION = '3.87.44';
export const CLIENT_BUILD = 391;

export function getClientVersionLabel() {
	return `v${CLIENT_VERSION} · Build ${CLIENT_BUILD}`;
}
