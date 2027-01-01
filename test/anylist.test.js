import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { openDatabase } from '../src/db.js';
import { createApp } from '../src/app.js';
import { createSession } from '../src/auth.js';
import { AnyListError, createAnyListClient } from '../src/anylist-client.js';
import { createAnyListConnector } from '../src/anylist.js';
import { operationsType, userDataType } from '../src/anylist-protocol.js';

const key = 'ab'.repeat(32);
const session = { clientId: 'sample-client', accessToken: 'sample-access-token', refreshToken: 'sample-refresh-token' };
const sampleLists = () => [
  { id: 'groceries', name: 'Groceries', items: [
    { id: 'milk', name: 'Milk', notes: '', quantity: '2', quantityUnit: 'L', checked: false },
    { id: 'bread', name: 'Bread', notes: '', quantity: '', checked: true },
  ] },
  { id: 'other', name: 'Other list', items: [{ id: 'other-item', name: 'Do not cache me', checked: false }] },
];

function fakeProvider() {
  const state = { lists: sampleLists(), calls: [], fail: false, failWrite: false, ignoreWrites: false };
  const factory = ({ saveSession } = {}) => ({
    async login(email, password) { state.calls.push(['login', email]); assert.equal(password, 'sample-password'); saveSession?.(session); return session; },
    async lists() { state.calls.push(['lists']); if (state.fail) throw new Error('sample-secret-provider-error'); return structuredClone(state.lists); },
    async change(listId, action, item) {
      state.calls.push([action, listId, item.id]);
      if (state.failWrite) throw new Error('sample-secret-write-error');
      if (state.ignoreWrites) return;
      const list = state.lists.find(entry => entry.id === listId);
      if (action === 'add') list.items.push(structuredClone(item));
      if (action === 'check' || action === 'notes') list.items = list.items.map(entry => entry.id === item.id ? structuredClone(item) : entry);
      if (action === 'delete') list.items = list.items.filter(entry => entry.id !== item.id);
    },
  });
  return { state, factory };
}

