import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import test from 'node:test';
import merge from '../../scripts/vendor/mirador-deepmerge.mjs';

test('Mirador merge retains nested configuration, array, callback and React-element semantics', () => {
    const callback = () => 'viewer';
    const date = new Date('2026-11-08T00:00:00Z');
    const element = {$$typeof: Symbol.for('react.transitional.element'), type: 'span'};
    const symbol = Symbol('configuration');
    const before = {nested: {a: 1}, list: [{a: 1}], callback, date, element, [symbol]: 'kept'};
    const incoming = {nested: {b: 2}, list: [{b: 2}]};
    const result = merge(before, incoming);
    assert.deepEqual(result.nested, {a: 1, b: 2});
    assert.deepEqual(result.list, [{a: 1}, {b: 2}]);
    assert.notEqual(result.list[0], before.list[0]);
    for (const key of ['callback', 'date', 'element']) assert.equal(result[key], before[key]);
    assert.equal(result[symbol], 'kept');
    assert.deepEqual(before.nested, {a: 1});
    assert.deepEqual(incoming.list, [{b: 2}]);
    assert.deepEqual(merge({value: {}}, {value: ['a']}), {value: ['a']});
    assert.deepEqual(merge({value: []}, {value: {a: 1}}), {value: {a: 1}});
    const overwrite = (left, right) => right;
    const options = Object.freeze({arrayMerge: overwrite});
    assert.equal(merge(before, incoming, options).list, incoming.list);
    assert.throws(() => merge({}, {}, {customMerge: () => {}}), /Unsupported Mirador merge option/);
    assert.throws(() => merge({}, {}, {arrayMerge: 'invalid'}), /Unsupported Mirador merge option/);
});

test('Mirador merge rejects poisoned keys from either operand, at nested and array depths', () => {
    const poison = JSON.parse('{"__proto__":{"yendaPoison":true},"constructor":{"prototype":{"yendaPoison":true}},"prototype":{"yendaPoison":true},"safe":{"__proto__":{"yendaPoison":true},"title":"Research"},"list":[{"__proto__":{"yendaPoison":true},"text":"Annotation"}]}');
    for (const result of [merge(poison, {}), merge({}, poison), merge(poison, poison)]) {
        assert.equal(Object.getPrototypeOf(result), Object.prototype);
        for (const value of [result, result.safe, ...result.list]) {
            assert.equal(value.yendaPoison, undefined);
            for (const key of ['__proto__', 'constructor', 'prototype']) assert.equal(Object.hasOwn(value, key), false);
        }
        assert.equal(result.safe.title, 'Research');
        assert.equal(result.list[0].text, 'Annotation');
    }
    assert.equal({}.yendaPoison, undefined);
    assert.deepEqual(merge({}, Object.create({inherited: 'not-config'})), {});
});

test('the shipped bundle proves the replacement and hashes its only local compatibility source', () => {
    const read = file => readFileSync(new URL('../../' + file, import.meta.url));
    const pkg = JSON.parse(read('package.json'));
    const lock = JSON.parse(read('package-lock.json'));
    const evidence = JSON.parse(read('public/libs/mirador-build.json'));
    assert.equal(pkg.overrides.mirador.deepmerge, 'npm:@fastify/deepmerge@3.2.4');
    for (const entry of Object.values(lock.packages)) assert.notEqual(entry.name, 'deepmerge');
    assert.ok(!Object.entries(lock.packages).some(([path, value]) => path.endsWith('/deepmerge') && value.version === '4.3.1'));
    assert.ok(Object.values(evidence.packages).some(entry => entry.name === '@fastify/deepmerge' && entry.version === '3.2.4'));
    assert.ok(!Object.values(evidence.packages).some(entry => entry.name === 'deepmerge'));
    assert.deepEqual(evidence.localSources, {
        'scripts/vendor/mirador-deepmerge.mjs': createHash('sha256').update(read('scripts/vendor/mirador-deepmerge.mjs')).digest('hex'),
    });
});
