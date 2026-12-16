import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../src/db.js';
import { validateFamilyHubDatabase, writeBackup } from '../src/backup.js';
import { calendarGridWindow, eventSpanDays } from '../public/calendar-view.js';
import { createRecentRoutineCompletions, ROUTINE_UNDO_WINDOW_MS, routinePeriodGroups, routineUndoKey } from '../public/routine-view.js';
import { chorePeriod, isChoreDue, isDimTime, monthKey, parseDays } from '../src/domain.js';
import { assertSafeRemoteUrl, parseFeedEvents, validateFeedUrl } from '../src/ical.js';
import { createApp } from '../src/app.js';
import { releaseInfo } from '../src/release.js';
import { compareVersions, createUpdateChecker } from '../src/updates.js';
import { currentForecast, forecastFromOpenWeather, locationQueries, openMeteoCondition, pirateCondition, publicForecast, weatherApiCondition, weatherCondition, weatherRefreshMinutes } from '../src/weather.js';
import { approveDisplayPairing, claimDisplayPairing, createDisplayPairing, createPairingCode, createSession, digest, hashPassword, verifyPassword } from '../src/auth.js';

function database() { return openDatabase(':memory:'); }
function household(db, name) { return Number(db.prepare('INSERT INTO households(name,timezone) VALUES (?,?)').run(name, 'UTC').lastInsertRowid); }

test('release metadata stays adult-only and marks local builds as development', async (t) => {
  const keys = ['FAMILY_HUB_CHANNEL', 'FAMILY_HUB_VERSION', 'FAMILY_HUB_REVISION', 'FAMILY_HUB_CREATED'];
  const previous = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  t.after(() => keys.forEach((key) => previous[key] === undefined ? delete process.env[key] : process.env[key] = previous[key]));
  for (const key of keys) delete process.env[key];
  assert.deepEqual(releaseInfo(), { version: JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version, revision: null, created: null, channel: 'development' });
  const db = database(), home = household(db, 'Home'), password = await hashPassword('a secure password');
  const adult = Number(db.prepare("INSERT INTO users(household_id,email,name,password_hash,role) VALUES (?,?,?,?, 'adult')").run(home, 'release@example.test', 'Adult', password).lastInsertRowid);
  const adultToken = createSession(db, { householdId: home, userId: adult });
  const deviceToken = createSession(db, { householdId: home, kind: 'device', deviceName: 'Wall' });
  const server = createApp(db).listen(0);
  t.after(() => { server.close(); db.close(); });
  await new Promise((resolve) => server.once('listening', resolve));
  const url = `http://127.0.0.1:${server.address().port}/api/release`;
  assert.equal((await fetch(url)).status, 401);
  assert.equal((await fetch(url, { headers: { cookie: `family_device_session=${deviceToken}` } })).status, 403);
  let response = await fetch(url, { headers: { cookie: `family_user_session=${adultToken}` } });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).channel, 'development');
  Object.assign(process.env, { FAMILY_HUB_CHANNEL: 'release', FAMILY_HUB_VERSION: '0.2.0', FAMILY_HUB_REVISION: 'a'.repeat(40), FAMILY_HUB_CREATED: '2026-10-15T18:30:00Z' });
  response = await fetch(url, { headers: { cookie: `family_user_session=${adultToken}` } });
  assert.deepEqual(await response.json(), { version: '0.2.0', revision: 'a'.repeat(40), created: '2026-10-15T18:30:00Z', channel: 'release' });
});

test('update checks stay off, cached, and adult-only', async (t) => {
  assert.equal(compareVersions('0.1.0', '0.2.0') < 0, true);
  assert.equal(compareVersions('0.2.0', '0.2.0'), 0);
  assert.equal(compareVersions('0.2.0-rc.1', '0.2.0') < 0, true);
  assert.equal(compareVersions('0.2.0-rc.2', '0.2.0-rc.1') > 0, true);
  let calls = 0;
  const fetchImpl = async (url, options) => {
    calls += 1;
    assert.equal(url, 'https://api.github.com/repos/3d6564/family-hub/releases/latest');
    assert.equal(options.headers.authorization, undefined);
    return { ok: true, status: 200, headers: { get: () => 'etag-1' }, json: async () => ({ tag_name: 'v0.2.0', draft: false, prerelease: false, html_url: 'https://github.com/3d6564/family-hub/releases/tag/v0.2.0' }) };
  };
  const env = { FAMILY_HUB_UPDATE_CHECK: '0', FAMILY_HUB_VERSION: '0.1.0', FAMILY_HUB_CHANNEL: 'release' };
  const checker = createUpdateChecker({ fetch: fetchImpl, env });
  assert.deepEqual(await checker.status(), { enabled: false, installed: '0.1.0' });
  assert.equal(calls, 0);
  env.FAMILY_HUB_UPDATE_CHECK = '1';
  const available = await checker.status();
  assert.equal(available.updateAvailable, true);
  assert.equal(available.notesUrl, 'https://github.com/3d6564/family-hub/releases/tag/v0.2.0');
  await checker.status();
  assert.equal(calls, 1);
  const failing = createUpdateChecker({ fetch: async () => { throw new Error('GitHub unavailable'); }, env });
  assert.equal((await failing.status()).state, 'unavailable');
  const db = database(), home = household(db, 'Home'), password = await hashPassword('a secure password');
  const adult = Number(db.prepare("INSERT INTO users(household_id,email,name,password_hash,role) VALUES (?,?,?,?, 'adult')").run(home, 'updates@example.test', 'Adult', password).lastInsertRowid);
  const deviceToken = createSession(db, { householdId: home, kind: 'device', deviceName: 'Wall' });
  const adultToken = createSession(db, { householdId: home, userId: adult });
  const server = createApp(db, { updateChecker: checker }).listen(0);
  t.after(() => { server.close(); db.close(); });
  await new Promise((resolve) => server.once('listening', resolve));
  const url = `http://127.0.0.1:${server.address().port}/api/updates`;
  assert.equal((await fetch(url, { headers: { cookie: `family_device_session=${deviceToken}` } })).status, 403);
  assert.equal((await fetch(url, { headers: { cookie: `family_user_session=${adultToken}` } })).status, 200);
});

test('readiness reports database availability without authentication', async (t) => {
  const db = database(), server = createApp(db).listen(0);
  t.after(() => server.close());
  await new Promise((resolve) => server.once('listening', resolve));
  const url = `http://127.0.0.1:${server.address().port}/health/ready`;
  let response = await fetch(url);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(await response.text(), 'ready');
  db.close();
  response = await fetch(url);
  assert.equal(response.status, 503);
  assert.equal(await response.text(), 'unavailable');
});

test('month keys use the household timezone', () => {
  assert.equal(monthKey(new Date('2026-10-01T00:30:00Z'), 'America/Los_Angeles'), '2026-09');
});

test('multi-day events cover each inclusive day', () => {
  const allDay = eventSpanDays({ start: { date: '2026-10-05' }, end: { date: '2026-10-08' } });
  assert.deepEqual(allDay.map((day) => day.date), ['2026-10-05', '2026-10-06', '2026-10-07']);
  assert.deepEqual(allDay.map((day) => day.position), ['start', 'middle', 'end']);
  const timed = eventSpanDays({ start: { dateTime: '2026-10-05T21:00:00' }, end: { dateTime: '2026-10-07T08:00:00' } });
  assert.deepEqual(timed.map((day) => day.date), ['2026-10-05', '2026-10-06', '2026-10-07']);
  assert.equal(eventSpanDays({ start: { date: '2026-10-05' }, end: { date: '2026-10-06' } })[0].position, 'single');
});

test('ended routine periods hide finished items and keep unfinished items', () => {
  const routines = [
    { title: 'Brush', period: 'morning', completed: 1 },
    { title: 'Read', period: 'morning', completed: 0 },
    { title: 'Pack', period: 'after_school', completed: 0 },
    { title: 'Snack', period: 'after_school', completed: 1 },
    { title: 'Pajamas', period: 'bedtime', completed: 0 },
  ];
  const afternoon = routinePeriodGroups(routines, 'after_school', ['morning']);
  assert.deepEqual(afternoon.map((group) => [group.period, group.open, group.items.map((item) => item.title)]), [
    ['morning', true, ['Read']],
    ['after_school', true, ['Pack', 'Snack']],
    ['bedtime', false, ['Pajamas']],
  ]);
  const bedtime = routinePeriodGroups([{ title: 'Brush', period: 'morning', completed: 1 }], 'bedtime', ['morning', 'after_school']);
  assert.deepEqual(bedtime.map((group) => group.period), ['bedtime']);
  const overnight = routinePeriodGroups(routines, 'bedtime', []);
  assert.deepEqual(overnight.map((group) => group.period), ['bedtime', 'morning', 'after_school']);
  assert.equal(overnight[1].items.length, 2);
  assert.equal(overnight[1].open, false);
});

test('overdue morning routine stays visible through the undo window, then hides on expiry (issue #63)', () => {
  const morning = (childId, completed) => ({ id: 1, child_id: childId, title: 'Brush', period: 'morning', completed });
  const titles = (groups) => groups.flatMap((group) => group.items.map((item) => `${item.title}:${item.child_id}`));
  const timers = [];
  let expiries = 0;
  const recent = createRecentRoutineCompletions({
    setTimer: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    clearTimer: () => {},
    onExpire: () => { expiries += 1; },
  });
  assert.equal(ROUTINE_UNDO_WINDOW_MS, 30000);

  // Checkoff after the morning window: visible while its key is in the undo window, other children unaffected.
  recent.add(routineUndoKey(morning(2, 1)));
  assert.equal(timers.at(-1).ms, ROUTINE_UNDO_WINDOW_MS);
  assert.ok(titles(routinePeriodGroups([morning(2, 1), morning(3, 1)], 'after_school', ['morning'], recent.keys())).includes('Brush:2'));
  assert.equal(titles(routinePeriodGroups([morning(2, 1), morning(3, 1)], 'after_school', ['morning'], recent.keys())).includes('Brush:3'), false);
  // The same checkoff also stays visible in the evening window.
  assert.ok(titles(routinePeriodGroups([morning(2, 1)], 'bedtime', ['morning', 'after_school'], recent.keys())).includes('Brush:2'));

  // Undo by unchecking: the item is unfinished again and stays visible without a key.
  recent.remove(routineUndoKey(morning(2, 0)));
  assert.ok(titles(routinePeriodGroups([morning(2, 0)], 'after_school', ['morning'], recent.keys())).includes('Brush:2'));
  assert.equal(recent.keys().has(routineUndoKey(morning(2, 0))), false);

  // No undo: when the window expires, the completed overdue item hides as before.
  recent.add(routineUndoKey(morning(2, 1)));
  timers.at(-1).fn();
  assert.equal(expiries, 1);
  assert.equal(titles(routinePeriodGroups([morning(2, 1)], 'after_school', ['morning'], recent.keys())).includes('Brush:2'), false);
  assert.equal(routinePeriodGroups([morning(2, 1)], 'bedtime', ['morning', 'after_school'], recent.keys()).some((group) => group.period === 'morning'), false);

  // Completing during its own window still behaves as before, with no undo key needed.
  assert.ok(titles(routinePeriodGroups([morning(2, 1)], 'morning', [])).includes('Brush:2'));
});

test('calendar rolls to the current week in the live month final week', () => {
  const month = new Date(2026, 8, 1), mondayStart = calendarGridWindow(month, new Date(2026, 8, 30), 1);
  assert.equal(mondayStart.rollingForward, true);
  assert.equal(mondayStart.gridStart.toDateString(), new Date(2026, 8, 28).toDateString());
  assert.equal(mondayStart.cellCount, 35);
  const beforeFinalWeek = calendarGridWindow(month, new Date(2026, 8, 27), 1);
  assert.equal(beforeFinalWeek.rollingForward, false);
  assert.equal(beforeFinalWeek.gridStart.toDateString(), new Date(2026, 7, 31).toDateString());
  assert.equal(calendarGridWindow(month, new Date(2026, 8, 30), 1, true).rollingForward, false);
});

test('display dim follows the daily window, including overnight', () => {
  assert.equal(isDimTime('21:00', '07:00', new Date('2026-09-29T02:30:00Z'), 'UTC'), true);
  assert.equal(isDimTime('21:00', '07:00', new Date('2026-09-29T12:00:00Z'), 'UTC'), false);
  assert.equal(isDimTime('09:00', '17:00', new Date('2026-09-29T16:59:00Z'), 'UTC'), true);
  assert.equal(isDimTime('09:00', '09:00', new Date('2026-09-29T09:00:00Z'), 'UTC'), false);
});

test('recurring chore keys reset daily and weekly', () => {
  assert.equal(chorePeriod('daily', new Date('2026-09-28T20:00:00Z')), '2026-09-28');
  assert.equal(chorePeriod('daily', new Date('2026-09-29T20:00:00Z')), '2026-09-29');
  assert.equal(chorePeriod('weekly', new Date('2026-09-28T12:00:00Z')), '2026-09-28');
  assert.equal(chorePeriod('weekly', new Date('2026-10-04T12:00:00Z')), '2026-10-04');
  assert.equal(chorePeriod('weekly', new Date('2026-10-05T12:00:00Z')), '2026-10-05');
  assert.equal(chorePeriod('once', new Date()), 'once');
});

test('chores become due only on their scheduled local days', () => {
  const on = (recurrence, dueOn, now) => isChoreDue({ recurrence, due_on: dueOn }, new Date(`${now}T12:00:00Z`), 'UTC');
  assert.equal(on('once', '2026-09-29', '2026-09-28'), true);
  assert.equal(on('once', '2026-09-29', '2026-09-29'), true);
  assert.equal(on('once', '2026-09-29', '2026-09-30'), true);
  assert.equal(on('daily', '2026-09-29', '2026-09-28'), false);
  assert.equal(on('daily', '2026-09-29', '2026-09-30'), true);
  assert.equal(on('weekly', '2026-09-29', '2026-10-05'), false);
  assert.equal(on('weekly', '2026-09-29', '2026-10-06'), true);
});

