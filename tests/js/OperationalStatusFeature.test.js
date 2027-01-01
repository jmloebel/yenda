import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import test from 'node:test';

import YLServiceManager from '../../public/js/YLServiceManager.js';
import {normalizeOperationalStatus, operationalCheckDetail} from '../../public/sysop/operational-status.js';

const repositoryRoot = fileURLToPath(new URL('../../', import.meta.url));

test('operational status contract is scoped, truth based, redacted and read only', () => {
	let command = spawnSync('php', ['tests/php/operational_status_contract.php'], {
		cwd: repositoryRoot,
		encoding: 'utf8'
	});
	assert.equal(command.status, 0, command.stderr || command.stdout || 'Operational status contract failed.');
	let result = JSON.parse(command.stdout);
	assert.equal(result.schemaVersion, 1);
	assert.equal(result.systemScope, 'system');
	assert.equal(result.projectScope, 'project');
	assert.deepEqual(result.systemCheckIds, ['application', 'database', 'mediaStorage', 'exportQueue', 'exportWorker', 'notifications', 'recentIncidents', 'backupEvidence', 'restoreDrillEvidence', 'mediaFixityEvidence']);
	assert.deepEqual(result.projectCheckIds, ['project', 'mediaStorage', 'exportQueue', 'exportWorker', 'notifications', 'recentIncidents']);
	assert.equal(result.projectCheckIds.includes('database'), false);
	assert.equal(result.projectCheckIds.includes('application'), false);
	assert.equal(result.queueState, 'degraded');
	assert.equal(result.projectQueueState, 'degraded');
	assert.equal(result.freshNotificationState, 'healthy');
	assert.equal(result.staleNotificationState, 'unavailable');
	assert.equal(result.missingWorkerState, 'unknown');
	assert.equal(result.incidentState, 'degraded');
	assert.equal(result.backupEvidenceState, 'healthy');
	assert.equal(result.restoreEvidenceConfigured, false);
	assert.equal(result.projectOmitsAssurance, true);
	assert.equal(result.systemIncidentTotal, 2);
	assert.equal(result.projectIncidentTotal, 1);
	assert.equal(result.systemIncludesProjectId, true);
	assert.equal(result.projectOmitsProjectId, true);
	assert.ok(result.extensions.every((extension) => extension.configured === false && extension.state === 'unknown'));
	assert.equal(result.readOnly, true);
	assert.equal(result.redacted, true);
	assert.deepEqual(result.securityAttributes, {securedClass: true, sysopSystem: true, sysopProject: true});
	assert.deepEqual(result.roleScope, {
		systemSysop: null,
		systemAdmin: 403,
		projectAdmin: 403,
		projectUser: 403,
		foreignAdmin: 403,
		projectSysop: null
	});
});

test('operational assurance evidence is explicit, verified, stale-aware and recorder-only', () => {
	let command = spawnSync('php', ['tests/php/operational_assurance_contract.php'], {
		cwd: repositoryRoot,
		encoding: 'utf8'
	});
	assert.equal(command.status, 0, command.stderr || command.stdout || 'Operational assurance contract failed.');
	let result = JSON.parse(command.stdout);
	assert.equal(result.initialBackup.configured, true);
	assert.equal(result.initialBackup.state, 'unknown');
	assert.equal(result.initialBackup.evidence, 'missing');
	assert.equal(result.initialFixity.configured, true);
	assert.equal(result.fresh.state, 'healthy');
	assert.equal(result.fresh.evidence, 'recent');
	assert.equal(result.fresh.data.source, 'restic-production');
	assert.equal(result.failed.state, 'degraded');
	assert.equal(result.failed.evidence, 'failed');
	assert.equal(result.stale.state, 'degraded');
	assert.equal(result.stale.evidence, 'stale');
	assert.equal(result.invalid.state, 'unknown');
	assert.equal(result.invalid.evidence, 'invalid');
	assert.equal(result.future.state, 'unknown');
	assert.equal(result.future.evidence, 'invalid');
	assert.equal(result.invalidConfiguration.state, 'unknown');
	assert.equal(result.invalidConfiguration.evidence, 'invalid_configuration');
	assert.equal(result.successRetained, true);
	assert.equal(result.readOnly, true);
	assert.equal(result.fileExistenceIsNotSuccess, true);
	assert.equal(result.unconfiguredRecordRejected, true);
	assert.equal(result.commandStatus, 0);
	assert.equal(result.invalidCommandStatus, 2);
	assert.equal(result.commandRecordHealthy, true);
	assert.equal(result.commandIsRecorderOnly, true);
	assert.equal(result.redacted, true);
});

