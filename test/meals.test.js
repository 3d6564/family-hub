import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createApp } from '../src/app.js';
import { createSession } from '../src/auth.js';
import { openDatabase } from '../src/db.js';
import { parseFeedEvents } from '../src/ical.js';
import { calendarFetchRange, eventSpanDays } from '../public/calendar-view.js';

const settings = '/api/integrations/anylist';
const provider = settings + '/provider';
const plan = settings + '/meals';
const meals = '/api/meals';
const feeds = '/api/calendar/feeds';
const calendar = '/api/calendar/events?from=2027-03-13T00:00:00Z&to=2027-03-21T00:00:00Z';
const source = { name: 'Menu', color: '#2468ac', url: 'https://calendar.example.test/sample-menu.ics' };
const other = { ...source, name: 'Activities', url: 'https://calendar.example.test/sample-other.ics' };
const unconfigured = { state: 'unconfigured', lastSuccessAt: null, days: [] };
const days = Array.from({ length: 8 }, (_, i) => ({ date: '2027-03-' + (13 + i), meals: [] }));

function ics(...entries) {
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', ...entries.flatMap(([uid, start, title]) => [
    'BEGIN:VEVENT', 'UID:' + uid, 'DTSTART' + start, 'SUMMARY:' + title,
    'DESCRIPTION:sample-notes', 'LOCATION:sample-place', 'END:VEVENT'
  ]), 'END:VCALENDAR', ''].join('\r\n');
}

const soup = ics(['one', ';VALUE=DATE:20270313', 'Soup']);

async function setup(t) {
  // Still Saturday in Chicago. The switch to daylight time occurs on Sunday.
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2027-03-14T05:30:00Z') });
  const db = openDatabase(':memory:');
  const home = name => Number(db.prepare('INSERT INTO households(name,timezone) VALUES (?,?)').run(name, 'America/Chicago').lastInsertRowid);
  const first = home('First'), second = home('Second');
  function user(householdId, role) {
    const id = db.prepare('INSERT INTO users(household_id,email,name,password_hash,role) VALUES (?,?,?,?,?)')
      .run(householdId, role + householdId + '@example.test', role, 'unused', role).lastInsertRowid;
    return 'family_user_session=' + createSession(db, { householdId, userId: Number(id) });
  }
  const cookies = {
    adult: user(first, 'adult'), child: user(first, 'child'), neighbor: user(second, 'adult'),
    wall: 'family_device_session=' + createSession(db, { householdId: first, kind: 'device', deviceName: 'Wall' }),
    anonymous: ''
  };
  const remote = { data: new Map([[source.url, soup], [other.url, ics(['two', ';VALUE=DATE:20270314', 'Swim'])]]), calls: [] };
  const server = createApp(db, {
    integrationKey: 'ab'.repeat(32),
    anylistClientFactory: () => ({
      async login() { return { clientId: 'sample-client', accessToken: 'sample-access-token', refreshToken: 'sample-refresh-token' }; },
      async lists() {
        if (remote.groceryError) throw new Error('sample-hidden-details');
        return [{ id: 'food', name: 'Food', items: [] }];
      }
    }),
    async fetchFeedEvents(feed, from, to) {
      remote.calls.push(feed.url);
      if (remote.wait) await remote.wait();
      const data = remote.data.get(feed.url);
      if (!data) throw new Error('Unavailable ' + feed.url);
      return parseFeedEvents(data, feed, from, to);
    }
  }).listen(0, '127.0.0.1');
  t.after(() => { server.close(); db.close(); });
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port;
  async function api(path, method = 'GET', body, role = 'adult', expected = 200, headers = {}) {
    const response = await fetch(base + path, {
      method, body: JSON.stringify(body),
      headers: { cookie: cookies[role], origin: base, 'content-type': 'application/json', 'x-csrf-token': '1', ...headers }
    });
    const text = await response.text();
    if (path === meals) assert.doesNotMatch(text, /sample-notes|sample-place/);
    assert.doesNotMatch(text, /calendar\.example\.test|sample-hidden-details|sample-(access|refresh)-token/);
    assert.ok([expected].flat().includes(response.status), method + ' ' + path + ' returned ' + response.status + ', expected ' + expected);
    return text && JSON.parse(text);
  }
  const configure = (fields = source, enabled = true, role = 'adult') => api(plan, 'PUT', { ...fields, enabled }, role, [200, 201]);
  return { api, configure, remote };
}

