export const CLIENT_VERSION = '3.87.49';
export const CLIENT_BUILD = 396;

export function getClientVersionLabel() {
	return `v${CLIENT_VERSION} · Build ${CLIENT_BUILD}`;
}
