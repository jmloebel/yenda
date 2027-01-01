import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import test from 'node:test';

const repositoryRoot = fileURLToPath(new URL('../../', import.meta.url));
const composer = JSON.parse(await readFile(new URL('../../composer.json', import.meta.url), 'utf8'));
const lock = JSON.parse(await readFile(new URL('../../composer.lock', import.meta.url), 'utf8'));
const locked = new Map([...lock.packages, ...lock['packages-dev']].map((entry) => [entry.name, entry.version]));

test('server dependency policy is stable, bounded and production-safe', () => {
	assert.equal(composer['minimum-stability'], undefined);
	assert.equal(composer['prefer-stable'], undefined);
	assert.equal(composer.require.php, '^8.4.1');
	assert.equal(composer.config.platform.php, '8.4.1');
	assert.equal(composer.require['doctrine/doctrine-bundle'], '^3.2');
	assert.equal(composer.require['doctrine/orm'], '^3.6');
	assert.equal(composer.require['ramsey/uuid'], '^4.9');
	assert.equal(composer.require['symfony/framework-bundle'], '8.1.*');
	assert.equal(composer.extra.symfony.require, '8.1.*');
	assert.equal(composer.require['symfony/maker-bundle'], undefined);
	assert.equal(composer['require-dev']['symfony/maker-bundle'], '^1.67');

	for ( let constraint of Object.values(composer.require) ) {
		assert.notEqual(constraint, 'dev-main');
		assert.notEqual(constraint, 'dev-master');
	}
});

test('lock file contains the reviewed current stable platform releases', () => {
	assert.equal(locked.get('symfony/framework-bundle'), 'v8.1.16');
	assert.equal(locked.get('doctrine/doctrine-bundle'), '3.3.4');
	assert.equal(locked.get('doctrine/orm'), '3.7.6');
	assert.equal(locked.get('doctrine/dbal'), '4.5.0');
	assert.equal(locked.get('ramsey/uuid'), '4.9.4');
	assert.equal(locked.get('phpdocumentor/reflection-docblock'), '6.0.3');
	assert.equal(locked.get('phpstan/phpdoc-parser'), '2.4.1');
});

test('Symfony 8 serializer attributes preserve the cycle-free legacy project contract', () => {
	let command = spawnSync('php', ['tests/php/legacy_serializer_attributes.php'], {
		cwd: repositoryRoot,
		encoding: 'utf8'
	});
	assert.equal(command.status, 0, command.stderr || command.stdout);

	let results = JSON.parse(command.stdout);
	for ( let [assertion, passed] of Object.entries(results) ) {
		assert.equal(passed, true, assertion);
	}

	let entityFiles = spawnSync('grep', [
		'-rlF',
		'Symfony\\Component\\Serializer\\Annotation\\',
		'src/Entity/legacy'
	], {
		cwd: repositoryRoot,
		encoding: 'utf8'
	});
	assert.equal(entityFiles.status, 1, entityFiles.stdout || entityFiles.stderr);
});