test('meal dates follow the household across midnight and DST, preserving labels and empty days', async t => {
  const { api, configure, remote } = await setup(t);
  const initial = await api(settings);
  assert.equal(initial.providerEnabled, true);
  assert.deepEqual(initial.mealPlan, { feedId: null, enabled: false, state: 'unconfigured', lastSuccessAt: null });
  assert.deepEqual(await api(meals), unconfigured);
  assert.deepEqual(remote.calls, []);
  remote.data.set(source.url, ics(
    ['before', ';VALUE=DATE:20270312', 'Yesterday'],
    ['one', ';VALUE=DATE:20270313', 'Soup'],
    ['two', ':20270314T054500Z', 'Late snack'],
    ['three', ';TZID=America/New_York:20270315T003000', 'Brunch'],
    ['four', ':20270321T045900Z', 'Rice'],
    ['after', ':20270321T050000Z', 'Too late']
  ));
  const saved = await configure();
  assert.equal(saved.connected, false);
  assert.equal(saved.mealPlan.state, 'pending');
  const id = saved.mealPlan.feedId;
  assert.ok(Number.isInteger(id));
  const result = await api(meals, 'GET', undefined, 'wall');
  assert.equal(result.state, 'ok');
  assert.ok(Number.isFinite(Date.parse(result.lastSuccessAt)));
  const expected = structuredClone(days);
  expected[0].meals = ['Soup', 'Late snack'];
  expected[1].meals = ['Brunch'];
  expected[7].meals = ['Rice'];
  assert.deepEqual(result, { state: 'ok', lastSuccessAt: result.lastSuccessAt, days: expected });
  assert.deepEqual((await api(settings)).mealPlan, { feedId: id, enabled: true, state: 'ok', lastSuccessAt: result.lastSuccessAt });
  const events = (await api(calendar, 'GET', undefined, 'wall')).events;
  assert.equal(events.find(e => e.title === 'Soup').start.date, days[0].date);
  assert.equal(eventSpanDays(events.find(e => e.title === 'Late snack'))[0].date, days[0].date);
  assert.doesNotMatch(JSON.stringify(events), /sample-hidden-details/);
  assert.equal((await api(feeds)).find(f => f.id === id).color, source.color);
  await api(feeds + '/' + id, 'PATCH', { enabled: false });
  assert.deepEqual((await api(calendar)).events, []);
  assert.deepEqual((await api(meals, 'GET', undefined, 'child')).days, expected);
});

test('each read refreshes meals, replaces moved or removed events and retains only the last good result on failure', async t => {
  const { api, configure, remote } = await setup(t);
  await configure();
  remote.data.delete(source.url);
  assert.deepEqual(await api(meals), { state: 'error', lastSuccessAt: null, days: [] });
  remote.data.set(source.url, soup);
  assert.deepEqual((await api(meals)).days[0].meals, ['Soup']);
  remote.data.set(source.url, ics(['one', ';VALUE=DATE:20270315', 'Stew']));
  const moved = await api(meals);
  const expected = structuredClone(days);
  expected[2].meals = ['Stew'];
  assert.deepEqual(moved.days, expected);
  t.mock.timers.tick(1000);
  remote.data.delete(source.url);
  assert.deepEqual(await api(meals), { ...moved, state: 'stale' });
  assert.equal((await api(settings)).mealPlan.state, 'stale');
  remote.data.set(source.url, ics());
  const empty = await api(meals);
  assert.equal(empty.state, 'empty');
  assert.deepEqual(empty.days, days);
  assert.ok(Date.parse(empty.lastSuccessAt) > Date.parse(moved.lastSuccessAt));
  remote.data.delete(source.url);
  assert.deepEqual(await api(meals), { ...empty, state: 'stale' });
  assert.deepEqual(remote.calls, Array(6).fill(source.url));
});

test('provider pause retains selections and skips the linked feed while independent calendars still work', async t => {
  const { api, configure, remote } = await setup(t);
  await api(feeds, 'POST', other, 'adult', 201);
  const { feedId } = (await configure()).mealPlan;
  assert.equal((await api(meals)).state, 'ok');
  const off = await api(provider, 'PUT', { enabled: false });
  assert.equal(off.providerEnabled, false);
  assert.equal(off.mealPlan.enabled, true);
  assert.equal(off.mealPlan.state, 'disabled');
  remote.calls.length = 0;
  const paused = await api(meals);
  assert.equal(paused.state, 'disabled');
  assert.deepEqual(paused.days, []);
  assert.deepEqual((await api(calendar)).events.map(e => e.title), ['Swim']);
  assert.deepEqual(remote.calls, [other.url]);
  assert.equal((await api(provider, 'PUT', { enabled: true })).mealPlan.feedId, feedId);
  assert.deepEqual((await api(meals)).days[0].meals, ['Soup']);
  await configure({ feedId }, false);
  await api(provider, 'PUT', { enabled: false });
  const restored = await api(provider, 'PUT', { enabled: true });
  assert.equal(restored.mealPlan.enabled, false);
  remote.calls.length = 0;
  const disabled = await api(meals);
  assert.equal(disabled.state, 'disabled');
  assert.deepEqual(disabled.days, []);
  assert.deepEqual(remote.calls, []);
});

