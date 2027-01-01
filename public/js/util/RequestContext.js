/** Ignore superseded UI work without cancelling an already submitted server write. */
export class RequestContextChangedError extends Error {
	constructor() {
		super('The request belongs to an inactive UI context.');
		this.code = 'YENDA_REQUEST_CONTEXT_CHANGED';
	}
}

export function createRequestContext(isCurrent) {
	const assertCurrent = () => { if ( !isCurrent() ) throw new RequestContextChangedError(); };
	return {
		isCurrent, assertCurrent,
		async run(action) {
			assertCurrent();
			try {
				const value = await action();
				assertCurrent();
				return value;
			} catch (error) {
				assertCurrent();
				throw error;
			}
		}
	};
}
