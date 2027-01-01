#!/usr/bin/env bash
set -euo pipefail

# Run inside the offline development browser container.
: "${FAMILY_HUB_TEST_BROWSER:?Run this in the development browser container}"
export DATABASE_PATH=:memory: PORT=3100 SITE_URL=http://127.0.0.1:3100
node src/server.js &
server=$!
trap 'kill "$server"; wait "$server"' EXIT

node --input-type=module <<'JS'
const url = `${process.env.SITE_URL}/health/ready`;
for (let attempt = 0; attempt < 50; attempt++) {
  try {
    if ((await fetch(url, { signal: AbortSignal.timeout(100) })).ok) process.exit(0);
  } catch {
    // The server might not be listening yet.
  }
  await new Promise(resolve => setTimeout(resolve, 100));
}
throw new Error('Local Family Hub did not become ready.');
JS

node --input-type=module <<'JS'
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
const feed = createServer((req, res) => {
  const today = new Date().toISOString().slice(0, 10).replaceAll('-', '');
  res.end(['BEGIN:VCALENDAR','VERSION:2.0','BEGIN:VEVENT','UID:sample','DTSTART;VALUE=DATE:' + today,
    'SUMMARY:Preview soup','END:VEVENT','END:VCALENDAR',''].join('\r\n'));
});
feed.listen(3101, '127.0.0.1');
feed.unref();
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';