test('linking another feed, changing its URL or deleting it cannot replay cached meals', async t => {
  const { api, configure, remote } = await setup(t);
  const first = await api(feeds, 'POST', source, 'adult', 201);
  const second = await api(feeds, 'POST', other, 'adult', 201);
  await configure({ feedId: first.id });
  assert.equal((await api(meals)).state, 'ok');
  remote.data.delete(other.url);
  await api(plan, 'PUT', { feedId: second.id, enabled: true }, 'adult', 409);
  await api(plan, 'DELETE', { feedId: first.id });
  await configure({ feedId: second.id });
  assert.deepEqual(await api(meals), { state: 'error', lastSuccessAt: null, days: [] });
  remote.data.set(other.url, soup);
  assert.equal((await api(meals)).state, 'ok');
  await api(feeds + '/' + second.id, 'PATCH', { url: 'https://calendar.example.test/replacement.ics' });
  assert.deepEqual(await api(meals), { state: 'error', lastSuccessAt: null, days: [] });
  await api(feeds + '/' + second.id, 'DELETE', undefined, 'adult', 204);
  assert.deepEqual(await api(meals), unconfigured);
  assert.equal((await api(settings)).mealPlan.feedId, null);
});

test('households cannot link, read or remove each other’s meals and deletion requires the current feed ID', async t => {
  const { api, configure, remote } = await setup(t);
  const { feedId } = (await configure()).mealPlan;
  const good = await api(meals);
  assert.deepEqual(await api(meals, 'GET', undefined, 'neighbor'), unconfigured);
  await api(plan, 'PUT', { enabled: true, feedId }, 'neighbor', [400, 404]);
  const foreign = (await configure(other, true, 'neighbor')).mealPlan.feedId;
  assert.deepEqual((await api(meals, 'GET', undefined, 'neighbor')).days[1].meals, ['Swim']);
  remote.data.delete(source.url);
  assert.deepEqual(await api(meals), { ...good, state: 'stale' });
  const local = await api(feeds, 'POST', other, 'adult', 201);
  for (const body of [{}, { feedId: foreign }, { feedId: local.id }]) {
    await api(plan, 'DELETE', body, 'adult', [400, 404, 409]);
  }
  assert.equal((await api(settings)).mealPlan.feedId, feedId);
  const removed = await api(plan, 'DELETE', { feedId });
  assert.equal(removed.mealPlan.feedId, null);
  assert.equal(removed.mealPlan.lastSuccessAt, null);
  assert.deepEqual(await api(meals), unconfigured);
  assert.deepEqual((await api(feeds)).map(f => f.id), [local.id]);
  assert.equal((await api(settings, 'GET', undefined, 'neighbor')).mealPlan.feedId, foreign);
  await configure();
  assert.deepEqual(await api(meals), { state: 'error', lastSuccessAt: null, days: [] });
});

test('meal settings enforce adult sessions, request verification and feed validation before fetching', async t => {
  const { api, configure, remote } = await setup(t);
  await api(meals, 'GET', undefined, 'anonymous', 401);
  for (const url of ['http://calendar.example.test/menu', 'file:///invalid', 'https://user@calendar.example.test/menu']) {
    await api(plan, 'PUT', { ...source, enabled: true, url }, 'adult', 400);
  }
  assert.deepEqual(await api(feeds), []);
  const { feedId } = (await configure()).mealPlan;
  for (const role of ['child', 'wall']) await api(settings, 'GET', undefined, role, 403);
  for (const [path, method, body] of [
    [provider, 'PUT', { enabled: false }], [plan, 'PUT', { enabled: false, feedId }], [plan, 'DELETE', { feedId }]
  ]) {
    for (const role of ['child', 'wall']) await api(path, method, body, role, 403);
    await api(path, method, body, 'adult', 403, { 'x-csrf-token': '' });
    await api(path, method, body, 'adult', 403, { origin: 'https://other.example.test' });
  }
  assert.equal((await api(settings)).mealPlan.state, 'pending');
  assert.deepEqual(remote.calls, []);
});