function operationFromForm(options) {
  const boundary = options.headers['content-type'].match(/boundary=(.+)$/)?.[1];
  assert.ok(boundary);
  const body = Buffer.from(options.body);
  const prefix = Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="operations"\r\nContent-Type: application/octet-stream\r\n\r\n`);
  const suffix = Buffer.from(`\r\n--${boundary}--\r\n`);
  assert.deepEqual(body.subarray(0, prefix.length), prefix);
  assert.deepEqual(body.subarray(-suffix.length), suffix);
  assert.equal(body.toString('latin1', 0, prefix.length).includes('filename='), false, 'operations is a form field, not a file upload');
  return operationsType.decode(body.subarray(prefix.length, -suffix.length)).operations[0];
}

test('AnyList client decodes known wire bytes and sends ID-based checked operations', async () => {
  // Independent wire sample: list L named Groceries, item i named Milk, unchecked.
  const bytes = Buffer.from('0a200a1e0a014c1a0947726f636572696573220e0a01691a014c22044d696c6b3000', 'hex');
  const calls = [];
  const client = createAnyListClient({ session, fetchImpl: async (url, options) => {
    calls.push(url); assert.equal(options.redirect, 'error'); assert.equal(options.headers.authorization, `Bearer ${session.accessToken}`);
    assert.ok(options.signal instanceof AbortSignal);
    if (url.endsWith('/data/user-data/get')) return new Response(bytes);
    const operation = operationFromForm(options);
    assert.equal(operation.metadata.handlerId, 'set-list-item-checked');
    assert.equal(operation.listId, 'L'); assert.equal(operation.listItemId, 'i'); assert.equal(operation.updatedValue, 'y');
    return new Response(null, { status: 204 });
  } });
  assert.deepEqual(await client.lists(), [{ id: 'L', name: 'Groceries', items: [{ id: 'i', name: 'Milk', notes: '', quantity: '', quantityUnit: '', checked: false }] }]);
  await client.change('L', 'check', { id: 'i', checked: true });
  assert.deepEqual(calls, ['https://www.anylist.com/data/user-data/get', 'https://www.anylist.com/data/shopping-lists/update']);
});

test('AnyList add uses the upstream protobuf form-field encoding', async () => {
  let operation;
  const client = createAnyListClient({ session, fetchImpl: async (_url, options) => {
    operation = operationFromForm(options);
    return new Response(null, { status: 204 });
  } });
  await client.change('groceries', 'add', { id: 'a'.repeat(32), name: 'Rice', notes: 'Long grain', checked: false });
  assert.equal(operation.metadata.handlerId, 'add-shopping-list-item');
  assert.equal(operation.listId, 'groceries'); assert.equal(operation.listItemId, 'a'.repeat(32));
  assert.equal(operation.listItem.identifier, 'a'.repeat(32));
  assert.equal(operation.listItem.listId, 'groceries'); assert.equal(operation.listItem.name, 'Rice');
  assert.equal(operation.listItem.details, 'Long grain');
});

test('note edits use the pinned details operation including empty clears', async () => {
  for (const notes of ['AA, 8-pack', '']) {
    const client = createAnyListClient({ session, fetchImpl: async (_, options) => {
      const op = operationFromForm(options);
      assert.equal(op.metadata.handlerId, 'set-list-item-details');
      assert.equal(op.listId, 'shopping');
      assert.equal(op.listItemId, 'batteries');
      assert.equal(op.updatedValue, notes);
      assert.equal(op.originalValue, 'Original');
      assert.equal(op.listItem, null);
      return new Response(null, { status: 204 });
    } });
    await client.change('shopping', 'notes', { id: 'batteries', notes }, { originalValue: 'Original' });
  }
});

test('AnyList preserves quantity units in normalized data and delete operations', async () => {
  const bytes = userDataType.encode({ shoppingListsResponse: { newLists: [{
    identifier: 'groceries', name: 'Groceries', items: [{ identifier: 'rice', name: 'Rice', details: 'Long grain', checked: true, quantityPb: { amount: '2', unit: 'kg' } }],
  }] } }).finish();
  const client = createAnyListClient({ session, fetchImpl: async (url, options) => {
    if (url.endsWith('/data/user-data/get')) return new Response(bytes);
    const operation = operationFromForm(options);
    assert.equal(operation.listItem.quantityPb.amount, '2');
    assert.equal(operation.listItem.quantityPb.unit, 'kg');
    return new Response(null, { status: 204 });
  } });
  const item = (await client.lists())[0].items[0];
  assert.equal(item.notes, 'Long grain');
  assert.equal(item.quantity, '2');
  assert.equal(item.quantityUnit, 'kg');
  await client.change('groceries', 'delete', item);
});

test('AnyList saves disabled selection without fetching and clears only the previous list cache', async (t) => {
  const db = openDatabase(':memory:'); t.after(() => db.close());
  const home = Number(db.prepare("INSERT INTO households(name,timezone) VALUES ('Sample home','UTC')").run().lastInsertRowid);
  const { state, factory } = fakeProvider();
  const connector = createAnyListConnector(db, { key, clientFactory: factory });
  await connector.connect(home, 'adult@example.test', 'sample-password');
  let settings = await connector.configure(home, 'other', false);
  assert.equal(settings.listId, 'other', 'a list can be selected before enabling');
  await connector.configure(home, 'groceries', true);
  const before = db.prepare('SELECT * FROM anylist_connections WHERE household_id=?').get(home);
  const calls = state.calls.length;
  state.fail = true;
  await connector.configure(home, 'groceries', false);
  assert.equal(db.prepare('SELECT items_json FROM anylist_connections WHERE household_id=?').get(home).items_json, before.items_json);
  settings = await connector.configure(home, 'other', false);
  assert.equal(settings.listId, 'other');
  assert.equal(settings.enabled, false);
  const saved = db.prepare('SELECT * FROM anylist_connections WHERE household_id=?').get(home);
  assert.equal(saved.list_name, 'Other list');
  assert.equal(saved.items_json, '[]');
  assert.equal(saved.last_success_at, null);
  assert.equal(saved.credentials, before.credentials);
  assert.equal(state.calls.length, calls, 'disabled configuration must not fetch');
  await assert.rejects(connector.configure(home, 'unknown', false), /available AnyList list/);
  assert.equal(connector.settings(home).listId, 'other');
  assert.equal(createAnyListConnector(db, { key, clientFactory: factory }).settings(home).listId, 'other', 'disabled selection survives connector restart');
  assert.equal(state.calls.length, calls);
});

test('AnyList login retains tokens but not password, and refresh persists rotated tokens before retry', async () => {
  const saves = [], calls = [];
  const empty = userDataType.encode({ shoppingListsResponse: { newLists: [] } }).finish();
  const client = createAnyListClient({ saveSession: value => saves.push(value), fetchImpl: async (url, options) => {
    calls.push(url);
    if (url.endsWith('/auth/token')) {
      assert.equal(options.body.get('email'), 'adult@example.test');
      assert.equal(options.body.get('password'), 'sample-password');
      assert.equal(options.headers.authorization, undefined);
      return Response.json({ access_token: 'first-access', refresh_token: 'first-refresh' });
    }
    if (url.endsWith('/auth/token/refresh')) {
      assert.equal(options.body.get('refresh_token'), 'first-refresh');
      return Response.json({ access_token: 'next-access', refresh_token: 'next-refresh' });
    }
    if (options.headers.authorization === 'Bearer first-access') return new Response(null, { status: 401 });
    assert.equal(saves.at(-1).refreshToken, 'next-refresh');
    assert.equal(options.headers.authorization, 'Bearer next-access');
    return new Response(empty);
  } });
  const loggedIn = await client.login('adult@example.test', 'sample-password');
  assert.match(loggedIn.clientId, /^[A-F0-9]{32}$/);
  assert.equal(JSON.stringify(saves).includes('sample-password'), false);
  assert.deepEqual(await client.lists(), []);
  assert.equal(calls.length, 4);
});

test('AnyList client rejects malformed, oversized, redirected, and duplicate-ID responses without leaking detail', async () => {
  for (const response of [
    () => new Response(Buffer.from([255])),
    () => new Response(null, { status: 302, headers: { location: 'https://outside.example.test' } }),
    () => new Response('sample-private-data', { headers: { 'content-length': String(9 * 1024 * 1024) } }),
    () => new Response(userDataType.encode({ shoppingListsResponse: { newLists: [{ identifier: 'L', name: 'List', items: [{ identifier: 'i', name: 'One' }, { identifier: 'i', name: 'Two' }] }] } }).finish()),
  ]) {
    const client = createAnyListClient({ session, fetchImpl: async () => response() });
    await assert.rejects(client.lists(), error => !error.message.includes('private') && error.status === 502);
  }
  let calls = 0;
  const client = createAnyListClient({ session, fetchImpl: async () => { calls++; throw new Error('sample-private-network-detail'); } });
  await assert.rejects(client.change('L', 'add', { id: 'i', name: 'Milk' }), /could not update/);
  assert.equal(calls, 1, 'uncertain writes must not retry');
});

test('AnyList cache saves selected items only, encrypts tokens, isolates failures, and supports disable/disconnect', async (t) => {
  const db = openDatabase(':memory:'); t.after(() => db.close());
  const home = Number(db.prepare("INSERT INTO households(name,timezone) VALUES ('Sample home','UTC')").run().lastInsertRowid);
  const { state, factory } = fakeProvider();
  const connector = createAnyListConnector(db, { key, clientFactory: factory });
  await connector.connect(home, 'adult@example.test', 'sample-password');
  assert.equal(connector.settings(home).enabled, false);
  const row = db.prepare('SELECT * FROM anylist_connections WHERE household_id=?').get(home);
  assert.equal(row.credentials.includes(session.accessToken), false);
  assert.equal(row.credentials.includes(session.refreshToken), false);
  assert.equal(JSON.stringify(row).includes('sample-password'), false);
  assert.equal(JSON.stringify(row).includes('Do not cache me'), false);
  await connector.configure(home, 'groceries', true);
  assert.equal((await connector.read(home)).items.length, 2);
  assert.equal(db.prepare('SELECT items_json FROM anylist_connections WHERE household_id=?').get(home).items_json.includes('Do not cache me'), false);
  state.fail = true;
  const restarted = createAnyListConnector(db, { key, clientFactory: factory });
  const cached = await restarted.read(home);
  assert.equal(cached.stale, true); assert.equal(cached.items.length, 2);
  assert.equal(cached.items.find(item => item.id === 'milk').quantityUnit, 'L', 'cached quantities keep their units during failures');
  const calls = state.calls.length;
  await restarted.read(home); assert.equal(state.calls.length, calls, 'provider failures are throttled');
  assert.equal(JSON.stringify(cached).includes('sample-secret'), false);
  await restarted.configure(home, '', false);
  assert.equal((await restarted.read(home)).enabled, false);
  assert.equal(state.calls.length, calls, 'disabled reads do not call the provider');
  assert.ok(db.prepare('SELECT credentials FROM anylist_connections WHERE household_id=?').get(home));
  state.fail = false;
  await restarted.configure(home, 'groceries', true);
  assert.equal((await restarted.read(home)).stale, false, 'a successful reconnect to the list clears failure state');
  await restarted.disconnect(home);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM anylist_connections').get().n, 0);
});

test('AnyList writes use selected IDs, reuse completed items, and reject deleting active items', async (t) => {
  const db = openDatabase(':memory:'); t.after(() => db.close());
  const home = Number(db.prepare("INSERT INTO households(name,timezone) VALUES ('Sample home','UTC')").run().lastInsertRowid);
  const { state, factory } = fakeProvider(), connector = createAnyListConnector(db, { key, clientFactory: factory });
  await connector.connect(home, 'adult@example.test', 'sample-password'); await connector.configure(home, 'groceries', true);
  await assert.rejects(connector.mutate(home, 'delete', { id: 'milk' }), /Only completed/);
  await assert.rejects(connector.mutate(home, 'check', { id: 'other-item', checked: true }), /no longer/);
  await assert.rejects(connector.mutate(home, 'check', { id: 'milk', checked: 'true' }), /checked or unchecked/);
  state.lists[0].items.find(item => item.id === 'bread').notes = 'Whole wheat';
  const reused = await connector.mutate(home, 'add', { name: 'bread' });
  assert.equal(reused.items.find(item => item.id === 'bread').notes, 'Whole wheat');
  assert.equal(state.lists[0].items.find(item => item.id === 'bread').checked, false);
  assert.equal(state.lists[0].items.length, 2);
  await Promise.all([connector.mutate(home, 'add', { name: 'Eggs' }), connector.mutate(home, 'add', { name: 'Eggs' })]);
  assert.equal(state.lists[0].items.filter(item => item.name === 'Eggs').length, 1);
  assert.match(state.lists[0].items.find(item => item.name === 'Eggs').id, /^[0-9a-f]{32}$/, 'new item IDs match the upstream UUID format');
  await connector.mutate(home, 'check', { id: 'milk', checked: true });
  await connector.mutate(home, 'delete', { id: 'milk' });
  assert.equal(state.lists[0].items.some(item => item.id === 'milk'), false);
  state.failWrite = true;
  await assert.rejects(connector.mutate(home, 'add', { name: 'Rice' }), /could not confirm/);
  assert.equal((await connector.read(home)).items.some(item => item.name === 'Rice'), false);
});

test('a lost add response preserves the item and operation IDs across restarts', async t => {
  const db = openDatabase(':memory:'); t.after(() => db.close());
  const home = Number(db.prepare("INSERT INTO households(name,timezone) VALUES ('Sample home','UTC')").run().lastInsertRowid);
  const { state, factory } = fakeProvider(), writes = [];
  const create = () => createAnyListConnector(db, { key, clientFactory: options => ({
    ...factory(options),
    async change(list, action, item, { operationId }) {
      writes.push([item.id, operationId]);
      throw new Error('lost response');
    },
  }) });
  const connector = create();
  await connector.connect(home, 'adult@example.test', 'sample-password');
  await connector.configure(home, 'groceries', true);
  const draft = { name: 'Apples', notes: 'Green' };
  await assert.rejects(connector.mutate(home, 'add', draft), /could not confirm/);
  const restarted = create();
  await assert.rejects(restarted.mutate(home, 'add', draft), /not confirmed/);
  assert.equal(writes.length, 1);
  assert.equal((await restarted.read(home)).items.some(item => item.name === draft.name), false);
  assert.equal(db.prepare('SELECT items_json FROM anylist_connections').get().items_json.includes('Apples'), false);
  const now = Date.now;
  t.after(() => { Date.now = now; });
  state.lists[0].items.push({ id: 'different', name: 'Apples', notes: '', checked: false });
  Date.now = () => now() + 5000;
  const refreshed = await restarted.read(home, true);
  assert.equal(refreshed.items.filter(i => i.name === 'Apples').length, 1);
  assert.equal(refreshed.stale, false, 'private retry IDs do not make refreshed provider items stale');
  state.lists[0].items.pop();
  Date.now = () => now() + 6000;
  await assert.rejects(restarted.mutate(home, 'add', draft), /could not confirm/);
  assert.equal(writes.length, 2);
  assert.ok(writes[0][1]);
  assert.deepEqual(writes[1], writes[0]);
  Date.now = () => now() + 86400000;
  const recovered = await createAnyListConnector(db, { key, clientFactory: factory })
    .mutate(home, 'add', { name: 'Apples' });
  const apple = recovered.items.find(item => item.name === 'Apples');
  assert.equal(apple.id, writes[0][0]);
  assert.equal(apple.notes, '');
  assert.equal(apple.operationId, undefined);
  assert.deepEqual(state.calls.slice(-3).map(([action]) => action), ['lists', 'add', 'lists'],
    'a cleared retry is verified by readback');
  const cached = JSON.parse(db.prepare('SELECT items_json FROM anylist_selected_lists').get().items_json);
  assert.equal(cached.find(item => item.id === apple.id).syncPending, undefined);
});

test('failed note verification never publishes proposed details and reconciles remote changes', async t => {
  const db = openDatabase(':memory:'); t.after(() => db.close());
  const home = Number(db.prepare("INSERT INTO households(name,timezone) VALUES ('Sample home','UTC')").run().lastInsertRowid);
  const { state, factory } = fakeProvider();
  const connector = createAnyListConnector(db, { key, clientFactory: options => ({
    ...factory(options),
    async change(list, action, item) {
      if (item.name === 'Pears') { state.fail = true; return; }
      if (action === 'add') state.lists[0].items.push({ ...item, notes: '' });
      else state.lists[0].items.find(entry => entry.id === item.id).notes = 'Another device';
    },
  }) });
  await connector.connect(home, 'adult@example.test', 'sample-password');
  await connector.configure(home, 'groceries', true);
  for (const [action, input] of [['add', { name: 'Rice' }], ['notes', { id: 'milk' }], ['add', { name: 'Pears' }]]) {
    await assert.rejects(connector.mutate(home, action, { ...input, notes: 'Proposed', previousNotes: '' }), /could not confirm/);
    const cached = await connector.read(home);
    assert.equal(cached.stale, true);
    assert.equal(cached.items.find(item => item.name === 'Rice').notes, '');
    assert.equal(cached.items.some(item => item.name === 'Pears'), false);
    assert.equal(JSON.stringify(cached).includes('Proposed'), false);
    assert.equal(db.prepare('SELECT items_json FROM anylist_connections').get().items_json.includes('Proposed'), false);
    if (action === 'notes') assert.equal(cached.items.find(item => item.id === 'milk').notes, 'Another device');
  }
});

test('delayed note confirmation blocks duplicate adds until provider reconciliation', async (t) => {
  const db = openDatabase(':memory:'); t.after(() => db.close());
  const home = Number(db.prepare("INSERT INTO households(name,timezone) VALUES ('Sample home','UTC')").run().lastInsertRowid);
  const { state, factory } = fakeProvider(), connector = createAnyListConnector(db, { key, clientFactory: factory });
  await connector.connect(home, 'adult@example.test', 'sample-password');
  await connector.configure(home, 'groceries', true);
  state.ignoreWrites = true;
  const draft = { name: 'Apples', notes: 'Green' };
  await assert.rejects(connector.mutate(home, 'add', draft), /could not confirm/);
  await assert.rejects(connector.mutate(home, 'add', { ...draft, name: 'apples' }), /not confirmed/);
  const adds = () => state.calls.filter(([action]) => action === 'add');
  assert.equal(adds().length, 1);
  state.lists[0].items.push({ ...draft, id: adds()[0][2], checked: false });
  const result = await connector.mutate(home, 'add', draft);
  assert.equal(result.stale, false);
  assert.equal(result.items.find(item => item.name === draft.name).notes, draft.notes);
  assert.equal(adds().length, 1);
});

test('acknowledged AnyList adds stay visible until a provider refresh confirms them', async (t) => {
  const db = openDatabase(':memory:'); t.after(() => db.close());
  const home = Number(db.prepare("INSERT INTO households(name,timezone) VALUES ('Sample home','UTC')").run().lastInsertRowid);
  const { state, factory } = fakeProvider(), connector = createAnyListConnector(db, { key, clientFactory: factory });
  const previousNow = Date.now;
  let clockOffset = 0;
  Date.now = () => previousNow() + clockOffset;
  t.after(() => { Date.now = previousNow; });
  await connector.connect(home, 'adult@example.test', 'sample-password');
  await connector.configure(home, 'groceries', true);
  state.ignoreWrites = true;
  let result = await connector.mutate(home, 'add', { name: 'Apples' });
  assert.equal(result.items.some(item => item.name === 'Apples'), true);
  assert.equal(Object.hasOwn(result.items.find(item => item.name === 'Apples'), 'syncPending'), false, 'pending state stays internal');
  assert.equal(db.prepare('SELECT items_json FROM anylist_connections WHERE household_id=?').get(home).items_json.includes('syncPending'), false, 'legacy list cache does not expose pending metadata');
  assert.equal(result.stale, true, 'an add not yet returned by AnyList is reported as pending');
  clockOffset = 6000;
  result = await connector.read(home, true);
  assert.equal(result.items.some(item => item.name === 'Apples'), true, 'refresh must not discard an acknowledged add');
  assert.equal(result.stale, true);

  const pending = db.prepare('SELECT items_json FROM anylist_selected_lists WHERE household_id=?').get(home);
  const item = JSON.parse(pending.items_json).find(entry => entry.name === 'Apples');
  state.ignoreWrites = false;
  state.lists[0].items.push({ id: item.id, name: item.name, checked: false, notes: '', quantity: '' });
  clockOffset = 12000;
  result = await connector.read(home, true);
  assert.equal(result.items.filter(entry => entry.name === 'Apples').length, 1);
  assert.equal(result.stale, false, 'provider confirmation clears the pending state');
});

test('AnyList secret encryption is household-bound and missing keys do not block disconnect', async (t) => {
  const db = openDatabase(':memory:'); t.after(() => db.close());
  const home = Number(db.prepare("INSERT INTO households(name,timezone) VALUES ('Home','UTC')").run().lastInsertRowid);
  const other = Number(db.prepare("INSERT INTO households(name,timezone) VALUES ('Other','UTC')").run().lastInsertRowid);
  const { factory } = fakeProvider(), connector = createAnyListConnector(db, { key, clientFactory: factory });
  await connector.connect(home, 'adult@example.test', 'sample-password');
  const secret = db.prepare('SELECT credentials FROM anylist_connections WHERE household_id=?').get(home).credentials;
  db.prepare('INSERT INTO anylist_connections(household_id,credentials) VALUES (?,?)').run(other, secret);
  await assert.rejects(connector.configure(other, 'groceries', true), /cannot be opened/);
  const missingKey = createAnyListConnector(db, { key: '', clientFactory: factory });
  assert.equal(missingKey.settings(home).keyReady, false);
  await assert.rejects(missingKey.connect(home, 'adult@example.test', 'sample-password'), /server encryption key/);
  await missingKey.disconnect(home);
  assert.equal(missingKey.settings(home).connected, false);
});

test('AnyList API permits paired-display add/check but restricts connection and completed deletion to adults', async (t) => {
  const db = openDatabase(':memory:');
  const home = Number(db.prepare("INSERT INTO households(name,timezone) VALUES ('Home','UTC')").run().lastInsertRowid);
  const other = Number(db.prepare("INSERT INTO households(name,timezone) VALUES ('Other','UTC')").run().lastInsertRowid);
  const adult = Number(db.prepare("INSERT INTO users(household_id,email,name,password_hash,role) VALUES (?,'adult@example.test','Adult','unused','adult')").run(home).lastInsertRowid);
  const adultToken = createSession(db, { householdId: home, userId: adult });
  const child = Number(db.prepare("INSERT INTO users(household_id,email,name,password_hash,role) VALUES (?,'child@example.test','Child','unused','child')").run(home).lastInsertRowid);
  const childToken = createSession(db, { householdId: home, userId: child });
  const deviceToken = createSession(db, { householdId: home, kind: 'device', deviceName: 'Wall' });
  const otherToken = createSession(db, { householdId: other, kind: 'device', deviceName: 'Other wall' });
  const { state, factory } = fakeProvider();
  const server = createApp(db, { integrationKey: key, anylistClientFactory: factory }).listen(0, '127.0.0.1');
  await once(server, 'listening'); t.after(() => { server.closeAllConnections(); server.close(); db.close(); });
  const origin = `http://127.0.0.1:${server.address().port}`;
  const request = (route, method = 'GET', body, kind = 'adult', extra = {}) => fetch(`${origin}${route}`, { method, headers: {
    'Content-Type': 'application/json', origin, 'X-CSRF-Token': '1', ...(kind === 'none' ? {} : { cookie: `${['adult', 'child'].includes(kind) ? 'family_user_session' : 'family_device_session'}=${kind === 'adult' ? adultToken : kind === 'child' ? childToken : kind === 'other' ? otherToken : deviceToken}` }), ...extra,
  }, ...(body ? { body: JSON.stringify(body) } : {}) });
  assert.equal((await request('/api/lists/anylist', 'GET', null, 'none')).status, 401);
  assert.equal((await request('/api/integrations/anylist', 'GET', null, 'device')).status, 403);
  assert.equal((await request('/api/integrations/anylist', 'GET', null, 'child')).status, 403);
  assert.equal((await request('/api/integrations/anylist/connect', 'POST', { email: 'adult@example.test', password: 'sample-password' }, 'device')).status, 403);
  const toggle = '/api/integrations/anylist/provider';
  for (const kind of ['device', 'child']) assert.equal((await request(toggle, 'PUT', { enabled: false }, kind)).status, 403);
  assert.equal((await request(toggle, 'PUT', { enabled: false }, 'adult', { 'X-CSRF-Token': '' })).status, 403);
  let response = await request('/api/integrations/anylist/connect', 'POST', { email: 'adult@example.test', password: 'sample-password' });
  assert.equal(response.status, 200); assert.equal(JSON.stringify(await response.json()).includes('sample-access'), false);
  assert.equal((await request('/api/integrations/anylist', 'PUT', { enabled: true, listId: 'groceries' })).status, 200);
  response = await request('/api/lists/anylist', 'GET', null, 'device');
  assert.equal(response.status, 200); assert.equal(JSON.stringify(await response.json()).includes('Other list'), false);
  const milk = '/api/lists/anylist/groceries/items/milk';
  const patchNote = (notes, kind = 'device') => request(milk, 'PATCH', { notes, previousNotes: state.lists[0].items[0].notes }, kind);
  assert.equal((await patchNote('Private', 'none')).status, 401);
  assert.equal((await patchNote('Private', 'other')).status, 409);
  assert.equal((await request('/api/lists/anylist/other/items/other-item', 'PATCH', { notes: 'No' }, 'device')).status, 404);
  for (const invalid of [null, 42, 'x'.repeat(10001)]) assert.equal((await patchNote(invalid)).status, 400);
  assert.equal((await request(milk, 'PATCH', { notes: 'Cold', checked: true })).status, 400);
  assert.equal((await request(milk, 'PATCH', { notes: 'Blind edit' })).status, 409);
  assert.equal((await patchNote('\u0001'.repeat(10000))).status, 200);
  assert.equal((await patchNote('\u0002'.repeat(10000))).status, 200);
  assert.equal((await patchNote('Cold')).status, 200);
  assert.deepEqual(state.lists[0].items[0], { ...sampleLists()[0].items[0], notes: 'Cold' });
  assert.equal((await request(milk, 'PATCH', { notes: 'Old', previousNotes: '' })).status, 409);
  assert.equal((await request('/api/lists/anylist/groceries/items', 'POST', { name: 'milk', notes: 'Different' })).status, 409);
  state.ignoreWrites = true;
  assert.equal((await patchNote('Unconfirmed')).status, 502);
  assert.equal(state.lists[0].items[0].notes, 'Cold');
  state.ignoreWrites = false;
  assert.equal((await patchNote('', 'child')).status, 200);
  assert.equal(state.lists[0].items[0].notes, '');
  assert.equal((await request('/api/lists/anylist/items', 'POST', { name: 'Eggs', notes: 'Large', listId: 'other' }, 'device')).status, 200);
  assert.equal(state.lists[0].items.at(-1).name, 'Eggs');
  assert.equal(state.lists[0].items.at(-1).notes, 'Large');
  assert.equal((await request('/api/lists/anylist/items/milk', 'PATCH', { checked: true }, 'device', { origin: 'https://outside.example.test' })).status, 403);
  assert.equal((await request('/api/lists/anylist/items/milk', 'PATCH', { checked: true }, 'other')).status, 409);
  assert.equal((await request('/api/lists/anylist/items/other-item', 'PATCH', { checked: true }, 'device')).status, 404);
  assert.equal((await request('/api/lists/anylist/items/milk', 'PATCH', { checked: true }, 'device')).status, 200);
  assert.equal((await request('/api/lists/anylist/items/bread', 'PATCH', { checked: false }, 'child')).status, 200);
  assert.equal((await request('/api/lists/anylist/items/milk', 'DELETE', null, 'device')).status, 403);
  assert.equal((await request('/api/lists/anylist/items/milk', 'DELETE', null, 'child')).status, 403);
  assert.equal((await request('/api/lists/anylist/items/milk', 'DELETE')).status, 200);
  assert.equal((await request('/api/lists/anylist/items/milk', 'GET', null, 'none')).status, 401);
  assert.equal((await request('/api/integrations/anylist', 'PUT', { enabled: true, listIds: ['groceries', 'other'] })).status, 200);
  const shared = await (await request('/api/lists/anylist', 'GET', null, 'device')).json();
  assert.deepEqual(shared.lists.map(list => list.id), ['groceries', 'other']);
  assert.equal((await request('/api/lists/anylist/other/items', 'POST', { name: 'Rice', listId: 'groceries' }, 'device')).status, 200);
  assert.equal(state.lists[1].items.at(-1).name, 'Rice');
  assert.equal(state.lists[0].items.some(item => item.name === 'Rice'), false);
  assert.equal((await request('/api/lists/anylist/not-selected/items', 'POST', { name: 'Rice' }, 'device')).status, 404);
  assert.equal((await request('/api/lists/anylist/other/items/other-item', 'PATCH', { checked: true }, 'device', { origin: 'https://outside.example.test' })).status, 403);
  assert.equal((await request('/api/lists/anylist/other/items/other-item', 'PATCH', { checked: true }, 'device')).status, 200);
  assert.equal((await request('/api/lists/anylist/other/items/other-item', 'DELETE', null, 'device')).status, 403);
  assert.equal((await request('/api/lists/anylist/other/items/other-item', 'DELETE', null, 'child')).status, 403);
  assert.equal((await request('/api/lists/anylist/other/items/other-item', 'DELETE')).status, 200);
  assert.equal((await request('/api/integrations/anylist', 'DELETE', null, 'device')).status, 403);
  assert.equal((await request('/api/integrations/anylist', 'DELETE')).status, 204);
  db.prepare("DELETE FROM sessions WHERE household_id=? AND kind='device'").run(home);
  assert.equal((await request('/api/lists/anylist/items', 'POST', { name: 'Rice' }, 'device')).status, 401);
});