const profile = await mkdtemp('/tmp/family-hub-preview-');
const browser = spawn(process.env.FAMILY_HUB_TEST_BROWSER, [
  '--headless', '--no-sandbox', '--disable-dev-shm-usage',
  '--remote-debugging-port=0', `--user-data-dir=${profile}`, process.env.SITE_URL
], { stdio: 'ignore' });
let socket;
const exited = once(browser, 'close');
// Bound the browser check even if Chromium stops responding.
const deadline = AbortSignal.timeout(45000);
try {
  let target;
  while (!target) {
    deadline.throwIfAborted();
    const port = await readFile(`${profile}/DevToolsActivePort`, 'utf8')
      .then(text => text.split('\n')[0], () => null);
    if (port) {
      const response = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: deadline });
      target = (await response.json()).find(page => page.url === `${process.env.SITE_URL}/`);
    }
    if (!target) await delay(50, undefined, { signal: deadline });
  }
  socket = new WebSocket(target.webSocketDebuggerUrl);
  await once(socket, 'open', { signal: deadline });
  let id = 0;
  async function send(method, params) {
    socket.send(JSON.stringify({ id: ++id, method, params }));
    while (true) {
      const [event] = await once(socket, 'message', { signal: deadline });
      const reply = JSON.parse(event.data);
      if (reply.id !== id) continue;
      assert.ok(!reply.error && !reply.result.exceptionDetails, method + ' failed');
      return reply.result;
    }
  }
  async function evaluate(fn) {
    const result = await send('Runtime.evaluate', {
      expression: '(' + fn + ')()', awaitPromise: true, returnByValue: true
    });
    return result.result.value;
  }
  async function waitFor(fn, message) {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (await evaluate(fn)) return;
      await delay(75);
    }
    assert.fail(message);
  }
  const viewport = (width, height) => send('Emulation.setDeviceMetricsOverride', {
    width, height, mobile: width < 600, deviceScaleFactor: 1
  });

  await viewport(1440, 900);
  await waitFor(() => !!document.querySelector('#setup-new')?.onclick, 'Setup unavailable');
  assert.ok(await evaluate(() => {
    document.querySelector('#setup-new').click();
    const form = document.querySelector('#setup-account');
    if (!form.getClientRects().length) return false;
    form.elements.householdName.value = 'Sample household';
    form.elements.name.value = 'Preview';
    form.elements.email.value = 'preview@example.test';
    form.elements.password.value = crypto.randomUUID();
    form.requestSubmit();
    return true;
  }), 'Start new must show the account form');
  await waitFor(() => document.querySelector('#home-edit-layout')?.getClientRects().length,
    'Adult Home did not open');
  assert.ok(await evaluate(() => {
    const board = document.querySelector('#meal-board');
    return board && !board.getClientRects().length;
  }), 'Meals must be opt-in');
  await evaluate(() => document.querySelector('#menu-button').click());
  await waitFor(() => !!document.querySelector('#settings-tab-integrations'), 'Missing Connections');
  await evaluate(() => document.querySelector('#settings-tab-integrations').click());
  for (const [width, height] of [[1440, 900], [390, 844]]) {
    await viewport(width, height);
    await waitFor(() => {
      const card = document.querySelector('#anylist-integration');
      const box = card?.getBoundingClientRect();
      return box?.width && box.left >= 0 && box.right <= innerWidth + 1 &&
        card.scrollWidth <= card.clientWidth + 1 && /grocer/i.test(card.innerText) &&
        /meal plan/i.test(card.innerText);
    }, 'Check AnyList capabilities and overflow at width ' + width);
    console.log('AnyList Connections passed at', width, 'x', height);
  }

  await evaluate(() => {
    const form = document.querySelector('#anylist-meals-form');
    form.elements.url.value = 'http://127.0.0.1:3101/menu.ics';
    form.elements.url.dispatchEvent(new Event('input', { bubbles: true }));
    form.elements.enabled.click();
    form.requestSubmit();
  });
  await waitFor(() => {
    const fields = document.querySelector('#anylist-meals-form').elements;
    return fields.feedId.value && !fields.url.value && fields.enabled.checked;
  }, 'Meal subscription did not save or clear the private input');
  const toggleProvider = () => evaluate(() => {
    const form = document.querySelector('#anylist-provider-form');
    form.elements.enabled.click();
    form.requestSubmit();
  });
  await toggleProvider();
  await waitFor(() => document.querySelector('#anylist-provider-status').textContent.includes('is off') &&
    document.querySelector('#anylist-meals-form').elements.enabled.checked, 'Pause lost the meal selection');
  assert.equal(await evaluate(async () => (await (await fetch('/api/meals')).json()).state), 'disabled');
  await toggleProvider();
  await waitFor(() => document.querySelector('#anylist-provider-status').textContent.includes('is on') &&
    document.querySelector('#anylist-meals-status').textContent.includes('Connected'), 'Resume did not restore meals');
  await viewport(1280, 720);
  // Keep the pairing code inside Chromium. Logout leaves only the device cookie.
  assert.equal(await evaluate(async () => {
    async function request(path, method = 'GET', body) {
      const response = await fetch('/api/' + path, {
        method, headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': '1' },
        body: JSON.stringify(body)
      });
      if (!response.ok) throw new Error('Preview request failed');
      return response.json();
    }
    const settings = await request('integrations/anylist');
    if (!settings.providerEnabled || !settings.mealPlan?.enabled) return 'Meal plan unavailable';
    const { code } = await request('pairing-codes', 'POST', {});
    await request('pair', 'POST', { code, name: 'Preview wall' });
    const { screenId } = await request('me');
    const { normalizeDashboardLayout } = await import('/dashboard-layout.js');
    await request('devices/' + screenId + '/layout', 'PUT',
      normalizeDashboardLayout({ cards: { meals: true } }));
    await request('logout', 'POST', {});
    const me = await request('me');
    if (me.user || me.device !== 'Preview wall') return 'Device session missing';
    if ((await fetch('/api/integrations/anylist')).status !== 403) return 'Check adult access';
    const meals = await request('meals');
    if (meals.state !== 'ok' || meals.days.length !== 8 || !meals.days[0].meals.includes('Preview soup'))
      return 'Unexpected device meals';
    history.replaceState(null, '', '/');
    return 'paired';
  }), 'paired');
  await send('Page.enable');
  const loaded = new Promise(resolve => {
    function onLoad(event) {
      if (JSON.parse(event.data).method !== 'Page.loadEventFired') return;
      socket.removeEventListener('message', onLoad);
      resolve();
    }
    socket.addEventListener('message', onLoad, { signal: deadline });
  });
  await send('Page.reload', { ignoreCache: true });
  await Promise.race([loaded, once(deadline, 'abort')]);
  deadline.throwIfAborted();
  await waitFor(() => {
    const board = document.querySelector('#meal-board');
    const box = board?.getBoundingClientRect();
    return box?.width && box.left >= 0 && box.right <= innerWidth + 1 &&
      board.querySelector('#meal-board-list')?.innerText.includes('Preview soup') &&
      !document.querySelector('#home-edit-layout')?.getClientRects().length &&
      !document.querySelector('#anylist-integration')?.getClientRects().length;
  }, 'Check paired Home meal status and adult controls');
  console.log('Paired Home passed at 1280 x 720 with a synthetic meal plan.');
} finally {
  socket?.close();
  browser.kill();
  await exited;
  await rm(profile, { recursive: true, force: true });
}
JS