test('operational incidents are bounded, correlated, scoped, redacted and read only', () => {
	let command = spawnSync('php', ['tests/php/operational_incident_contract.php'], {
		cwd: repositoryRoot,
		encoding: 'utf8'
	});
	assert.equal(command.status, 0, command.stderr || command.stdout || 'Operational incident contract failed.');
	let result = JSON.parse(command.stdout);
	assert.equal(result.requestCorrelationValid, true);
	assert.equal(result.responseCorrelationMatches, true);
	assert.equal(result.systemTotal, 4);
	assert.deepEqual(new Set(result.systemCategories), new Set(['application', 'exportPublication', 'exportPetal']));
	assert.equal(result.projectTotal, 1);
	assert.equal(result.projectCorrelationMatches, true);
	assert.equal(result.projectScopeExact, true);
	assert.equal(result.retentionDays, 7);
	assert.equal(result.readOnly, true);
	assert.equal(result.invalidRejected, true);
	assert.equal(result.redactedAtRest, true);
});

test('service manager exposes operational status only in global Sysop context', async () => {
	let requests = [];
	let previousJQuery = globalThis.jQuery;
	globalThis.jQuery = {
		ajax(options) {
			requests.push(options);
			return {
				done(callback) { queueMicrotask(() => callback({schemaVersion: 1})); return this; },
				fail() { return this; }
			};
		}
	};
	try {
		let manager = Object.create(YLServiceManager.prototype);
		Object.assign(manager, {
			_state: 1, IN_PROJECT: 2, _curUser: {userName: 'sysop'}, _role: null,
			_project: null, _serverURL: '/api/legacy/', _username: 'sysop', _password: 'fixture-only-password'
		});
		await manager.getOperationalStatus();
		assert.equal(requests[0].url, '/api/legacy/operations/status');
		assert.match(requests[0].headers.Authorization, /^Basic /);

		Object.assign(manager, {_state: 2, _curUser: {userName: 'admin'}, _role: 'ADMIN', _project: {id: 17}});
		await assert.rejects(manager.getOperationalStatus(), /Sysop access required/);
		assert.equal(requests.length, 1);
	} finally {
		globalThis.jQuery = previousJQuery;
	}
});

test('project settings no longer contain operational state or its runtime dependency', () => {
	let perspective = readFileSync(repositoryRoot + 'public/js/gui/perspective/YLSettingsPerspective.js', 'utf8');
	assert.doesNotMatch(perspective, /YLOperationalStatusPanel|settings\.section\.operations|id:\s*'operations'/);
});