test('multiple selected lists isolate writes, retain caches, and reject unselected lists', async (t) => {
  const db = openDatabase(':memory:'); t.after(() => db.close());
  const home = Number(db.prepare("INSERT INTO households(name,timezone) VALUES ('Sample home','UTC')").run().lastInsertRowid);
  const { state, factory } = fakeProvider();
  state.lists[1].items = [{ id: 'milk', name: 'Other milk', checked: true }];
  state.lists.push({ id: 'private', name: 'Not shared', items: [{ id: 'private-item', name: 'Not returned', checked: false }] });
  const connector = createAnyListConnector(db, { key, clientFactory: factory });
  await connector.connect(home, 'adult@example.test', 'sample-password');
  await connector.configure(home, ['groceries', 'other'], true);
  let result = await connector.read(home);
  assert.deepEqual(result.lists.map(list => list.id), ['groceries', 'other']);
  assert.equal(JSON.stringify(result).includes('Not shared'), false);
  const calls = state.calls.length;
  await assert.rejects(connector.mutate(home, 'add', { listId: 'private', name: 'Rice' }), /not shared/);
  assert.equal(state.calls.length, calls);
  await assert.rejects(connector.configure(home, ['groceries', 'groceries'], true), /Select available lists/);
  await connector.mutate(home, 'check', { listId: 'other', id: 'milk', checked: false });
  assert.equal(state.lists[0].items.find(item => item.id === 'milk').checked, false);
  assert.equal(state.lists[1].items[0].checked, false);
  await connector.mutate(home, 'add', { listId: 'other', name: 'Rice' });
  assert.equal(state.lists[1].items.at(-1).name, 'Rice');
  assert.equal(state.lists[0].items.some(item => item.name === 'Rice'), false);
  const before = state.calls.length;
  await connector.configure(home, ['other'], false);
  assert.equal(state.calls.length, before);
  assert.deepEqual(connector.settings(home).listIds, ['other']);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM anylist_selected_lists WHERE household_id=?').get(home).n, 1);
  await connector.configure(home, ['other', 'groceries'], true);
  state.lists = state.lists.filter(list => list.id !== 'other');
  const restarted = createAnyListConnector(db, { key, clientFactory: factory });
  result = await restarted.read(home);
  assert.equal(result.lists.find(list => list.id === 'other').stale, true);
  assert.equal(result.lists.find(list => list.id === 'groceries').stale, false);
  await restarted.mutate(home, 'add', { listId: 'groceries', name: 'Eggs' });
  await assert.rejects(restarted.mutate(home, 'add', { listId: 'other', name: 'Eggs' }), /unavailable/);
  await restarted.disconnect(home);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM anylist_selected_lists').get().n, 0);
});

