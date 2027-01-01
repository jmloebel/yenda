import {t} from './Localization.js';

export class ProjectContextChangedError extends Error {
	constructor() {
		super(t('export.operation.contextChanged'));
		this.name = 'ProjectContextChangedError';
		this.code = 'YENDA_PROJECT_CONTEXT_CHANGED';
	}
}

/**
 * Guard a multi-request workflow without changing legacy service signatures.
 * An already submitted request can finish in its original project; this is not a transaction.
 * Subsequent calls and late results are refused once the captured user/project is lost.
 */
export function createProjectOperationScope(manager, project, {isCurrent = null} = {}) {
	const projectID = project && project.id;
	const userID = typeof manager.getCurrentUser === 'function' ? manager.getCurrentUser()?.id : null;
	function assertCurrent() {
		const current = typeof manager.getProject === 'function' ? manager.getProject() : manager._project;
		const user = typeof manager.getCurrentUser === 'function' ? manager.getCurrentUser()?.id : null;
		if (projectID == null || !current || current.id !== projectID || user !== userID || (isCurrent && !isCurrent())) {
			throw new ProjectContextChangedError();
		}
	}
	assertCurrent();
	const methods = new Map();
	const scopedManager = new Proxy(manager, {
		get(target, key) {
			const value = Reflect.get(target, key, target);
			if (typeof value !== 'function' || key === 'constructor') return value;
			if (!methods.has(key)) methods.set(key, (...args) => {
				assertCurrent();
				// Keep the manager's receiver: never throw from its internal XHR callbacks.
				const result = Reflect.apply(value, target, args);
				if (result && typeof result.then === 'function') return result.then(result => {
					assertCurrent();
					return result;
				});
				assertCurrent();
				return result;
			});
			return methods.get(key);
		}
	});
	return {manager: scopedManager, projectID, assertCurrent};
}