test('client normalizes only the versioned allow-listed operational response', () => {
	let normalized = normalizeOperationalStatus({
		schemaVersion: 1,
		scope: 'system',
		generatedAt: '2026-07-29T12:00:00+00:00',
		overall: 'healthy',
		checks: [
			{id: 'database', state: 'healthy', required: true, configured: true, observedAt: '2026-07-29T12:00:00+00:00', ageSeconds: 0, evidence: 'live', data: {}},
			{id: 'backupEvidence', state: 'healthy', required: false, configured: true, observedAt: '2026-07-29T11:00:00+00:00', ageSeconds: 3600, evidence: 'recent', data: {source: 'restic-production', lastOutcome: 'success', lastAttemptAt: '2026-07-29T11:00:00+00:00', maxAgeSeconds: 172800, token: 'must-not-render'}},
			{id: 'secretProbe', state: 'healthy', data: {password: 'must-not-render'}}
		],
		incidentLog: {
			available: true,
			retentionDays: 7,
			total: 3,
			truncated: true,
			items: [
				{correlationId: '123e4567-e89b-42d3-a456-426614174000', category: 'application', severity: 'error', source: 'request', occurredAt: '2026-07-29T11:00:00+00:00', message: 'must-not-render'},
				{correlationId: '123e4567-e89b-42d3-a456-426614174001', category: 'unreviewed', severity: 'error', source: 'request', occurredAt: '2026-07-29T11:00:00+00:00', password: 'must-not-render'}
			]
		},
		extensions: [{id: 'iiif', state: 'unknown', configured: false}]
	});
	assert.equal(normalized.checks.length, 2);
	assert.equal(normalized.checks[0].id, 'database');
	assert.deepEqual(normalized.checks[1].data, {
		source: 'restic-production',
		lastOutcome: 'success',
		lastAttemptAt: '2026-07-29T11:00:00+00:00',
		maxAgeSeconds: 172800
	});
	assert.equal(normalized.extensions.length, 1);
	assert.equal(normalized.incidentLog.total, 3);
	assert.equal(normalized.incidentLog.items.length, 1);
	assert.deepEqual(Object.keys(normalized.incidentLog.items[0]), [
		'correlationId', 'category', 'severity', 'source', 'occurredAt', 'projectId'
	]);
	assert.equal(normalizeOperationalStatus({...normalized, schemaVersion: 2}), null);
	assert.match(operationalCheckDetail(normalized.checks[1]), /restic-production/);
});

test('operational overview lives in Sysop, is accessible and deliberately manual-refresh only', () => {
	let sysopSource = readFileSync(repositoryRoot + 'public/sysop/app.js', 'utf8');
	let moduleSource = readFileSync(repositoryRoot + 'public/sysop/operational-status.js', 'utf8');
	let controllerSource = readFileSync(repositoryRoot + 'src/Controller/OperationalStatusController.php', 'utf8');
	let assuranceCommand = readFileSync(repositoryRoot + 'src/Command/RecordOperationalAssuranceCommand.php', 'utf8');
	let stylesheet = readFileSync(repositoryRoot + 'public/sysop/style.css', 'utf8');
	
	assert.match(sysopSource, /data-tab="operations"/);
	assert.match(sysopSource, /aria-live': 'polite'/);
	assert.match(sysopSource, /role: 'list'/);
	assert.match(sysopSource, /navigator\.clipboard\.writeText/);
	assert.match(sysopSource, /refreshOperations/);
	assert.match(sysopSource, /ASSURANCE_IDS/);
	assert.doesNotMatch(sysopSource, /setInterval/);
	assert.doesNotMatch(moduleSource, /item\.(message|stack|path|payload|password|token)/);
	assert.match(assuranceCommand, /does not run that job/);
	assert.doesNotMatch(assuranceCommand, /Process|executeStatement|executeQuery|EntityManager|doctrine/);
	assert.match(controllerSource, /Cache-Control', 'no-store, private/);
	assert.match(stylesheet, /sysop-status-check\.state-unknown/);
	
	
	
});

test('Symfony publishes both additive authenticated operations routes', () => {
	let command = spawnSync('php', ['bin/console', 'debug:router', '--format=json'], {
		cwd: repositoryRoot,
		encoding: 'utf8'
	});
	assert.equal(command.status, 0, command.stderr || command.stdout || 'Router inspection failed.');
	let contracts = new Set(Object.values(JSON.parse(command.stdout)).map((route) => route.method + ' ' + route.path));
	assert.ok(contracts.has('GET /api/legacy/operations/status'));
	assert.ok(contracts.has('GET /api/legacy/operations/status/project/{projectID}'));
});