test('multiple-list migration preserves a disabled 0.4.0 selection and its cached quantities', async () => {
  const { default: Database } = await import('better-sqlite3');
  const fs = await import('node:fs');
  const db = new Database(':memory:');
  try {
    const directory = new URL('../migrations/', import.meta.url);
    for (const file of fs.readdirSync(directory).filter(name => name.endsWith('.sql') && name < '027_').sort()) db.exec(fs.readFileSync(new URL(file, directory), 'utf8'));
    db.prepare("INSERT INTO households(id,name,timezone) VALUES (1,'Migration sample','UTC')").run();
    const items = JSON.stringify([{ id: 'rice', name: 'Rice', quantity: '2', quantityUnit: 'kg', checked: false }]);
    db.prepare('INSERT INTO anylist_connections(household_id,credentials,enabled,list_id,list_name,items_json,last_success_at) VALUES (?,?,?,?,?,?,?)').run(1, 'synthetic-encrypted-record', 0, 'groceries', 'Groceries', items, '2026-11-10T12:00:00Z');
    db.exec(fs.readFileSync(new URL('027_anylist_multiple_lists.sql', directory), 'utf8'));
    for (const file of fs.readdirSync(directory).filter(name => name.endsWith('.sql') && name >= '028_').sort()) db.exec(fs.readFileSync(new URL(file, directory), 'utf8'));
    const upgraded = createAnyListConnector(db, { key }).settings(1);
    assert.equal(upgraded.providerEnabled, true);
    assert.equal(upgraded.enabled, false);
    assert.deepEqual(upgraded.listIds, ['groceries']);
    const saved = db.prepare('SELECT * FROM anylist_selected_lists WHERE household_id=1').get();
    assert.equal(saved.list_id, 'groceries'); assert.equal(saved.list_name, 'Groceries');
    assert.equal(saved.items_json, items); assert.equal(saved.last_success_at, '2026-11-10T12:00:00Z');
    assert.equal(db.prepare('SELECT enabled FROM anylist_connections WHERE household_id=1').get().enabled, 0);
  } finally { db.close(); }
});

