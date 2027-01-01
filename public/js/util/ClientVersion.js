export const CLIENT_VERSION = '3.87.47';
export const CLIENT_BUILD = 394;

export function getClientVersionLabel() {
	return `v${CLIENT_VERSION} · Build ${CLIENT_BUILD}`;
}
