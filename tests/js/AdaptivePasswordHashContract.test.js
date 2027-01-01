import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import test from 'node:test';

const repositoryRoot = fileURLToPath(new URL('../../', import.meta.url));

test('adaptive password migration is successful-login-only, Java-compatible and reversibly retired', () => {
	let command = spawnSync('php', ['tests/php/adaptive_password_hash_contract.php'], {
		cwd: repositoryRoot,
		encoding: 'utf8'
	});
	assert.equal(command.status, 0, command.stderr || command.stdout || 'Adaptive password contract failed.');

	let audit = JSON.parse(command.stdout);
	let {responses} = audit;
	assert.equal(responses.wrongLegacyPassword.status, 401);
	assert.equal(audit.bobRowsAfterFailure, 0);
	assert.equal(responses.legacyMigrated.status, 200);
	assert.deepEqual(audit.credentialAfterMigration, {
		argon2id: true,
		rollbackEncrypted: true,
		legacyRetired: 0
	});
	assert.deepEqual(audit.legacyRetained, audit.legacyBefore);
	assert.equal(responses.javaBasicAfterMigration.status, 200);
	assert.equal(responses.legacyCannotBypassAdaptive.status, 401);
	assert.equal(responses.adaptiveIsAuthoritative.status, 200);
	assert.deepEqual(audit.auditAfterMigration, {
		migrationMode: 'on-success',
		migrationModeValid: true,
		argon2idAvailable: true,
		tableAvailable: true,
		rollbackKeyConfigured: true,
		migrationReady: true,
		users: 2,
		adaptive: 1,
		retainedLegacy: 1,
		retiredLegacy: 0,
		invalidAdaptive: 0,
		rollbackVerified: 1,
		invalidRollback: 0,
		pendingLegacy: 1
	});

	assert.equal(audit.retired, 1);
	assert.notEqual(audit.legacyAfterRetirement.passwordhash, audit.legacyBefore.passwordhash);
	assert.match(audit.legacyAfterRetirement.salt, /^retired:/);
	assert.equal(responses.javaBasicAfterRetirement.status, 200);
	assert.equal(responses.passwordChangeRolledBack.status, 500);
	assert.equal(responses.currentPasswordAfterRollback.status, 200);
	assert.equal(responses.blockedPasswordAfterRollback.status, 401);
	assert.equal(responses.passwordChangedWhileRetired.status, 200);
	assert.equal(responses.oldPasswordRejected.status, 401);
	assert.equal(responses.newPasswordAccepted.status, 200);
	assert.match(audit.legacyStillRetired.salt, /^retired:/);

	assert.equal(audit.restored, 1);
	assert.equal(audit.restoredHashMatchesNewPassword, true);
	assert.deepEqual(audit.auditAfterRestore, {
		migrationMode: 'on-success',
		migrationModeValid: true,
		argon2idAvailable: true,
		tableAvailable: true,
		rollbackKeyConfigured: true,
		migrationReady: true,
		users: 2,
		adaptive: 1,
		retainedLegacy: 1,
		retiredLegacy: 0,
		invalidAdaptive: 0,
		rollbackVerified: 1,
		invalidRollback: 0,
		pendingLegacy: 1
	});
	assert.equal(audit.auditWithCorruptRollback.rollbackVerified, 0);
	assert.equal(audit.auditWithCorruptRollback.invalidRollback, 1);
	assert.equal(responses.preAdaptiveRollbackLogin.status, 200);
});

test('password rollout stays opt-in and outside normal deployment', () => {
	let env = readFileSync(repositoryRoot + '.env', 'utf8');
	
	
	let schema = readFileSync(repositoryRoot + 'docs/sql/install-adaptive-password-storage.mysql.sql', 'utf8');
	let retire = readFileSync(repositoryRoot + 'src/Command/RetireLegacyPasswordHashesCommand.php', 'utf8');
	let restore = readFileSync(repositoryRoot + 'src/Command/RestoreLegacyPasswordHashesCommand.php', 'utf8');

	assert.match(env, /^YENDA_PASSWORD_HASH_MIGRATION=off$/m);
	assert.match(env, /^YENDA_PASSWORD_ROLLBACK_KEY=$/m);
	
	
	
	
	assert.match(schema, /^CREATE TABLE `yenda_user_credential`/m);
	let executableSchema = schema.split('\n').filter((line) => !line.trimStart().startsWith('--')).join('\n');
	assert.doesNotMatch(executableSchema, /(?:^|;)\s*(?:ALTER|UPDATE|DELETE|DROP|TRUNCATE)\b/im);
	assert.match(retire, /retire-legacy-password-verifiers/);
	assert.match(restore, /restore-legacy-password-verifiers/);
});
