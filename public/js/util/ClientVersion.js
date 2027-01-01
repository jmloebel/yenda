export const CLIENT_VERSION = '3.87.46';
export const CLIENT_BUILD = 393;

export function getClientVersionLabel() {
	return `v${CLIENT_VERSION} · Build ${CLIENT_BUILD}`;
}
