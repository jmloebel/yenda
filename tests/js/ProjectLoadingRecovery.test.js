import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import test from 'node:test';

import YLProjectsPerspective from '../../public/js/gui/perspective/YLProjectsPerspective.js';
import {setUILocale, t} from '../../public/js/util/Localization.js';

const repositoryRoot = fileURLToPath(new URL('../../', import.meta.url));

function perspectiveFixture() {
	let perspective = Object.create(YLProjectsPerspective.prototype);
	perspective._projects = [{id: 4, name: 'Cached project'}];
	perspective._selectedProjectId = 4;
	perspective._currentProjectId = null;
	perspective._currentUser = null;
	perspective._projectRoles = new Map();
	perspective._loadErrorStatus = null;
	perspective.renderCount = 0;
	perspective._renderProjects = () => perspective.renderCount++;
	return perspective;
}

test('a failed project refresh preserves cached projects and records a retryable status', () => {
	let perspective = perspectiveFixture();
	let user = {id: 1, userName: 'sysop'};

	perspective.setLoadError({status: 429}, user);
	assert.equal(perspective._loadErrorStatus, 429);
	assert.deepEqual(perspective._projects, [{id: 4, name: 'Cached project'}]);
	assert.equal(perspective._currentUser, user);
	assert.equal(perspective.renderCount, 1);

	perspective.setProjects([{id: 7}], null, user, new Map([[7, 'ADMIN']]));
	assert.equal(perspective._loadErrorStatus, null);
	assert.deepEqual(perspective._projects, [{id: 7}]);
	assert.equal(perspective.renderCount, 2);
});

test('project-loading failures have distinct localized copy and do not start empty-project onboarding', () => {
	let guiSource = readFileSync(repositoryRoot + 'public/js/gui/YLEditorGUI.js', 'utf8');
	let perspectiveSource = readFileSync(repositoryRoot + 'public/js/gui/perspective/YLProjectsPerspective.js', 'utf8');

	setUILocale('de');
	assert.match(t('projects.loadRateLimited'), /Anmeldung war erfolgreich/);
	assert.notEqual(t('projects.loadRateLimited'), t('projects.none'));
	setUILocale('en');
	assert.match(t('projects.loadRateLimited'), /Login succeeded/);
	assert.notEqual(t('projects.loadRateLimited'), t('projects.none'));

	assert.match(guiSource, /perspective\.setLoadError\(error, YLEditor\.manager\.getCurrentUser\(\)\)/);
	assert.match(guiSource, /return null;/);
	assert.match(guiSource, /startOnboarding && Array\.isArray\(projects\)/);
	assert.match(perspectiveSource, /projects-retry-button/);
	assert.match(perspectiveSource, /_loadErrorStatus === 429 \? 'projects\.loadRateLimited'/);
	setUILocale('de');
});
