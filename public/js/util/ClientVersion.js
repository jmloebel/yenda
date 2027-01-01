export const CLIENT_VERSION = '3.87.42';
export const CLIENT_BUILD = 389;

export function getClientVersionLabel() {
	return `v${CLIENT_VERSION} · Build ${CLIENT_BUILD}`;
}