test('grocery and meal failures are independent and grocery disconnect keeps the meal subscription', async t => {
  const { api, configure, remote } = await setup(t);
  await api(settings + '/connect', 'POST', { email: 'sample@example.test', password: 'sample-password' });
  await api(settings, 'PUT', { listIds: ['food'], enabled: true });
  const saved = await configure();
  assert.deepEqual(saved.listIds, ['food']);
  assert.equal(saved.enabled, true);
  remote.groceryError = true;
  t.mock.timers.tick(5001);
  await api('/api/lists/anylist?refresh=1');
  assert.equal((await api(settings)).state, 'error');
  assert.equal((await api(meals)).state, 'ok');
  remote.groceryError = false;
  remote.data.delete(source.url);
  assert.equal((await api(meals)).state, 'stale');
  t.mock.timers.tick(5001);
  await api('/api/lists/anylist?refresh=1');
  const recovered = await api(settings);
  assert.equal(recovered.state, 'ok');
  assert.equal(recovered.mealPlan.state, 'stale');
  await api(settings, 'DELETE', undefined, 'adult', 204);
  const disconnected = await api(settings);
  assert.equal(disconnected.connected, false);
  assert.deepEqual(disconnected.mealPlan, recovered.mealPlan);
  remote.data.set(source.url, soup);
  assert.deepEqual((await api(meals)).days[0].meals, ['Soup']);
});

test('stale results roll forward at household midnight without shifting meal labels', async t => {
  const { api, configure, remote } = await setup(t);
  remote.data.set(source.url, ics(['one', ';VALUE=DATE:20270313', 'Soup'], ['two', ';VALUE=DATE:20270314', 'Toast']));
  await configure();
  const fresh = await api(meals);
  remote.data.delete(source.url);
  t.mock.timers.tick(31 * 60000);
  const next = days.slice(1).concat({ date: '2027-03-21', meals: [], unavailable: true });
  next[0] = { date: '2027-03-14', meals: ['Toast'] };
  assert.deepEqual(await api(meals), { state: 'stale', lastSuccessAt: fresh.lastSuccessAt, days: next });
});

test('disabling meals during a fetch discards the late response and its cache', async t => {
  const { api, configure, remote } = await setup(t);
  const { feedId } = (await configure()).mealPlan;
  const started = Promise.withResolvers(), release = Promise.withResolvers();
  remote.wait = () => { started.resolve(); return release.promise; };
  const pending = api(meals);
  try {
    await Promise.race([started.promise, pending.then(() => assert.fail('Expected a feed request'))]);
    await configure({ feedId }, false);
  } finally {
    release.resolve();
  }
  assert.deepEqual(await pending, { state: 'disabled', lastSuccessAt: null, days: [] });
  remote.data.delete(source.url);
  await configure({ feedId });
  assert.deepEqual(await api(meals), { state: 'error', lastSuccessAt: null, days: [] });
});

test('invalid subscriptions retain saved meals and cancelled entries disappear', async t => {
  const { api, configure, remote } = await setup(t);
  const { feedId } = (await configure()).mealPlan;
  const fresh = await api(meals);
  await configure({ feedId });
  for (const response of ['<html>Sign in</html>', soup.replace('END:VCALENDAR', ''), ics(['huge', ';VALUE=DATE:20270313', 'a'.repeat(262145)])]) {
    remote.data.set(source.url, response);
    assert.deepEqual(await api(meals), { ...fresh, state: 'stale' });
  }
  remote.data.set(source.url, soup.replace('END:VEVENT', 'STATUS:CANCELLED\r\nEND:VEVENT'));
  assert.equal((await api(meals)).state, 'empty');
  assert.deepEqual((await api(calendar)).events, []);
});

test('calendar range includes household meals at both visible edges across time zones', async t => {
  const { api, configure, remote } = await setup(t);
  await configure();
  remote.data.set(source.url, ics(['early', ':20270313T070000Z', 'Early'], ['late', ':20270321T043000Z', 'Late']));
  const { from, to } = calendarFetchRange(new Date(2027, 2, 13), 8);
  const result = await api('/api/calendar/events?from=' + from.toISOString() + '&to=' + to.toISOString());
  assert.deepEqual(result.events.map(event => eventSpanDays(event)[0].date), [days[0].date, days[7].date]);
});

test('saving an unchanged provider keeps both last-good snapshots', async t => {
  const { api, configure, remote } = await setup(t);
  await configure();
  const fresh = await api(meals);
  const saved = await api(calendar);
  remote.data.delete(source.url);
  await api(provider, 'PUT', { enabled: true });
  assert.deepEqual(await api(meals), { ...fresh, state: 'stale' });
  assert.deepEqual((await api(calendar)).events, saved.events);
});
