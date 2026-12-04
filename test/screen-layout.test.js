import test from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../src/db.js';
import { createApp } from '../src/app.js';
import { createSession, digest, createDisplayPairing, approveDisplayPairing, claimDisplayPairing } from '../src/auth.js';
import { normalizeDashboardLayout } from '../public/dashboard-layout.js';
import { defaultDashboardGrid } from '../public/dashboard-grid.js';

test('screen layouts require adult writes, isolate households, and survive screen reconnects', async t => {
  const db = openDatabase(':memory:');
  const home = Number(db.prepare("INSERT INTO households(name,timezone) VALUES ('Sample home','UTC')").run().lastInsertRowid);
  const other = Number(db.prepare("INSERT INTO households(name,timezone) VALUES ('Other home','UTC')").run().lastInsertRowid);
  const user = role => Number(db.prepare('INSERT INTO users(household_id,email,name,password_hash,role) VALUES (?,?,?,?,?)').run(home, `${role}@example.test`, role, 'unused', role).lastInsertRowid);
  const adult = createSession(db, { householdId: home, userId: user('adult') });
  const child = createSession(db, { householdId: home, userId: user('child') });
  const device = createSession(db, { householdId: home, kind: 'device', deviceName: 'Sample wall' });
  const otherDevice = createSession(db, { householdId: other, kind: 'device', deviceName: 'Other wall' });
  const id = db.prepare('SELECT id FROM sessions WHERE token_hash=?').get(digest(device)).id;
  const otherId = db.prepare('SELECT id FROM sessions WHERE token_hash=?').get(digest(otherDevice)).id;
  const server = createApp(db).listen(0);
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); db.close(); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const request = (route, token, kind = 'user', body, extra = {}) => fetch(base + route, {
    method: body === undefined ? 'GET' : 'PUT',
    headers: { cookie: `family_${kind}_session=${token}`, origin: base, 'x-csrf-token': '1', 'content-type': 'application/json', ...extra },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const layout = normalizeDashboardLayout({ text: 'large', cards: { weather: false } });
  const route = `/api/devices/${id}/layout`;
  assert.equal((await fetch(base + route)).status, 401);
  assert.deepEqual(await (await request('/api/device/layout', device, 'device')).json(), { layout: null });
  for (const [token, kind] of [[child, 'user'], [device, 'device']]) {
    assert.equal((await request(route, token, kind)).status, 403);
    assert.equal((await request(route, token, kind, layout)).status, 403);
  }
  assert.equal((await request(route, adult, 'user', layout, { origin: 'https://wrong.example' })).status, 403);
  assert.equal((await request(route, adult, 'user', layout, { 'x-csrf-token': '' })).status, 403);
  const adultOnDisplay = await request('/api/me', adult, 'user', undefined, { cookie: `family_user_session=${adult}; family_device_session=${device}` });
  assert.equal((await adultOnDisplay.json()).screenId, id);
  const otherDisplay = await request('/api/me', adult, 'user', undefined, { cookie: `family_user_session=${adult}; family_device_session=${otherDevice}` });
  assert.equal((await otherDisplay.json()).screenId, null);
  assert.equal((await request(`/api/devices/${otherId}/layout`, adult)).status, 404);
  assert.equal((await request(`/api/devices/${otherId}/layout`, adult, 'user', layout)).status, 404);
  for (const bad of [[], {}, { ...layout, text: 'tiny' }, { ...layout, unknown: true }, { ...layout, cards: { ...layout.cards, weather: 'false' } }]) {
    assert.equal((await request(route, adult, 'user', bad)).status, 400);
  }
  assert.equal((await request(route, adult, 'user', layout)).status, 200);
  assert.deepEqual(await (await request(route, adult)).json(), { layout, viewport: { width: 1280, height: 720 } });
  const visual = { ...layout, grid: defaultDashboardGrid() };
  assert.equal((await request(route, adult, 'user', visual)).status, 200);
  assert.deepEqual((await (await request('/api/device/layout', device, 'device')).json()).layout.grid, visual.grid);
  const overlapping = defaultDashboardGrid();
  overlapping[1].x = 0;
  assert.equal((await request(route, adult, 'user', { ...layout, grid: overlapping })).status, 400);
  assert.equal((await request(route, adult, 'user', { ...layout, grid: [{ id: '__proto__', x: 0, y: 0, w: 12, h: 2 }] })).status, 400);
  assert.equal((await request(route, adult, 'user', layout)).status, 200);
  assert.deepEqual(await (await request('/api/device/layout', device, 'device')).json(), { layout });
  assert.deepEqual(await (await request('/api/device/layout', otherDevice, 'device')).json(), { layout: null });
  const events = await fetch(base + '/api/events/stream', { headers: { cookie: `family_user_session=${adult}` }, signal: AbortSignal.timeout(5000) });
  const reader = events.body.getReader();
  assert.match(new TextDecoder().decode((await reader.read()).value), /event: ready/);
  const metrics = { screenWidth: 2560, screenHeight: 1440, viewportWidth: 960, viewportHeight: 900, pixelRatio: 2 };
  const reported = await fetch(base + '/api/device/screen', { method: 'POST', headers: { cookie: `family_device_session=${device}`, origin: base, 'x-csrf-token': '1', 'content-type': 'application/json' }, body: JSON.stringify(metrics) });
  assert.equal(reported.status, 200);
  assert.match(new TextDecoder().decode((await reader.read()).value), /event: layout/, 'Notify previews when the paired viewport changes');
  await reader.cancel();
  assert.deepEqual((await (await request(route, adult)).json()).viewport, { width: 960, height: 900 });
  assert.deepEqual((await (await request('/api/device/layout', device, 'device')).json()).layout, layout, 'Viewport reports do not rewrite layouts');
  assert.equal((await request('/api/device/layout', adult)).status, 403);
  const pairing = createDisplayPairing(db);
  assert.equal(approveDisplayPairing(db, home, pairing.code, 'Ignored', id), true);
  const reconnected = claimDisplayPairing(db, pairing.secret);
  assert.equal(reconnected.status, 'paired');
  assert.deepEqual(await (await request('/api/device/layout', reconnected.token, 'device')).json(), { layout });
  assert.equal((await request('/api/device/layout', device, 'device')).status, 401);
  const removed = await fetch(base + `/api/devices/${id}`, { method: 'DELETE', headers: { cookie: `family_user_session=${adult}`, origin: base, 'x-csrf-token': '1' } });
  assert.equal(removed.status, 204);
  assert.equal((await request('/api/device/layout', reconnected.token, 'device')).status, 401);
});
