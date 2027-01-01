export const CLIENT_VERSION = '3.87.48';
export const CLIENT_BUILD = 395;

export function getClientVersionLabel() {
	return `v${CLIENT_VERSION} · Build ${CLIENT_BUILD}`;
}
