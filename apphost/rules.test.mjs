import assert from 'node:assert/strict';
import { test } from 'node:test';
import { access, canCreate, isAdmin, parseListQuery, validateRecord, ValidationError } from './rules.mjs';

const admin = { id: 'a', role: 'admin' };
const staff = { id: 's', role: 'staff' };

test('access levels from rules', () => {
  assert.equal(access(['public'], null), 'all');
  assert.equal(access(['users'], null), 'none');
  assert.equal(access(['users'], staff), 'all');
  assert.equal(access(['admin', 'owner'], admin), 'all');
  assert.equal(access(['admin', 'owner'], staff), 'own');
  assert.equal(access(['admin'], staff), 'none');
  assert.equal(access([], admin), 'none');
  assert.equal(canCreate(['owner'], staff), true);
  assert.equal(canCreate(['owner'], null), false);
});

test('admins default to the first role', () => {
  assert.equal(isAdmin({ roles: ['admin', 'staff'] }, admin), true);
  assert.equal(isAdmin({ roles: ['admin', 'staff'] }, staff), false);
  assert.equal(isAdmin({ roles: ['owner', 'staff'], admins: ['staff'] }, staff), true);
  assert.equal(isAdmin({ roles: ['admin'] }, null), false);
});

test('validates declared fields and strips reserved ones', () => {
  const spec = { fields: { title: 'string!', amount: 'number', done: 'boolean', due: 'date', email: 'email' } };

  assert.deepEqual(validateRecord(spec, { title: 'A', amount: 2, id: 'x', ownerId: 'y' }), { title: 'A', amount: 2 });
  assert.throws(() => validateRecord(spec, { amount: 2 }), ValidationError);
  assert.throws(() => validateRecord(spec, { title: 'A', amount: '2' }), /number/);
  assert.throws(() => validateRecord(spec, { title: 'A', nope: 1 }), /Unknown field/);
  assert.throws(() => validateRecord(spec, { title: 'A', due: 'tomorrow' }), /date/);
  assert.throws(() => validateRecord(spec, { title: 'A', email: 'x' }), /email/);
  assert.deepEqual(validateRecord(spec, { done: true }, { partial: true }), { done: true });
  assert.throws(() => validateRecord(spec, { title: '' }, { partial: true }), /empty/);
  assert.throws(() => validateRecord(spec, [1]), ValidationError);
  assert.deepEqual(validateRecord({}, { anything: [1, 2] }), { anything: [1, 2] });
});

test('parses list queries safely', () => {
  const spec = { fields: { amount: 'number', title: 'string' } };
  const q = parseListQuery(new URLSearchParams('limit=999&offset=-3&sort=-amount&where={"title":"x"}'), spec);

  assert.deepEqual(q, { limit: 200, offset: 0, where: { title: 'x' }, sort: { field: 'amount', desc: true, numeric: true } });
  assert.throws(() => parseListQuery(new URLSearchParams('sort=amount;drop'), spec), ValidationError);
  assert.throws(() => parseListQuery(new URLSearchParams('where=[1]'), spec), ValidationError);
});

test('roles for people signing in with Devr', async () => {
  const { devrRole } = await import('./rules.mjs');
  const config = {
    roles: ['admin', 'manager', 'staff'],
    signup: { role: 'staff', firstUserRole: 'admin' },
    devr: { role: 'manager', roles: { admin: 'admin' } },
  };

  assert.equal(devrRole(config, 'member', true), 'admin', 'first user');
  assert.equal(devrRole(config, 'admin', false), 'admin');
  assert.equal(devrRole(config, 'member', false), 'manager');
  assert.equal(devrRole({ roles: ['admin', 'staff'] }, 'member', false), 'staff');
  assert.equal(devrRole({ ...config, devr: { roles: { member: 'ghost' } } }, 'member', false), 'staff');
});
