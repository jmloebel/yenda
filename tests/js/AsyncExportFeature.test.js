import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import test from 'node:test';

import {
	ASYNC_EXPORT_STATUSES,
	getAsyncExportJobMessage,
	getAsyncExportJobPresentation,
	getAsyncExportJobTypeLabel,
	mergeAsyncExportJob,
	normalizeAsyncExportJob,
	normalizeAsyncExportJobs,
	shouldPollAsyncExportJobs
} from '../../public/js/util/AsyncExportWorkflow.js';
import {setUILocale} from '../../public/js/util/Localization.js';

const repositoryRoot = fileURLToPath(new URL('../../', import.meta.url));
const jobID = '0123456789abcdef0123456789abcdef';

function job(overrides = {}) {
	return {
		id: jobID,
		type: 'publication',
		projectId: 17,
		filename: 'HI-Export-17.zip',
		status: 'queued',
		progress: 0,
		processedItems: 0,
		totalItems: 4,
		createdAt: '2026-07-16T10:00:00+00:00',
		canCancel: true,
		canDownload: false,
		...overrides
	};
}

test('asynchronous export states drive polling, progress and terminal actions', () => {
	let queued = normalizeAsyncExportJob(job());
	assert.equal(queued.status, ASYNC_EXPORT_STATUSES.QUEUED);
	assert.equal(queued.canCancel, true);
	assert.equal(queued.canDownload, false);
	assert.equal(shouldPollAsyncExportJobs([queued]), true);
	assert.equal(getAsyncExportJobPresentation(queued).label, 'Wartet');
	setUILocale('en', {persist: false});
	assert.equal(getAsyncExportJobPresentation(queued).label, 'Queued');
	assert.equal(getAsyncExportJobTypeLabel(queued), 'HTML publication');
	assert.equal(getAsyncExportJobMessage(job({type: 'petal', status: 'running', phase: 'media'})), 'Adding original files to the PeTAL package...');
	setUILocale('de', {persist: false});

	let complete = normalizeAsyncExportJob(job({
		status: 'complete',
		progress: 140,
		canCancel: false,
		canDownload: true,
		completedAt: '2026-07-16T10:01:00+00:00'
	}));
	assert.equal(complete.progress, 100);
	assert.equal(complete.canCancel, false);
	assert.equal(complete.canDownload, true);
	assert.equal(shouldPollAsyncExportJobs([complete]), false);
	assert.equal(getAsyncExportJobPresentation(complete).tone, 'success');

	let merged = mergeAsyncExportJob([queued], complete);
	assert.equal(merged.length, 1);
	assert.equal(merged[0].status, 'complete');
});

test('job normalization rejects unsafe IDs and sorts newest first', () => {
	assert.equal(normalizeAsyncExportJob(job({id: '../../state.json'})), null);
	let newer = job({id: 'abcdefabcdefabcdefabcdefabcdefab', createdAt: '2026-07-16T12:00:00+00:00'});
	let jobs = normalizeAsyncExportJobs([job(), newer]);
	assert.equal(jobs[0].id, newer.id);
	assert.ok(jobs[0].createdAt instanceof Date);
});

test('persistent server jobs enforce ownership, cancellation and resumable downloads', () => {
	let command = spawnSync('php', ['tests/php/legacy_export_jobs.php'], {
		cwd: repositoryRoot,
		encoding: 'utf8'
	});
	assert.equal(command.status, 0, command.stderr || command.stdout || 'Export job lifecycle check failed.');

	let results = JSON.parse(command.stdout);
	assert.deepEqual(Object.entries(results).filter(([, passed]) => passed !== true), []);
});

test('Symfony exposes additive authenticated job routes without replacing legacy downloads', () => {
	let command = spawnSync('php', ['bin/console', 'debug:router', '--format=json'], {
		cwd: repositoryRoot,
		encoding: 'utf8'
	});
	assert.equal(command.status, 0, command.stderr || command.stdout || 'Router inspection failed.');

	let contracts = new Set(Object.values(JSON.parse(command.stdout)).map((route) => route.method + ' ' + route.path));
	assert.ok(contracts.has('POST /api/legacy/export-jobs/project/{id}/publication'));
	assert.ok(contracts.has('POST /api/legacy/export-jobs/project/{id}/petal'));
	assert.ok(contracts.has('GET /api/legacy/export-jobs/project/{id}'));
	assert.ok(contracts.has('POST /api/legacy/export-jobs/{jobId}/advance'));
	assert.ok(contracts.has('POST /api/legacy/export-jobs/{jobId}/cancel'));
	assert.ok(contracts.has('GET /api/legacy/export-jobs/{jobId}/download'));
	assert.ok(contracts.has('POST /api/legacy/publication/{id}/export'));
	assert.ok(contracts.has('POST /api/legacy/project/{id}/petalExport'));

	let controllerSource = readFileSync(repositoryRoot + 'src/Controller/LegacyController.php', 'utf8');
	let jobControllerSource = controllerSource.slice(
		controllerSource.indexOf("#[Route('/export-jobs/project/{id}/publication'"),
		controllerSource.indexOf('#[PublicationTokenRequired]', controllerSource.indexOf("#[Route('/export-jobs/project/{id}/publication'"))
	);
	assert.doesNotMatch(jobControllerSource, /#\[PublicEndpoint\]/);
	assert.match(jobControllerSource, /canCurrentUserExportProject/);
	let directExportSource = controllerSource.slice(
		controllerSource.indexOf("#[Route('/publication/{id}/export'"),
		controllerSource.indexOf("#[Route('/export-jobs/project/{id}/publication'")
	);
	assert.doesNotMatch(directExportSource, /#\[PublicEndpoint\]/);
	assert.equal((directExportSource.match(/canCurrentUserExportProject/g) || []).length, 2);
	assert.match(controllerSource, /Cache-Control', 'no-store, private/);
});

test('settings UI keeps direct exports and accessible background jobs side by side', () => {
	let panelSource = readFileSync(repositoryRoot + 'public/js/gui/settings/YLExportSettingsPanel.js', 'utf8');
	let managerSource = readFileSync(repositoryRoot + 'public/js/YLServiceManager.js', 'utf8');
	let cssSource = readFileSync(repositoryRoot + 'public/css/yleditor.css', 'utf8');

	assert.match(panelSource, /t\('export\.actions\.directPublication'\)/);
	assert.match(panelSource, /t\('export\.jobs\.startPublication'\)/);
	assert.match(panelSource, /t\('export\.jobs\.startPeTAL'\)/);
	assert.match(panelSource, /role="progressbar"/);
	assert.match(panelSource, /aria-valuenow/);
	assert.match(panelSource, /cancelAsyncExportJob/);
	assert.match(panelSource, /downloadAsyncExportJob/);
	assert.match(managerSource, /createAsyncPublicationExportJob/);
	assert.match(managerSource, /createAsyncPeTALExportJob/);
	assert.match(cssSource, /export-settings-job-progress/);
});