test('a completed one-time chore leaves the list and yesterday does not count today', async (t) => {
  const previous = process.env.APP_ORIGIN; process.env.APP_ORIGIN = 'http://127.0.0.1';
  t.after(() => previous === undefined ? delete process.env.APP_ORIGIN : process.env.APP_ORIGIN = previous);
  const db = database(), home = household(db, 'Home'), password = await hashPassword('a secure password');
  db.prepare('UPDATE households SET timezone=? WHERE id=?').run('UTC', home);
  const adult = Number(db.prepare("INSERT INTO users(household_id,email,name,password_hash,role) VALUES (?,?,?,?, 'adult')").run(home, 'tasks@example.test', 'Adult', password).lastInsertRowid);
  const once = Number(db.prepare("INSERT INTO chores(household_id,title,recurrence,due_on) VALUES (?,?,'once','2026-09-29')").run(home, 'One poster').lastInsertRowid);
  const daily = Number(db.prepare("INSERT INTO chores(household_id,title,recurrence,due_on,days) VALUES (?,?,'daily','2026-09-28','0,1,2,3,4,5,6')").run(home, 'Make bed').lastInsertRowid);
  db.prepare('INSERT INTO chore_completions(chore_id,period_key) VALUES (?,?)').run(daily, '2026-09-28');
  const token = createSession(db, { householdId: home, userId: adult });
  const server = createApp(db).listen(0); t.after(() => { server.close(); db.close(); });
  await new Promise((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`, headers = { cookie: `family_user_session=${token}`, origin: 'http://127.0.0.1', 'x-csrf-token': '1' };
  assert.equal((await fetch(`${base}/api/chores/${once}/toggle`, { method: 'POST', headers })).status, 200);
  const body = await (await fetch(`${base}/api/dashboard`, { headers })).json();
  assert.equal(body.chores.some((chore) => chore.id === once), false);
  assert.equal(body.chores.find((chore) => chore.id === daily)?.completed, false);
  assert.equal(db.prepare('SELECT active FROM chores WHERE id=?').get(once).active, 0);
});

test('one routine can be completed separately by each assigned child', async (t) => {
  const previous = process.env.APP_ORIGIN; process.env.APP_ORIGIN = 'http://127.0.0.1';
  t.after(() => previous === undefined ? delete process.env.APP_ORIGIN : process.env.APP_ORIGIN = previous);
  const db = database(), home = household(db, 'Home'), password = await hashPassword('a secure password');
  const adult = Number(db.prepare("INSERT INTO users(household_id,email,name,password_hash,role) VALUES (?,?,?,?, 'adult')").run(home, 'adult-routine@example.test', 'Adult', password).lastInsertRowid);
  const first = Number(db.prepare("INSERT INTO users(household_id,email,name,password_hash,role) VALUES (?,?,?,?, 'child')").run(home, 'one@example.test', 'Sydney', password).lastInsertRowid);
  const second = Number(db.prepare("INSERT INTO users(household_id,email,name,password_hash,role) VALUES (?,?,?,?, 'child')").run(home, 'two@example.test', 'Alex', password).lastInsertRowid);
  const server = createApp(db).listen(0); t.after(() => { server.close(); db.close(); });
  await new Promise((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`, headers = { cookie: `family_user_session=${createSession(db, { householdId: home, userId: adult })}`, origin: 'http://127.0.0.1', 'x-csrf-token': '1', 'content-type': 'application/json' };
  assert.equal((await fetch(`${base}/api/routines`, { method: 'POST', headers, body: JSON.stringify({ title: 'Brush teeth', days: '0-6', period: 'morning', childIds: [first, second] }) })).status, 201);
  const dashboard = await (await fetch(`${base}/api/dashboard`, { headers })).json();
  const rows = dashboard.routines.filter((routine) => routine.title === 'Brush teeth');
  assert.deepEqual(rows.map((routine) => routine.child_name).sort(), ['Alex', 'Sydney']);
  assert.equal(rows[0].period, 'morning');
  assert.equal((await fetch(`${base}/api/routines/${rows[0].id}/toggle`, { method: 'POST', headers, body: JSON.stringify({ childId: first }) })).status, 200);
  const after = await (await fetch(`${base}/api/dashboard`, { headers })).json();
  assert.equal(after.routines.find((routine) => routine.child_id === first).completed, 1);
  assert.equal(after.routines.find((routine) => routine.child_id === second).completed, 0);
});

test('day patterns accept names, numbers, and ranges', () => {
  assert.equal(parseDays('0-6'), '0,1,2,3,4,5,6');
  assert.equal(parseDays('m-f'), '1,2,3,4,5');
  assert.equal(parseDays('m,tu,th,f'), '1,2,4,5');
  assert.equal(parseDays('fri-mon'), null);
});

test('calendar feed CRUD is adult-only, household-scoped, and never returns URLs', async (t) => {
  const previous = process.env.APP_ORIGIN; process.env.APP_ORIGIN = 'http://127.0.0.1';
  t.after(() => previous === undefined ? delete process.env.APP_ORIGIN : process.env.APP_ORIGIN = previous);
  const db = database(), home = household(db, 'Home'), password = await hashPassword('a secure password');
  const otherHome = household(db, 'Other');
  const adult = Number(db.prepare("INSERT INTO users(household_id,email,name,password_hash,role) VALUES (?,?,?,?, 'adult')").run(home, 'adult-feed@example.test', 'Adult', password).lastInsertRowid);
  const child = Number(db.prepare("INSERT INTO users(household_id,email,name,password_hash,role) VALUES (?,?,?,?, 'child')").run(home, 'child-feed@example.test', 'Child', password).lastInsertRowid);
  const adultToken = createSession(db, { householdId: home, userId: adult }), childToken = createSession(db, { householdId: home, userId: child });
  const server = createApp(db).listen(0); t.after(() => { server.close(); db.close(); });
  await new Promise((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`, route = `${base}/api/calendar/feeds`;
  const headers = { cookie: `family_user_session=${adultToken}`, origin: 'http://127.0.0.1', 'x-csrf-token': '1', 'content-type': 'application/json' };
  assert.equal((await fetch(route)).status, 401);
  assert.equal((await fetch(route, { headers: { cookie: `family_user_session=${childToken}` } })).status, 403);
  let response = await fetch(route, { method: 'POST', headers, body: JSON.stringify({ name: 'Family', url: 'https://calendar.example.test/private.ics', color: '#4285f4' }) });
  assert.equal(response.status, 201); const created = await response.json(); assert.equal(JSON.stringify(created).includes('private.ics'), false);
  response = await fetch(route, { method: 'POST', headers, body: JSON.stringify({ name: 'Work', url: 'https://calendar.example.test/work.ics', color: '#123456' }) });
  assert.equal(response.status, 201); const second = await response.json();
  db.prepare("INSERT INTO calendar_feeds(household_id,name,url,color) VALUES (?,?,?,?)").run(otherHome, 'Other private', 'https://other.example/secret.ics', '#ffffff');
  const list = await (await fetch(route, { headers })).json();
  assert.equal(list.length, 2); assert.deepEqual(list.map((feed) => feed.id), [created.id, second.id]); assert.equal(list[0].configured, 1); assert.equal(JSON.stringify(list).includes('private.ics'), false); assert.equal(JSON.stringify(list).includes('secret.ics'), false);
  assert.equal((await fetch(`${base}/api/calendar/feed-order`, { method: 'PUT', headers, body: JSON.stringify({ ids: [second.id, created.id] }) })).status, 200);
  assert.deepEqual((await (await fetch(route, { headers })).json()).map((feed) => feed.id), [second.id, created.id]);
  assert.equal((await fetch(`${base}/api/calendar/feed-order`, { method: 'PUT', headers, body: JSON.stringify({ ids: [created.id] }) })).status, 400);
  assert.equal((await fetch(`${route}/${created.id}`, { method: 'PATCH', headers, body: JSON.stringify({ enabled: false }) })).status, 200);
  response = await fetch(`${route}/${created.id}`, { method: 'PATCH', headers, body: JSON.stringify({ name: 'Updated family', url: 'https://calendar.example.test/updated.ics', color: '#123456' }) });
  assert.equal(response.status, 200); assert.deepEqual(db.prepare('SELECT name,url,color FROM calendar_feeds WHERE id=?').get(created.id), { name: 'Updated family', url: 'https://calendar.example.test/updated.ics', color: '#123456' });
  assert.equal((await fetch(`${route}/${created.id}`, { method: 'DELETE', headers })).status, 204);
});

test('private iCal feeds retain secret URLs on edit and supply events without exposing URLs to displays', async (t) => {
  const previous = process.env.APP_ORIGIN; process.env.APP_ORIGIN = 'http://127.0.0.1';
  t.after(() => previous === undefined ? delete process.env.APP_ORIGIN : process.env.APP_ORIGIN = previous);
  const db = database(), home = household(db, 'Test home');
  const adult = Number(db.prepare("INSERT INTO users(household_id,email,name,password_hash,role) VALUES (?,?,?,?,'adult')").run(home, 'private-feed@example.test', 'Adult', 'unused').lastInsertRowid);
  const adultToken = createSession(db, { householdId: home, userId: adult });
  const deviceToken = createSession(db, { householdId: home, kind: 'device', deviceName: 'Test wall' });
  const secretUrl = 'https://calendar.google.com/calendar/ical/sample%40example.test/private-synthetic-token/basic.ics';
  const server = createApp(db, { fetchFeedEvents: async feed => {
    assert.equal(feed.url, secretUrl);
    return [{ id: 'sample-event', title: 'Sample event', start: { date: '2026-12-02' }, end: { date: '2026-12-03' }, source: 'ical' }];
  } }).listen(0);
  t.after(() => { server.close(); db.close(); }); await new Promise(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const headers = { cookie: `family_user_session=${adultToken}`, origin: 'http://127.0.0.1', 'x-csrf-token': '1', 'content-type': 'application/json' };
  const created = await (await fetch(`${base}/api/calendar/feeds`, { method: 'POST', headers, body: JSON.stringify({ name: 'Private feed', url: secretUrl, color: '#4285f4' }) })).json();
  assert.doesNotMatch(JSON.stringify(created), /private-synthetic-token/);
  const edited = await fetch(`${base}/api/calendar/feeds/${created.id}`, { method: 'PATCH', headers, body: JSON.stringify({ name: 'Renamed feed', url: '' }) });
  assert.equal(edited.status, 200);
  assert.equal(db.prepare('SELECT url FROM calendar_feeds WHERE id=?').get(created.id).url, secretUrl);
  const tested = await fetch(`${base}/api/calendar/feeds/test`, { method: 'POST', headers, body: JSON.stringify({ feedId: created.id }) });
  assert.deepEqual(await tested.json(), { ok: true, eventCount: 1 });
  const deviceHeaders = { cookie: `family_device_session=${deviceToken}` };
  assert.equal((await fetch(`${base}/api/calendar/feeds`, { headers: deviceHeaders })).status, 403);
  const events = await (await fetch(`${base}/api/calendar/events?from=2026-12-01T00:00:00Z&to=2027-01-01T00:00:00Z`, { headers: deviceHeaders })).json();
  assert.equal(events.events[0].title, 'Sample event');
  assert.doesNotMatch(JSON.stringify(events), /private-synthetic-token|calendar\.google\.com/);
});

test('iCal connection tests are adult-only, do not save feeds, and hide feed URLs', async (t) => {
  const previous = process.env.APP_ORIGIN; process.env.APP_ORIGIN = 'http://127.0.0.1';
  t.after(() => previous === undefined ? delete process.env.APP_ORIGIN : process.env.APP_ORIGIN = previous);
  const db = database(), home = household(db, 'Home'), otherHome = household(db, 'Other');
  const adult = Number(db.prepare("INSERT INTO users(household_id,email,name,password_hash,role) VALUES (?,?,?,?,'adult')").run(home, 'calendar-test@example.test', 'Adult', 'unused').lastInsertRowid);
  const child = Number(db.prepare("INSERT INTO users(household_id,email,name,password_hash,role) VALUES (?,?,?,?,'child')").run(home, 'calendar-child@example.test', 'Child', 'unused').lastInsertRowid);
  const adultToken = createSession(db, { householdId: home, userId: adult }), childToken = createSession(db, { householdId: home, userId: child });
  let calls = 0;
  const server = createApp(db, { fetchFeedEvents: async feed => { calls++; if (feed.url.includes('broken')) throw new Error(`Failed ${feed.url}`); return [{ title: 'Test event' }]; } }).listen(0);
  t.after(() => { server.close(); db.close(); }); await new Promise(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`, route = `${base}/api/calendar/feeds/test`;
  const headers = { cookie: `family_user_session=${adultToken}`, origin: 'http://127.0.0.1', 'x-csrf-token': '1', 'content-type': 'application/json' };
  assert.equal((await fetch(route, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status, 401);
  assert.equal((await fetch(route, { method: 'POST', headers: { ...headers, cookie: `family_user_session=${childToken}` }, body: '{}' })).status, 403);
  let response = await fetch(route, { method: 'POST', headers, body: JSON.stringify({ url: 'http://calendar.example.test/feed.ics' }) });
  assert.equal(response.status, 400);
  assert.equal(calls, 0);
  response = await fetch(route, { method: 'POST', headers, body: JSON.stringify({ name: 'Work', url: 'https://calendar.example.test/private.ics', color: '#4285f4' }) });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true, eventCount: 1 });
  assert.equal(db.prepare('SELECT COUNT(*) count FROM calendar_feeds WHERE household_id=?').get(home).count, 0);
  const savedId = Number(db.prepare('INSERT INTO calendar_feeds(household_id,name,url,color) VALUES (?,?,?,?)').run(home, 'Broken', 'https://calendar.example.test/broken-private.ics', '#123456').lastInsertRowid);
  response = await fetch(route, { method: 'POST', headers, body: JSON.stringify({ feedId: savedId }) });
  assert.equal(response.status, 502);
  const failure = await response.json();
  assert.match(failure.error, /Could not connect/);
  assert.equal(JSON.stringify(failure).includes('broken-private.ics'), false);
  response = await fetch(route, { method: 'POST', headers, body: JSON.stringify({ feedId: savedId, url: 'https://calendar.example.test/replacement.ics' }) });
  assert.equal(response.status, 200);
  const feeds = await (await fetch(`${base}/api/calendar/feeds`, { headers: { cookie: `family_user_session=${adultToken}` } })).json();
  assert.equal(feeds[0].status.state, 'error', 'testing a replacement URL must not change the saved URL status');
  assert.equal(JSON.stringify(feeds).includes('broken-private.ics'), false);
  db.prepare('INSERT INTO calendar_feeds(household_id,name,url,color) VALUES (?,?,?,?)').run(otherHome, 'Other', 'https://other.example/secret.ics', '#ffffff');
  assert.equal(calls, 3);
});

test('children can be added without login details and adults cannot', async (t) => {
  const previous = process.env.APP_ORIGIN; process.env.APP_ORIGIN = 'http://127.0.0.1';
  t.after(() => previous === undefined ? delete process.env.APP_ORIGIN : process.env.APP_ORIGIN = previous);
  const db = database(), home = household(db, 'Home'), password = await hashPassword('a secure password');
  const adult = Number(db.prepare("INSERT INTO users(household_id,email,name,password_hash,role) VALUES (?,?,?,?, 'adult')").run(home, 'adult@example.test', 'Adult', password).lastInsertRowid);
  const server = createApp(db).listen(0); t.after(() => { server.close(); db.close(); }); await new Promise((resolve) => server.once('listening', resolve));
  const headers = { cookie: `family_user_session=${createSession(db, { householdId: home, userId: adult })}`, origin: 'http://127.0.0.1', 'x-csrf-token': '1', 'content-type': 'application/json' }, base = `http://127.0.0.1:${server.address().port}`, route = `${base}/api/members`;
  const childResponse = await fetch(route, { method: 'POST', headers, body: JSON.stringify({ name: 'Child', role: 'child' }) });
  assert.equal(childResponse.status, 201); const child = await childResponse.json();
  assert.match(db.prepare("SELECT email FROM users WHERE name='Child'").get().email, /^child-[\w-]+@family-hub\.invalid$/);
  assert.equal((await fetch(`${route}/${child.id}`, { method: 'PATCH', headers, body: JSON.stringify({ name: 'Updated child', role: 'child' }) })).status, 200);
  assert.equal(db.prepare('SELECT name FROM users WHERE id=?').get(child.id).name, 'Updated child');
  const listedChild = (await (await fetch(route, { headers })).json()).find((member) => member.id === child.id);
  assert.equal(listedChild.has_email, 0);
  assert.equal((await fetch(route, { method: 'POST', headers, body: JSON.stringify({ name: 'Adult two', role: 'adult' }) })).status, 400);
  assert.equal((await fetch(`${base}/api/household/week-start`, { method: 'PUT', headers, body: JSON.stringify({ weekStartsOn: 0 }) })).status, 200);
  assert.equal(db.prepare('SELECT week_starts_on FROM households WHERE id=?').get(home).week_starts_on, 0);
  assert.equal((await fetch(`${base}/api/household/display-title`, { method: 'PUT', headers, body: JSON.stringify({ displayTitle: 'Robinson Family' }) })).status, 200);
  assert.equal(db.prepare('SELECT display_title FROM households WHERE id=?').get(home).display_title, 'Robinson Family');
  assert.equal((await fetch(`${base}/api/household/display-title`, { method: 'PUT', headers, body: JSON.stringify({ displayTitle: 'x'.repeat(61) }) })).status, 400);
  assert.equal((await fetch(`${base}/api/household/display-title`, { method: 'PUT', headers, body: JSON.stringify({ displayTitle: '' }) })).status, 200);
  assert.equal(db.prepare('SELECT display_title FROM households WHERE id=?').get(home).display_title, null);
  assert.equal((await fetch(`${base}/api/household/dim`, { method: 'PUT', headers, body: JSON.stringify({ dimEnabled: true, dimStart: '21:00', dimEnd: '07:00' }) })).status, 200);
  assert.equal(db.prepare('SELECT dim_enabled FROM households WHERE id=?').get(home).dim_enabled, 1);
  assert.equal((await fetch(`${base}/api/household/dim`, { method: 'PUT', headers, body: JSON.stringify({ dimEnabled: true, dimStart: '21:00', dimEnd: '21:00' }) })).status, 400);
  assert.equal((await fetch(`${base}/api/household/routine-times`, { method: 'PUT', headers, body: JSON.stringify({ morningStart: '07:00', afternoonStart: '12:00', bedtimeStart: '18:00' }) })).status, 200);
  assert.deepEqual(db.prepare('SELECT routine_morning_start,routine_afternoon_start,routine_bedtime_start FROM households WHERE id=?').get(home), { routine_morning_start: '07:00', routine_afternoon_start: '12:00', routine_bedtime_start: '18:00' });
  assert.equal((await fetch(`${base}/api/household/routine-times`, { method: 'PUT', headers, body: JSON.stringify({ morningStart: '12:00', afternoonStart: '07:00', bedtimeStart: '18:00' }) })).status, 400);
  assert.equal((await fetch(`${base}/api/household/theme`, { method: 'PUT', headers, body: JSON.stringify({ theme: 'slate' }) })).status, 200);
  assert.equal(db.prepare('SELECT theme FROM households WHERE id=?').get(home).theme, 'slate');
  assert.equal((await fetch(`${base}/api/household/theme`, { method: 'PUT', headers, body: JSON.stringify({ theme: 'purple' }) })).status, 400);
});

test('OpenWeatherMap daily forecast keeps the midday condition and hides the API key', () => {
  assert.deepEqual(locationQueries('Decatur, IL'), ['Decatur,IL', 'Decatur,IL,US']);
  assert.equal(weatherCondition(800), 'clear');
  assert.equal(weatherCondition(500), 'rain');
  assert.equal(openMeteoCondition(95), 'storm');
  assert.equal(weatherApiCondition(1000), 'clear');
  assert.equal(pirateCondition('snow'), 'snow');
  const forecast = forecastFromOpenWeather({
    city: { timezone: 0, name: 'Chicago' },
    list: [12, 15, 18].flatMap((hour) => ['2026-10-02', '2026-10-03', '2026-10-04', '2026-10-05', '2026-10-06'].map((date) => ({
      dt: Date.parse(`${date}T${String(hour).padStart(2, '0')}:00:00Z`) / 1000,
      main: { temp_min: 50 + hour / 10, temp_max: 70 },
      weather: [{ id: hour === 15 ? 800 : 500 }],
    }))),
  }, 'f', 'Chicago, IL');
  assert.equal(forecast.days.length, 5);
  assert.equal(forecast.days[0].condition, 'clear');
  assert.equal(forecast.days[0].high, 70);
  assert.equal(forecast.place, 'Chicago, IL');
});

test('weather settings hide the API key and use OpenWeatherMap', async (t) => {
  const previous = process.env.APP_ORIGIN; process.env.APP_ORIGIN = 'http://127.0.0.1';
  t.after(() => previous === undefined ? delete process.env.APP_ORIGIN : process.env.APP_ORIGIN = previous);
  const db = database(), home = household(db, 'Home'), password = await hashPassword('a secure password');
  const adult = Number(db.prepare("INSERT INTO users(household_id,email,name,password_hash,role) VALUES (?,?,?,?, 'adult')").run(home, 'weather@example.test', 'Adult', password).lastInsertRowid);
  const calls = [];
  const fetchForecast = async (settings) => {
    calls.push(settings.apiKey);
    return { place: settings.location, units: settings.units, apiKey: settings.apiKey, days: ['Fri', 'Sat', 'Sun', 'Mon', 'Tue'].map((label) => ({ label, condition: 'clear', high: 70.2, low: 51.4 })) };
  };
  const server = createApp(db, { fetchForecast }).listen(0); t.after(() => { server.close(); db.close(); });
  await new Promise((resolve) => server.once('listening', resolve));
  const headers = { cookie: `family_user_session=${createSession(db, { householdId: home, userId: adult })}`, origin: 'http://127.0.0.1', 'x-csrf-token': '1', 'content-type': 'application/json' };
  const base = `http://127.0.0.1:${server.address().port}`;
  assert.equal((await fetch(`${base}/api/household/weather`, { method: 'PUT', headers, body: JSON.stringify({ enabled: true, units: 'f' }) })).status, 400);
  const saved = await (await fetch(`${base}/api/household/weather`, { method: 'PUT', headers, body: JSON.stringify({ enabled: true, location: 'Chicago', units: 'f', apiKey: 'secret-weather-key' }) })).json();
  assert.equal(saved.hasKey.openweathermap, true);
  assert.equal(JSON.stringify(saved).includes('secret-weather-key'), false);
  const listed = await (await fetch(`${base}/api/household/weather`, { headers })).json();
  assert.equal(listed.provider, 'openweathermap');
  assert.equal(listed.keys, undefined);
  assert.equal(listed.hasKey.openweathermap, true);
  assert.equal(JSON.stringify(listed).includes('secret-weather-key'), false);
  assert.equal(listed.status.state, 'not_checked');
  assert.equal(listed.days, 5);
  assert.equal(listed.refreshMinutes, 30);
  assert.equal(saved.refreshMinutes, 30);
  const shown = await (await fetch(`${base}/api/dashboard`, { headers })).json();
  assert.equal(shown.weather.days.length, 5);
  assert.equal(shown.weather.days[0].high, 70);
  assert.equal(JSON.stringify(shown).includes('secret-weather-key'), false);
  await fetch(`${base}/api/dashboard`, { headers });
  assert.equal(calls.length, 1);
  const connected = await (await fetch(`${base}/api/household/weather`, { headers })).json();
  assert.equal(connected.status.state, 'ok');
  assert.ok(connected.status.lastSuccessAt);
  assert.equal((await fetch(`${base}/api/household/weather`, { method: 'PUT', headers, body: JSON.stringify({ enabled: true, location: 'Chicago', units: 'c', apiKey: '' }) })).status, 200);
  assert.equal(db.prepare('SELECT weather_api_key FROM households WHERE id=?').get(home).weather_api_key, 'secret-weather-key');
  const swapped = await (await fetch(`${base}/api/household/weather`, { method: 'PUT', headers, body: JSON.stringify({ enabled: true, location: 'Chicago', units: 'f', provider: 'pirateweather', days: 2, showPrecip: true, showCurrent: true, keys: { pirateweather: 'pirate-key' } }) })).json();
  assert.equal(swapped.provider, 'pirateweather');
  assert.equal(swapped.days, 2);
  assert.equal(JSON.stringify(swapped).includes('pirate-key'), false);
  const both = await (await fetch(`${base}/api/household/weather`, { headers })).json();
  assert.equal(both.hasKey.openweathermap, true);
  assert.equal(both.hasKey.pirateweather, true);
  assert.equal(both.keys, undefined);
  const edited = await (await fetch(`${base}/api/household/weather`, { method: 'PUT', headers, body: JSON.stringify({ provider: 'pirateweather', keys: { pirateweather: 'pirate-key-2' } }) })).json();
  assert.equal(edited.hasKey.pirateweather, true);
  assert.equal(db.prepare('SELECT api_key FROM weather_provider_keys WHERE household_id=? AND provider=?').get(home, 'pirateweather').api_key, 'pirate-key-2');
  assert.equal(db.prepare('SELECT api_key FROM weather_provider_keys WHERE household_id=? AND provider=?').get(home, 'openweathermap').api_key, 'secret-weather-key');
  assert.equal((await fetch(`${base}/api/household/weather`, { method: 'PUT', headers, body: JSON.stringify({ keys: null }) })).status, 400);
  const short = await (await fetch(`${base}/api/dashboard`, { headers })).json();
  assert.equal(short.weather.days.length, 2);
  assert.equal(short.weather.show.precip, true);
  assert.equal(publicForecast({ place: 'Chicago', units: 'f', days: [{ label: 'Fri', condition: 'clear', high: 70, low: 50, precip: 12.4 }] }).days[0].precip, 12);
  assert.equal((await fetch(`${base}/api/household/weather`, { method: 'PUT', headers, body: JSON.stringify({ enabled: true, provider: 'weatherapi', keys: { weatherapi: '' } }) })).status, 400);
  assert.equal((await fetch(`${base}/api/household/weather`, { method: 'PUT', headers, body: JSON.stringify({ refreshMinutes: 10 }) })).status, 400);
  const faster = await (await fetch(`${base}/api/household/weather`, { method: 'PUT', headers, body: JSON.stringify({ refreshMinutes: 15 }) })).json();
  assert.equal(faster.refreshMinutes, 15);
  assert.equal(db.prepare('SELECT weather_refresh_minutes FROM households WHERE id=?').get(home).weather_refresh_minutes, 15);
  const deviceHeaders = { cookie: `family_device_session=${createSession(db, { householdId: home, kind: 'device', deviceName: 'Wall' })}`, origin: 'http://127.0.0.1', 'x-csrf-token': '1' };
  assert.equal((await fetch(`${base}/api/household/weather`, { headers: deviceHeaders })).status, 403);
  assert.equal((await fetch(`${base}/api/household/weather`, { method: 'PUT', headers: { ...deviceHeaders, 'content-type': 'application/json' }, body: JSON.stringify({ refreshMinutes: 180 }) })).status, 403);
  const wall = await (await fetch(`${base}/api/dashboard`, { headers: deviceHeaders })).json();
  assert.equal(JSON.stringify(wall).includes('secret-weather-key'), false);
  assert.equal(JSON.stringify(wall).includes('pirate-key'), false);
});

test('weather cache follows the household refresh interval', async () => {
  assert.equal(weatherRefreshMinutes(15), 15);
  assert.equal(weatherRefreshMinutes('nope'), 30);
  const db = database(), home = household(db, 'Home');
  db.prepare("UPDATE households SET weather_enabled=1,weather_location='Chicago',weather_units='f',weather_provider='open-meteo',weather_refresh_minutes=15 WHERE id=?").run(home);
  const row = db.prepare('SELECT * FROM households WHERE id=?').get(home);
  let calls = 0;
  const fetchForecast = async () => {
    calls += 1;
    return { place: 'Chicago', units: 'f', days: [{ label: 'Fri', condition: 'clear', high: 70, low: 50 }] };
  };
  const first = new Date('2026-10-25T12:00:00Z');
  assert.equal((await currentForecast(db, row, fetchForecast, first)).days[0].high, 70);
  await currentForecast(db, row, fetchForecast, new Date(first.getTime() + 14 * 60 * 1000));
  assert.equal(calls, 1);
  await currentForecast(db, row, fetchForecast, new Date(first.getTime() + 15 * 60 * 1000));
  assert.equal(calls, 2);
  db.close();
});

test('weather status reports failures, recovery, and household isolation without secrets', async (t) => {
  const db = database(), home = household(db, 'Home'), other = household(db, 'Other');
  const password = await hashPassword('a secure password');
  const adult = Number(db.prepare("INSERT INTO users(household_id,email,name,password_hash,role) VALUES (?,?,?,?, 'adult')").run(home, 'status@example.test', 'Adult', password).lastInsertRowid);
  const otherAdult = Number(db.prepare("INSERT INTO users(household_id,email,name,password_hash,role) VALUES (?,?,?,?, 'adult')").run(other, 'other-status@example.test', 'Other adult', password).lastInsertRowid);
  db.prepare("UPDATE households SET weather_enabled=1,weather_location='Sample city',weather_provider='open-meteo' WHERE id=?").run(home);
  let fail = false;
  const server = createApp(db, { fetchForecast: async () => {
    if (fail) throw new Error('secret-provider-url');
    return { place: 'Sample city', units: 'f', days: [{ label: 'Sun', condition: 'clear', high: 70, low: 50 }] };
  } }).listen(0);
  t.after(() => { server.close(); db.close(); });
  await new Promise(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const headers = { cookie: `family_user_session=${createSession(db, { householdId: home, userId: adult })}` };
  const settings = () => fetch(`${base}/api/household/weather`, { headers }).then(response => response.json());
  await fetch(`${base}/api/dashboard`, { headers });
  const first = await settings();
  assert.equal(first.status.state, 'ok');
  db.prepare("UPDATE weather_cache SET fetched_at='2020-01-01T00:00:00.000Z' WHERE household_id=?").run(home);
  assert.equal((await settings()).status.state, 'stale');
  fail = true;
  const stale = await (await fetch(`${base}/api/dashboard`, { headers })).json();
  assert.equal(stale.weather.days[0].high, 70);
  const failed = await settings();
  assert.equal(failed.status.state, 'error');
  assert.ok(failed.status.lastAttemptAt);
  assert.equal(JSON.stringify(failed).includes('secret-provider-url'), false);
  const isolated = await (await fetch(`${base}/api/household/weather`, { headers: { cookie: `family_user_session=${createSession(db, { householdId: other, userId: otherAdult })}` } })).json();
  assert.deepEqual(isolated.status, { state: 'disabled', lastSuccessAt: null, lastAttemptAt: null });
  fail = false;
  await fetch(`${base}/api/dashboard`, { headers });
  assert.equal((await settings()).status.state, 'ok');
});

test('adults can reorder every routine in their household', async (t) => {
  const previous = process.env.APP_ORIGIN; process.env.APP_ORIGIN = 'http://127.0.0.1';
  t.after(() => previous === undefined ? delete process.env.APP_ORIGIN : process.env.APP_ORIGIN = previous);
  const db = database(), home = household(db, 'Home'), other = household(db, 'Other'), password = await hashPassword('a secure password');
  const adult = Number(db.prepare("INSERT INTO users(household_id,email,name,password_hash,role) VALUES (?,?,?,?, 'adult')").run(home, 'adult@example.test', 'Adult', password).lastInsertRowid);
  const child = Number(db.prepare("INSERT INTO users(household_id,email,name,password_hash,role) VALUES (?,?,?,?, 'child')").run(home, 'child@example.test', 'Child', password).lastInsertRowid);
  const first = Number(db.prepare('INSERT INTO routines(household_id,child_id,title,sort_order) VALUES (?,?,?,?)').run(home, child, 'First', 0).lastInsertRowid);
  const second = Number(db.prepare('INSERT INTO routines(household_id,child_id,title,sort_order) VALUES (?,?,?,?)').run(home, child, 'Second', 1).lastInsertRowid);
  db.prepare('INSERT INTO routines(household_id,child_id,title,sort_order) VALUES (?,?,?,?)').run(other, child, 'Private', 0);
  const server = createApp(db).listen(0); t.after(() => { server.close(); db.close(); }); await new Promise((resolve) => server.once('listening', resolve));
  const headers = { cookie: `family_user_session=${createSession(db, { householdId: home, userId: adult })}`, origin: 'http://127.0.0.1', 'x-csrf-token': '1', 'content-type': 'application/json' };
  assert.equal((await fetch(`http://127.0.0.1:${server.address().port}/api/routine-order`, { method: 'PUT', headers, body: JSON.stringify({ ids: [second, first] }) })).status, 200);
  assert.deepEqual(db.prepare('SELECT id FROM routines WHERE household_id=? ORDER BY sort_order').all(home).map((row) => row.id), [second, first]);
});

test('adults can edit routines, chores, and reminders in their household', async (t) => {
  const previous = process.env.APP_ORIGIN; process.env.APP_ORIGIN = 'http://127.0.0.1';
  t.after(() => previous === undefined ? delete process.env.APP_ORIGIN : process.env.APP_ORIGIN = previous);
  const db = database(), home = household(db, 'Home'), password = await hashPassword('a secure password');
  const adult = Number(db.prepare("INSERT INTO users(household_id,email,name,password_hash,role) VALUES (?,?,?,?, 'adult')").run(home, 'adult@example.test', 'Adult', password).lastInsertRowid);
  const child = Number(db.prepare("INSERT INTO users(household_id,email,name,password_hash,role) VALUES (?,?,?,?, 'child')").run(home, 'child@example.test', 'Child', password).lastInsertRowid);
  const routine = Number(db.prepare('INSERT INTO routines(household_id,child_id,title,days) VALUES (?,?,?,?)').run(home, child, 'Old routine', '1,2').lastInsertRowid);
  const chore = Number(db.prepare('INSERT INTO chores(household_id,assignee_id,title,recurrence,due_on) VALUES (?,?,?,?,?)').run(home, child, 'Old chore', 'once', '2026-09-28').lastInsertRowid);
  const reminder = Number(db.prepare('INSERT INTO local_reminders(household_id,title,starts_at,created_by) VALUES (?,?,?,?)').run(home, 'Old reminder', '2026-09-28T12:00:00.000Z', adult).lastInsertRowid);
  const server = createApp(db).listen(0); t.after(() => { server.close(); db.close(); }); await new Promise((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`, headers = { cookie: `family_user_session=${createSession(db, { householdId: home, userId: adult })}`, origin: 'http://127.0.0.1', 'x-csrf-token': '1', 'content-type': 'application/json' };
  assert.equal((await fetch(`${base}/api/routines/${routine}`, { method: 'PATCH', headers, body: JSON.stringify({ title: 'New routine', days: '1,2,3' }) })).status, 200);
  assert.equal((await fetch(`${base}/api/chores/${chore}`, { method: 'PATCH', headers, body: JSON.stringify({ title: 'New chore', recurrence: 'scheduled', days: 'sat', rewardAmount: 0.75, assigneeId: null }) })).status, 200);
  assert.equal((await fetch(`${base}/api/reminders/${reminder}`, { method: 'PATCH', headers, body: JSON.stringify({ title: 'New reminder', startsAt: '2026-09-29T12:00:00.000Z' }) })).status, 200);
  assert.equal(db.prepare('SELECT title FROM routines WHERE id=?').get(routine).title, 'New routine');
  assert.equal(db.prepare('SELECT recurrence FROM chores WHERE id=?').get(chore).recurrence, 'weekly');
  assert.equal(db.prepare('SELECT reward_quarters FROM chores WHERE id=?').get(chore).reward_quarters, 3);
  assert.equal(db.prepare('SELECT assignee_id FROM chores WHERE id=?').get(chore).assignee_id, null);
  assert.equal((await fetch(`${base}/api/chores/${chore}`, { method: 'PATCH', headers, body: JSON.stringify({ rewardAmount: 0.10 }) })).status, 400);
  assert.equal((await fetch(`${base}/api/chores`, { method: 'POST', headers, body: JSON.stringify({ title: 'Quarter chore', assigneeId: child, recurrence: 'scheduled', days: 'sat', rewardAmount: 0.25 }) })).status, 201);
  assert.equal(db.prepare("SELECT reward_quarters FROM chores WHERE title='Quarter chore'").get().reward_quarters, 1);
  assert.equal(db.prepare('SELECT title FROM local_reminders WHERE id=?').get(reminder).title, 'New reminder');
});

test('calendar feed URL validation and production address checks block unsafe targets', async () => {
  assert.equal(validateFeedUrl('https://calendar.example/feed.ics').valid, true);
  assert.equal(validateFeedUrl('http://192.168.1.20/feed.ics').valid, true);
  assert.equal(validateFeedUrl('http://calendar.example/feed.ics').valid, false);
  assert.equal(validateFeedUrl('https://user:pass@calendar.example/feed.ics').valid, false);
  assert.equal(validateFeedUrl(`https://example.test/${'x'.repeat(4096)}`).valid, false);
  await assert.rejects(assertSafeRemoteUrl('https://calendar.example/feed.ics', async () => [{ address: '127.0.0.1' }]), /not allowed/);
  await assert.doesNotReject(assertSafeRemoteUrl('https://calendar.example/feed.ics', async () => [{ address: '203.0.113.10' }]));
});

test('iCal parsing expands recurring events and preserves all-day dates', () => {
  const source = `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:daily\r\nDTSTART:20260901T090000Z\r\nDTEND:20260901T100000Z\r\nRRULE:FREQ=DAILY;COUNT=3\r\nSUMMARY:Standup\r\nEND:VEVENT\r\nBEGIN:VEVENT\r\nUID:day\r\nDTSTART;VALUE=DATE:20260902\r\nDTEND;VALUE=DATE:20260903\r\nSUMMARY:Day off\r\nEND:VEVENT\r\nEND:VCALENDAR`;
  const events = parseFeedEvents(source, { id: 1, name: 'Work', color: '#123456' }, new Date('2026-09-01T00:00:00Z'), new Date('2026-09-05T00:00:00Z'));
  assert.equal(events.filter((event) => event.title === 'Standup').length, 3);
  assert.deepEqual(events.find((event) => event.title === 'Day off').start, { date: '2026-09-02' });
});

test('calendar events sort by start time across feeds and local reminders', async (t) => {
  const db = database(), home = household(db, 'Home');
  const adult = Number(db.prepare("INSERT INTO users(household_id,email,name,password_hash,role) VALUES (?,?,?,?,'adult')").run(home, 'ordering@example.test', 'Adult', 'unused').lastInsertRowid);
  for (const [name, order] of [['First calendar', 0], ['Second calendar', 1]]) {
    db.prepare('INSERT INTO calendar_feeds(household_id,name,url,color,sort_order) VALUES (?,?,?,?,?)').run(home, name, 'https://calendar.example.test/feed.ics', '#123456', order);
  }
  db.prepare('INSERT INTO local_reminders(household_id,title,starts_at,created_by) VALUES (?,?,?,?)').run(home, 'Local noon', '2026-11-05T12:00:00.000Z', adult);
  const feedFetcher = async (feed) => (feed.sort_order === 0 ? [
    { title: 'Evening', start: { dateTime: '2026-11-05T18:00:00Z' } },
    { title: 'First tied event', start: { dateTime: '2026-11-05T10:00:00Z' } },
    { title: 'All day', start: { date: '2026-11-05' } },
  ] : [
    { title: 'Next day', start: { dateTime: '2026-11-06T09:00:00Z' } },
    { title: 'Morning', start: { dateTime: '2026-11-05T09:00:00Z' } },
    { title: 'Second tied event', start: { dateTime: '2026-11-05T10:00:00Z' } },
    { title: 'Earlier with offset', start: { dateTime: '2026-11-05T10:30:00+02:00' } },
  ]).map((event, index) => ({ ...event, id: `${feed.id}:${index}`, calendar: feed.name, source: 'ical' }));
  const token = createSession(db, { householdId: home, userId: adult }), server = createApp(db, { fetchFeedEvents: feedFetcher }).listen(0);
  t.after(() => { server.close(); db.close(); }); await new Promise((resolve) => server.once('listening', resolve));
  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/calendar/events?from=2026-11-01T00:00:00Z&to=2026-12-01T00:00:00Z`, { headers: { cookie: `family_user_session=${token}` } });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.deepEqual(body.errors, []);
  assert.deepEqual(body.events.map(event => event.title), ['All day', 'Earlier with offset', 'Morning', 'First tied event', 'Second tied event', 'Local noon', 'Evening', 'Next day']);
});

test('one feed failure does not hide local reminders or other feed events', async (t) => {
  const previous = process.env.APP_ORIGIN; process.env.APP_ORIGIN = 'http://127.0.0.1';
  t.after(() => previous === undefined ? delete process.env.APP_ORIGIN : process.env.APP_ORIGIN = previous);
  const db = database(), home = household(db, 'Home'), password = await hashPassword('a secure password');
  const adult = Number(db.prepare("INSERT INTO users(household_id,email,name,password_hash,role) VALUES (?,?,?,?, 'adult')").run(home, 'events@example.test', 'Adult', password).lastInsertRowid);
  db.prepare("INSERT INTO calendar_feeds(household_id,name,url,color) VALUES (?,?,?,?)").run(home, 'Broken', 'https://broken.example/feed.ics', '#111111');
  db.prepare("INSERT INTO calendar_feeds(household_id,name,url,color) VALUES (?,?,?,?)").run(home, 'Working', 'https://working.example/feed.ics', '#222222');
  db.prepare("INSERT INTO calendar_feeds(household_id,name,url,color) VALUES (?,?,?,?)").run(home, 'Also working', 'https://also.example/feed.ics', '#333333');
  db.prepare('INSERT INTO local_reminders(household_id,title,starts_at,created_by) VALUES (?,?,?,?)').run(home, 'Local', '2026-09-10T12:00:00.000Z', adult);
  const feedFetcher = async (feed) => {
    if (feed.name === 'Broken') throw new Error('invalid calendar data at https://secret.example/private-feed');
    const start = feed.name === 'Also working' ? '2026-09-11T18:00:00.000Z' : '2026-09-11T09:00:00.000Z';
    return [{ id: 'feed:event', title: feed.name, start: { dateTime: start }, end: null, color: feed.color, calendar: feed.name, source: 'ical' }];
  };
  const token = createSession(db, { householdId: home, userId: adult }), server = createApp(db, { fetchFeedEvents: feedFetcher }).listen(0);
  t.after(() => { server.close(); db.close(); }); await new Promise((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`, headers = { cookie: `family_user_session=${token}`, origin: 'http://127.0.0.1', 'x-csrf-token': '1', 'content-type': 'application/json' };
  assert.equal((await fetch(`${base}/api/calendar/feed-order`, { method: 'PUT', headers, body: JSON.stringify({ ids: [1, 3, 2] }) })).status, 200);
  const response = await fetch(`${base}/api/calendar/events?from=2026-09-01T00:00:00.000Z&to=2026-10-01T00:00:00.000Z`, { headers });
  const body = await response.json();
  assert.deepEqual(body.events.map((event) => event.title), ['Local', 'Working', 'Also working']);
  assert.deepEqual(body.errors, [{ feedId: 1, calendar: 'Broken', message: 'Could not load Broken. No saved events are available for this date range. Check the calendar connection and try again.' }]);
  const statuses = await (await fetch(`${base}/api/calendar/feeds`, { headers })).json();
  assert.equal(statuses.find(feed => feed.name === 'Broken').status.state, 'error');
  assert.equal(statuses.find(feed => feed.name === 'Broken').status.lastSuccessAt, null);
  assert.equal(statuses.find(feed => feed.name === 'Working').status.state, 'ok');
  assert.ok(statuses.find(feed => feed.name === 'Working').status.lastSuccessAt);
  assert.equal(JSON.stringify(statuses).includes('secret.example'), false);
  assert.equal(JSON.stringify(body).includes('secret.example'), false);
});

test('calendar feed failures use household-, feed-, and range-scoped saved events (issue #60)', async (t) => {
  const previousOrigin = process.env.APP_ORIGIN;
  process.env.APP_ORIGIN = 'http://127.0.0.1';
  t.after(() => previousOrigin === undefined ? delete process.env.APP_ORIGIN : process.env.APP_ORIGIN = previousOrigin);

  const db = database(), home = household(db, 'Home'), otherHome = household(db, 'Other home');
  const adult = Number(db.prepare("INSERT INTO users(household_id,email,name,password_hash,role) VALUES (?,?,?,?,'adult')")
    .run(home, 'calendar-cache@example.test', 'Adult', 'unused').lastInsertRowid);
  const otherAdult = Number(db.prepare("INSERT INTO users(household_id,email,name,password_hash,role) VALUES (?,?,?,?,'adult')")
    .run(otherHome, 'calendar-cache-other@example.test', 'Other adult', 'unused').lastInsertRowid);
  const insertFeed = (householdId, name, url, color) => Number(db.prepare('INSERT INTO calendar_feeds(household_id,name,url,color) VALUES (?,?,?,?)')
    .run(householdId, name, url, color).lastInsertRowid);
  const familyUrl = 'https://calendar.example.test/family.ics';
  const workingUrl = 'https://calendar.example.test/working.ics';
  const otherUrl = 'https://calendar.example.test/other.ics';
  const replacementUrl = 'https://calendar.example.test/replacement.ics';
  const familyFeedId = insertFeed(home, 'Family', familyUrl, '#111111');
  const workingFeedId = insertFeed(home, 'Working', workingUrl, '#222222');
  const otherFeedId = insertFeed(otherHome, 'Other household', otherUrl, '#333333');
  db.prepare('INSERT INTO local_reminders(household_id,title,starts_at,created_by) VALUES (?,?,?,?)')
    .run(home, 'Local reminder', '2026-09-10T12:00:00.000Z', adult);

  let familyResult = 'First family event', workingResult = 'Working event', otherResult = 'fail';
  const eventFor = (feed, title, from) => {
    const start = new Date(from.getTime() + 60 * 60 * 1000).toISOString();
    return {
      id: `${feed.id}:${title.toLowerCase().replaceAll(' ', '-')}`,
      title,
      start: { dateTime: start },
      end: { dateTime: new Date(Date.parse(start) + 30 * 60 * 1000).toISOString() },
      color: feed.color,
      calendar: feed.name,
      source: 'ical',
    };
  };
  const feedFetcher = async (feed, from) => {
    if (feed.url === familyUrl) {
      if (familyResult === 'fail') throw new Error('synthetic-private-feed-response');
      return familyResult === 'empty' ? [] : [eventFor(feed, familyResult, from)];
    }
    if (feed.url === workingUrl) {
      if (workingResult === 'fail') throw new Error('synthetic-private-feed-response');
      return workingResult === 'empty' ? [] : [eventFor(feed, workingResult, from)];
    }
    if ([otherUrl, replacementUrl].includes(feed.url)) {
      if (otherResult === 'fail') throw new Error('synthetic-private-feed-response');
      return otherResult === 'empty' ? [] : [eventFor(feed, otherResult, from)];
    }
    throw new Error('Unexpected synthetic feed.');
  };

  const homeToken = createSession(db, { householdId: home, userId: adult });
  const otherToken = createSession(db, { householdId: otherHome, userId: otherAdult });
  const server = createApp(db, { fetchFeedEvents: feedFetcher }).listen(0);
  t.after(() => { server.close(); db.close(); });
  await new Promise(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const headersFor = token => ({
    cookie: `family_user_session=${token}`,
    origin: 'http://127.0.0.1',
    'x-csrf-token': '1',
    'content-type': 'application/json',
  });
  const homeHeaders = headersFor(homeToken), otherHeaders = headersFor(otherToken);
  const firstRange = { from: '2026-09-01T00:00:00.000Z', to: '2026-10-01T00:00:00.000Z' };
  const secondRange = { from: '2026-10-01T00:00:00.000Z', to: '2026-11-01T00:00:00.000Z' };
  const readEvents = async (headers, range) => {
    const query = new URLSearchParams(range);
    const response = await fetch(`${base}/api/calendar/events?${query}`, { headers: { cookie: headers.cookie } });
    assert.equal(response.status, 200);
    return response.json();
  };
  const titles = result => result.events.map(event => event.title).sort();

  let result = await readEvents(homeHeaders, firstRange);
  assert.deepEqual(result.errors, []);
  assert.deepEqual(titles(result), ['First family event', 'Local reminder', 'Working event']);

  familyResult = 'fail';
  workingResult = 'fail';
  result = await readEvents(homeHeaders, firstRange);
  assert.deepEqual(titles(result), ['First family event', 'Local reminder', 'Working event']);
  assert.deepEqual(result.errors.map(error => error.feedId), [familyFeedId, workingFeedId]);
  assert.match(result.errors[0].message, /Showing saved events.*last successful refresh was \d{4}-\d{2}-\d{2}T.*Z/i);
  assert.doesNotMatch(JSON.stringify(result), /synthetic-private-feed-response|calendar\.example\.test/);

  result = await readEvents(homeHeaders, secondRange);
  assert.deepEqual(titles(result), []);
  assert.ok(result.errors.every(error => /No saved events are available for this date range/.test(error.message)));
  assert.doesNotMatch(JSON.stringify(result), /First family event|Working event/);

  result = await readEvents(otherHeaders, firstRange);
  assert.deepEqual(result.events, []);
  assert.match(result.errors[0].message, /No saved events are available for this date range/);
  assert.doesNotMatch(JSON.stringify(result), /First family event|Working event/);

  familyResult = 'Recovered family event';
  workingResult = 'Recovered working event';
  result = await readEvents(homeHeaders, firstRange);
  assert.deepEqual(result.errors, []);
  assert.deepEqual(titles(result), ['Local reminder', 'Recovered family event', 'Recovered working event']);

  familyResult = 'empty';
  result = await readEvents(homeHeaders, firstRange);
  assert.deepEqual(result.errors, []);
  assert.deepEqual(titles(result), ['Local reminder', 'Recovered working event']);

  familyResult = 'fail';
  result = await readEvents(homeHeaders, firstRange);
  assert.deepEqual(titles(result), ['Local reminder', 'Recovered working event']);
  assert.match(result.errors[0].message, /No saved events are available for this date range\. Last successful refresh was \d{4}-\d{2}-\d{2}T.*Z/i);

  familyResult = 'Before disable';
  result = await readEvents(homeHeaders, firstRange);
  assert.ok(titles(result).includes('Before disable'));
  let response = await fetch(`${base}/api/calendar/feeds/${familyFeedId}`, {
    method: 'PATCH', headers: homeHeaders, body: JSON.stringify({ enabled: false }),
  });
  assert.equal(response.status, 200);
  familyResult = 'fail';
  result = await readEvents(homeHeaders, firstRange);
  assert.ok(!titles(result).includes('Before disable'));
  assert.ok(!result.errors.some(error => error.feedId === familyFeedId));
  response = await fetch(`${base}/api/calendar/feeds/${familyFeedId}`, {
    method: 'PATCH', headers: homeHeaders, body: JSON.stringify({ enabled: true }),
  });
  assert.equal(response.status, 200);
  result = await readEvents(homeHeaders, firstRange);
  assert.ok(!titles(result).includes('Before disable'));
  assert.match(result.errors.find(error => error.feedId === familyFeedId).message, /No saved events are available for this date range/);

  otherResult = 'Saved other-household event';
  result = await readEvents(otherHeaders, firstRange);
  assert.ok(titles(result).includes('Saved other-household event'));
  response = await fetch(`${base}/api/calendar/feeds/${otherFeedId}`, { method: 'DELETE', headers: otherHeaders });
  assert.equal(response.status, 204);
  response = await fetch(`${base}/api/calendar/feeds`, {
    method: 'POST', headers: otherHeaders,
    body: JSON.stringify({ name: 'Replacement feed', url: replacementUrl, color: '#444444' }),
  });
  assert.equal(response.status, 201);
  const replacement = await response.json();
  assert.equal(replacement.id, otherFeedId, 'reuses the deleted highest feed ID to verify its saved range was removed');
  otherResult = 'fail';
  result = await readEvents(otherHeaders, firstRange);
  assert.deepEqual(result.events, []);
  assert.match(result.errors[0].message, /No saved events are available for this date range/);
  assert.doesNotMatch(JSON.stringify(result), /Saved other-household event/);
});

test('the kiosk origin keeps secure cookies and rejects a different HTTP origin', async (t) => {
  const previous = ['SITE_URL', 'APP_ORIGIN', 'ALLOWED_ORIGINS'].map((key) => [key, process.env[key]]);
  delete process.env.APP_ORIGIN;
  delete process.env.ALLOWED_ORIGINS;
  process.env.SITE_URL = 'https://hub.example.test';
  t.after(() => previous.forEach(([key, value]) => value === undefined ? delete process.env[key] : process.env[key] = value));
  const db = database(), home = household(db, 'Home'), password = await hashPassword('a secure password');
  db.prepare("INSERT INTO users(household_id,email,name,password_hash,role) VALUES (?,?,?,?, 'adult')").run(home, 'kiosk@example.test', 'Adult', password);
  const code = createPairingCode(db, home);
  const server = createApp(db).listen(0); t.after(() => { server.close(); db.close(); });
  await new Promise((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const httpsHeaders = { 'content-type': 'application/json', origin: 'https://hub.example.test', 'x-csrf-token': '1' };
  const login = await fetch(`${base}/api/login`, { method: 'POST', headers: httpsHeaders, body: JSON.stringify({ email: 'kiosk@example.test', password: 'a secure password' }) });
  assert.equal(login.status, 200);
  assert.match(login.headers.get('set-cookie'), /Secure/);
  const pair = await fetch(`${base}/api/pair`, { method: 'POST', headers: httpsHeaders, body: JSON.stringify({ code, name: 'Wall' }) });
  assert.equal(pair.status, 200);
  assert.match(pair.headers.get('set-cookie'), /family_device_session=.*Secure/);
  const cookie = login.headers.get('set-cookie').split(';')[0];
  assert.equal((await fetch(`${base}/api/logout`, { method: 'POST', headers: { origin: 'http://127.0.0.1:3000', 'x-csrf-token': '1', cookie } })).status, 403);
  delete process.env.SITE_URL;
  process.env.APP_ORIGIN = 'http://localhost:3000';
  const local = await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json', origin: 'http://localhost:3000', 'x-csrf-token': '1' }, body: JSON.stringify({ email: 'kiosk@example.test', password: 'a secure password' }) });
  assert.equal(local.status, 200);
  assert.doesNotMatch(local.headers.get('set-cookie'), /Secure/);
});

test('household APIs do not allow cross-household item changes', async (t) => {
  const db = database(), first = household(db, 'First'), second = household(db, 'Second');
  const password = await hashPassword('a secure password');
  db.prepare("INSERT INTO users(household_id,email,name,password_hash,role) VALUES (?,?,?,?, 'adult')").run(first, 'one@example.test', 'One', password);
  const item = Number(db.prepare("INSERT INTO chores(household_id,title,due_on) VALUES (?,?,?)").run(second, 'Private chore', '2026-09-28').lastInsertRowid);
  process.env.APP_ORIGIN = 'http://127.0.0.1';
  const server = createApp(db).listen(0); t.after(() => { server.close(); db.close(); });
  await new Promise((resolve) => server.once('listening', resolve)); const base = `http://127.0.0.1:${server.address().port}`;
  const login = await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json', origin: 'http://127.0.0.1', 'x-csrf-token': '1' }, body: JSON.stringify({ email: 'one@example.test', password: 'a secure password' }) });
  assert.equal(login.status, 200); assert.match(login.headers.get('set-cookie'), /^family_user_session=/); const cookie = login.headers.get('set-cookie').split(';')[0];
  const response = await fetch(`${base}/api/chores/${item}`, { method: 'PATCH', headers: { 'content-type': 'application/json', origin: 'http://127.0.0.1', 'x-csrf-token': '1', cookie }, body: JSON.stringify({ title: 'Changed' }) });
  assert.equal(response.status, 404); assert.equal(db.prepare('SELECT title FROM chores WHERE id=?').get(item).title, 'Private chore');
});

test('completion history is adult-only and scoped to the household', async (t) => {
  const db = database(), first = household(db, 'First'), second = household(db, 'Second');
  const password = await hashPassword('a secure password');
  const adult = Number(db.prepare("INSERT INTO users(household_id,email,name,password_hash,role) VALUES (?,?,?,?, 'adult')").run(first, 'adult@example.test', 'Adult', password).lastInsertRowid);
  const other = Number(db.prepare("INSERT INTO users(household_id,email,name,password_hash,role) VALUES (?,?,?,?, 'child')").run(second, 'child@example.test', 'Other child', password).lastInsertRowid);
  const routine = Number(db.prepare('INSERT INTO routines(household_id,child_id,title) VALUES (?,?,?)').run(second, other, 'Private routine').lastInsertRowid);
  db.prepare('INSERT INTO routine_assignees(routine_id,child_id) VALUES (?,?)').run(routine, other);
  db.prepare('INSERT INTO routine_completions(routine_id,child_id,completed_on) VALUES (?,?,?)').run(routine, other, '2026-09-28');
  process.env.APP_ORIGIN = 'http://127.0.0.1'; const server = createApp(db).listen(0); t.after(() => { server.close(); db.close(); });
  await new Promise((resolve) => server.once('listening', resolve)); const base = `http://127.0.0.1:${server.address().port}`;
  const token = createSession(db, { householdId: first, userId: adult });
  const response = await fetch(`${base}/api/routines/history`, { headers: { cookie: `family_user_session=${token}` } });
  assert.equal(response.status, 200); assert.deepEqual(await response.json(), []);
});

test('paired devices can toggle tasks but cannot mutate household records', async (t) => {
  const db = database(), home = household(db, 'Home');
  const password = await hashPassword('a secure password');
  const child = Number(db.prepare("INSERT INTO users(household_id,email,name,password_hash,role) VALUES (?,?,?,?, 'child')").run(home, 'child@example.test', 'Child', password).lastInsertRowid);
  const routine = Number(db.prepare('INSERT INTO routines(household_id,child_id,title) VALUES (?,?,?)').run(home, child, 'Brush teeth').lastInsertRowid);
  process.env.APP_ORIGIN = 'http://127.0.0.1'; const server = createApp(db).listen(0); t.after(() => { server.close(); db.close(); });
  await new Promise((resolve) => server.once('listening', resolve)); const base = `http://127.0.0.1:${server.address().port}`, token = createSession(db, { householdId: home, kind: 'device', deviceName: 'Wall' });
  const headers = { cookie: `family_device_session=${token}`, origin: 'http://127.0.0.1', 'x-csrf-token': '1', 'content-type': 'application/json' };
  assert.equal((await fetch(`${base}/api/routines/${routine}/toggle`, { method: 'POST', headers })).status, 200);
  for (const [path, method, body] of [['/api/reminders','POST',{title:'No',startsAt:new Date().toISOString()}],['/api/plans','PUT',{plans:[]}],['/api/members','POST',{}],['/api/routine-order','PUT',{ids:[]}]]) {
    assert.equal((await fetch(base + path, { method, headers, body: JSON.stringify(body) })).status, 403, `${method} ${path}`);
  }
});

test('paired displays report screen dimensions for adult settings', async (t) => {
  const db = database(), home = household(db, 'Home');
  const password = await hashPassword('a secure password');
  const adult = Number(db.prepare("INSERT INTO users(household_id,email,name,password_hash,role) VALUES (?,?,?,?, 'adult')").run(home, 'screen@example.test', 'Adult', password).lastInsertRowid);
  const deviceToken = createSession(db, { householdId: home, kind: 'device', deviceName: 'Kitchen' });
  const adultToken = createSession(db, { householdId: home, userId: adult });
  process.env.APP_ORIGIN = 'http://127.0.0.1'; const server = createApp(db).listen(0); t.after(() => { server.close(); db.close(); });
  await new Promise((resolve) => server.once('listening', resolve)); const base = `http://127.0.0.1:${server.address().port}`;
  const response = await fetch(`${base}/api/device/screen`, { method: 'POST', headers: { cookie: `family_device_session=${deviceToken}`, origin: 'http://127.0.0.1', 'x-csrf-token': '1', 'content-type': 'application/json' }, body: JSON.stringify({ screenWidth: 1920, screenHeight: 1080, viewportWidth: 1280, viewportHeight: 720, pixelRatio: 1.5 }) });
  assert.equal(response.status, 200);
  const devices = await (await fetch(`${base}/api/devices`, { headers: { cookie: `family_user_session=${adultToken}` } })).json();
  assert.equal(devices[0].device_name, 'Kitchen');
  assert.equal(devices[0].screen_width, 1920);
  assert.equal(devices[0].viewport_width, 1280);
  assert.equal(devices[0].pixel_ratio, 1.5);
  assert.ok(devices[0].last_seen_at);
});

test('paired displays report dimensions while an adult session is active', async (t) => {
  const db = database(), home = household(db, 'Home');
  const password = await hashPassword('a secure password');
  const adult = Number(db.prepare("INSERT INTO users(household_id,email,name,password_hash,role) VALUES (?,?,?,?, 'adult')").run(home, 'mixed-screen@example.test', 'Adult', password).lastInsertRowid);
  const deviceToken = createSession(db, { householdId: home, kind: 'device', deviceName: 'Phone' });
  const adultToken = createSession(db, { householdId: home, userId: adult });
  process.env.APP_ORIGIN = 'http://127.0.0.1'; const server = createApp(db).listen(0); t.after(() => { server.close(); db.close(); });
  await new Promise((resolve) => server.once('listening', resolve)); const base = `http://127.0.0.1:${server.address().port}`;
  const headers = { cookie: `family_device_session=${deviceToken}; family_user_session=${adultToken}`, origin: 'http://127.0.0.1', 'x-csrf-token': '1', 'content-type': 'application/json' };
  const response = await fetch(`${base}/api/device/screen`, { method: 'POST', headers, body: JSON.stringify({ screenWidth: 1179, screenHeight: 2556, viewportWidth: 393, viewportHeight: 852, pixelRatio: 3 }) });
  assert.equal(response.status, 200);
  const device = db.prepare("SELECT screen_width,screen_height,viewport_width,viewport_height FROM sessions WHERE kind='device' AND device_name='Phone'").get();
  assert.deepEqual(device, { screen_width: 1179, screen_height: 2556, viewport_width: 393, viewport_height: 852 });
});

test('token board is off by default and can be enabled by an adult', async (t) => {
  const db = database(), home = household(db, 'Home');
  const password = await hashPassword('a secure password');
  const adult = Number(db.prepare("INSERT INTO users(household_id,email,name,password_hash,role) VALUES (?,?,?,?, 'adult')").run(home, 'board@example.test', 'Adult', password).lastInsertRowid);
  const token = createSession(db, { householdId: home, userId: adult });
  process.env.APP_ORIGIN = 'http://127.0.0.1'; const server = createApp(db).listen(0); t.after(() => { server.close(); db.close(); });
  await new Promise((resolve) => server.once('listening', resolve)); const base = `http://127.0.0.1:${server.address().port}`, headers = { cookie: `family_user_session=${token}`, origin: 'http://127.0.0.1', 'x-csrf-token': '1', 'content-type': 'application/json' };
  assert.equal((await (await fetch(`${base}/api/me`, { headers })).json()).household.tokenBoardEnabled, false);
  const saved = await (await fetch(`${base}/api/household/token-board`, { method: 'PUT', headers, body: JSON.stringify({ enabled: true }) })).json();
  assert.equal(saved.tokenBoardEnabled, true);
  assert.equal((await (await fetch(`${base}/api/me`, { headers })).json()).household.tokenBoardEnabled, true);
});

test('adult sessions take priority and logout falls back to the paired device', async (t) => {
  const db = database(), home = household(db, 'Home');
  const password = await hashPassword('a secure password');
  const adult = Number(db.prepare("INSERT INTO users(household_id,email,name,password_hash,role) VALUES (?,?,?,?, 'adult')").run(home, 'adult@example.test', 'Adult', password).lastInsertRowid);
  const userToken = createSession(db, { householdId: home, userId: adult });
  const deviceToken = createSession(db, { householdId: home, kind: 'device', deviceName: 'Wall' });
  process.env.APP_ORIGIN = 'http://127.0.0.1'; const server = createApp(db).listen(0); t.after(() => { server.close(); db.close(); });
  await new Promise((resolve) => server.once('listening', resolve)); const base = `http://127.0.0.1:${server.address().port}`;
  const cookie = `family_device_session=${deviceToken}; family_user_session=${userToken}`;
  let response = await fetch(`${base}/api/me`, { headers: { cookie } });
  assert.equal((await response.json()).user.name, 'Adult');
  response = await fetch(`${base}/api/logout`, { method: 'POST', headers: { cookie, origin: 'http://127.0.0.1', 'x-csrf-token': '1' } });
  assert.match(response.headers.get('set-cookie'), /^family_user_session=;/);
  assert.equal(db.prepare('SELECT 1 FROM sessions WHERE token_hash=?').get(digest(userToken)), undefined);
  assert.ok(db.prepare('SELECT 1 FROM sessions WHERE token_hash=?').get(digest(deviceToken)));
  response = await fetch(`${base}/api/me`, { headers: { cookie: `family_device_session=${deviceToken}` } });
  assert.deepEqual((await response.json()).device, 'Wall');
  const code = createPairingCode(db, home);
  response = await fetch(`${base}/api/pair`, { method: 'POST', headers: { origin: 'http://127.0.0.1', 'x-csrf-token': '1', 'content-type': 'application/json' }, body: JSON.stringify({ code, name: 'Second wall' }) });
  assert.match(response.headers.get('set-cookie'), /^family_device_session=/);
});

test('password change keeps the current and device sessions and revokes other user sessions', async (t) => {
  const db = database(), home = household(db, 'Home');
  const oldPassword = await hashPassword('a secure password');
  const adult = Number(db.prepare("INSERT INTO users(household_id,email,name,password_hash,role) VALUES (?,?,?,?, 'adult')").run(home, 'adult@example.test', 'Adult', oldPassword).lastInsertRowid);
  const current = createSession(db, { householdId: home, userId: adult });
  const other = createSession(db, { householdId: home, userId: adult });
  const device = createSession(db, { householdId: home, kind: 'device', deviceName: 'Wall' });
  process.env.APP_ORIGIN = 'http://127.0.0.1'; const server = createApp(db).listen(0); t.after(() => { server.close(); db.close(); });
  await new Promise((resolve) => server.once('listening', resolve)); const base = `http://127.0.0.1:${server.address().port}`;
  const response = await fetch(`${base}/api/password`, { method: 'POST', headers: { cookie: `family_user_session=${current}`, origin: 'http://127.0.0.1', 'x-csrf-token': '1', 'content-type': 'application/json' }, body: JSON.stringify({ currentPassword: 'a secure password', newPassword: 'a newer secure password' }) });
  assert.equal(response.status, 200);
  assert.ok(db.prepare('SELECT 1 FROM sessions WHERE token_hash=?').get(digest(current)));
  assert.equal(db.prepare('SELECT 1 FROM sessions WHERE token_hash=?').get(digest(other)), undefined);
  assert.ok(db.prepare('SELECT 1 FROM sessions WHERE token_hash=?').get(digest(device)));
  assert.equal(await verifyPassword('a newer secure password', db.prepare('SELECT password_hash FROM users WHERE id=?').get(adult).password_hash), true);
  assert.equal((await fetch(`${base}/api/dashboard`)).status, 401);
});

test('a screen code does not grant a session until an adult approves it', async (t) => {
  const previous = process.env.APP_ORIGIN; process.env.APP_ORIGIN = 'http://127.0.0.1';
  t.after(() => previous === undefined ? delete process.env.APP_ORIGIN : process.env.APP_ORIGIN = previous);
  const db = database(), home = household(db, 'Home'), other = household(db, 'Other'), password = await hashPassword('a secure password');
  const adult = Number(db.prepare("INSERT INTO users(household_id,email,name,password_hash,role) VALUES (?,?,?,?, 'adult')").run(home, 'screens@example.test', 'Adult', password).lastInsertRowid);
  const outsider = Number(db.prepare("INSERT INTO users(household_id,email,name,password_hash,role) VALUES (?,?,?,?, 'adult')").run(other, 'other-screens@example.test', 'Other', password).lastInsertRowid);
  const token = createSession(db, { householdId: home, userId: adult });
  const otherToken = createSession(db, { householdId: other, userId: outsider });
  const server = createApp(db).listen(0); t.after(() => { server.close(); db.close(); });
  await new Promise((resolve) => server.once('listening', resolve)); const base = `http://127.0.0.1:${server.address().port}`;
  const headers = { origin: 'http://127.0.0.1', 'x-csrf-token': '1', 'content-type': 'application/json' };
  const started = await fetch(`${base}/api/display-pairings`, { method: 'POST', headers });
  assert.equal(started.status, 201);
  const pairing = await started.json();
  assert.equal(pairing.code.length, 8);
  assert.notEqual(pairing.secret, pairing.code);
  const stored = db.prepare('SELECT user_code_hash,device_secret_hash FROM display_pairings WHERE user_code_hash=?').get(digest(pairing.code));
  assert.equal(stored.user_code_hash, digest(pairing.code));
  assert.notEqual(stored.user_code_hash, pairing.code);
  assert.notEqual(stored.device_secret_hash, pairing.secret);
  const pending = await fetch(`${base}/api/display-pairings/status`, { method: 'POST', headers, body: JSON.stringify({ secret: pairing.secret }) });
  assert.equal((await pending.json()).status, 'pending');
  assert.equal(pending.headers.get('set-cookie'), null);
  const rejected = await fetch(`${base}/api/screens/pair`, { method: 'POST', headers: { ...headers, cookie: `family_user_session=${token}` }, body: JSON.stringify({ code: 'ZZZZZZZZ', name: 'Kitchen' }) });
  assert.equal(rejected.status, 400);
  const approved = await fetch(`${base}/api/screens/pair`, { method: 'POST', headers: { ...headers, cookie: `family_user_session=${token}` }, body: JSON.stringify({ code: pairing.code, name: 'Kitchen wall' }) });
  assert.equal(approved.status, 200);
  const stolen = await fetch(`${base}/api/screens/pair`, { method: 'POST', headers: { ...headers, cookie: `family_user_session=${otherToken}` }, body: JSON.stringify({ code: pairing.code, name: 'Stolen' }) });
  assert.equal(stolen.status, 400);
  const claimed = await fetch(`${base}/api/display-pairings/status`, { method: 'POST', headers, body: JSON.stringify({ secret: pairing.secret, screenWidth: 1920, screenHeight: 1080, viewportWidth: 1920, viewportHeight: 1080, pixelRatio: 1 }) });
  assert.equal((await claimed.json()).status, 'paired');
  assert.match(claimed.headers.get('set-cookie'), /family_device_session=/);
  assert.doesNotMatch(claimed.headers.get('set-cookie'), /family_user_session=/);
  const deviceToken = decodeURIComponent(claimed.headers.get('set-cookie').split('=')[1].split(';')[0]);
  const screen = db.prepare('SELECT screen_width,screen_height,viewport_width,viewport_height FROM sessions WHERE token_hash=?').get(digest(deviceToken));
  assert.equal(screen.viewport_width, 1920);
  assert.equal(screen.viewport_height, 1080);
  const again = claimDisplayPairing(db, pairing.secret);
  assert.equal(again.already, true);
  assert.equal(again.householdId, undefined);
  assert.equal(approveDisplayPairing(db, other, pairing.code, 'Late'), false);
  const local = createDisplayPairing(db);
  assert.equal(db.prepare('SELECT device_secret_hash FROM display_pairings WHERE user_code_hash=?').get(digest(local.code)).device_secret_hash, digest(local.secret));
});

test('an adult can reconnect the same screen without revoking its old access before claim', { timeout: 15000 }, async (t) => {
  const previous = process.env.SITE_URL; process.env.SITE_URL = 'https://hub.example.test';
  t.after(() => previous === undefined ? delete process.env.SITE_URL : process.env.SITE_URL = previous);
  const db = database(), home = household(db, 'Home'), other = household(db, 'Other'), password = await hashPassword('a secure password');
  const addUser = (house, email, role) => Number(db.prepare('INSERT INTO users(household_id,email,name,password_hash,role) VALUES (?,?,?,?,?)').run(house, email, 'Sample user', password, role).lastInsertRowid);
  const adult = addUser(home, 'reconnect@example.test', 'adult'), child = addUser(home, 'child-reconnect@example.test', 'child'), outsider = addUser(other, 'outside-reconnect@example.test', 'adult');
  const oldToken = createSession(db, { householdId: home, kind: 'device', deviceName: 'Kitchen display' });
  const old = db.prepare('SELECT * FROM sessions WHERE token_hash=?').get(digest(oldToken));
  db.prepare('UPDATE sessions SET screen_width=1280,screen_height=720,viewport_width=1280,viewport_height=720,pixel_ratio=1 WHERE id=?').run(old.id);
  const adultToken = createSession(db, { householdId: home, userId: adult });
  const childToken = createSession(db, { householdId: home, userId: child });
  const outsiderToken = createSession(db, { householdId: other, userId: outsider });
  const server = createApp(db).listen(0);
  t.after(() => { server.close(); db.close(); });
  await new Promise(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const headers = { origin: 'https://hub.example.test', 'x-csrf-token': '1', 'content-type': 'application/json' };
  const oldHeaders = { cookie: `family_device_session=${oldToken}` };
  const pairing = createDisplayPairing(db);
  const approve = (token, body, overrides = {}) => fetch(`${base}/api/screens/pair`, { method: 'POST', headers: { ...headers, cookie: `family_user_session=${token}`, ...overrides }, body: JSON.stringify(body) });
  const body = { code: pairing.code, reconnectId: old.id, name: 'Must not rename' };
  assert.equal((await approve(childToken, body)).status, 403);
  assert.equal((await approve(outsiderToken, body)).status, 400);
  assert.equal((await approve(adultToken, body, { origin: 'https://wrong.example.test' })).status, 403);
  assert.equal((await approve(adultToken, body, { 'x-csrf-token': '' })).status, 403);
  for (const reconnectId of [0, -1, 1.5, String(old.id), {}, []]) assert.equal((await approve(adultToken, { ...body, reconnectId })).status, 400);
  const deviceApproval = await fetch(`${base}/api/screens/pair`, { method: 'POST', headers: { ...headers, ...oldHeaders }, body: JSON.stringify(body) });
  assert.equal(deviceApproval.status, 403);
  const userSessionId = db.prepare('SELECT id FROM sessions WHERE token_hash=?').get(digest(adultToken)).id;
  assert.equal((await approve(adultToken, { ...body, reconnectId: userSessionId })).status, 400);
  assert.equal((await approve(adultToken, body)).status, 200);
  assert.equal((await approve(adultToken, body)).status, 200);
  assert.equal((await approve(adultToken, { code: pairing.code })).status, 400);
  assert.equal((await fetch(`${base}/api/dashboard`, { headers: oldHeaders })).status, 200);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM sessions WHERE household_id=? AND kind='device'").get(home).n, 1);

  const abort = new AbortController(); t.after(() => abort.abort());
  const stream = await fetch(`${base}/api/events/stream`, { headers: oldHeaders, signal: AbortSignal.any([abort.signal, AbortSignal.timeout(10000)]) });
  const reader = stream.body.getReader(); await reader.read();
  const claimed = await fetch(`${base}/api/display-pairings/status`, { method: 'POST', headers, body: JSON.stringify({ secret: pairing.secret, screenWidth: 1920, screenHeight: 1080, viewportWidth: 1920, viewportHeight: 1080, pixelRatio: 1 }) });
  assert.deepEqual(await claimed.json(), { status: 'paired' });
  const cookie = claimed.headers.get('set-cookie');
  assert.match(cookie, /family_device_session=/); assert.match(cookie, /; Secure/); assert.doesNotMatch(cookie, /family_user_session=/);
  assert.equal((await reader.read()).done, true);
  const newCookie = cookie.split(';')[0];
  assert.equal((await fetch(`${base}/api/dashboard`, { headers: oldHeaders })).status, 401);
  assert.equal((await fetch(`${base}/api/dashboard`, { headers: { cookie: newCookie } })).status, 200);
  const listed = await (await fetch(`${base}/api/devices`, { headers: { cookie: `family_user_session=${adultToken}` } })).json();
  assert.equal(listed.length, 1); assert.equal(listed[0].id, old.id); assert.equal(listed[0].device_name, 'Kitchen display'); assert.equal(listed[0].created_at, old.created_at);
  assert.equal(listed[0].viewport_width, 1920); assert.ok(listed[0].last_seen_at);
  assert.equal(JSON.stringify(listed).includes(pairing.secret), false);
  const again = await fetch(`${base}/api/display-pairings/status`, { method: 'POST', headers, body: JSON.stringify({ secret: pairing.secret }) });
  assert.deepEqual(await again.json(), { status: 'paired' }); assert.equal(again.headers.get('set-cookie'), null);
});

test('expired, revoked, or superseded reconnect attempts cannot create duplicate screens', () => {
  const db = database(), home = household(db, 'Home');
  try {
    const token = createSession(db, { householdId: home, kind: 'device', deviceName: 'Hall display' });
    const screen = db.prepare('SELECT * FROM sessions WHERE token_hash=?').get(digest(token));
    const expired = createDisplayPairing(db);
    assert.equal(approveDisplayPairing(db, home, expired.code, 'Ignored', screen.id), true);
    db.prepare("UPDATE display_pairings SET expires_at='2000-01-01T00:00:00.000Z' WHERE user_code_hash=?").run(digest(expired.code));
    assert.deepEqual(claimDisplayPairing(db, expired.secret), { status: 'expired' });
    assert.equal(db.prepare('SELECT token_hash FROM sessions WHERE id=?').get(screen.id).token_hash, digest(token));
    const first = createDisplayPairing(db), second = createDisplayPairing(db);
    assert.equal(approveDisplayPairing(db, home, first.code, '', screen.id), true);
    assert.equal(approveDisplayPairing(db, home, second.code, '', screen.id), true);
    assert.deepEqual(claimDisplayPairing(db, 'not-the-device-secret-at-all'), { status: 'expired' });
    // Expired device access can be renewed without losing its screen identity.
    db.prepare("UPDATE sessions SET expires_at='2000-01-01T00:00:00.000Z' WHERE id=?").run(screen.id);
    const connected = claimDisplayPairing(db, first.secret);
    assert.equal(connected.status, 'paired'); assert.ok(connected.token);
    assert.equal(db.prepare('SELECT expires_at FROM sessions WHERE id=?').get(screen.id).expires_at > new Date().toISOString(), true);
    assert.deepEqual(claimDisplayPairing(db, second.secret), { status: 'expired' });
    assert.equal(db.prepare("SELECT COUNT(*) n FROM sessions WHERE kind='device'").get().n, 1);
    const revoked = createDisplayPairing(db);
    assert.equal(approveDisplayPairing(db, home, revoked.code, '', screen.id), true);
    db.prepare('DELETE FROM sessions WHERE id=?').run(screen.id);
    assert.deepEqual(claimDisplayPairing(db, revoked.secret), { status: 'expired' });
    assert.equal(db.prepare("SELECT COUNT(*) n FROM sessions WHERE kind='device'").get().n, 0);
  } finally { db.close(); }
});

test('temporary password exception and pairing codes stay limited to explicit helpers', async () => {
  await assert.rejects(hashPassword('password'), /12 characters/);
  assert.ok(await hashPassword('password', { allowTemporaryPassword: true }));
  const db = database(), home = household(db, 'Home');
  const code = createPairingCode(db, home);
  const pairing = db.prepare('SELECT * FROM pairing_codes WHERE code_hash=?').get(digest(code));
  assert.equal(code.length, 8); assert.equal(pairing.household_id, home); assert.equal(pairing.used_at, null);
  db.close();
});

test('token withdrawals keep the earned total and cannot spend more than is available', async (t) => {
  const previous = process.env.APP_ORIGIN; process.env.APP_ORIGIN = 'http://127.0.0.1';
  t.after(() => previous === undefined ? delete process.env.APP_ORIGIN : process.env.APP_ORIGIN = previous);
  const db = database(), home = household(db, 'Home'), other = household(db, 'Other'), password = await hashPassword('a secure password');
  const day = (offset) => { const date = new Date(); date.setUTCDate(date.getUTCDate() + offset); return date.toISOString().slice(0, 10); };
  const sydney = Number(db.prepare("INSERT INTO users(household_id,email,name,password_hash,role) VALUES (?,?,?,?, 'child')").run(home, 'sydney@example.test', 'Sydney', password).lastInsertRowid);
  const adult = Number(db.prepare("INSERT INTO users(household_id,email,name,password_hash,role) VALUES (?,?,?,?, 'adult')").run(home, 'tokens@example.test', 'Adult', password).lastInsertRowid);
  const otherChild = Number(db.prepare("INSERT INTO users(household_id,email,name,password_hash,role) VALUES (?,?,?,?, 'child')").run(other, 'other-child@example.test', 'Other', password).lastInsertRowid);
  const insertChore = (title, quarters) => Number(db.prepare('INSERT INTO chores(household_id,assignee_id,title,recurrence,due_on,days,reward_quarters) VALUES (?,?,?,?,?,?,?)').run(home, sydney, title, 'daily', day(0), '0,1,2,3,4,5,6', quarters).lastInsertRowid);
  const old = insertChore('Old', 4), recent = insertChore('Yesterday', 2), current = insertChore('Today', 1);
  db.prepare('INSERT INTO chore_completions(chore_id,period_key,completed_at) VALUES (?,?,?)').run(old, day(-3), `${day(-3)} 12:00:00`);
  db.prepare('INSERT INTO chore_completions(chore_id,period_key,completed_at) VALUES (?,?,?)').run(recent, day(-1), `${day(-1)} 12:00:00`);
  db.prepare('INSERT INTO chore_completions(chore_id,period_key,completed_at) VALUES (?,?,?)').run(current, day(0), `${day(0)} 12:00:00`);
  const server = createApp(db).listen(0); t.after(() => { server.close(); db.close(); });
  await new Promise((resolve) => server.once('listening', resolve));
  const headers = { cookie: `family_user_session=${createSession(db, { householdId: home, userId: adult })}`, origin: 'http://127.0.0.1', 'x-csrf-token': '1', 'content-type': 'application/json' };
  const base = `http://127.0.0.1:${server.address().port}`;
  const status = await (await fetch(`${base}/api/tokens`, { headers })).json();
  const person = status.people.find((item) => item.name === 'Sydney');
  assert.equal(person.totalQuarters, 7);
  assert.equal(person.availableQuarters, 3);
  const ledger = await (await fetch(`${base}/api/tokens/ledger?userId=${sydney}`, { headers })).json();
  assert.equal(ledger.entries.find((item) => item.title === 'Old').status, 'Withdrawn');
  assert.equal(ledger.entries.find((item) => item.title === 'Yesterday').status, 'Available');
  assert.equal(ledger.entries.find((item) => item.title === 'Today').status, 'Available');
  assert.equal(ledger.withdrawals.some((item) => item.label === 'Earlier rewards marked withdrawn'), true);
  assert.equal(ledger.lines.at(-1).available, '$0.75');
  assert.equal(ledger.lines.at(-1).total, '$1.75');
  assert.equal(ledger.lines.at(-1).kind, 'debit');
  assert.equal(ledger.lines.find((item) => item.description === 'Yesterday').available, '$1.50');
  assert.equal(ledger.lines.find((item) => item.description === 'Yesterday').total, '$1.50');
  assert.equal((await fetch(`${base}/api/tokens/withdraw`, { method: 'POST', headers, body: JSON.stringify({ userId: sydney, copper: 0, silver: 0, gold: 1, requestId: 'request-too-much' }) })).status, 400);
  const withdrawn = await (await fetch(`${base}/api/tokens/withdraw`, { method: 'POST', headers, body: JSON.stringify({ userId: sydney, copper: 1, silver: 1, gold: 0, requestId: 'request-ok-1234' }) })).json();
  assert.equal(withdrawn.dispensed.amount, '$0.75');
  assert.equal(withdrawn.person.availableQuarters, 0);
  assert.equal(withdrawn.person.totalQuarters, 7);
  const replay = await (await fetch(`${base}/api/tokens/withdraw`, { method: 'POST', headers, body: JSON.stringify({ userId: sydney, copper: 1, silver: 1, gold: 0, requestId: 'request-ok-1234' }) })).json();
  assert.equal(replay.replayed, true);
  assert.equal(replay.person.availableQuarters, 0);
  assert.equal((await fetch(`${base}/api/chores/${current}/toggle`, { method: 'POST', headers })).status, 409);
  assert.ok(db.prepare('SELECT 1 FROM chore_completions WHERE chore_id=? AND period_key=?').get(current, day(0)));
  assert.equal((await fetch(`${base}/api/tokens/withdraw`, { method: 'POST', headers, body: JSON.stringify({ userId: otherChild, copper: 1, silver: 0, gold: 0, requestId: 'request-other-1' }) })).status, 400);
  const deviceHeaders = { cookie: `family_device_session=${createSession(db, { householdId: home, kind: 'device', deviceName: 'Wall' })}`, origin: 'http://127.0.0.1', 'x-csrf-token': '1', 'content-type': 'application/json' };
  const added = insertChore('New', 4);
  assert.equal((await fetch(`${base}/api/chores/${added}/toggle`, { method: 'POST', headers })).status, 200);
  const device = await (await fetch(`${base}/api/tokens/withdraw`, { method: 'POST', headers: deviceHeaders, body: JSON.stringify({ userId: sydney, copper: 0, silver: 0, gold: 1, requestId: 'request-device-1' }) })).json();
  assert.equal(device.person.availableQuarters, 0);
  assert.equal(device.person.totalQuarters, 11);
});

test('an unassigned chore reward is credited only to the chosen child', async (t) => {
  const previous = process.env.APP_ORIGIN; process.env.APP_ORIGIN = 'http://127.0.0.1';
  t.after(() => previous === undefined ? delete process.env.APP_ORIGIN : process.env.APP_ORIGIN = previous);
  const db = database(), home = household(db, 'Home'), other = household(db, 'Other');
  const child = Number(db.prepare("INSERT INTO users(household_id,email,name,password_hash,role) VALUES (?,?,?,?,'child')").run(home, 'earn-child@example.test', 'Sample child', 'unused').lastInsertRowid);
  const adult = Number(db.prepare("INSERT INTO users(household_id,email,name,password_hash,role) VALUES (?,?,?,?,'adult')").run(home, 'earn-adult@example.test', 'Sample adult', 'unused').lastInsertRowid);
  const outsider = Number(db.prepare("INSERT INTO users(household_id,email,name,password_hash,role) VALUES (?,?,?,?,'child')").run(other, 'earn-other@example.test', 'Other child', 'unused').lastInsertRowid);
  const chore = Number(db.prepare("INSERT INTO chores(household_id,title,recurrence,due_on,days,reward_quarters) VALUES (?,?,'daily','0000-01-01','0,1,2,3,4,5,6',4)").run(home, 'Sort recycling').lastInsertRowid);
  const server = createApp(db).listen(0); t.after(() => { server.close(); db.close(); });
  await new Promise(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const headers = { cookie: `family_user_session=${createSession(db, { householdId: home, userId: adult })}`, origin: 'http://127.0.0.1', 'x-csrf-token': '1', 'content-type': 'application/json' };
  const missing = await fetch(`${base}/api/chores/${chore}/toggle`, { method: 'POST', headers, body: '{}' });
  assert.equal(missing.status, 400);
  assert.match((await missing.json()).error, /Choose the child/);
  assert.equal((await fetch(`${base}/api/chores/${chore}/toggle`, { method: 'POST', headers, body: JSON.stringify({ userId: outsider }) })).status, 404);
  assert.equal((await fetch(`${base}/api/chores/${chore}/toggle`, { method: 'POST', headers, body: JSON.stringify({ userId: child }) })).status, 200);
  assert.equal(db.prepare('SELECT assignee_id FROM chores WHERE id=?').get(chore).assignee_id, null);
  assert.equal(db.prepare('SELECT user_id,quarters FROM token_earnings WHERE chore_id=?').get(chore).user_id, child);
  const status = await (await fetch(`${base}/api/tokens`, { headers })).json();
  assert.equal(status.people.find(person => person.id === child).availableQuarters, 4);
  const history = await (await fetch(`${base}/api/chores/history`, { headers })).json();
  assert.equal(history[0].assignee_name, 'Sample child');
  assert.equal((await fetch(`${base}/api/chores/${chore}/toggle`, { method: 'POST', headers, body: '{}' })).status, 200);
  assert.equal(db.prepare('SELECT reversed_at IS NULL AS earned FROM token_earnings WHERE chore_id=?').get(chore).earned, 0);
});

test('adults can adjust and reverse token transactions without changing earned totals', async (t) => {
  const previous = process.env.APP_ORIGIN; process.env.APP_ORIGIN = 'http://127.0.0.1';
  t.after(() => previous === undefined ? delete process.env.APP_ORIGIN : process.env.APP_ORIGIN = previous);
  const db = database(), home = household(db, 'Home'), other = household(db, 'Other');
  const child = Number(db.prepare("INSERT INTO users(household_id,email,name,password_hash,role) VALUES (?,?,?,?,'child')").run(home, 'child-token@example.test', 'Sample child', 'unused').lastInsertRowid);
  const adult = Number(db.prepare("INSERT INTO users(household_id,email,name,password_hash,role) VALUES (?,?,?,?,'adult')").run(home, 'adult-token@example.test', 'Sample adult', 'unused').lastInsertRowid);
  const otherAdult = Number(db.prepare("INSERT INTO users(household_id,email,name,password_hash,role) VALUES (?,?,?,?,'adult')").run(other, 'other-token@example.test', 'Other adult', 'unused').lastInsertRowid);
  const server = createApp(db).listen(0); t.after(() => { server.close(); db.close(); });
  await new Promise(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const headersFor = (token, kind = 'user') => ({ cookie: `family_${kind}_session=${token}`, origin: 'http://127.0.0.1', 'x-csrf-token': '1', 'content-type': 'application/json' });
  const adultHeaders = headersFor(createSession(db, { householdId: home, userId: adult }));
  const childHeaders = headersFor(createSession(db, { householdId: home, userId: child }));
  const deviceHeaders = headersFor(createSession(db, { householdId: home, kind: 'device', deviceName: 'Wall' }), 'device');
  const otherHeaders = headersFor(createSession(db, { householdId: other, userId: otherAdult }));
  assert.equal((await fetch(`${base}/api/tokens/adjustments`, { method: 'POST', headers: childHeaders, body: JSON.stringify({ userId: child, quarters: 3, reason: 'Not allowed', requestId: 'child-adjust-1' }) })).status, 403);
  assert.equal((await fetch(`${base}/api/tokens/adjustments`, { method: 'POST', headers: deviceHeaders, body: JSON.stringify({ userId: child, quarters: 3, reason: 'Not allowed', requestId: 'device-adjust-1' }) })).status, 403);
  const added = await (await fetch(`${base}/api/tokens/adjustments`, { method: 'POST', headers: adultHeaders, body: JSON.stringify({ userId: child, quarters: 3, reason: 'Correct accidental unpaid withdrawal', requestId: 'adult-adjust-1' }) })).json();
  assert.equal(added.person.availableQuarters, 3);
  assert.equal(added.person.totalQuarters, 0);
  const replay = await (await fetch(`${base}/api/tokens/adjustments`, { method: 'POST', headers: adultHeaders, body: JSON.stringify({ userId: child, quarters: 3, reason: 'Correct accidental unpaid withdrawal', requestId: 'adult-adjust-1' }) })).json();
  assert.equal(replay.replayed, true);
  assert.equal(replay.person.availableQuarters, 3);
  const overdrawn = await fetch(`${base}/api/tokens/adjustments`, { method: 'POST', headers: adultHeaders, body: JSON.stringify({ userId: child, quarters: -4, reason: 'Too much', requestId: 'adult-adjust-over' }) });
  assert.equal(overdrawn.status, 409);
  assert.match((await overdrawn.json()).error, /select Reverse/);
  const withdrawn = await (await fetch(`${base}/api/tokens/withdraw`, { method: 'POST', headers: adultHeaders, body: JSON.stringify({ userId: child, copper: 1, silver: 1, gold: 0, requestId: 'dispense-075' }) })).json();
  assert.equal(withdrawn.person.availableQuarters, 0);
  const ledger = await (await fetch(`${base}/api/tokens/ledger?userId=${child}`, { headers: adultHeaders })).json();
  const withdrawal = ledger.lines.find(line => line.type === 'withdrawal');
  assert.equal(withdrawal.canReverse, true);
  assert.equal(withdrawal.amount, '-$0.75');
  const reversed = await (await fetch(`${base}/api/tokens/reversals`, { method: 'POST', headers: adultHeaders, body: JSON.stringify({ userId: child, transactionType: 'withdrawal', transactionId: withdrawal.id, reason: 'Tokens were not paid', requestId: 'reverse-075' }) })).json();
  assert.equal(reversed.person.availableQuarters, 3);
  assert.equal(reversed.person.totalQuarters, 0);
  assert.equal((await fetch(`${base}/api/tokens/reversals`, { method: 'POST', headers: adultHeaders, body: JSON.stringify({ userId: child, transactionType: 'withdrawal', transactionId: withdrawal.id, reason: 'Tokens were not paid', requestId: 'reverse-again' }) })).status, 409);
  const after = await (await fetch(`${base}/api/tokens/ledger?userId=${child}`, { headers: adultHeaders })).json();
  assert.equal(after.lines.find(line => line.id === withdrawal.id && line.type === 'withdrawal').reversed, true);
  assert.equal(after.lines.some(line => line.type === 'reversal' && line.amount === '$0.75'), true);
  const displayLedger = await (await fetch(`${base}/api/tokens/ledger?userId=${child}`, { headers: deviceHeaders })).json();
  assert.equal(displayLedger.lines.some(line => line.canReverse || line.reason), false);
  assert.equal((await fetch(`${base}/api/tokens/reversals`, { method: 'POST', headers: otherHeaders, body: JSON.stringify({ userId: child, transactionType: 'withdrawal', transactionId: withdrawal.id, reason: 'Wrong household', requestId: 'other-reverse' }) })).status, 404);
});

test('adults record one-off rewards and paired displays need the matching adult PIN (issue #62)', async (t) => {
  const previous = process.env.APP_ORIGIN; process.env.APP_ORIGIN = 'http://127.0.0.1';
  t.after(() => previous === undefined ? delete process.env.APP_ORIGIN : process.env.APP_ORIGIN = previous);
  const db = database(), home = household(db, 'Home'), other = household(db, 'Other');
  const child = Number(db.prepare("INSERT INTO users(household_id,email,name,password_hash,role) VALUES (?,?,?,?,'child')").run(home, 'award-child@example.test', 'Sample child', 'unused').lastInsertRowid);
  const passwordHash = await hashPassword('a secure password');
  const adult = Number(db.prepare("INSERT INTO users(household_id,email,name,password_hash,role) VALUES (?,?,?,?,'adult')").run(home, 'award-adult@example.test', 'Award Adult', passwordHash).lastInsertRowid);
  const adultTwo = Number(db.prepare("INSERT INTO users(household_id,email,name,password_hash,role) VALUES (?,?,?,?,'adult')").run(home, 'award-adult2@example.test', 'Second Adult', passwordHash).lastInsertRowid);
  const otherAdult = Number(db.prepare("INSERT INTO users(household_id,email,name,password_hash,role) VALUES (?,?,?,?,'adult')").run(other, 'award-other@example.test', 'Other Adult', 'unused').lastInsertRowid);
  const server = createApp(db).listen(0); t.after(() => { server.close(); db.close(); });
  await new Promise(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const headersFor = (token, kind = 'user') => ({ cookie: `family_${kind}_session=${token}`, origin: 'http://127.0.0.1', 'x-csrf-token': '1', 'content-type': 'application/json' });
  const adultHeaders = headersFor(createSession(db, { householdId: home, userId: adult }));
  const adultTwoHeaders = headersFor(createSession(db, { householdId: home, userId: adultTwo }));
  const childHeaders = headersFor(createSession(db, { householdId: home, userId: child }));
  const deviceHeaders = headersFor(createSession(db, { householdId: home, kind: 'device', deviceName: 'Wall' }), 'device');
  const otherHeaders = headersFor(createSession(db, { householdId: other, userId: otherAdult }));
  const award = (headers, body) => fetch(`${base}/api/tokens/awards`, { method: 'POST', headers, body: JSON.stringify(body) });

  // Reward PIN management requires an adult session and the current password.
  assert.equal((await fetch(`${base}/api/account/reward-pin`, { method: 'POST', headers: childHeaders, body: JSON.stringify({ currentPassword: 'a secure password', pin: '246810' }) })).status, 403);
  assert.equal((await fetch(`${base}/api/account/reward-pin`, { method: 'POST', headers: adultHeaders, body: JSON.stringify({ currentPassword: 'wrong password', pin: '246810' }) })).status, 400);
  assert.equal((await fetch(`${base}/api/account/reward-pin`, { method: 'POST', headers: adultHeaders, body: JSON.stringify({ currentPassword: 'a secure password', pin: '12345' }) })).status, 400);
  assert.equal((await fetch(`${base}/api/account/reward-pin`, { method: 'POST', headers: adultHeaders, body: JSON.stringify({ currentPassword: 'a secure password', pin: '246810' }) })).status, 200);
  assert.equal((await fetch(`${base}/api/account/reward-pin`, { method: 'POST', headers: adultTwoHeaders, body: JSON.stringify({ currentPassword: 'a secure password', pin: '135790' }) })).status, 200);
  assert.equal((await fetch(`${base}/api/account/reward-pin`, { method: 'POST', headers: adultTwoHeaders, body: JSON.stringify({ currentPassword: 'a secure password', pin: '246810' }) })).status, 409);

  // An adult award records the exact amount without changing the earned total or creating a chore.
  const created = await (await award(adultHeaders, { userId: child, description: 'Cleaned the garage', rewardAmount: '2.50', requestId: 'award-garage-1' })).json();
  assert.equal(created.person.availableQuarters, 10);
  assert.equal(created.person.totalQuarters, 0);
  assert.equal(db.prepare('SELECT COUNT(*) count FROM chores WHERE household_id=?').get(home).count, 0);
  const replay = await (await award(adultHeaders, { userId: child, description: 'Cleaned the garage', rewardAmount: '2.50', requestId: 'award-garage-1' })).json();
  assert.equal(replay.replayed, true);
  assert.equal(replay.person.availableQuarters, 10);
  assert.equal((await award(adultHeaders, { userId: child, description: 'Cleaned the garage', rewardAmount: '3.00', requestId: 'award-garage-1' })).status, 409);

  // Amounts that are not exact $0.25 multiples are rejected, never rounded.
  for (const [index, rewardAmount] of ['0.10', 0, -1, 'abc', 10000.25, '1.005', '1.25000000000000001', '2.5000000001', 2.5].entries()) {
    assert.equal((await award(adultHeaders, { userId: child, description: 'Bad amount', rewardAmount, requestId: `award-bad-${index}` })).status, 400, `amount ${rewardAmount}`);
  }
  assert.equal((await award(adultHeaders, { userId: child, description: '', rewardAmount: '1.00', requestId: 'award-nodesc' })).status, 400);
  assert.equal((await award(adultHeaders, { userId: child, description: 'x'.repeat(121), rewardAmount: '1.00', requestId: 'award-long' })).status, 400);

  // Child, device-without-PIN, unauthenticated, and cross-household attempts cannot issue awards.
  assert.equal((await award(childHeaders, { userId: child, description: 'Nope', rewardAmount: '1.00', requestId: 'award-child-1', pin: '246810' })).status, 403);
  assert.equal((await award(deviceHeaders, { userId: child, description: 'Nope', rewardAmount: '1.00', requestId: 'award-device-nopin' })).status, 400);
  assert.equal((await fetch(`${base}/api/tokens/awards`, { method: 'POST', headers: { origin: 'http://127.0.0.1', 'x-csrf-token': '1', 'content-type': 'application/json' }, body: JSON.stringify({ userId: child, description: 'Nope', rewardAmount: '1.00', requestId: 'award-anon-1' }) })).status, 401);
  assert.equal((await award(otherHeaders, { userId: child, description: 'Wrong home', rewardAmount: '1.00', requestId: 'award-other-1' })).status, 404);

  // A paired display with the second adult's PIN records an award attributed to that adult.
  for (const attempt of [1, 2]) assert.equal((await award(deviceHeaders, { userId: child, description: 'Wrong PIN', rewardAmount: '1.00', requestId: `award-wrongpin-${attempt}`, pin: '000000' })).status, 403);
  const displayAward = await (await award(deviceHeaders, { userId: child, description: 'Washed the car', rewardAmount: '1.00', requestId: 'award-car-1', pin: '135790' })).json();
  assert.equal(displayAward.person.availableQuarters, 14);
  let ledger = await (await fetch(`${base}/api/tokens/ledger?userId=${child}`, { headers: adultHeaders })).json();
  const carAward = ledger.lines.find(line => line.description === 'Washed the car');
  assert.equal(carAward.amount, '$1.00');
  assert.equal(carAward.actorName, 'Second Adult');
  const garageAward = ledger.lines.find(line => line.description === 'Cleaned the garage');
  assert.equal(garageAward.amount, '$2.50');
  assert.equal(ledger.lines.some(line => line.reason), false);

  // Five wrong PIN attempts lock display awards; adult sessions still work and expiry unlocks.
  for (let attempt = 1; attempt <= 4; attempt++) assert.equal((await award(deviceHeaders, { userId: child, description: 'Locked out', rewardAmount: '1.00', requestId: `award-lock-${attempt}`, pin: '999999' })).status, 403);
  assert.equal((await award(deviceHeaders, { userId: child, description: 'Locked out', rewardAmount: '1.00', requestId: 'award-lock-5', pin: '999999' })).status, 429);
  assert.equal((await award(deviceHeaders, { userId: child, description: 'Locked out', rewardAmount: '1.00', requestId: 'award-locked-pin', pin: '246810' })).status, 429);
  const duringLock = await (await award(adultHeaders, { userId: child, description: 'Still works', rewardAmount: '0.25', requestId: 'award-during-lock' })).json();
  assert.equal(duringLock.person.availableQuarters, 15);
  db.prepare('UPDATE households SET pin_locked_until=? WHERE id=?').run('2000-01-01T00:00:00.000Z', home);
  assert.equal((await award(deviceHeaders, { userId: child, description: 'Unlocked again', rewardAmount: '0.25', requestId: 'award-unlocked-1', pin: '246810' })).status, 200);

  // An adult corrects a mistaken award through the existing reversal path; the original line remains.
  ledger = await (await fetch(`${base}/api/tokens/ledger?userId=${child}`, { headers: adultHeaders })).json();
  const correction = await (await fetch(`${base}/api/tokens/reversals`, { method: 'POST', headers: adultHeaders, body: JSON.stringify({ userId: child, transactionType: 'adjustment', transactionId: garageAward.id, reason: 'Recorded the wrong amount', requestId: 'award-correct-1' }) })).json();
  assert.equal(correction.person.availableQuarters, 6);
  assert.equal((await fetch(`${base}/api/tokens/reversals`, { method: 'POST', headers: deviceHeaders, body: JSON.stringify({ userId: child, transactionType: 'adjustment', transactionId: carAward.id, reason: 'Display correction', requestId: 'award-correct-device' }) })).status, 403);
  assert.equal((await fetch(`${base}/api/tokens/reversals`, { method: 'POST', headers: adultHeaders, body: JSON.stringify({ userId: child, transactionType: 'adjustment', transactionId: garageAward.id, reason: 'Again', requestId: 'award-correct-2' }) })).status, 409);
  const after = await (await fetch(`${base}/api/tokens/ledger?userId=${child}`, { headers: adultHeaders })).json();
  assert.equal(after.lines.find(line => line.id === garageAward.id).reversed, true);
  assert.equal(after.lines.some(line => line.type === 'reversal' && line.amount === '-$2.50'), true);

  // Ordinary adjustments keep their reason adult-only; awards show their description to everyone.
  await (await fetch(`${base}/api/tokens/adjustments`, { method: 'POST', headers: adultHeaders, body: JSON.stringify({ userId: child, quarters: 1, reason: 'Adult correction note', requestId: 'ordinary-adjust-1' }) })).json();
  const adultLedgerAfter = await (await fetch(`${base}/api/tokens/ledger?userId=${child}`, { headers: adultHeaders })).json();
  const ordinary = adultLedgerAfter.lines.find(line => line.description === 'Adult balance adjustment');
  assert.ok(ordinary);
  assert.equal(ordinary.reason, 'Adult correction note');
  const displayLedgerAfter = await (await fetch(`${base}/api/tokens/ledger?userId=${child}`, { headers: deviceHeaders })).json();
  assert.equal(displayLedgerAfter.lines.find(line => line.id === ordinary.id).description, 'Adult balance adjustment');
  assert.equal(displayLedgerAfter.lines.find(line => line.id === ordinary.id).reason, undefined);
  assert.equal(displayLedgerAfter.lines.find(line => line.id === garageAward.id).description, 'Cleaned the garage');

  // Concurrent wrong PIN attempts are serialized: four failures, then lockout rejections.
  const concurrent = await Promise.all(Array.from({ length: 8 }, (_, index) => award(deviceHeaders, { userId: child, description: 'Concurrent wrong PIN', rewardAmount: '1.00', requestId: `award-concurrent-${index}`, pin: '999999' })));
  assert.deepEqual(concurrent.map(response => response.status).sort((a, b) => a - b), [403, 403, 403, 403, 429, 429, 429, 429]);
  assert.equal((await award(deviceHeaders, { userId: child, description: 'Still locked', rewardAmount: '1.00', requestId: 'award-concurrent-locked', pin: '246810' })).status, 429);

  // Two adults cannot claim the same PIN, including when they set it concurrently.
  const setPin = (headers, pin) => fetch(`${base}/api/account/reward-pin`, { method: 'POST', headers, body: JSON.stringify({ currentPassword: 'a secure password', pin }) });
  const removePin = (headers) => fetch(`${base}/api/account/reward-pin/remove`, { method: 'POST', headers, body: JSON.stringify({ currentPassword: 'a secure password' }) });
  assert.equal((await fetch(`${base}/api/account/reward-pin/remove`, { method: 'POST', headers: adultTwoHeaders, body: JSON.stringify({ currentPassword: 'wrong password' }) })).status, 400);
  assert.equal((await removePin(adultHeaders)).status, 200);
  assert.equal((await removePin(adultTwoHeaders)).status, 200);
  const race = await Promise.all([setPin(adultHeaders, '654321'), setPin(adultTwoHeaders, '654321')]);
  assert.deepEqual(race.map(response => response.status).sort((a, b) => a - b), [200, 409]);
  assert.equal((await removePin(adultHeaders)).status, 200);
  assert.equal((await removePin(adultTwoHeaders)).status, 200);
  db.prepare('UPDATE households SET pin_locked_until=NULL,pin_failed_attempts=0 WHERE id=?').run(home);
  assert.equal((await award(deviceHeaders, { userId: child, description: 'Old PIN', rewardAmount: '1.00', requestId: 'award-oldpin-1', pin: '654321' })).status, 403);
});

test('an empty hub can be restored or started before sign-in', async (t) => {
  const previous = process.env.APP_ORIGIN; process.env.APP_ORIGIN = 'http://127.0.0.1';
  t.after(() => previous === undefined ? delete process.env.APP_ORIGIN : process.env.APP_ORIGIN = previous);
  const db = database(), home = household(db, 'New Home');
  const server = createApp(db).listen(0); t.after(() => { server.close(); db.close(); });
  await new Promise((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`, headers = { origin: 'http://127.0.0.1', 'x-csrf-token': '1', 'content-type': 'application/json' };
  assert.equal((await (await fetch(`${base}/api/setup`)).json()).needsSetup, true);
  const created = await fetch(`${base}/api/setup/account`, { method: 'POST', headers, body: JSON.stringify({ householdName: 'Test Home', name: 'Adult', email: 'first@example.test', password: 'a secure password' }) });
  assert.equal(created.status, 201);
  assert.match(created.headers.get('set-cookie'), /family_user_session=/);
  assert.equal((await (await fetch(`${base}/api/setup`)).json()).needsSetup, false);
  assert.equal((await fetch(`${base}/api/setup/account`, { method: 'POST', headers, body: JSON.stringify({ name: 'Other', email: 'other@example.test', password: 'a secure password' }) })).status, 409);
  assert.equal((await fetch(`${base}/api/setup/restore`, { method: 'POST', headers: { ...headers, 'content-type': 'application/octet-stream' }, body: Buffer.from('not a database') })).status, 409);
  assert.equal(db.prepare('SELECT name FROM households WHERE id=?').get(home).name, 'Test Home');
});

test('backup downloads the household database and restore replaces it', async (t) => {
  const previous = process.env.APP_ORIGIN; process.env.APP_ORIGIN = 'http://127.0.0.1';
  t.after(() => previous === undefined ? delete process.env.APP_ORIGIN : process.env.APP_ORIGIN = previous);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-backup-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const live = path.join(dir, 'live.sqlite'), source = path.join(dir, 'source.sqlite');
  const db = openDatabase(live), other = openDatabase(source);
  household(db, 'Current Home'); household(other, 'Restored Home');
  const backup = path.join(dir, 'backup.sqlite');
  await writeBackup(other, backup);
  other.close();
  assert.throws(() => validateFamilyHubDatabase(path.join(dir, 'missing.sqlite')), /Family Hub backup/);
  fs.writeFileSync(path.join(dir, 'bad.sqlite'), 'not a database');
  assert.throws(() => validateFamilyHubDatabase(path.join(dir, 'bad.sqlite')), /Family Hub backup/);
  const password = await hashPassword('a secure password');
  const adult = Number(db.prepare("INSERT INTO users(household_id,email,name,password_hash,role) VALUES (?,?,?,?, 'adult')").run(1, 'backup@example.test', 'Adult', password).lastInsertRowid);
  const restarted = [];
  const server = createApp(db, { databasePath: live, restart: () => restarted.push(true) }).listen(0);
  t.after(() => { server.close(); if (db.open) db.close(); });
  await new Promise((resolve) => server.once('listening', resolve));
  const headers = { cookie: `family_user_session=${createSession(db, { householdId: 1, userId: adult })}`, origin: 'http://127.0.0.1', 'x-csrf-token': '1' };
  const base = `http://127.0.0.1:${server.address().port}`;
  const deviceHeaders = { cookie: `family_device_session=${createSession(db, { householdId: 1, kind: 'device', deviceName: 'Wall' })}`, origin: 'http://127.0.0.1', 'x-csrf-token': '1' };
  assert.equal((await fetch(`${base}/api/household/backup`, { headers: deviceHeaders })).status, 403);
  const downloaded = await fetch(`${base}/api/household/backup`, { headers });
  assert.equal(downloaded.status, 200);
  assert.equal(Buffer.from(await downloaded.arrayBuffer()).subarray(0, 15).toString(), 'SQLite format 3');
  assert.equal((await fetch(`${base}/api/household/restore`, { method: 'POST', headers: { ...headers, 'content-type': 'application/octet-stream' }, body: fs.readFileSync(path.join(dir, 'bad.sqlite')) })).status, 400);
  assert.equal(restarted.length, 0);
  const restored = await fetch(`${base}/api/household/restore`, { method: 'POST', headers: { ...headers, 'content-type': 'application/octet-stream' }, body: fs.readFileSync(backup) });
  assert.equal(restored.status, 200);
  await new Promise((resolve) => setTimeout(resolve, 400));
  assert.equal(restarted.length, 1);
  const check = openDatabase(live);
  assert.equal(check.prepare('SELECT name FROM households').get().name, 'Restored Home');
  check.close();
});