test('provider toggle gates queued grocery operations and preserves capability choices', async t => {
  const db = openDatabase(':memory:'); t.after(() => db.close());
  const home = Number(db.prepare("INSERT INTO households(name,timezone) VALUES ('Sample','UTC')").run().lastInsertRowid);
  const { state, factory } = fakeProvider(), notifications = [];
  const lastSuccessAt = '2026-11-10T12:00:00Z';
  const connector = createAnyListConnector(db, { key, clientFactory: factory,
    mealStatus: () => ({ state: 'stale', lastSuccessAt }), notifyProvider: id => notifications.push(id) });
  assert.equal(connector.settings(home).providerEnabled, true);
  assert.equal(connector.settings(home).mealPlan.state, 'unconfigured');
  await assert.rejects(connector.setProvider(home, 0), /whether to enable/);
  await connector.connect(home, 'adult@example.test', 'sample-password');
  await connector.configure(home, 'groceries', true);
  const feed = Number(db.prepare("INSERT INTO calendar_feeds(household_id,name,url,color) VALUES (?,'Meals','https://example.test/meals','#abcdef')").run(home).lastInsertRowid);
  db.prepare('INSERT INTO anylist_capabilities(household_id,meal_feed_id,meal_enabled) VALUES (?,?,1)').run(home, feed);
  const calls = state.calls.length;
  const [off, snapshot] = await Promise.all([connector.setProvider(home, false), connector.read(home, true)]);
  assert.equal(off.enabled, true);
  assert.equal(off.providerEnabled, false);
  assert.deepEqual(off.mealPlan, { feedId: feed, enabled: true, state: 'disabled', lastSuccessAt });
  assert.deepEqual(snapshot.lists, []);
  await assert.rejects(connector.mutate(home, 'add', { name: 'Eggs' }), /disabled/);
  await assert.rejects(connector.refreshCatalog(home), /disabled/);
  await connector.configure(home, 'groceries', false);
  assert.equal(state.calls.length, calls);
  const on = await connector.setProvider(home, true);
  assert.equal(on.enabled, false);
  assert.deepEqual(on.listIds, ['groceries']);
  assert.deepEqual(on.mealPlan, { feedId: feed, enabled: true, state: 'stale', lastSuccessAt });
  assert.deepEqual(notifications, [home, home]);
  await connector.disconnect(home);
  assert.deepEqual(connector.settings(home).mealPlan, on.mealPlan);
  db.prepare('DELETE FROM calendar_feeds WHERE id=? AND household_id=?').run(feed, home);
  assert.deepEqual(connector.settings(home).mealPlan, { feedId: null, enabled: false, state: 'unconfigured', lastSuccessAt: null });
});

test('re-enabling AnyList refreshes a selection changed while off and marks rejected writes stale', async t => {
  const db = openDatabase(':memory:'); t.after(() => db.close());
  const home = Number(db.prepare("INSERT INTO households(name,timezone) VALUES ('Sample','UTC')").run().lastInsertRowid);
  const { state, factory } = fakeProvider();
  const connector = createAnyListConnector(db, { key, clientFactory: options => ({
    ...factory(options), async change() { throw new AnyListError('Reconnect', 409); },
  }) });
  await connector.connect(home, 'adult@example.test', 'sample-password');
  await connector.configure(home, 'groceries', true);
  await connector.setProvider(home, false);
  const calls = state.calls.length;
  await assert.rejects(connector.connect(home, 'adult@example.test', 'sample-password'), /disabled/);
  await connector.configure(home, ['other'], true);
  assert.equal(state.calls.length, calls);
  await connector.setProvider(home, true);
  assert.equal((await connector.read(home)).items[0]?.id, 'other-item');
  await assert.rejects(connector.mutate(home, 'check', { id: 'other-item', checked: true }), /Reconnect/);
  assert.equal(connector.settings(home).state, 'error');
  assert.equal((await connector.read(home)).stale, true);
});
