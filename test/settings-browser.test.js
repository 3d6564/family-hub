import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { once } from 'node:events';

// Optional real-browser coverage uses an existing Chromium binary, not a dependency.
const browserPath = process.env.FAMILY_HUB_TEST_BROWSER;

async function until(check) {
  const end = Date.now() + 10000;
  while (Date.now() < end) { const result = await check(); if (result) return result; await new Promise(resolve => setTimeout(resolve, 30)); }
  throw new Error('Browser condition timed out.');
}

test('settings retain drafts, isolate failures, and work at phone and desktop widths', { skip: !browserPath, timeout: 90000 }, async (t) => {
  const publicRoot = new URL('../public/', import.meta.url);
  const household = { name: 'Sample home', timezone: 'UTC', weekStartsOn: 0, theme: 'green', dimEnabled: false, tokenBoardEnabled: false, routineBedtimeStart: '00:00' };
  let failWeatherLoad = true, failWeatherSave = false, weatherSaveCount = 0, tokenSaves = 0, screenDeletes = 0, restores = 0, holdSave;
  let failScreenPair = false;
  let failActivitySave = false, holdActivitySave, failTaskToggle = false, failDashboardLoad = false;
  const activityRequests = [];
  let googleCalendar = { configured: true, oauthSource: 'environment', appCredentialsSaved: false, oauthClientId: '', keyReady: true, connected: false, enabled: false, calendars: [], selectedCalendarIds: [], state: 'not_connected', lastAttemptAt: null, lastSuccessAt: null, error: null };
  let googleConnects = 0, googleSaves = 0, googleCredentialSaves = 0, googleOAuthSecret = '';
  const pairingRequests = [];
  let displayMode = false, failListSave = false, listStale = false;
  let routineDone = false, choreDone = false, dashboardReads = 0, routineToggles = 0, choreToggles = 0, holdTaskToggle = null;
  let dashboardWeather = null;
  let tokenPeople = [], holdTokens, failTokensLoad = false, editorTokenReads = 0, editorStreams = 0;
  let savedScreenLayout = null, failLayoutSave = false, pairedScreenId = null, failScreenMetricsLoad = false;
  let screenMetricsFailures = 0;
  let failEditablePreview = false;
  let holdEditablePreview, editablePreviewRequests = 0;
  const screenReports = [];
  const eventStreams = new Set();
  let layoutDisplayConnected = false;
  const emitEvent = name => { for (const stream of eventStreams) stream.write(`event: ${name}\ndata: {}\n\n`); };
  let mealPlan = { state: 'unconfigured', days: [] };
  let anylist = { keyReady: true, connected: false, enabled: false, listId: '', listIds: [], lists: [], state: 'unconfigured', lastSuccessAt: null };
  let awards = [];
  let listItems = [{ id: 'milk', name: 'Milk', notes: '', quantity: '2', quantityUnit: 'L', checked: false }, { id: 'bread', name: 'Bread', notes: '', quantity: '', checked: true }];
  const resources = [{ id: 'groceries', name: 'Sample groceries' }, { id: 'household', name: 'Sample household' }, { id: 'pharmacy', name: 'Pharmacy' }, { id: 'tools', name: 'Tools' }];
  const extraItems = new Map(resources.slice(1).map(list => [list.id, []]));
  const itemsFor = id => id === 'groceries' ? listItems : extraItems.get(id);
  let nextListItem = 10;
  const listSnapshot = () => {
    const lists = anylist.enabled ? anylist.listIds.map(id => ({ ...resources.find(list => list.id === id), items: itemsFor(id), lastSuccessAt: '2026-10-25T12:00:00Z', stale: listStale })) : [];
    return { enabled: !!lists.length, lists, name: lists[0]?.name || '', items: lists[0]?.items || [], lastSuccessAt: lists[0]?.lastSuccessAt || null, stale: listStale };
  };
  let weather = { enabled: false, location: 'Sample city', provider: 'open-meteo', units: 'f', days: 5, refreshMinutes: 30, hasKey: { openweathermap: true }, status: { state: 'disabled' } };
  let feeds = [{ id: 1, name: 'Sample calendar', color: '#4285f4', enabled: 1, status: { state: 'not_checked' } }];
  let calendarResponse = { events: [], errors: [] };
  let sampleMembers = [{ id: 1, name: 'Sample adult', role: 'adult', has_email: 1 }, { id: 2, name: 'Sample child', role: 'child', has_email: 0 }];
  let screens = [{ id: 3, device_name: 'Sample screen', last_seen_at: '2026-10-25 12:00:00', screen_width: 1280, screen_height: 720, viewport_width: 1280, viewport_height: 720, pixel_ratio: 1 }];
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost'), route = url.pathname;
    if (route === '/api/events/stream') { eventStreams.add(res); if (req.headers.referer?.includes('layoutEditor=1')) editorStreams += 1; if (req.headers.referer?.includes('layout-display=1')) layoutDisplayConnected = true; req.on('close', () => eventStreams.delete(res)); res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write('event: ready\ndata: {}\n\n'); return; }
    const json = (body, code = 200) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
    let body = {};
    if (['POST', 'PUT', 'PATCH'].includes(req.method)) { let text = ''; for await (const chunk of req) text += chunk; body = JSON.parse(text || '{}'); }
    if (route === '/api/setup') return json({ needsSetup: false });
    if (route === '/api/me') return json({ user: displayMode ? null : { id: 1, name: 'Sample adult', role: 'adult' }, device: displayMode ? 'Sample wall' : null, screenId: pairedScreenId, household });
    if (route === '/api/version') return json({ version: 'sample-deployment' });
    if (route === '/api/release') return json({ version: '0.3.3', channel: 'release' });
    if (route === '/api/dashboard') dashboardReads += 1;
    if (route === '/api/dashboard') return failDashboardLoad ? json({ error: 'Sample dashboard unavailable.' }, 503) : json({ today: '2026-10-25', routines: [{ id: 1, title: 'Read together', child_id: 2, child_name: 'Sample child', period: 'bedtime', completed: routineDone }], chores: [{ id: 1, title: 'Set the table', assignee_name: 'Sample child', reward_quarters: 2, completed: choreDone }], plans: [], weather: dashboardWeather });
    if (route === '/api/calendar/events') return json(calendarResponse);
    if (route === '/api/meals') return json(mealPlan);
    if (route === '/api/tokens') {
      if (req.headers.referer?.includes('layoutEditor=1')) editorTokenReads += 1;
      if (holdTokens && req.headers.referer?.includes('layoutEditor=1')) await holdTokens;
      return failTokensLoad ? json({ error: 'Sample balances unavailable.' }, 503) : json({ people: tokenPeople });
    }
    if (route === '/api/routines' && req.method === 'GET') return json([{ id: 1, title: 'Read together', child_ids: [2], child_names: 'Sample child', days: '0,1,2,3,4,5,6', period: 'morning' }]);
    if (route === '/api/chores' && req.method === 'GET') return json([{ id: 1, title: 'Set the table', assignee_id: 2, assignee_name: 'Sample child', recurrence: 'scheduled', days: '1,2,3,4,5', reward_quarters: 2 }]);
    if (/^\/api\/routines\/\d+\/toggle$/.test(route)) { routineToggles += 1; if (holdTaskToggle) await holdTaskToggle; if (failTaskToggle) return json({ error: 'Sample completion failure.' }, 502); routineDone = !routineDone; emitEvent('tasks'); return json({ completed: routineDone }); }
    if (/^\/api\/chores\/\d+\/toggle$/.test(route)) { choreToggles += 1; if (holdTaskToggle) await holdTaskToggle; if (failTaskToggle) return json({ error: 'Sample completion failure.' }, 502); choreDone = !choreDone; emitEvent('tasks'); return json({ completed: choreDone }); }
    if ((['/api/chores', '/api/routines', '/api/reminders'].includes(route) && req.method === 'POST') || (/^\/api\/(chores|routines|reminders)\/\d+$/.test(route) && req.method === 'PATCH')) {
      activityRequests.push({ route, method: req.method, body });
      if (holdActivitySave) await holdActivitySave;
      return failActivitySave ? json({ error: 'Sample activity save failure.' }, 502) : json({ ok: true }, req.method === 'POST' ? 201 : 200);
    }
    if (route === '/api/members') return json(sampleMembers);
    if (route === '/api/integrations/google-calendar/credentials') {
      if (req.method === 'PUT') {
        googleCredentialSaves += 1; googleOAuthSecret = body.clientSecret;
        googleCalendar = { ...googleCalendar, oauthSource: 'app', appCredentialsSaved: true, oauthClientId: body.clientId };
        return json(googleCalendar);
      }
      if (req.method === 'DELETE') {
        googleCalendar = { ...googleCalendar, oauthSource: 'environment', appCredentialsSaved: false, oauthClientId: '' };
        return json(googleCalendar);
      }
    }
    if (route === '/api/integrations/google-calendar') {
      if (req.method === 'DELETE') { googleCalendar = { ...googleCalendar, connected: false, enabled: false, calendars: [], selectedCalendarIds: [], state: 'not_connected' }; res.writeHead(204); return res.end(); }
      return json(googleCalendar);
    }
    if (route === '/api/integrations/google-calendar/connect') { googleConnects += 1; return json({ authorizationUrl: 'https://accounts.google.com/o/oauth2/v2/auth?client_id=sample-client' }); }
    if (route === '/api/integrations/google-calendar/calendars' && req.method === 'POST') {
      googleSaves += 1;
      googleCalendar = { ...googleCalendar, enabled: body.enabled, selectedCalendarIds: body.selectedCalendarIds, calendars: googleCalendar.calendars.map(calendar => ({ ...calendar, ...(body.calendarOptions?.[calendar.id] || {}), selected: body.selectedCalendarIds.includes(calendar.id) })), state: body.enabled ? 'ok' : 'disabled' };
      return json(googleCalendar);
    }
    if (route === '/api/integrations/google-calendar/refresh' && req.method === 'POST') return json(googleCalendar);
    if (route === '/api/integrations/anylist/connect') { anylist = { ...anylist, connected: true, lists: resources, state: 'disabled' }; return json(anylist); }
    if (route === '/api/integrations/anylist') {
      if (req.method === 'PUT') anylist = { ...anylist, ...body, state: body.enabled ? 'ok' : 'disabled' };
      return json(anylist);
    }
    if (route === '/api/lists/anylist') return json(listSnapshot());
    const listRoute = route.match(/^\/api\/lists\/anylist\/([^/]+)\/items(?:\/(.+))?$/);
    if (listRoute) {
      const listId = decodeURIComponent(listRoute[1]), id = listRoute[2] && decodeURIComponent(listRoute[2]);
      if (failListSave) return json({ error: 'Sample list save failure. Refresh before trying again.' }, 502);
      let items = itemsFor(listId);
      if (req.method === 'POST') items.push({ id: `item-${nextListItem++}`, name: body.name, notes: body.notes || '', quantity: '', checked: false });
      if (req.method === 'DELETE') items = items.filter(item => item.id !== id);
      if (req.method === 'PATCH') {
        if ('notes' in body && items.find(item => item.id === id)?.notes !== body.previousNotes) return json({ error: 'Review the updated note.' }, 409);
        items = items.map(item => item.id === id ? { ...item, ...body } : item);
      }
      if (listId === 'groceries') listItems = items; else extraItems.set(listId, items);
      return json(listSnapshot());
    }
    if (route === '/api/members/2' && req.method === 'PATCH') { sampleMembers = sampleMembers.map(member => member.id === 2 ? { ...member, ...body } : member); return json({ ok: true }); }
    if (route === '/api/household/weather') {
      if (req.method === 'GET') return failWeatherLoad ? json({ error: 'Sample weather load failure.' }, 503) : json(weather);
      weatherSaveCount += 1;
      if (holdSave) await holdSave;
      if (failWeatherSave) return json({ error: 'Sample provider setting rejected.' }, 400);
      weather = { ...weather, ...body }; delete weather.keys;
      return json(weather);
    }
    if (route === '/api/calendar/feeds' && req.method === 'GET') return json(feeds);
    if (route === '/api/calendar/feeds' && req.method === 'POST') { const feed = { id: Math.max(0, ...feeds.map(item => item.id)) + 1, ...body, enabled: 1, status: { state: 'not_checked' } }; feeds.push(feed); return json(feed, 201); }
    if (route === '/api/calendar/feeds/test' && req.method === 'POST') return json({ ok: true, eventCount: 2 });
    if (route.match(/^\/api\/calendar\/feeds\/\d+$/) && req.method === 'PATCH') { const id = Number(route.split('/').at(-1)); feeds = feeds.map(feed => feed.id === id ? { ...feed, ...body } : feed); return json({ ok: true }); }
    if (route.match(/^\/api\/calendar\/feeds\/\d+$/) && req.method === 'DELETE') { const id = Number(route.split('/').at(-1)); feeds = feeds.filter(feed => feed.id !== id); res.writeHead(204); return res.end(); }
    if (route === '/api/calendar/feed-order' && req.method === 'PUT') { feeds = body.ids.map(id => feeds.find(feed => feed.id === id)).filter(Boolean); return json({ ok: true }); }
    if (route === '/api/devices') {
      if (failScreenMetricsLoad) { screenMetricsFailures += 1; return json({ error: 'Sample screens unavailable.' }, 503); }
      return json(screens);
    }
    if (route === '/api/device/screen') {
      screenReports.push(body);
      const device = screens.find(screen => screen.id === (pairedScreenId || (displayMode ? 3 : null)));
      if (device) {
        const changed = device.viewport_width !== body.viewportWidth || device.viewport_height !== body.viewportHeight;
        Object.assign(device, { screen_width: body.screenWidth, screen_height: body.screenHeight, viewport_width: body.viewportWidth, viewport_height: body.viewportHeight, pixel_ratio: body.pixelRatio });
        if (changed) emitEvent('layout');
      }
      return json({ ok: true });
    }
    if (route === '/api/device/layout') return json({ layout: savedScreenLayout });
    if (route === '/api/devices/3/layout') {
      if (req.method === 'PUT') {
        if (failLayoutSave) return json({ error: 'Sample layout save failed. Retry.' }, 503);
        savedScreenLayout = body;
        emitEvent('layout');
      }
      const screen = screens.find(screen => screen.id === 3);
      return json({ layout: savedScreenLayout, viewport: { width: screen?.viewport_width || 1280, height: screen?.viewport_height || 720 } });
    }
    if (route === '/api/screens/pair') { pairingRequests.push(body); return failScreenPair ? json({ error: 'Sample code expired. Enter the new code.' }, 400) : json({ ok: true }); }
    if (route === '/api/devices/3' && req.method === 'DELETE') { screenDeletes += 1; screens = []; res.writeHead(204); return res.end(); }
    if (route === '/api/household/token-board') { tokenSaves += 1; household.tokenBoardEnabled = body.enabled; return json({ tokenBoardEnabled: body.enabled }); }
    if (route === '/api/household/restore') { restores += 1; return json({ ok: true }); }
    if (route === '/api/household/theme' && req.method === 'PUT') { household.theme = body.theme; return json(body); }
    if (route.startsWith('/api/household/')) return json(body);
    if (route==='/api/tokens/awards' && req.method==='POST'){
      if(displayMode && body.pin!=='246810') return json({ error: 'PIN is incorrect.' }, 403);
      const amount=Number(body.rewardAmount);
      if(!Number.isFinite(amount)||amount<=0||Math.abs(amount*4-Math.round(amount*4))>1e-9) return json({ error: 'Enter an amount in $0.25 increments, from $0.25 to $10,000.' }, 400);
      if(awards.some(entry=>entry.requestId===body.requestId)) return json({ replayed: true });
      awards.push({ userId: body.userId, description: body.description, rewardAmount: body.rewardAmount, requestId: body.requestId, pin: body.pin || null });
      return json({ ok: true });
    }
    if (route==='/api/account/reward-pin' && req.method==='POST') return json({ ok: true });
    if (route==='/api/account/reward-pin/remove' && req.method==='POST') return json({ ok: true });
    if (route.startsWith('/api/')) return json([]);
    if (url.searchParams.has('layoutEditor')) {
      editablePreviewRequests += 1;
      if (holdEditablePreview) await holdEditablePreview;
      if (res.destroyed) return;
      if (failEditablePreview) { res.writeHead(503, { 'Content-Type': 'text/html' }); res.end('<p>Sample preview unavailable.</p>'); return; }
    }
    const filename = route === '/' ? 'index.html' : route.slice(1);
    if (!/^[\w.-]+$/.test(filename)) { res.writeHead(404); return res.end(); }
    try {
      const bytes = fs.readFileSync(new URL(filename, publicRoot));
      res.writeHead(200, { 'Content-Type': filename.endsWith('.js') ? 'text/javascript' : filename.endsWith('.json') ? 'application/json' : filename.endsWith('.css') ? 'text/css' : filename.endsWith('.webp') ? 'image/webp' : 'text/html' }); res.end(bytes);
    } catch { res.writeHead(404); res.end(); }
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'family-hub-browser-'));
  const browser = spawn(browserPath, ['--headless', '--no-sandbox', '--disable-dev-shm-usage', '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
  t.after(() => { browser.kill(); });
  let stderr = '';
  browser.stderr.on('data', chunk => { stderr += chunk.toString(); });
  const browserAddress = await until(() => stderr.match(/DevTools listening on (ws:\/\/[^\s]+)/)?.[1]);
  const port = new URL(browserAddress).port;
  const target = await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' }).then(response => response.json());
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await once(socket, 'open');
  t.after(() => socket.close());
  let nextId = 0, acceptDialog = false, virtualBudgetDone;
  const pending = new Map(), dialogs = [], exceptions = [];
  const send = (method, params = {}) => new Promise((resolve, reject) => { const id = ++nextId; pending.set(id, { resolve, reject }); socket.send(JSON.stringify({ id, method, params })); });
  socket.addEventListener('message', event => {
    const message = JSON.parse(event.data);
    if (message.id) { const request = pending.get(message.id); pending.delete(message.id); if (message.error) request.reject(new Error(message.error.message)); else request.resolve(message.result); }
    if (message.method === 'Page.javascriptDialogOpening') { dialogs.push(message.params.message); send('Page.handleJavaScriptDialog', { accept: acceptDialog }).catch(() => {}); }
    if (message.method === 'Emulation.virtualTimeBudgetExpired') { virtualBudgetDone?.(); virtualBudgetDone = undefined; }
    if (message.method === 'Runtime.exceptionThrown') exceptions.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text);
  });
  await send('Page.enable'); await send('Runtime.enable');
  const evaluate = async expression => {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    return result.result.value;
  };
  // Evaluate fixed test expressions against the isolated, same-origin Home editor document.
  const editorEvaluate = expression => evaluate(`((document)=>eval(${JSON.stringify(expression)}))(globalThis.document.querySelector('.dashboard-editor-frame').contentDocument)`);
  const editorClick = async selector => {
    await editorEvaluate(`document.querySelector(${JSON.stringify(selector)}).scrollIntoView({block:'center'})`);
    await editorEvaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
  };
  const editorPointer = selector => evaluate(`(()=>{
    const frame=document.querySelector('.dashboard-editor-frame'),node=frame.contentDocument.querySelector(${JSON.stringify(selector)});
    node.scrollIntoView({block:'center'});
    const rect=node.getBoundingClientRect(),outer=frame.getBoundingClientRect(),scale=outer.width/frame.offsetWidth;
    const pitch=parseFloat(frame.contentDocument.querySelector('.dashboard-grid').style.getPropertyValue('--dashboard-row-height'))||64;
    return {x:outer.left+(rect.left+rect.width/2)*scale,y:outer.top+(rect.top+rect.height/2)*scale,step:(pitch+8)*scale};
  })()`);
  const advanceTime = async budget => {
    const expired = new Promise(resolve => { virtualBudgetDone = resolve; });
    await send('Emulation.setVirtualTimePolicy', { policy: 'advance', budget });
    await expired;
  };
  const click = selector => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const fill = (selector, value) => evaluate(`(()=>{const input=document.querySelector(${JSON.stringify(selector)});input.value=${JSON.stringify(value)};input.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  const tab = name => click(`[data-settings-tab="${name}"]`);
  const screenshot = async name => {
    if (!process.env.FAMILY_HUB_TEST_SCREENSHOTS) return;
    const { data } = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    fs.mkdirSync(process.env.FAMILY_HUB_TEST_SCREENSHOTS, { recursive: true });
    fs.writeFileSync(path.join(process.env.FAMILY_HUB_TEST_SCREENSHOTS, `${name}.png`), Buffer.from(data, 'base64'));
  };
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/#settings` });
  await until(() => evaluate('!!document.querySelector("#settings-tab-screens")')).catch(async error => { throw new Error(`${error.message} ${exceptions.join('; ')} ${await evaluate('document.body.innerText.slice(0,500)')}`); });
  await screenshot('settings-display-desktop');

  await t.test('calendar marks saved feed events as stale on desktop and phone', async () => {
    const start = new Date(); start.setHours(12, 0, 0, 0);
    const end = new Date(start.getTime() + 30 * 60 * 1000);
    const lastRefresh = '2026-12-10T12:34:56.000Z';
    const event = (id, title, source, calendar = 'Sample calendar') => ({
      id, title, start: { dateTime: start.toISOString() }, end: { dateTime: end.toISOString() },
      color: '#4285f4', calendar, source,
    });
    calendarResponse = {
      events: [
        event('1:saved-event', 'Saved feed event', 'ical'),
        event('2:fresh-event', 'Fresh feed event', 'ical', 'Other calendar'),
        event('local:1', 'Local reminder', 'local reminder'),
      ],
      errors: [{ feedId: 1, calendar: 'Sample calendar', message: `Could not load Sample calendar. Showing saved events. Last successful refresh was ${lastRefresh}. Check the calendar connection and try again.` }],
    };
    await evaluate('location.hash="#calendar"');
    await until(() => evaluate('document.body.dataset.view === "calendar"'));
    await click('#today');
    await until(() => evaluate('!!document.querySelector("#month-grid .event.stale")'));
    const desktop = await evaluate(`(()=>{const stale=document.querySelector('#month-grid .event.stale'),fresh=document.querySelector('#month-grid [aria-label="Fresh feed event"]'),local=document.querySelector('#month-grid [aria-label="Local reminder"]');return {staleLabel:stale.getAttribute('aria-label'),staleOutline:getComputedStyle(stale).outlineStyle,freshStale:fresh.classList.contains('stale'),localStale:local.classList.contains('stale'),warning:document.querySelector('#calendar-errors').textContent,warningRole:document.querySelector('#calendar-errors').getAttribute('role'),scrollWidth:document.documentElement.scrollWidth,innerWidth}})()`);
    assert.match(desktop.staleLabel, /saved calendar data.*out of date/i);
    assert.equal(desktop.staleOutline, 'dashed');
    assert.equal(desktop.freshStale, false);
    assert.equal(desktop.localStale, false);
    assert.match(desktop.warning, /Last successful refresh was 2026-12-10T12:34:56\.000Z/);
    assert.equal(desktop.warningRole, 'status');
    assert.ok(desktop.scrollWidth <= desktop.innerWidth);
    await screenshot('calendar-stale-desktop');

    await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: false });
    const phone = await evaluate(`(()=>{const stale=document.querySelector('#month-agenda .agenda-event.stale');return {exists:!!stale,outline:stale&&getComputedStyle(stale).outlineStyle,scrollWidth:document.documentElement.scrollWidth,innerWidth}})()`);
    assert.equal(phone.exists, true);
    assert.equal(phone.outline, 'dashed');
    assert.ok(phone.scrollWidth <= phone.innerWidth);
    await screenshot('calendar-stale-phone');

    await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
    await evaluate('location.hash="#home"');
    await until(() => evaluate('document.body.dataset.view === "home" && document.documentElement.hasAttribute("data-dashboard-grid")'));
    const home = await evaluate(`(()=>{const stale=document.querySelector('.dashboard-grid .calendar .event.stale');return {exists:!!stale,label:stale?.getAttribute('aria-label'),outline:stale&&getComputedStyle(stale).outlineStyle,scrollWidth:document.documentElement.scrollWidth,innerWidth}})()`);
    assert.equal(home.exists, true);
    assert.match(home.label, /saved calendar data.*out of date/i);
    assert.equal(home.outline, 'dashed');
    assert.ok(home.scrollWidth <= home.innerWidth);
    await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: false });
    const homePhone = await evaluate(`(()=>{const stale=document.querySelector('.dashboard-grid .calendar .event.stale');return {exists:!!stale,outline:stale&&getComputedStyle(stale).outlineStyle,scrollWidth:document.documentElement.scrollWidth,innerWidth}})()`);
    assert.equal(homePhone.exists, true);
    assert.equal(homePhone.outline, 'dashed');
    assert.ok(homePhone.scrollWidth <= homePhone.innerWidth);

    calendarResponse = { events: [], errors: [] };
    await click('#today');
    await until(() => evaluate('document.querySelectorAll(".event.stale, .agenda-event.stale").length === 0 && document.querySelector("#calendar-errors").hidden'));
    await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
    await evaluate('location.hash="#settings"');
    await until(() => evaluate('document.body.dataset.view === "settings"'));
  });

  await t.test('desktop places appearance, mode, and settings at the rail bottom; mobile keeps header controls', async () => {
    await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
    const desktop = await evaluate(`(()=>{const ids=['appearance-menu-button','theme-toggle','menu-button'],nodes=ids.map(id=>document.getElementById(id)),rects=nodes.map(node=>node.getBoundingClientRect()),styles=nodes.map(node=>{const style=getComputedStyle(node);return {border:style.borderStyle,background:style.backgroundColor,color:style.color}}),positions=nodes.map(node=>getComputedStyle(node).position),icons=[...document.querySelectorAll('#app>nav .rail-icon'),document.querySelector('#theme-toggle .rail-icon:not([hidden])'),document.querySelector('#menu-button .rail-icon')],iconBounds=icons.map(icon=>{const rect=icon.getBoundingClientRect(),style=getComputedStyle(icon);return {width:rect.width,height:rect.height,strokeWidth:style.strokeWidth}});return {rects:rects.map(rect=>({left:rect.left,right:rect.right,top:rect.top,bottom:rect.bottom})),positions,styles,iconBounds,themeLabel:nodes[0].textContent.trim(),pressed:nodes[1].getAttribute('aria-pressed'),modeLabel:getComputedStyle(nodes[1],'::after').content,accountIconVisible:getComputedStyle(nodes[2].querySelector('.account-icon')).display!=='none',scrollWidth:document.documentElement.scrollWidth,innerWidth}})()`);
    assert.deepEqual(desktop.positions, ['fixed', 'fixed', 'fixed']);
    assert.ok(desktop.rects.every(rect => rect.left >= 0 && rect.right <= 88), `Controls must fit in the left rail: ${JSON.stringify(desktop)}`);
    assert.ok(desktop.rects[0].top < desktop.rects[1].top && desktop.rects[1].top < desktop.rects[2].top, `Controls must follow Appearance, mode, Settings order: ${JSON.stringify(desktop)}`);
    assert.ok(desktop.styles.every(style => style.border === 'none' && style.background === 'rgba(0, 0, 0, 0)' && style.color === desktop.styles[0].color), `Rail controls must share the unboxed navigation style: ${JSON.stringify(desktop.styles)}`);
    assert.equal(new Set(desktop.iconBounds.map(icon => `${icon.width}x${icon.height}`)).size, 1, `Left-rail icons must use one visible box: ${JSON.stringify(desktop.iconBounds)}`);
    assert.ok(desktop.iconBounds.every(icon => icon.width === 22 && icon.height === 22 && icon.strokeWidth === '1.65px'), `Rail icons must share the settings icons' lighter stroke and a compact size: ${JSON.stringify(desktop.iconBounds)}`);
    assert.equal(await evaluate('getComputedStyle(document.querySelector("#settings-tabs svg")).strokeWidth'), desktop.iconBounds[0].strokeWidth);
    assert.match(desktop.themeLabel, /Theme$/);
    assert.equal(desktop.modeLabel, desktop.pressed === 'true' ? '"Light"' : '"Dark"');
    assert.equal(desktop.accountIconVisible, true);
    assert.ok(desktop.scrollWidth <= desktop.innerWidth, `Desktop page must not overflow horizontally: ${JSON.stringify(desktop)}`);

    await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: false });
    const mobile = await evaluate(`(()=>{const header=document.querySelector('#app>header').getBoundingClientRect(),nodes=['theme-toggle','menu-button'].map(id=>document.getElementById(id)),rects=nodes.map(node=>node.getBoundingClientRect()),iconSizes=[...document.querySelectorAll('#app>nav .rail-icon')].map(icon=>{const rect=icon.getBoundingClientRect();return String(rect.width)+'x'+String(rect.height)});return {positions:nodes.map(node=>getComputedStyle(node).position),rects:rects.map(rect=>({top:rect.top,bottom:rect.bottom})),header:{top:header.top,bottom:header.bottom},iconSizes,scrollWidth:document.documentElement.scrollWidth,innerWidth}})()`);
    assert.deepEqual(mobile.positions, ['static', 'static']);
    assert.ok(mobile.rects.every(rect => rect.top >= mobile.header.top && rect.bottom <= mobile.header.bottom), `Settings and mode controls must stay in the mobile header: ${JSON.stringify(mobile)}`);
    assert.equal(new Set(mobile.iconSizes).size, 1, `Mobile navigation icons must remain the same size: ${JSON.stringify(mobile.iconSizes)}`);
    assert.ok(mobile.scrollWidth <= mobile.innerWidth, `Mobile page must not overflow horizontally: ${JSON.stringify(mobile)}`);
    await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
  });

  await t.test('failed weather loading does not block other settings and can be retried', async () => {
    assert.equal(await evaluate('document.querySelector("#release-info").textContent'), 'Installed version: 0.3.3');
    assert.equal(await evaluate('document.querySelectorAll("#settings-tabs [role=tab]").length'), 8);
    assert.equal(await evaluate('!!document.querySelector("#settings-tab-routines")'), true);
    assert.equal(await evaluate('document.querySelector("#weather-form input").disabled'), true);
    failWeatherLoad = false;
    await tab('weather'); await click('[data-settings-load="weather"] button');
    await until(() => evaluate('document.querySelector("[name=weatherLocation]").value === "Sample city"'));
    assert.equal(await evaluate('document.querySelector("[name=weatherApiKey]").value'), '');
    assert.equal(await evaluate('document.querySelector("#weather-form button").disabled'), true);
  });

  await t.test('provider switching keeps only replacement drafts and discarding clears them', async () => {
    const count = weatherSaveCount;
    await fill('[name=weatherApiKey]', 'sample-replacement-key');
    await evaluate('document.querySelector("[name=weatherProvider]").value="openweathermap";document.querySelector("[name=weatherProvider]").dispatchEvent(new Event("change",{bubbles:true}))');
    assert.equal(await evaluate('document.querySelector("[name=weatherApiKey]").value'), '');
    assert.match(await evaluate('document.querySelector("[name=weatherApiKey]").placeholder'), /Saved key/);
    await evaluate('document.querySelector("[name=weatherProvider]").value="open-meteo";document.querySelector("[name=weatherProvider]").dispatchEvent(new Event("change",{bubbles:true}))');
    assert.equal(await evaluate('document.querySelector("[name=weatherApiKey]").value'), 'sample-replacement-key');
    acceptDialog = true; await tab('routines'); acceptDialog = false;
    await tab('weather');
    assert.equal(await evaluate('document.querySelector("[name=weatherApiKey]").value'), '');
    assert.equal(weatherSaveCount, count);
  });

  await t.test('drafts survive unrelated reloads and navigation cancellation', async () => {
    await tab('calendars');
    assert.equal(await evaluate('document.querySelector("#settings-panel-calendars").contains(document.querySelector("#calendar-feed-form"))'), true);
    await click('#calendar-add-button');
    assert.equal(await evaluate('document.querySelector("#calendar-type-picker").hidden'), false);
    await click('#calendar-type-picker [data-calendar-type="ical"]');
    assert.match(await evaluate('document.querySelector("#ical-calendar-source").textContent'), /Secret address in iCal format/);
    assert.equal(await evaluate('document.querySelector("#ical-calendar-source").hidden'), false);
    assert.match(await evaluate('document.querySelector("#calendar-inventory").textContent'), /Sample calendar/);
    assert.match(await evaluate('document.querySelector("#calendar-inventory").textContent'), /Enabled/);
    await fill('#calendar-feed-form [name=name]', 'Another sample calendar');
    await fill('#calendar-feed-form [name=url]', 'https://calendar.example/sample.ics');
    await evaluate('document.querySelector("#calendar-feed-form").requestSubmit()');
    await until(() => evaluate('document.querySelector("#calendar-inventory").textContent.includes("Another sample calendar")'));
    await tab('weather');
    await fill('[name=weatherLocation]', 'Draft city');
    assert.equal(await evaluate('document.querySelector("[name=weatherLocation]").value'), 'Draft city');
    await tab('routines');
    assert.equal(await evaluate('document.querySelector(".settings-grid").dataset.settingsTab'), 'weather');
    assert.match(dialogs.at(-1), /Discard unsaved/);
    await evaluate('location.hash="calendar"');
    await until(() => evaluate('location.hash === "#settings"'));
    assert.equal(await evaluate('document.body.dataset.view'), 'settings');
  });

  await t.test('failed saves retain drafts, retries work, and duplicate submissions are blocked', async () => {
    failWeatherSave = true;
    await click('#weather-form button');
    await until(() => evaluate('document.querySelector("#weather-form .form-status").textContent.includes("not saved")'));
    assert.equal(await evaluate('document.querySelector("[name=weatherLocation]").value'), 'Draft city');
    assert.equal(await evaluate('document.querySelector("#weather-form button").disabled'), false);
    failWeatherSave = false;
    let release; holdSave = new Promise(resolve => { release = resolve; });
    const count = weatherSaveCount;
    await click('#weather-form button');
    await until(() => weatherSaveCount === count + 1);
    await evaluate('document.querySelector("#weather-form").requestSubmit()');
    assert.equal(weatherSaveCount, count + 1);
    assert.equal(await evaluate('document.querySelector("#weather-form").getAttribute("aria-busy")'), 'true');
    release(); holdSave = null;
    await until(() => evaluate('document.querySelector("#weather-form .form-status").textContent === "Saved."'));
    assert.equal(await evaluate('document.querySelector("#weather-form button").disabled'), true);
  });

  await t.test('token visibility uses explicit saving and appearance drafts stay intact', async () => {
    await tab('display');
    await click('[name=tokenBoardEnabled]');
    assert.equal(tokenSaves, 0);
    await fill('[name=displayTitle]', 'Draft title');
    await click('#token-board-form button');
    await until(() => tokenSaves === 1);
    assert.equal(await evaluate('document.querySelector("[name=displayTitle]").value'), 'Draft title');
    await click('#menu-button');
    assert.equal(await evaluate('document.querySelector("[name=displayTitle]").value'), 'Draft title');
    acceptDialog = true; await tab('screens'); acceptDialog = false;
    assert.equal(await evaluate('document.querySelector("[name=displayTitle]").value'), '');
  });

  await t.test('editing a saved iCal feed hides its URL and returns to its calendar row', async () => {
    await tab('calendars');
    await click('[aria-label="Edit Another sample calendar"]');
    assert.equal(await evaluate('document.querySelector("#calendar-feed-form [name=url]").value'), '');
    assert.equal(await evaluate('document.querySelector("#calendar-type-back").hidden'), true);
    assert.equal(await evaluate('document.querySelector("#calendar-overview").hidden'), true);
    await screenshot('settings-edit-ical-desktop');
    await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 1000, deviceScaleFactor: 1, mobile: false });
    assert.equal(await evaluate('document.documentElement.scrollWidth > innerWidth'), false);
    await screenshot('settings-edit-ical-phone');
    await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
    await fill('#calendar-feed-form [name=name]', 'Renamed sample calendar');
    await click('#calendar-dialog-close');
    assert.match(dialogs.at(-1), /Discard unsaved/);
    assert.equal(await evaluate('document.querySelector("#calendar-config-dialog").hidden'), false);
    await evaluate('document.querySelector("#calendar-feed-form [name=name]").dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}))');
    assert.equal(await evaluate('document.querySelector("#calendar-config-dialog").hidden'), false);
    await evaluate('document.querySelector("#calendar-feed-form").requestSubmit()');
    await until(() => evaluate('document.querySelector("#calendar-config-dialog").hidden'));
    assert.equal(await evaluate('document.activeElement.getAttribute("aria-label")'), 'Edit Renamed sample calendar');
    assert.match(await evaluate('document.querySelector("#calendar-inventory").textContent'), /Renamed sample calendar/);
  });

  await t.test('reconnecting an existing screen is easy to select and retains the draft on failure', async () => {
    await tab('screens');
    await until(() => evaluate('!!document.querySelector("[data-reconnect-screen]")'));
    await click('[data-reconnect-screen]');
    assert.equal(await evaluate('document.querySelector("[name=reconnectId]").value'), '3');
    assert.equal(await evaluate('document.querySelector("#screen-name-field").hidden'), true);
    assert.equal(await evaluate('document.activeElement.name'), 'code');
    assert.match(await evaluate('document.querySelector("#screen-pair-help").textContent'), /old connection is not revoked/);
    await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 1000, deviceScaleFactor: 1, mobile: false });
    assert.equal(await evaluate('document.documentElement.scrollWidth > innerWidth'), false);
    await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
    await fill('#screen-pair-form [name=code]', 'ABCDEFGH');
    failScreenPair = true;
    await click('#screen-pair-form button');
    await until(() => evaluate('document.querySelector("#screen-pair-form .form-status").textContent.includes("not saved")'));
    assert.equal(await evaluate('document.querySelector("#screen-pair-form [name=code]").value'), 'ABCDEFGH');
    await click('[data-refresh-screen]');
    assert.equal(await evaluate('document.querySelector("[name=reconnectId]").value'), '3');
    failScreenPair = false;
    await click('#screen-pair-form button');
    await until(() => evaluate('document.querySelector("#screen-pair-result").textContent.includes("Reconnect approved")'));
    assert.deepEqual(pairingRequests.at(-1), { reconnectId: 3, code: 'ABCDEFGH' });
    assert.equal(screens.length, 1); assert.equal(screens[0].device_name, 'Sample screen');
    assert.equal(await evaluate('document.querySelector("[name=reconnectId]").value'), '');
    assert.equal(await evaluate('document.querySelector("#screen-name-field").hidden'), false);
  });

  await t.test('screen revocation is located with screens and requires named confirmation', async () => {
    await until(() => evaluate('!!document.querySelector("[data-device]")'));
    assert.equal(await evaluate('!!document.querySelector("#settings-panel-access [data-device]")'), false);
    assert.match(await evaluate('document.querySelector("#settings-panel-screens").textContent'), /not live screenshots/);
    await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 1000, deviceScaleFactor: 1, mobile: false });
    assert.equal(await evaluate('document.documentElement.scrollWidth > innerWidth'), false);
    await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
    await click('[data-device]'); assert.equal(screenDeletes, 0);
    assert.match(dialogs.at(-1), /Sample screen/);
    acceptDialog = true; await click('[data-device]'); acceptDialog = false;
    await until(() => screenDeletes === 1);
    await until(() => evaluate('!document.querySelector("[data-device]")'));
  });

  await t.test('saving one member preserves another member draft and calendar deletion is confirmed', async () => {
    await tab('household');
    await evaluate('document.querySelectorAll("#members details").forEach(node=>node.open=true)');
    await fill('[data-member-edit="1"] [name=name]', 'Unsaved adult name');
    await fill('[data-member-edit="2"] [name=name]', 'Updated child name');
    await click('[data-member-edit="2"] button');
    await until(() => evaluate('document.querySelector("[data-member-edit=\\"2\\"] .form-status").textContent === "Saved."'));
    assert.equal(await evaluate('document.querySelector("[data-member-edit=\\"1\\"] [name=name]").value'), 'Unsaved adult name');
    acceptDialog = true; await tab('calendars'); acceptDialog = false;
    await click('[aria-label="Remove Sample calendar from Family Hub"]');
    assert.match(dialogs.at(-1), /Sample calendar/);
    assert.equal(feeds.length, 2);
  });

  await t.test('Access groups are separated and roadmap cards and update checks are absent', async () => {
    await tab('access');
    assert.equal(await evaluate('document.querySelector("#logout").closest(".settings-group") === document.querySelector("#password-form").closest(".settings-group")'), true);
    assert.equal(await evaluate('!!document.querySelector(".danger-zone #backup-restore")'), true);
    assert.equal(await evaluate('!!document.querySelector("#update-info")'), false);
    await evaluate('(()=>{const transfer=new DataTransfer();transfer.items.add(new File(["sample"],"sample-backup.sqlite"));const input=document.querySelector("#backup-file");input.files=transfer.files;input.dispatchEvent(new Event("change",{bubbles:true}));})()');
    assert.match(dialogs.at(-1), /sample-backup.sqlite/);
    assert.equal(restores, 0);
    await tab('integrations');
    assert.equal(await evaluate('!!document.querySelector(".integration-roadmap")'), false);
  });

  await t.test('Google Calendar connection and calendar selection work', async () => {
    await tab('calendars');
    await until(() => evaluate('!!document.querySelector("#google-oauth-credentials-form")'));
    await until(() => evaluate('!!document.querySelector("#anylist-integration")'));
    assert.equal(await evaluate('document.querySelector("#anylist-integration").parentElement.id'), 'integrations-grid');
    assert.equal(await evaluate('[...document.querySelector("#integrations-grid").children].map(card=>card.id).join(",")'), 'anylist-integration');
    await click('[data-calendar-view="connections"]');
    assert.equal(await evaluate('document.querySelector("#calendar-inventory").hidden'), true);
    await click('#calendar-manage-google');
    assert.equal(await evaluate('document.querySelector("#calendar-dialog-title").textContent'), 'Manage Google connection');
    await click('#calendar-dialog-close');
    assert.equal(await evaluate('document.activeElement.id'), 'calendar-manage-google');
    await click('#calendar-return-inventory');
    assert.equal(await evaluate('document.querySelector("#calendar-inventory").hidden'), false);
    await screenshot('settings-calendars-desktop');
    await click('#calendar-add-button');
    await screenshot('settings-add-calendar-desktop');
    assert.equal(await evaluate('document.querySelector("#calendar-type-picker").hidden'), false);
    assert.deepEqual(await evaluate('[...document.querySelectorAll("#calendar-type-picker [data-calendar-type]")].map(button=>button.dataset.calendarType)'), ['ical', 'google']);
    await click('#calendar-type-picker [data-calendar-type="google"]');
    assert.equal(await evaluate('document.querySelector("#calendar-type-picker").hidden'), true);
    assert.equal(await evaluate('document.querySelector("#google-calendar-integration").hidden'), false);
    assert.equal(await evaluate('document.querySelector("#google-calendar-status").textContent'), 'Not connected.');
    assert.equal(await evaluate('document.querySelector("#google-calendar-connect").disabled'), false);
    assert.equal(await evaluate('document.querySelector("#google-calendar-credential-source").textContent'), 'Using the host environment fallback.');
    await click('#google-credentials-details summary');
    await fill('#google-oauth-credentials-form [name=clientId]', 'app-client-id');
    await fill('#google-oauth-credentials-form [name=clientSecret]', 'app-client-secret');
    assert.equal(googleCredentialSaves, 0);
    await click('#google-oauth-credentials-form button[type=submit]');
    await until(() => googleCredentialSaves === 1);
    await until(() => evaluate('document.querySelector("#google-oauth-credentials-form [name=clientSecret]").value === ""'));
    assert.equal(googleCredentialSaves, 1);
    assert.equal(googleOAuthSecret, 'app-client-secret');
    assert.equal(await evaluate('document.querySelector("#google-oauth-credentials-form [name=clientId]").value'), 'app-client-id');
    assert.equal(await evaluate('document.querySelector("#google-oauth-credentials-form [name=clientSecret]").value'), '');
    assert.equal(await evaluate('document.querySelector("#google-calendar-credential-source").textContent'), 'Using credentials saved in Family Hub.');
    await evaluate('window.__googlePopup=null;window.open=(...args)=>{window.__googlePopup=Object.assign(new MessageChannel().port1,{location:{href:""}});window.__googleOpenArgs=args;return window.__googlePopup}');
    await click('#google-calendar-connect');
    await until(() => evaluate('!!window.__googlePopup?.location.href'));
    assert.equal(googleConnects, 1);
    assert.equal(await evaluate('new URL(window.__googlePopup.location.href).origin'), 'https://accounts.google.com');

    googleCalendar = {
      configured: true, oauthSource: 'app', appCredentialsSaved: true, oauthClientId: 'app-client-id', keyReady: true, connected: true, enabled: false,
      calendars: [{ id: 'primary', name: 'Private family calendar', primary: true, color: '#336699', selected: false }],
      selectedCalendarIds: [], state: 'disabled', lastAttemptAt: null, lastSuccessAt: null, error: null,
    };
    await evaluate('window.dispatchEvent(new MessageEvent("message",{origin:location.origin,source:window.__googlePopup,data:{type:"family-hub-google-calendar-oauth",status:"success"}}))');
    await until(() => evaluate('!document.querySelector("#google-calendar-form").hidden && document.querySelector("#google-calendar-options").textContent.includes("Private family calendar")'));
    assert.match(await evaluate('document.querySelector("#google-calendar-options").textContent'), /Primary/);
    await click('[name="newCalendar"]');
    await click('#google-calendar-form button[type="submit"]');
    await until(() => googleSaves === 1);
    assert.equal(googleSaves, 1);
    assert.deepEqual(googleCalendar.selectedCalendarIds, ['primary']);
    assert.equal(googleCalendar.enabled, true);
    assert.equal(googleCalendar.calendars[0].enabled, true);
    await until(() => evaluate('document.querySelector("#calendar-inventory").textContent.includes("Private family calendar")'));
    for (const width of [390, 1440]) {
      await send('Emulation.setDeviceMetricsOverride', { width, height: 1000, deviceScaleFactor: 1, mobile: false });
      if (width === 390) assert.equal(await evaluate('document.querySelector("#google-credentials-details").open'), false);
      assert.equal(await evaluate('document.documentElement.scrollWidth > innerWidth'), false, `Google Calendar settings overflow at ${width}px`);
      await screenshot(`settings-google-${width}`);
    }
    await click('#calendar-dialog-close');
    for (const width of [390, 1440]) {
      await send('Emulation.setDeviceMetricsOverride', { width, height: 1000, deviceScaleFactor: 1, mobile: false });
      await screenshot(`settings-calendars-${width}`);
    }
  });

  await t.test('all tabs are visible and active sections use the content width on phones and desktops', async () => {
    await until(() => evaluate('!!document.querySelector("#anylist-integration")'));
    for (const width of [390, 760, 1024, 1440, 1920]) {
      await send('Emulation.setDeviceMetricsOverride', { width, height: 1000, deviceScaleFactor: 1, mobile: false });
      for (const section of ['display', 'screens', 'calendars', 'routines', 'weather', 'household', 'access', 'integrations']) {
        await tab(section);
        const bounds = await evaluate('(()=>{const tabs=[...document.querySelectorAll("[role=tab]")].map(node=>node.getBoundingClientRect());const gridNode=document.querySelector(".settings-grid");const grid=gridNode.getBoundingClientRect();const style=getComputedStyle(gridNode);const panel=document.querySelector("#settings-panel-"+gridNode.dataset.settingsTab).getBoundingClientRect();return {tabsFit:tabs.every(rect=>rect.left>=0&&rect.right<=innerWidth),grid:Math.min(1120,grid.width-parseFloat(style.paddingLeft)-parseFloat(style.paddingRight)),panel:panel.width,overflow:document.documentElement.scrollWidth>innerWidth};})()');
        assert.equal(bounds.tabsFit, true, `${section} tabs at ${width}`); assert.equal(bounds.overflow, false, `${section} overflow at ${width}`); assert.ok(Math.abs(bounds.grid - bounds.panel) < 2, `${section} width at ${width}`);
        await until(async () => await evaluate('document.querySelector("#settings-tabs").getAttribute("aria-orientation")') === (width > 900 ? 'vertical' : 'horizontal'));
        if (section === 'display' && width === 390) await screenshot('settings-display-phone');
        if (section === 'integrations') {
          const columns = await evaluate('getComputedStyle(document.querySelector("#integrations-grid")).gridTemplateColumns.split(" ").filter(Boolean).length');
          assert.equal(columns, width >= 900 ? 2 : 1, `integration card columns at ${width}`);
        }
      }
    }
    await tab('display');
    await evaluate('document.querySelector("#settings-tab-display").focus();document.querySelector("#settings-tab-display").dispatchEvent(new KeyboardEvent("keydown",{key:"ArrowRight",bubbles:true}))');
    assert.equal(await evaluate('document.activeElement.dataset.settingsTab'), 'screens');
    await tab('display');
    await click('#theme-toggle');
    assert.equal(await evaluate('document.body.classList.contains("display-dim")'), true);
    await screenshot('settings-display-dark');
    await click('#theme-toggle');
  });

  await t.test('AnyList setup saves explicitly and does not retain the sign-in password', async () => {
    await tab('integrations');
    await until(() => evaluate('!!document.querySelector("#anylist-connect-form")'));
    await fill('#anylist-connect-form [name=email]', 'sample@example.test');
    await fill('#anylist-connect-form [name=password]', 'sample-password');
    assert.equal(anylist.connected, false);
    await click('#anylist-connect-form button');
    await until(() => evaluate('document.querySelector("#anylist-connect-form .form-status").textContent === "Saved."'));
    assert.equal(await evaluate('document.querySelector("#anylist-connect-form [name=password]").value'), '');
    await click('#anylist-config-form [name=listIds][value=household]');
    await click('#anylist-config-form button');
    await until(() => evaluate('document.querySelector("#anylist-config-form .form-status").textContent === "Saved."'));
    assert.deepEqual(anylist.listIds, ['household']);
    assert.equal(anylist.enabled, false);
    await click('#menu-button');
    await until(() => evaluate('document.querySelector("#anylist-config-form [name=listIds][value=household]").checked'));
    await click('#anylist-config-form [name=listIds][value=household]');
    await click('#anylist-config-form [name=listIds][value=groceries]');
    await click('#anylist-config-form [name=enabled]');
    assert.equal(anylist.enabled, false);
    await click('#anylist-config-form button');
    await until(() => evaluate('document.querySelector("#anylist-config-form .form-status").textContent === "Saved."'));
    assert.equal(anylist.enabled, true);
  });

  await t.test('Lists add, check, completed deletion, text escaping, and phone/sidebar layout work', async () => {
    await click('[data-nav="lists"]');
    await until(() => evaluate('document.querySelectorAll("[data-list-item]").length === 2'));
    assert.match(await evaluate('document.querySelector("[data-list-item=milk]").closest("label").textContent'), /2 L Milk/);
    const suggestions = await evaluate('(()=>{const input=document.querySelector("#list-add-form [name=name]");return {role:input.getAttribute("role"),names:[...document.querySelectorAll("#list-add-form .list-item-suggestion")].map(option=>option.textContent)}})()');
    assert.equal(suggestions.role, 'combobox');
    assert.ok(suggestions.names.includes('Milk'));
    await fill('#list-add-form [name=name]', 'app');
    assert.ok(await evaluate('[...document.querySelectorAll("#list-add-form .list-item-suggestion")].some(option=>option.textContent==="Apples")'));
    await fill('#list-add-form [name=name]', 'mi');
    const partial = await evaluate('(()=>[...document.querySelectorAll("#list-add-form .list-item-suggestion")].map(option=>option.textContent))()');
    assert.ok(partial.length <= 8);
    assert.ok(partial.some(name => name === 'Milk'));
    assert.equal(new Set(partial.map(name => name.toLowerCase())).size, partial.length);

    const itemsBeforeSelection = listItems.length;
    await fill('#list-add-form [name=name]', 'pea');
    assert.ok(await evaluate('[...document.querySelectorAll("#list-add-form .list-item-suggestion")].some(option=>option.textContent==="Peanut butter")'));
    await evaluate('document.querySelector("#list-add-form [name=name]").dispatchEvent(new KeyboardEvent("keydown",{key:"ArrowDown",bubbles:true,cancelable:true}))');
    assert.ok(await evaluate('!!document.querySelector("#list-add-form [name=name]").getAttribute("aria-activedescendant")'));
    await evaluate('document.querySelector("#list-add-form [name=name]").dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true,cancelable:true}))');
    assert.equal(await evaluate('document.querySelector("#list-add-form [name=name]").value'), 'Peanut butter');
    assert.equal(listItems.length, itemsBeforeSelection, 'choosing a suggestion only fills the field');
    await click('#list-add-form button[type="submit"]');
    await until(() => listItems.some(item => item.name === 'Peanut butter'));
    await until(() => evaluate('document.querySelectorAll("[data-list-item]").length === 3'));

    for (const width of [390, 760, 1024, 1440, 1920]) {
      await send('Emulation.setDeviceMetricsOverride', { width, height: 1000, deviceScaleFactor: 1, mobile: false });
      const bounds = await evaluate('(()=>{const nav=document.querySelector("#app>nav").getBoundingClientRect(),list=document.querySelector("#shared-list").getBoundingClientRect();return {overflow:document.documentElement.scrollWidth>innerWidth,navLeft:nav.left,navTop:nav.top,navWidth:nav.width,listLeft:list.left,listWidth:list.width,visible:getComputedStyle(document.querySelector("#shared-list")).display!=="none"};})()');
      assert.equal(bounds.overflow, false, `Lists overflow at ${width}`); assert.equal(bounds.visible, true);
      if (width > 760) { assert.equal(bounds.navLeft, 0); assert.equal(bounds.navTop, 0); assert.equal(bounds.navWidth, 88); assert.ok(bounds.listLeft >= 88); }
      else { assert.ok(bounds.navTop >= 930); assert.ok(bounds.listWidth <= width); }
      const entry = await evaluate(`(()=>{
        const form = document.querySelector('#list-add-form');
        const name = form.elements.name.getBoundingClientRect(), note = form.elements.notes.getBoundingClientRect();
        return { visible: note.height >= 44, aligned: Math.abs(name.left-note.left)<1 && Math.abs(name.width-note.width)<1, gap: note.top-name.bottom };
      })()`);
      assert.deepEqual(entry, { visible: true, aligned: true, gap: 0 }, `Name and note share one entry at ${width}px`);
      if ([390, 1440].includes(width)) await screenshot(`shared-lists-${width}`);
      assert.ok(await evaluate('document.querySelector("#list-add-form button[type=submit]").getBoundingClientRect().height >= 44'));
      if (width === 1440) {
        await click('#theme-toggle');
        await screenshot('shared-lists-dark');
        await click('#theme-toggle');
      }
    }
    await evaluate('document.querySelector("#list-add-form [name=name]").focus()');
    assert.equal(await evaluate('document.querySelector("#kiosk-keyboard").hidden'), true);
    await fill('#list-add-form [name=name]', 'Eggs <img src=x>');
    await fill('#list-add-form textarea', 'Large <img src=x>');
    failListSave = true; await click('#list-add-form button[type="submit"]');
    await until(() => evaluate('document.querySelector("#list-status").textContent.includes("Sample list save failure")'));
    assert.equal(await evaluate('document.querySelector("#list-status").dataset.state'), 'error');
    assert.equal(await evaluate('document.querySelector("#list-add-form [name=name]").value'), 'Eggs <img src=x>');
    assert.equal(await evaluate('document.querySelector("#list-add-form textarea").value'), 'Large <img src=x>');
    failListSave = false; await click('#list-add-form button[type="submit"]');
    await until(() => evaluate('document.querySelectorAll("[data-list-item]").length === 4'));
    assert.equal(await evaluate('document.querySelector("#list-status").dataset.state'), 'ready');
    assert.equal(await evaluate('document.querySelectorAll("#list-items img").length'), 0);
    assert.match(await evaluate('document.querySelector("#list-items").textContent'), /Large <img src=x>/);
    assert.equal(await evaluate('document.querySelector("#list-add-form [name=name]").value'), '');
    listStale = true; await click('#list-refresh');
    await until(() => evaluate('document.querySelector(".connection-status").dataset.state === "stale"'));
    assert.match(await evaluate('document.querySelector(".connection-status").textContent'), /not refreshed/);
    listStale = false; await click('#list-refresh');
    await until(() => evaluate('document.querySelector(".connection-status").dataset.state === "ready"'));
    const milkTop = () => evaluate('document.querySelector("[data-list-item=milk]").getBoundingClientRect().top');
    const beforeNote = await milkTop();
    await click('[aria-label="Add note for Milk"]');
    assert.equal(await milkTop(), beforeNote);
    assert.equal(await evaluate('document.querySelector("[data-list-item=milk]").closest(".list-row").nextElementSibling.contains(document.activeElement)'), true);
    await click('.list-note-editor .cancel-note');
    assert.equal(await evaluate('document.activeElement.dataset.noteItem'), 'milk');
    await click('[aria-label="Add note for Milk"]');
    await fill('.list-note-editor textarea', 'Local draft');
    await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: false });
    listItems.find(item => item.id === 'milk').notes = 'Remote edit\n'.repeat(300);
    await click('.list-note-editor button[type=submit]');
    await until(() => evaluate('document.querySelector("#list-status").textContent.includes("Review the updated note")'));
    assert.equal(await evaluate('document.querySelector(".list-note-editor textarea").value'), 'Local draft');
    await evaluate('document.querySelector(".list-note-editor button[type=submit]").focus()');
    await click('#list-refresh');
    await until(() => evaluate('!document.querySelector(".review-note").hidden'));
    assert.equal(await evaluate('document.activeElement.matches(".review-note")'), true);
    assert.equal(await evaluate('document.activeElement.getBoundingClientRect().bottom <= innerHeight'), true);
    await send('Emulation.setDeviceMetricsOverride', { width: 1920, height: 1000, deviceScaleFactor: 1, mobile: false });
    assert.match(await evaluate('document.querySelector(".list-note-editor").innerText'), /Remote edit/);
    listItems.find(item => item.id === 'milk').notes = '';
    await click('#list-refresh');
    await until(() => evaluate('document.activeElement.matches(".list-note-editor textarea")'));
    listItems.find(item => item.id === 'milk').notes = 'Latest edit';
    await click('#list-refresh');
    await until(() => evaluate('!document.querySelector(".review-note").hidden'));
    assert.equal(await evaluate('document.activeElement.matches(".list-note-editor textarea")'), true);
    assert.equal(await evaluate('document.querySelector(".list-note-editor button[type=submit]").hidden'), true);
    await click('.review-note');
    assert.equal(await evaluate('document.querySelector(".list-note-editor textarea").value'), 'Local draft');
    await click('.list-note-editor button[type=submit]');
    await until(() => evaluate('document.activeElement.dataset.noteItem === "milk"'));
    const updatedMilk = listItems.find(item => item.id === 'milk');
    assert.equal(updatedMilk.previousNotes, 'Latest edit');
    assert.equal(updatedMilk.notes, 'Local draft');
    await evaluate('window.previousNoteButton = document.activeElement; document.querySelector("#list-refresh").click()');
    await until(() => evaluate('!window.previousNoteButton.isConnected'));
    assert.equal(await evaluate('document.activeElement.dataset.noteItem'), 'milk');
    await click('[aria-label="Edit note for Milk"]');
    await fill('.list-note-editor textarea', 'Applied despite timeout');
    failListSave = true;
    await click('.list-note-editor button[type=submit]');
    await until(() => evaluate('document.querySelector("#list-status").dataset.state === "error"'));
    failListSave = false;
    updatedMilk.notes = 'Applied despite timeout';
    await click('#list-refresh');
    await until(() => evaluate('document.querySelector(".list-note-editor").hidden'));
    assert.equal(await evaluate('document.activeElement.dataset.noteItem'), 'milk');
    await click('[data-list-item="milk"]');
    await until(() => evaluate(`!!document.querySelector('[aria-label="Delete completed item Milk"]')`));
    acceptDialog = true; await click('[aria-label="Delete completed item Milk"]'); acceptDialog = false;
    await until(() => evaluate('!document.querySelector("[data-list-item=milk]")'));
    assert.equal(listItems.some(item => item.id === 'milk'), false);

    await click('[aria-label="Add note for Bread"]');
    await fill('.list-note-editor textarea', 'Keep this draft');
    const bread = listItems.find(item => item.id === 'bread');
    listItems = listItems.filter(item => item !== bread);
    await click('#list-refresh');
    await until(() => evaluate('!document.querySelector("[data-list-item=bread]")'));
    assert.equal(await evaluate('document.querySelector(".list-note-editor textarea").value'), 'Keep this draft');
    assert.match(await evaluate('document.querySelector(".list-note-editor").innerText'), /no longer on this list/);
    assert.equal(await evaluate('document.querySelector(".list-note-editor button[type=submit]").hidden'), true);
    await click('.list-note-editor .cancel-note');
    assert.equal(await evaluate('document.activeElement.matches("#list-add-form [name=name]")'), true);
    listItems.push(bread);
    await click('#list-refresh');
    await until(() => evaluate('!!document.querySelector("[data-list-item=bread]")'));
  });

  await t.test('task forms preserve drafts, retain errors, block duplicate saves, and cancel consistently', async () => {
    await click('[data-nav="chores"]');
    await fill('#chore-form [name=title]', 'Sample new chore');
    await evaluate('document.querySelector("#chore-form [name=recurrence]").value="scheduled";document.querySelector("#chore-form [name=recurrence]").dispatchEvent(new Event("change",{bubbles:true}))');
    await fill('#chore-form [name=days]', 'm-f');
    failActivitySave = true;
    await click('#chore-form .primary');
    await until(() => evaluate('document.querySelector("#chore-form .form-status").textContent.includes("Sample activity save failure")'));
    await new Promise(resolve => setTimeout(resolve, 2700));
    assert.match(await evaluate('document.querySelector("#chore-form .form-status").textContent'), /not saved/);
    assert.equal(await evaluate('document.querySelector("#chore-form [name=title]").value'), 'Sample new chore');
    await click('[data-nav="lists"]');
    assert.equal(await evaluate('document.body.dataset.view'), 'chores');
    assert.match(dialogs.at(-1), /Discard unsaved/);
    for (const width of [390, 1440]) {
      await send('Emulation.setDeviceMetricsOverride', { width, height: 1000, deviceScaleFactor: 1, mobile: false });
      assert.equal(await evaluate('document.documentElement.scrollWidth > innerWidth'), false);
      await screenshot(`shared-chores-${width}`);
    }
    failActivitySave = false;
    let release; holdActivitySave = new Promise(resolve => { release = resolve; });
    const count = activityRequests.length;
    await click('#chore-form .primary');
    await until(() => activityRequests.length === count + 1);
    await evaluate('document.querySelector("#chore-form").requestSubmit()');
    assert.equal(activityRequests.length, count + 1);
    assert.equal(await evaluate('document.querySelector("#chore-form").getAttribute("aria-busy")'), 'true');
    await click('[data-nav="lists"]');
    assert.equal(await evaluate('document.body.dataset.view'), 'chores');
    release(); holdActivitySave = null;
    await until(() => evaluate('!document.querySelector("#chore-form").hasAttribute("aria-busy")'));
    await until(() => evaluate('document.querySelector("#chore-form [name=title]").value === ""'));
    assert.equal(await evaluate('document.querySelector("#add-chore-days-field").hidden'), true);
    assert.equal(activityRequests.at(-1).body.days, 'm-f');
    await fill('#chore-form [name=title]', 'Discard this chore');
    await click('#chore-form .activity-form-actions button[type=button]');
    assert.equal(await evaluate('document.querySelector("#chore-form [name=title]").value'), 'Discard this chore');
    acceptDialog = true; await click('#chore-form .activity-form-actions button[type=button]'); acceptDialog = false;
    assert.equal(await evaluate('document.querySelector("#chore-form [name=title]").value'), '');

    failTaskToggle = true; await click('[data-chore]');
    await until(() => evaluate('!!document.querySelector("[data-view=chores] .view-action-status") && document.querySelector("[data-view=chores] .view-action-status").textContent.includes("Sample completion failure")'));
    assert.equal(await evaluate('document.querySelector("[data-chore]").checked'), false);
    failTaskToggle = false;
  });

  await t.test('an adult records a one-off reward after review without creating a chore', async () => {
    tokenPeople = [{ id: 2, name: 'Sample child', total: '$0.00', available: '$0.00', availableQuarters: 0, totalQuarters: 0 }];
    await evaluate('document.querySelector("#reward-award-form [name=childId]").focus()');
    await until(() => evaluate('document.querySelectorAll("#reward-award-form [name=childId] option").length > 1'));
    assert.equal(await evaluate('document.querySelector("#reward-award-form").hidden'), false);
    await evaluate('document.querySelector("#reward-award-form [name=childId]").value="2"');
    await fill('#reward-award-form [name=description]', 'Cleaned the garage');
    await fill('#reward-award-form [name=rewardAmount]', '1.10');
    await evaluate('document.querySelector("#reward-award-form").requestSubmit()');
    await until(() => evaluate('document.querySelector("#reward-award-form .form-status").textContent.includes("$0.25 increments")'));
    assert.equal(awards.length, 0);
    await fill('#reward-award-form [name=rewardAmount]', '2.50');
    await evaluate('document.querySelector("#reward-award-form").requestSubmit()');
    await until(() => evaluate('!document.querySelector("#reward-award-form .reward-award-review").hidden'));
    assert.match(await evaluate('document.querySelector("#reward-award-form .reward-award-summary").textContent'), /Sample child \$2\.50/);
    await click('#reward-award-confirm');
    await until(() => awards.length === 1);
    assert.deepEqual({ userId: awards[0].userId, description: awards[0].description, rewardAmount: awards[0].rewardAmount, pin: awards[0].pin }, { userId: 2, description: 'Cleaned the garage', rewardAmount: '2.50', pin: null });
    await until(() => evaluate('document.querySelector("#reward-award-form .form-status").textContent.includes("Recorded $2.50 for Sample child")'));
  });

  await t.test('task editing and reminder dialogs guard Back, Escape, and saving while retaining failures', async () => {
    await evaluate('[...document.querySelectorAll("[data-view=chores] details")].find(node=>node.querySelector("summary").textContent === "All chores").open=true');
    await click('[data-edit-chore="1"]');
    await fill('#edit-item-title', 'Updated sample chore');
    failActivitySave = true;
    await click('#edit-item-form .primary');
    await until(() => evaluate('document.querySelector("#edit-item-form .form-status").textContent.includes("not saved")'));
    await click('[data-close-edit]');
    assert.equal(await evaluate('document.querySelector("#edit-item-dialog").open'), true);
    await evaluate('document.querySelector("#edit-item-dialog").dispatchEvent(new Event("cancel",{cancelable:true}))');
    assert.equal(await evaluate('document.querySelector("#edit-item-dialog").open'), true);
    failActivitySave = false;
    await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 1000, deviceScaleFactor: 1, mobile: false });
    assert.equal(await evaluate('document.documentElement.scrollWidth > innerWidth'), false);
    await screenshot('shared-task-editor-phone');
    await click('#edit-item-form .primary');
    await until(() => evaluate('!document.querySelector("#edit-item-dialog").open')).catch(async error => {
      throw new Error(`${error.message} ${await evaluate('document.querySelector("#edit-item-form").outerHTML')} ${exceptions.join("; ")}`);
    });
    assert.equal(activityRequests.at(-1).body.title, 'Updated sample chore');
    assert.equal(activityRequests.at(-1).body.rewardAmount, 0.5);
    assert.equal(await evaluate('document.activeElement.dataset.editChore'), '1');
    await evaluate('[...document.querySelectorAll("[data-view=chores] details")].find(node=>node.querySelector("summary").textContent === "All chores").open=false');

    await click('[data-nav="calendar"]'); await click('#add-reminder');
    await fill('#reminder-form [name=title]', 'Sample reminder');
    await fill('#reminder-form [name=startsAt]', '2026-12-01T10:30');
    await click('[data-cancel-reminder]');
    assert.equal(await evaluate('document.querySelector("#reminder-dialog").open'), true);
    failActivitySave = true; await click('#reminder-form .primary');
    await until(() => evaluate('document.querySelector("#reminder-form .form-status").textContent.includes("not saved")'));
    assert.equal(await evaluate('document.querySelector("#reminder-form [name=title]").value'), 'Sample reminder');
    failActivitySave = false; await click('#reminder-form .primary');
    await until(() => evaluate('!document.querySelector("#reminder-dialog").open'));
    await click('#add-reminder');
    assert.equal(await evaluate('document.querySelector("#reminder-form [name=title]").value'), '');
    await click('[data-cancel-reminder]');
  });

  await t.test('routine create and edit preserve child assignment and the shared form states', async () => {
    await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
    await click('[data-nav="routines"]');
    await fill('#routine-form [name=title]', 'Sample new routine');
    const count = activityRequests.length;
    await click('#routine-form .primary');
    await until(() => evaluate('document.querySelector("#routine-form .form-status").textContent.includes("Choose at least one child")'));
    assert.equal(activityRequests.length, count);
    await click('#routine-children [name=childId]');
    await click('#routine-form .primary');
    await until(() => activityRequests.length === count + 1);
    await until(() => evaluate('document.querySelector("#routine-form [name=title]").value === ""'));
    assert.deepEqual(activityRequests.at(-1).body.childIds, [2]);
    await evaluate('[...document.querySelectorAll("[data-view=routines] details")].find(node=>node.querySelector("summary").textContent === "All routines").open=true');
    await click('[data-edit-routine="1"]');
    await fill('#edit-item-title', 'Updated sample routine');
    await screenshot('shared-routine-editor-desktop');
    await click('#edit-item-form .primary');
    await until(() => evaluate('!document.querySelector("#edit-item-dialog").open'));
    assert.deepEqual(activityRequests.at(-1).body.childIds, [2]);
    assert.equal(activityRequests.at(-1).body.period, 'morning');
    await evaluate('[...document.querySelectorAll("[data-view=routines] details")].find(node=>node.querySelector("summary").textContent === "All routines").open=false');
  });

  await t.test('a successful task save with a failed refresh does not invite duplicate creation', async () => {
    await click('[data-nav="chores"]');
    await fill('#chore-form [name=title]', 'Sample saved chore');
    const count = activityRequests.length;
    failDashboardLoad = true;
    await click('#chore-form .primary');
    await until(() => evaluate('document.querySelector("#chore-form .form-status").textContent.includes("Saved. The display could not refresh")'));
    assert.equal(activityRequests.length, count + 1);
    assert.equal(await evaluate('document.querySelector("#chore-form .primary").disabled'), true);
    assert.equal(await evaluate('document.querySelector("#chore-form [name=title]").value'), '');
    failDashboardLoad = false;
  });

  await t.test('calendar remains within the viewport after the sidebar change', async () => {
    await click('[data-nav="calendar"]');
    await until(() => evaluate('document.querySelector("#clock").textContent.length > 0'));
    for (const width of [390, 760, 800, 1024, 1440, 1920]) {
      await send('Emulation.setDeviceMetricsOverride', { width, height: 1000, deviceScaleFactor: 1, mobile: false });
      await until(() => evaluate(`innerWidth === ${width}`));
      const layout = await evaluate('(()=>{const overflow=document.documentElement.scrollWidth>innerWidth;return {innerWidth,bodyView:document.body.dataset.view,app:document.querySelector("#app").getBoundingClientRect().toJSON(),layout:document.querySelector(".layout").getBoundingClientRect().toJSON(),overflow,wide:overflow?[...document.querySelectorAll("#app *")].filter(node=>{const rect=node.getBoundingClientRect();return rect.width && rect.right>innerWidth+1}).slice(0,12).map(node=>({tag:node.tagName,id:node.id,classes:node.className,right:node.getBoundingClientRect().right})):[]};})()');
      assert.equal(layout.overflow, false, `Calendar overflow at ${width}: ${JSON.stringify(layout)}`);
      assert.equal(await evaluate('getComputedStyle(document.querySelector("#shared-list")).display'), 'none');
    }
  });

  await t.test('Home rows use compact wide-layout spacing and keep 44px rows elsewhere', async () => {
    await click('[data-nav="home"]');
    await until(() => evaluate('!!document.querySelector(".dashboard-grid [data-chore]") && !!document.querySelector(".dashboard-grid .routine-period summary")'));
    const sidebar = () => evaluate('(()=>{const row=document.querySelector(".dashboard-grid [data-chore]").closest(".check-row"),heading=document.querySelector(".dashboard-grid .routine-period summary");return {innerWidth,innerHeight,chorePadding:parseFloat(getComputedStyle(row).paddingTop),choreHeight:row.getBoundingClientRect().height,headingHeight:heading.getBoundingClientRect().height}})()');
    await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
    await until(() => evaluate('innerWidth === 1440 && innerHeight === 1000'));
    const wide = await sidebar();
    await screenshot('calendar-sidebar-wide-1440');
    assert.ok(wide.chorePadding <= 2, `Calendar chore rows keep the shared 12px padding: ${JSON.stringify(wide)}`);
    assert.ok(wide.choreHeight <= 30, `Wide calendar chore rows are too tall: ${JSON.stringify(wide)}`);
    assert.ok(wide.headingHeight <= 30, `Wide calendar routine headings are too tall: ${JSON.stringify(wide)}`);
    await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false });
    await until(() => evaluate('innerWidth === 1280 && innerHeight === 720'));
    const short = await sidebar();
    await screenshot('calendar-sidebar-short-1280');
    assert.ok(short.choreHeight >= 44, `Calendar chore rows outside the wide layout must keep 44px touch targets: ${JSON.stringify(short)}`);
    assert.ok(short.headingHeight >= 42, `Calendar routine headings outside the wide layout must keep their height: ${JSON.stringify(short)}`);
    await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: false });
    await until(() => evaluate('innerWidth === 390 && innerHeight === 844'));
    await screenshot('calendar-sidebar-phone-390');
    await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
  });

  // Reload Home so the in-memory layout from earlier subtests cannot leak into the default checks.
  const reloadHome = async () => {
    await evaluate('localStorage.removeItem("family-hub-dashboard-layout")');
    await send('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/` });
    await until(() => evaluate('document.body.dataset.view === "home" && !!document.querySelector(".dashboard-grid [data-grid-widget=weather]")'));
  };
  const sampleForecast = { place: 'Sample city', show: {}, days: Array.from({ length: 5 }, (_, index) => ({ label: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'][index], condition: 'clear', high: 72, low: 50 })) };
  await t.test('Home rows fill the viewport height and weather keeps its forecast inside its card', async () => {
    dashboardWeather = sampleForecast;
    emitEvent('dashboard');
    await until(() => evaluate('!document.querySelector("#weather-card").hidden'));
    await reloadHome();
    // Each size changes the viewport, so the canvas must refit without a page reload.
    for (const [width, height] of [[1920, 1080], [1440, 900], [1280, 720], [1440, 1000]]) {
      await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
      await until(() => evaluate(`innerWidth === ${width} && innerHeight === ${height}`));
      await evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
      const fit = await evaluate('(()=>{const grid=document.querySelector(".dashboard-grid").getBoundingClientRect(),card=document.querySelector("#weather-card");return {bottomGap:innerHeight-grid.bottom,pageOverflow:document.documentElement.scrollHeight-innerHeight,weatherOverflow:card.scrollHeight-card.clientHeight}})()');
      assert.ok(Math.abs(fit.bottomGap - 12) <= 1, `Home rows must end 12px above the ${width}×${height} bottom edge: ${JSON.stringify(fit)}`);
      assert.ok(fit.pageOverflow <= 0, `Home must not need page scrolling at ${width}×${height}: ${JSON.stringify(fit)}`);
      assert.equal(fit.weatherOverflow, 0, `The default weather height must show its forecast at ${width}×${height}: ${JSON.stringify(fit)}`);
    }
    const busyDay = await evaluate(`(()=>{
      const events=document.querySelector('.dashboard-grid .day-events');
      const buttons=Array.from({length:16},(_,index)=>{
        const button=document.createElement('button');
        button.className='event';
        button.textContent='Sample event '+(index+1);
        return button;
      });
      events.append(...buttons);
      try {
        const style=getComputedStyle(buttons[0]);
        events.scrollTop=events.scrollHeight;
        return {
          compact:style.marginTop==='0px'&&style.paddingTop==='1px',
          overflow:getComputedStyle(events).overflowY,
          scrolled:events.scrollTop>0,
          lastVisible:buttons.at(-1).getBoundingClientRect().bottom<=events.getBoundingClientRect().bottom+1
        };
      } finally { buttons.forEach(button=>button.remove()); }
    })()`);
    assert.deepEqual(busyDay, { compact:true, overflow:'auto', scrolled:true, lastVisible:true });
    dashboardWeather = null;
    emitEvent('dashboard');
    await until(() => evaluate('document.querySelector("#weather-card").hidden'));
  });
  await t.test('Home resize drags keep one row height during the gesture and refit after release', async () => {
    dashboardWeather = sampleForecast;
    emitEvent('dashboard');
    await until(() => evaluate('!document.querySelector("#weather-card").hidden'));
    await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
    await reloadHome();
    try {
      await click('#home-edit-layout');
      await until(() => evaluate('!!document.querySelector(".visual-grid-tile[data-widget=weather] .grid-resize-bottom-right")'));
      const start = await evaluate('(()=>{const node=document.querySelector(".visual-grid-tile[data-widget=weather] .grid-resize-bottom-right"),rect=node.getBoundingClientRect();return {x:rect.left+rect.width/2,y:rect.top+rect.height/2,pitch:parseFloat(document.querySelector(".dashboard-grid").style.getPropertyValue("--dashboard-row-height")),position:document.querySelector(".visual-grid-tile[data-widget=weather]").dataset.position}})()');
      assert.equal(start.position, '8,0,4,3');
      // Move 3.2 rows: three whole rows count, and the row height must not change while the pointer is down,
      // even though the taller widget raises the rows in use from 11 to 12.
      const travel = (start.pitch + 8) * 3.2;
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: start.x, y: start.y, button: 'left', clickCount: 1 });
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: start.x, y: start.y + travel, button: 'left', buttons: 1 });
      const during = await evaluate('(()=>({pitch:parseFloat(document.querySelector(".dashboard-grid").style.getPropertyValue("--dashboard-row-height")),position:document.querySelector(".visual-grid-tile[data-widget=weather]").dataset.position}))()');
      assert.equal(during.pitch, start.pitch, 'Row height must stay fixed while a resize drag is active');
      assert.equal(during.position, '8,0,4,6', 'Three rows of pointer travel must add three rows');
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: start.x, y: start.y + travel, button: 'left', clickCount: 1 });
      await evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
      const after = await evaluate('(()=>{const grid=document.querySelector(".dashboard-grid").getBoundingClientRect();return {pitch:parseFloat(document.querySelector(".dashboard-grid").style.getPropertyValue("--dashboard-row-height")),bottomGap:innerHeight-grid.bottom,position:document.querySelector(".visual-grid-tile[data-widget=weather]").dataset.position}})()');
      assert.equal(after.position, '8,0,4,6', 'The resized widget keeps its new height after release');
      assert.ok(after.pitch < start.pitch, 'Releasing a taller layout must refit rows to the new row count');
      assert.ok(Math.abs(after.bottomGap - 12) <= 1, `The refit canvas must still end 12px above the bottom edge: ${JSON.stringify(after)}`);
      const shortForecast = await evaluate(`(()=>{
        const handle=document.querySelector('[data-widget=weather] .grid-resize-bottom-right');
        for(let row=6;row>2;row--) handle.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowUp',bubbles:true}));
        const forecast=document.querySelector('#weather-days'),last=forecast.lastElementChild;
        const handleTop=handle.getBoundingClientRect().top;
        forecast.scrollTop=forecast.scrollHeight;
        return {
          overflow:getComputedStyle(forecast).overflowY,
          scrolled:forecast.scrollTop>0,
          reachable:last.getBoundingClientRect().bottom<=forecast.getBoundingClientRect().bottom+1,
          fixedHandle:handle.getBoundingClientRect().top===handleTop,
          inert:forecast.inert
        };
      })()`);
      assert.deepEqual(shortForecast, { overflow: 'auto', scrolled: true, reachable: true, fixedHandle: true, inert: false });
    } finally {
      if (await evaluate('document.body.hasAttribute("data-home-editing")')) await click('#home-cancel-layout');
      await until(() => evaluate('!document.body.hasAttribute("data-home-editing")'));
      dashboardWeather = null;
      emitEvent('dashboard');
      await until(() => evaluate('document.querySelector("#weather-card").hidden'));
    }
  });
  await t.test('Home task rows draw no separator lines and keep the chores page lines', async () => {
    await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
    await click('[data-nav="home"]');
    await until(() => evaluate('!!document.querySelector(".dashboard-grid [data-routine]") && !!document.querySelector(".dashboard-grid [data-chore]")'));
    await evaluate('document.querySelectorAll(".dashboard-grid .routine-period").forEach(group => { group.open = true; })');
    const calendarLines = await evaluate('[...document.querySelectorAll(".dashboard-grid .check-row")].map(row => getComputedStyle(row).borderBottomWidth)');
    assert.ok(calendarLines.length >= 2 && calendarLines.every(width => width === '0px'), `Calendar task rows must not draw separator lines: ${JSON.stringify(calendarLines)}`);
    await click('[data-nav="chores"]');
    await until(() => evaluate('document.body.dataset.view === "chores" && !!document.querySelector("[data-chore]")'));
    assert.equal(await evaluate('getComputedStyle(document.querySelector("[data-chore]").closest(".check-row")).borderBottomWidth'), '1px', 'The chores page keeps its row separators');
  });

  await t.test('Home task checkboxes save in place without status rows, disabled states, or widget rebuilds', async () => {
    await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
    await click('[data-nav="home"]');
    await until(() => evaluate('!!document.querySelector(".dashboard-grid [data-routine]") && !!document.querySelector(".dashboard-grid [data-chore]")'));
    await evaluate('document.querySelectorAll(".dashboard-grid .routine-period").forEach(group => { group.open = true; }); window.__routineBox = document.querySelector(".dashboard-grid [data-routine]"); window.__choreBox = document.querySelector(".dashboard-grid [data-chore]")');
    const layout = () => evaluate('({routineTop: window.__routineBox.getBoundingClientRect().top, choreTop: window.__choreBox.getBoundingClientRect().top, statusRows: document.querySelectorAll(".view-action-status:not(:empty)").length})');
    const saveInPlace = async (selector, boxName, topKey, requests, expectedChecked) => {
      const before = await layout(), readsBefore = dashboardReads, requestsBefore = requests();
      let release = () => {};
      holdTaskToggle = new Promise(resolve => { release = resolve; });
      try {
        await click(selector);
        await until(() => requests() === requestsBefore + 1);
        const saving = await evaluate(`(()=>{const box=document.querySelector(${JSON.stringify(selector)});return {sameNode:box===window.${boxName},disabled:box.disabled,busy:box.getAttribute("aria-busy"),checked:box.checked,statusRows:(box.closest(".view")?.querySelectorAll(":scope > .view-action-status:not(:empty)").length??0),moved:box.getBoundingClientRect().top!==${before[topKey]}}})()`);
        assert.deepEqual(saving, { sameNode: true, disabled: false, busy: 'true', checked: expectedChecked, statusRows: 0, moved: false }, `${selector} must stay enabled, keep its node, and show no status while saving`);
      } finally {
        release(); holdTaskToggle = null;
      }
      await until(() => evaluate(`!window.${boxName}.hasAttribute("aria-busy")`));
      await until(() => dashboardReads > readsBefore);
      await new Promise(resolve => setTimeout(resolve, 150));
      const saved = await evaluate(`(()=>{const box=document.querySelector(${JSON.stringify(selector)});return {sameNode:box===window.${boxName}&&window.${boxName}.isConnected,checked:box.checked,statusRows:(box.closest(".view")?.querySelectorAll(":scope > .view-action-status:not(:empty)").length??0)}})()`);
      assert.deepEqual(saved, { sameNode: true, checked: expectedChecked, statusRows: 0 }, `${selector} must keep its checkbox after the server confirms the change`);
      const after = await layout();
      assert.deepEqual({ routineMoved: after.routineTop !== before.routineTop, choreMoved: after.choreTop !== before.choreTop }, { routineMoved: false, choreMoved: false }, `Saving ${selector} must not move calendar task rows`);
    };
    try {
      // A successful save clears any earlier chores error, so the checks below start from a settled state.
      const choreRequests = choreToggles;
      await click('.dashboard-grid [data-chore]');
      await until(() => choreToggles === choreRequests + 1);
      await until(() => evaluate('!document.querySelector(".view-action-status:not(:empty)")'));
      await saveInPlace('.dashboard-grid [data-routine]', '__routineBox', 'routineTop', () => routineToggles, true);
      await saveInPlace('.dashboard-grid [data-routine]', '__routineBox', 'routineTop', () => routineToggles, false);
      await saveInPlace('.dashboard-grid [data-chore]', '__choreBox', 'choreTop', () => choreToggles, false);
      await saveInPlace('.dashboard-grid [data-chore]', '__choreBox', 'choreTop', () => choreToggles, true);
      await saveInPlace('.dashboard-grid [data-chore]', '__choreBox', 'choreTop', () => choreToggles, false);
    } finally {
      routineDone = false; choreDone = false;
      const reads = dashboardReads;
      emitEvent('tasks');
      await until(() => dashboardReads > reads).catch(() => {});
    }
  });

  await t.test('paired-display Lists has add/check controls but no delete controls', async () => {
    displayMode = true;
    await send('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/?paired-test=1#lists` });
    await until(() => evaluate('document.body.dataset.view === "lists" && document.querySelector("#identity").textContent.includes("paired display") && !!document.querySelector("[data-list-item=bread]")'));
    assert.equal(await evaluate('!!document.querySelector("#google-calendar-integration")'), false);
    assert.equal(await evaluate('document.querySelectorAll("#list-items button.adult-only").length'), 0);
    assert.equal(await evaluate('document.querySelector("#list-add-form").hidden'), false);
    await evaluate('document.querySelector("#list-add-form [name=name]").focus()');
    await until(() => evaluate('!document.querySelector("#kiosk-keyboard").hidden'));
    await click('[data-kiosk-key="g"]'); await click('[data-kiosk-key="a"]'); await click('[data-kiosk-key="r"]');
    await until(() => evaluate('[...document.querySelectorAll("#list-add-form .list-item-suggestion")].some(option=>option.textContent==="Garbage bags")'));
    const itemsBeforeTouchSelection = listItems.length;
    await evaluate('(()=>{const option=[...document.querySelectorAll("#list-add-form .list-item-suggestion")].find(button=>button.textContent==="Garbage bags");option.dispatchEvent(new PointerEvent("pointerdown",{bubbles:true,cancelable:true,pointerType:"touch"}));option.click()})()');
    assert.equal(await evaluate('document.querySelector("#list-add-form [name=name]").value'), 'Garbage bags');
    assert.equal(await evaluate('document.querySelector("#kiosk-keyboard").hidden'), false, 'touch selection keeps the on-screen keyboard available');
    assert.equal(listItems.length, itemsBeforeTouchSelection, 'touch selection does not add an item');
    await click('[aria-label="Add note for Bread"]');
    await until(() => evaluate('document.activeElement.matches(".list-note-editor textarea") && !document.querySelector("#kiosk-keyboard").hidden'));
    await click('[data-kiosk-key="a"]');
    assert.equal(await evaluate('document.querySelector("[data-list-item=bread]").closest(".list-row").nextElementSibling.contains(document.activeElement)'), true);
    failListSave = true;
    await click('.list-note-editor button[type=submit]');
    await until(() => evaluate('document.querySelector("#list-status").dataset.state === "error"'));
    assert.equal(await evaluate('document.querySelector(".list-note-editor textarea").value'), 'a');
    failListSave = false;
    await click('.list-note-editor button[type=submit]');
    await until(() => evaluate('document.querySelector(".list-note-editor").hidden'));
    assert.equal(listItems.find(item => item.id === 'bread').notes, 'a');
    await click('[data-list-item="bread"]');
    await until(() => listItems.find(item => item.id === 'bread').checked === false);
    await until(() => evaluate('!document.querySelector("#shared-list").hasAttribute("aria-busy")'));
    await click('#list-add-form button[type="submit"]');
    await until(() => listItems.some(item => item.name === 'Garbage bags'));
    assert.equal(await evaluate('document.querySelectorAll("#list-items button.adult-only").length'), 0);
  });
  await t.test('paired display records a one-off reward only after the adult PIN', async () => {
    tokenPeople = [{ id: 2, name: 'Sample child', total: '$0.00', available: '$0.00', availableQuarters: 0, totalQuarters: 0 }];
    try {
    await click('[data-nav="chores"]');
    await until(() => evaluate('document.body.dataset.view === "chores" && !document.querySelector("#reward-award-form").hidden'));
    await evaluate('document.querySelector("#reward-award-form [name=childId]").focus()');
    await until(() => evaluate('document.querySelectorAll("#reward-award-form [name=childId] option").length > 1'));
    await evaluate('document.querySelector("#reward-award-form [name=childId]").value="2"');
    await fill('#reward-award-form [name=description]', 'Washed the car');
    await fill('#reward-award-form [name=rewardAmount]', '1.00');
    await evaluate('document.querySelector("#reward-award-form").requestSubmit()');
    await until(() => evaluate('!document.querySelector("#reward-award-form .reward-pin-pad").hidden'));
    const awardsBefore = awards.length;
    for (const digit of '000000') await click(`#reward-award-form [data-pin-key="${digit}"]`);
    await click('#reward-award-confirm');
    await until(() => evaluate('document.querySelector("#reward-award-form .form-status").textContent.includes("PIN is incorrect")'));
    assert.equal(awards.length, awardsBefore);
    for (const digit of '246810') await click(`#reward-award-form [data-pin-key="${digit}"]`);
    await click('#reward-award-confirm');
    await until(() => awards.length === awardsBefore + 1);
    assert.equal(awards.at(-1).pin, '246810');
    assert.equal(awards.at(-1).description, 'Washed the car');
    await until(() => evaluate('document.querySelector("#reward-award-form .form-status").textContent.includes("Recorded $1.00 for Sample child")'));
    } finally {
      await click('[data-nav="lists"]');
      await until(() => evaluate('document.body.dataset.view === "lists"'));
    }
  });
  await t.test('paired-display keyboard supports typing, shift, symbols, deletion and other text fields', async () => {
    await evaluate('document.querySelector("#list-add-form [name=name]").focus()');
    await until(() => evaluate('!document.querySelector("#kiosk-keyboard").hidden'));
    assert.ok(await evaluate('parseFloat(getComputedStyle(document.querySelector("[data-kiosk-key=a]")).minHeight) >= 54'), 'On-screen keys should have more vertical height');
    await fill('#list-add-form [name=name]', '');
    await click('[data-kiosk-key="Shift"]'); await click('[data-kiosk-key="a"]');
    await click('[data-kiosk-key="Symbols"]'); await click('[data-kiosk-key="1"]');
    await click('[data-kiosk-key="Backspace"]'); await click('[data-kiosk-key="2"]');
    assert.equal(await evaluate('document.querySelector("#list-add-form [name=name]").value'), 'A2');
    assert.equal(await evaluate('document.activeElement.name'), 'name');
    await click('[data-kiosk-key="Done"]');
    assert.equal(await evaluate('document.querySelector("#kiosk-keyboard").hidden'), true);
    await evaluate('(()=>{const input=document.createElement("input");input.id="kiosk-sample";input.setAttribute("aria-label","Sample text field");document.querySelector("#app").append(input);input.focus()})()');
    await until(() => evaluate('!document.querySelector("#kiosk-keyboard").hidden'));
    await click('[data-kiosk-key="b"]');
    assert.equal(await evaluate('document.querySelector("#kiosk-sample").value'), 'b');
    await evaluate('(()=>{const input=document.createElement("input");input.type="password";input.id="kiosk-password-sample";document.querySelector("#app").append(input);input.focus()})()');
    assert.equal(await evaluate('document.querySelector("#kiosk-keyboard").hidden'), true);
    await evaluate('document.querySelector("#kiosk-sample").remove();document.querySelector("#kiosk-password-sample").remove()');
    for (const width of [390, 760, 1024, 1920]) {
      await send('Emulation.setDeviceMetricsOverride', { width, height: 1000, deviceScaleFactor: 1, mobile: false });
      await evaluate('document.querySelector("#list-add-form [name=name]").focus()');
      await until(() => evaluate('!document.querySelector("#kiosk-keyboard").hidden'));
      assert.equal(await evaluate('document.documentElement.scrollWidth > innerWidth'), false, `Keyboard overflow at ${width}`);
      await click('[data-kiosk-key="Done"]');
    }
  });

  await t.test('multiple lists use columns or tabs and keep drafts and targeted writes separate', async () => {
    anylist.listIds = ['groceries', 'household', 'pharmacy'];
    await click('#list-refresh');
    await until(() => evaluate('document.querySelectorAll(".shared-list-panel").length === 3'));
    await send('Emulation.setDeviceMetricsOverride', { width: 1920, height: 1000, deviceScaleFactor: 1, mobile: false });
    assert.equal(await evaluate('document.querySelector("#list-tabs").hidden'), true);
    assert.equal(await evaluate('document.querySelector("#list-panels").dataset.mode'), 'columns');
    assert.equal(await evaluate('[...document.querySelectorAll(".shared-list-panel")].filter(panel=>!panel.hidden).length'), 3);
    await fill('[data-list-add="groceries"] [name=name]', 'Unfinished groceries');
    await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 1000, deviceScaleFactor: 1, mobile: false });
    await until(() => evaluate('document.querySelector("#list-panels").dataset.mode === "tabs"'));
    assert.equal(await evaluate('document.querySelector("#list-tabs").hidden'), false);
    await click('[data-list-tab="household"]');
    await fill('[data-list-add="household"] [name=name]', 'Unfinished household');
    await click('#list-refresh');
    await until(() => evaluate('!document.querySelector("#shared-list").hasAttribute("aria-busy")'));
    assert.equal(await evaluate('document.querySelector("[data-list-add=household] [name=name]").value'), 'Unfinished household');
    await click('[data-list-tab="groceries"]');
    assert.equal(await evaluate('document.querySelector("[data-list-add=groceries] [name=name]").value'), 'Unfinished groceries');
    anylist.listIds.push('tools'); await click('#list-refresh');
    await until(() => evaluate('document.querySelectorAll(".shared-list-panel").length === 4'));
    await send('Emulation.setDeviceMetricsOverride', { width: 1920, height: 1000, deviceScaleFactor: 1, mobile: false });
    assert.equal(await evaluate('document.querySelector("#list-tabs").hidden'), false);
    assert.equal(await evaluate('[...document.querySelectorAll(".shared-list-panel")].filter(panel=>!panel.hidden).length'), 1);
    await click('[data-list-tab="household"]');
    await fill('[data-list-add="household"] [name=name]', 'Batteries');
    await click('[data-list-add="household"] button');
    await until(() => extraItems.get('household').some(item => item.name === 'Batteries'));
    assert.equal(listItems.some(item => item.name === 'Batteries'), false);
    await until(() => evaluate('!document.querySelector("#shared-list").hasAttribute("aria-busy")'));
    await fill('[data-list-add="household"] [name=name]', 'Garden twine');
    await click('[data-list-add="household"] button');
    await until(() => extraItems.get('household').some(item => item.name === 'Garden twine'));
    await until(() => evaluate('!document.querySelector("#shared-list").hasAttribute("aria-busy")'));
    await click('[data-list-tab="groceries"]');
    await fill('[data-list-add="groceries"] [name=name]', 'garden');
    assert.ok(await evaluate('[...document.querySelectorAll("[data-list-add=groceries] .list-item-suggestion")].some(option=>option.textContent==="Garden twine")'), 'suggestions include history from another enabled selected list');
    await fill('[data-list-add="groceries"] [name=name]', '');
    for (const width of [390, 760, 1024, 1440, 1920]) {
      await send('Emulation.setDeviceMetricsOverride', { width, height: 1000, deviceScaleFactor: 1, mobile: false });
      assert.equal(await evaluate('document.documentElement.scrollWidth > innerWidth'), false, `Multiple list overflow at ${width}`);
    }
    await click('[data-kiosk-key="Done"]');
  });

  await t.test('paired Lists returns to Home after idle time, respects movement, and preserves drafts', async () => {
    await click('[data-list-tab="groceries"]');
    await fill('[data-list-add="groceries"] [name=name]', 'Keep this draft');
    await evaluate('document.querySelector("[data-list-add=groceries] [name=name]").focus()');
    await advanceTime(59000);
    await evaluate('document.dispatchEvent(new PointerEvent("pointermove",{bubbles:true}))');
    assert.equal(await evaluate('document.body.dataset.view'), 'lists');
    await advanceTime(59000);
    assert.equal(await evaluate('document.body.dataset.view'), 'lists');
    await advanceTime(2000);
    await until(() => evaluate('document.body.dataset.view === "home"'));
    assert.equal(await evaluate('document.querySelector("#kiosk-keyboard").hidden'), true);
    assert.equal(await evaluate('document.querySelector("[data-list-add=groceries] [name=name]").value'), 'Keep this draft');
    await click('[data-nav="lists"]');
    assert.equal(await evaluate('document.querySelector("[data-list-add=groceries] [name=name]").value'), 'Keep this draft');
  });

  await t.test('task screens keep management sections collapsed until requested', async () => {
    await click('[data-nav="chores"]');
    await until(() => evaluate('document.body.dataset.view === "chores"'));
    assert.equal(await evaluate('[...document.querySelectorAll("[data-view=chores] details")].find(node=>node.querySelector("summary").textContent === "All chores").open'), false);
    assert.match(await evaluate('document.querySelector("[data-chore]").parentElement.textContent'), /Set the table/);
    await evaluate('[...document.querySelectorAll("[data-view=chores] details")].find(node=>node.querySelector("summary").textContent === "All chores").querySelector("summary").click()');
    assert.equal(await evaluate('[...document.querySelectorAll("[data-view=chores] details")].find(node=>node.querySelector("summary").textContent === "All chores").open'), true);
    await click('[data-nav="routines"]');
    await until(() => evaluate('document.body.dataset.view === "routines"'));
    assert.equal(await evaluate('[...document.querySelectorAll("[data-view=routines] details")].find(node=>node.querySelector("summary").textContent === "All routines").open'), false);
    assert.match(await evaluate('document.querySelector("[data-routine]").parentElement.textContent'), /Read together/);
  });

  await t.test('device palette picker applies all themes, preserves dark mode, and restores household default', async () => {
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    await click('[data-nav="calendar"]');
    await click('#appearance-menu-button');
    assert.equal(await evaluate('document.body.dataset.view'), 'calendar', 'Opening the palette must not navigate away from Calendar');
    assert.equal(await evaluate('document.querySelector("#appearance-dialog").open'), true);
    assert.equal(await evaluate('document.querySelector("#theme-household-default").getAttribute("aria-pressed")'), 'true');
    const cardDesign = await evaluate('(()=>{const card=document.querySelector("[data-device-theme=green]"),circles=[...card.querySelectorAll(".palette-preview i")].map(node=>node.getBoundingClientRect()),layers=[...card.querySelectorAll(".palette-preview i")].map(node=>Number(getComputedStyle(node).zIndex)),style=getComputedStyle(card);return {background:style.backgroundColor,radius:style.borderRadius,overlapOne:circles[0].right>circles[1].left,overlapTwo:circles[1].right>circles[2].left,layers}})()');
    assert.equal(cardDesign.background, 'rgb(234, 241, 236)'); assert.equal(cardDesign.radius, '13px');
    assert.equal(cardDesign.overlapOne, true); assert.equal(cardDesign.overlapTwo, true);
    assert.deepEqual(cardDesign.layers, [0, 1, 2]);
    const lightAccents = {};
    const themes = ['green', 'slate', 'blue', 'warm', 'teal', 'purple', 'rose', 'ocean', 'forest', 'midnight', 'sunset', 'monochrome', 'lavender', 'coral', 'berry', 'sand', 'christmas', 'christmas-photo', 'halloween', 'valentine', 'thanksgiving'];
    assert.equal(await evaluate('document.querySelectorAll("[data-device-theme]").length'), themes.length);
    const roleContrast = async () => evaluate(`(()=>{const panel=document.createElement('section');panel.className='settings-panel';panel.innerHTML='<form class="settings-form"><label>Sample label<input value="Sample value"></label></form><span class="muted">Muted text</span><p class="form-status error">Sample error</p><p id="list-status" data-state="error">List error</p><p class="connection-status" data-state="stale">List is stale</p><button style="outline:3px solid var(--focus)">Focus</button>';document.body.append(panel);const rgb=value=>{const mixed=value.match(/color\\(srgb ([^)]+)\\)/),channels=(mixed?mixed[1]:value.match(/rgba?\\(([^)]+)\\)/)[1]).match(/[\\d.]+/g).slice(0,3).map(Number);return mixed?channels.map(channel=>channel*255):channels},luminance=value=>{const c=rgb(value).map(n=>n/255).map(n=>n<=.04045?n/12.92:((n+.055)/1.055)**2.4);return .2126*c[0]+.7152*c[1]+.0722*c[2]},contrast=(a,b)=>{const x=luminance(a),y=luminance(b);return (Math.max(x,y)+.05)/(Math.min(x,y)+.05)},surface=getComputedStyle(panel).backgroundColor,label=getComputedStyle(panel.querySelector('label')),input=getComputedStyle(panel.querySelector('input')),muted=getComputedStyle(panel.querySelector('.muted')),error=getComputedStyle(panel.querySelector('.form-status')),listError=getComputedStyle(panel.querySelector('#list-status')),stale=getComputedStyle(panel.querySelector('.connection-status')),focus=getComputedStyle(panel.querySelector('button'));const result={muted:contrast(muted.color,surface),label:contrast(label.color,surface),input:contrast(input.color,input.backgroundColor),error:contrast(error.color,error.backgroundColor),listError:contrast(listError.color,listError.backgroundColor),stale:contrast(stale.color,stale.backgroundColor),focus:contrast(focus.outlineColor,surface)};panel.remove();return result})()`);
    for (const theme of themes) {
      await click(`#appearance-tab-${theme.startsWith('christmas') || ['halloween', 'valentine', 'thanksgiving'].includes(theme) ? 'holidays' : 'colors'}`);
      await click(`[data-device-theme="${theme}"]`);
      const values = await evaluate(`(()=>{const root=getComputedStyle(document.documentElement),button=getComputedStyle(document.querySelector("#theme-toggle"));return {theme:document.body.dataset.theme,accent:root.getPropertyValue("--accent").trim(),muted:root.getPropertyValue("--muted").trim(),focus:getComputedStyle(document.querySelector("#today")).outlineColor,header:getComputedStyle(document.querySelector("header")).backgroundColor,preview:getComputedStyle(document.querySelector(".palette-${theme}")).backgroundColor,device:localStorage.getItem("family-hub-device-theme")}})()`);
      assert.equal(values.theme, theme); assert.equal(values.device, theme);
      assert.ok(values.accent && values.muted && values.focus && values.header && values.preview);
      const contrast = await roleContrast();
      assert.ok(contrast.muted >= 4.5, `${theme} muted text contrast: ${contrast.muted}`);
      assert.ok(contrast.label >= 4.5, `${theme} settings label contrast: ${contrast.label}`);
      assert.ok(contrast.input >= 4.5, `${theme} input text contrast: ${contrast.input}`);
      assert.ok(contrast.error >= 4.5, `${theme} settings error contrast: ${contrast.error}`);
      assert.ok(contrast.listError >= 4.5, `${theme} list error contrast: ${contrast.listError}`);
      assert.ok(contrast.stale >= 4.5, `${theme} stale-list contrast: ${contrast.stale}`);
      assert.ok(contrast.focus >= 3, `${theme} focus outline contrast: ${contrast.focus}`);
      lightAccents[theme] = values.accent;
    }
    assert.equal(new Set(Object.values(lightAccents)).size, themes.length);
    await click('#appearance-tab-colors');
    for (const width of [390, 760, 1024, 1440, 1920]) {
      await send('Emulation.setDeviceMetricsOverride', { width, height: 1000, deviceScaleFactor: 1, mobile: false });
      assert.equal(await evaluate('document.documentElement.scrollWidth > innerWidth'), false, `Appearance overflow at ${width}px`);
      assert.equal(await evaluate('getComputedStyle(document.querySelector("[data-device-theme=blue]")).display !== "none"'), true);
    }
    await click('#theme-toggle');
    assert.equal(await evaluate('document.body.classList.contains("display-dim")'), true);
    const darkAccents = {};
    for (const theme of themes) {
      await click(`#appearance-tab-${theme.startsWith('christmas') || ['halloween', 'valentine', 'thanksgiving'].includes(theme) ? 'holidays' : 'colors'}`);
      await click(`[data-device-theme="${theme}"]`);
      const dark = await evaluate(`(()=>{const root=getComputedStyle(document.documentElement),holder=document.createElement("div");holder.innerHTML='<div class="day today">Today</div><button class="event">Event</button><button class="agenda-event">Agenda</button>';document.body.append(holder);const rgb=value=>{const mixed=value.match(/color\\(srgb ([^)]+)\\)/),channels=(mixed?mixed[1]:value.match(/rgba?\\(([^)]+)\\)/)[1]).match(/[\\d.]+/g).slice(0,3).map(Number);return mixed?channels.map(channel=>channel*255):channels},luminance=value=>{const c=rgb(value).map(n=>n/255).map(n=>n<=.04045?n/12.92:((n+.055)/1.055)**2.4);return .2126*c[0]+.7152*c[1]+.0722*c[2]},contrast=(a,b)=>{const x=luminance(a),y=luminance(b);return (Math.max(x,y)+.05)/(Math.min(x,y)+.05)},event=getComputedStyle(holder.querySelector('.event')),agenda=getComputedStyle(holder.querySelector('.agenda-event')),today=getComputedStyle(holder.querySelector('.day.today')),palette=document.querySelector('[data-device-theme="${theme}"]'),paletteStyle=getComputedStyle(palette),paletteDots=[...palette.querySelectorAll('.palette-preview i')].map(node=>getComputedStyle(node).backgroundColor),result={theme:document.body.dataset.theme,accent:root.getPropertyValue('--accent').trim(),muted:getComputedStyle(document.querySelector('.muted')).color,header:getComputedStyle(document.querySelector('header')).backgroundColor,primary:getComputedStyle(document.querySelector('.primary')).backgroundColor,focus:getComputedStyle(document.querySelector('#today')).outlineColor,backdrop:getComputedStyle(document.querySelector('dialog')).boxShadow,eventContrast:contrast(event.color,event.backgroundColor),eventColor:event.color,eventBackground:event.backgroundColor,agendaContrast:contrast(agenda.color,agenda.backgroundColor),todayContrast:contrast(today.color,today.backgroundColor),paletteBackgroundLuminance:luminance(paletteStyle.backgroundColor),paletteTextContrast:contrast(paletteStyle.color,paletteStyle.backgroundColor),paletteFirstDot:paletteDots[0]};holder.remove();return result})()`);
      assert.equal(dark.theme, theme); assert.ok(dark.accent && dark.muted && dark.header && dark.primary && dark.focus && dark.backdrop);
      assert.ok(dark.eventContrast >= 4.5, `${theme} event text contrast: ${dark.eventContrast} (${dark.eventColor} on ${dark.eventBackground})`);
      assert.ok(dark.agendaContrast >= 4.5, `${theme} agenda text contrast: ${dark.agendaContrast}`);
      assert.ok(dark.todayContrast >= 4.5, `${theme} today text contrast: ${dark.todayContrast}`);
      assert.ok(dark.paletteBackgroundLuminance < 0.08, `${theme} palette card should preview dark colors: ${dark.paletteBackgroundLuminance}`);
      assert.ok(dark.paletteTextContrast >= 4.5, `${theme} dark palette label contrast: ${dark.paletteTextContrast}`);
      const contrast = await roleContrast();
      assert.ok(contrast.muted >= 4.5, `${theme} dark muted text contrast: ${contrast.muted}`);
      assert.ok(contrast.label >= 4.5, `${theme} dark settings label contrast: ${contrast.label}`);
      assert.ok(contrast.input >= 4.5, `${theme} dark input text contrast: ${contrast.input}`);
      assert.ok(contrast.error >= 4.5, `${theme} dark settings error contrast: ${contrast.error}`);
      assert.ok(contrast.listError >= 4.5, `${theme} dark list error contrast: ${contrast.listError}`);
      assert.ok(contrast.stale >= 4.5, `${theme} dark stale-list contrast: ${contrast.stale}`);
      assert.ok(contrast.focus >= 3, `${theme} dark focus outline contrast: ${contrast.focus}`);
      darkAccents[theme] = dark.accent;
    }
    assert.equal(new Set(Object.values(darkAccents)).size, themes.length, 'dark accents retain each palette color');
    for (const width of [390, 1440]) {
      await send('Emulation.setDeviceMetricsOverride', { width, height: 1000, deviceScaleFactor: 1, mobile: false });
      assert.equal(await evaluate('document.documentElement.scrollWidth > innerWidth'), false, `dark calendar overflow at ${width}px`);
    }
    await click('#theme-household-default');
    assert.equal(await evaluate('document.body.dataset.theme'), 'green');
    assert.equal(await evaluate('localStorage.getItem("family-hub-device-theme")'), null);
    assert.equal(await evaluate('document.body.classList.contains("display-dim")'), true);
    await click('#appearance-close');
    assert.equal(await evaluate('document.querySelector("#appearance-dialog").open'), false);
    await click('#theme-toggle');
    assert.equal(await evaluate('document.body.classList.contains("display-dim")'), false);
    assert.deepEqual(exceptions, []);
  });
  await t.test('holiday themes are manual choices with persistent matching ornaments', async () => {
    await click('[data-nav="calendar"]');
    assert.equal(await evaluate('document.documentElement.hasAttribute("data-holiday")'), false, 'Household default never activates a holiday by date');
    let snowflakeBanner;
    assert.equal(await evaluate('document.querySelector("[data-device-theme=christmas-grinch]")'), null);
    for (const holiday of ['christmas', 'christmas-photo', 'halloween', 'valentine', 'thanksgiving']) {
      await click('#appearance-menu-button');
      await click('#appearance-tab-holidays');
      assert.equal(await evaluate('document.querySelector("#appearance-dialog").open'), true, 'Changing tabs must not close Appearance');
      assert.equal(await evaluate('document.querySelector("#device-theme-options").hidden'), true);
      assert.equal(await evaluate('document.querySelector("#holiday-theme-options").hidden'), false);
      assert.equal(await evaluate('document.querySelectorAll("#holiday-theme-options [data-device-theme]").length'), 5);
      await screenshot(`holiday-picker-${holiday}`);
      await click(`[data-device-theme="${holiday}"]`);
      await click('#appearance-close');
      assert.equal(await evaluate('document.documentElement.dataset.holiday'), holiday.startsWith('christmas') ? 'christmas' : holiday);
      assert.equal(await evaluate('document.documentElement.dataset.holidayVariant'), holiday);
      assert.equal(await evaluate('document.querySelector("#holiday-ornament").getAttribute("aria-hidden")'), 'true');
      assert.equal(await evaluate('[...document.querySelectorAll("#holiday-ornament svg")].filter(svg=>getComputedStyle(svg).display!=="none").length'), 1);
      assert.equal(await evaluate('getComputedStyle(document.querySelector(".holiday-frame-top")).backgroundImage.includes("data:image/svg+xml")'), true);
      assert.equal(await evaluate('document.querySelector(".holiday-frame").getAttribute("aria-hidden")'), 'true');
      assert.equal(await evaluate('getComputedStyle(document.querySelector(".holiday-frame")).pointerEvents'), 'none');
      const materials = await evaluate('(()=>{const body=getComputedStyle(document.body),card=getComputedStyle(document.querySelector(".calendar"));return {wallpaper:body.backgroundImage,backdrop:body.backgroundColor,panel:card.backgroundColor,panelImage:card.backgroundImage,border:card.borderStyle}})()');
      assert.ok(materials.wallpaper.includes(holiday === 'christmas-photo' ? '/christmas-ornaments.webp' : 'data:image/svg+xml'), `${holiday} has a local background`);
      const banner = await evaluate('getComputedStyle(document.querySelector(".holiday-frame-top")).backgroundImage');
      if (holiday === 'christmas') snowflakeBanner = banner;
      if (holiday === 'christmas-photo') {
        assert.notEqual(banner, snowflakeBanner, 'Ornaments must not reuse the Snowflakes banner');
        assert.deepEqual(await evaluate('(async()=>{const image=new Image();image.src="/christmas-ornaments.webp";await image.decode();return {width:image.naturalWidth,height:image.naturalHeight}})()'), { width: 720, height: 720 });
      }
      assert.notEqual(materials.backdrop, materials.panel, `${holiday} panels stand apart from the wallpaper`);
      assert.equal(materials.panelImage, 'none', 'Patterns must not appear behind event text');
      assert.equal(materials.border, 'solid');
      const settingsWallpaper = await evaluate('(()=>{const previous=document.body.dataset.view;document.body.dataset.view="settings";const image=getComputedStyle(document.body).backgroundImage;document.body.dataset.view=previous;return image})()');
      assert.equal(settingsWallpaper, 'none', 'Settings must keep its quiet background');
      for (const id of ['appearance-menu-button', 'theme-toggle', 'menu-button']) {
        assert.equal(await evaluate(`getComputedStyle(document.querySelector("#${id}")).color`), 'rgb(233, 221, 197)', `${holiday} ${id} stays legible against the dark rail`);
      }
      for (const width of [390, 1440]) {
        await send('Emulation.setDeviceMetricsOverride', { width, height: 1000, deviceScaleFactor: 1, mobile: false });
        assert.equal(await evaluate('document.documentElement.scrollWidth > innerWidth'), false);
        const overlap = await evaluate('(()=>{const ornament=document.querySelector("#holiday-ornament").getBoundingClientRect(),actions=document.querySelector(".month-actions").getBoundingClientRect();return ornament.right>actions.left&&ornament.left<actions.right&&ornament.bottom>actions.top&&ornament.top<actions.bottom})()');
        assert.equal(overlap, false, `${holiday} must not overlap month controls at ${width}px`);
        const frameClear = await evaluate('(()=>{const frame=document.querySelector(".holiday-frame-top").getBoundingClientRect(),title=document.querySelector(".calendar .section-head").getBoundingClientRect();return frame.bottom<=title.top+2})()');
        assert.equal(frameClear, true, `${holiday} artwork must stay above the calendar controls`);
        await screenshot(`holiday-${holiday}-${width}`);
      }
      await click('#theme-toggle');
      assert.equal(await evaluate(`getComputedStyle(document.body).backgroundImage.includes(${JSON.stringify(holiday === 'christmas-photo' ? '/christmas-ornaments.webp' : 'data:image/svg+xml')})`), true, 'Dark mode retains the selected holiday background');
      await screenshot(`holiday-${holiday}-dark`);
      await click('#theme-toggle');
    }
    assert.equal(await evaluate('localStorage.getItem("family-hub-device-theme")'), 'thanksgiving');
    await click('#appearance-menu-button');
    await evaluate('document.querySelector("#appearance-tab-holidays").focus();document.activeElement.dispatchEvent(new KeyboardEvent("keydown",{key:"ArrowLeft",bubbles:true}))');
    assert.equal(await evaluate('document.activeElement.id'), 'appearance-tab-colors');
    assert.equal(await evaluate('document.querySelector("#appearance-tab-colors").getAttribute("aria-selected")'), 'true');
    assert.equal(await evaluate('document.querySelector("#holiday-theme-options").hidden'), true);
    await click('[data-device-theme="green"]');
    await until(() => evaluate('!document.documentElement.hasAttribute("data-holiday")'));
    assert.equal(await evaluate('getComputedStyle(document.querySelector("#holiday-ornament")).display'), 'none');
    await click('#theme-household-default');
    await click('#appearance-close');
  });
  await t.test('Home editing is inline, saves preferences, cancels drafts, and wraps forecasts', async () => {
    displayMode = false;
    await send('Emulation.setVirtualTimePolicy', { policy: 'pauseIfNetworkFetchesPending', budget: 60000 });
    await send('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/?layout-admin=1` });
    await until(() => evaluate('document.body?.classList.contains("is-adult") && document.body.dataset.view==="home"')).catch(async error => { throw new Error(`${error.message}: ${exceptions.join('; ')} ${await evaluate('document.body?.innerText.slice(0,250)')}`); });
    assert.equal(await evaluate('!!document.querySelector("#app>header #home-edit-layout")'), true);
    assert.equal(await evaluate('document.querySelector("#home-toolbar")'), null);
    assert.equal(await evaluate('document.querySelectorAll(".widget-settings-toggle").length'), 0);
    const beforeEdit = await evaluate('(()=>{const box=node=>{const r=node.getBoundingClientRect();return {top:r.top,left:r.left,width:r.width,height:r.height}};return {pageY:scrollY,header:box(document.querySelector("#app>header")),calendar:box(document.querySelector(".dashboard-grid>.calendar")),chores:box(document.querySelector("[data-grid-widget=chores]")),title:box(document.querySelector("#month-title"))}})()');
    await screenshot('home-view-stable');
    await click('#home-edit-layout');
    await until(() => evaluate('!!document.querySelector(".dashboard-grid .widget-settings-toggle")'));
    const duringEdit = await evaluate('(()=>{const box=node=>{const r=node.getBoundingClientRect();return {top:r.top,left:r.left,width:r.width,height:r.height}};return {pageY:scrollY,header:box(document.querySelector("#app>header")),calendar:box(document.querySelector(".dashboard-grid>.calendar")),chores:box(document.querySelector("[data-grid-widget=chores]")),title:box(document.querySelector("#month-title"))}})()');
    for (const key of ['header', 'calendar', 'chores', 'title']) for (const axis of ['top', 'left', 'width', 'height']) assert.ok(Math.abs(beforeEdit[key][axis]-duringEdit[key][axis])<=1, `Edit mode moved ${key}.${axis}: ${beforeEdit[key][axis]} → ${duringEdit[key][axis]}`);
    assert.equal(duringEdit.pageY, beforeEdit.pageY);
    await screenshot('home-edit-stable');
    assert.equal(await evaluate('document.querySelectorAll("dialog[open]").length'), 0);
    assert.equal(await evaluate('document.querySelectorAll("#app .dashboard-grid>.card.visual-grid-tile").length'), 5, 'Edit the actual Home widgets, not a second canvas');
    await click('[data-widget="calendar"] .widget-settings-toggle');
    assert.equal(await evaluate('!!document.querySelector("body>.widget-settings-popover:not([hidden]) .widget-settings-fields")'), true);
    assert.equal(await evaluate('document.querySelector(".calendar .widget-settings-toggle").getAttribute("aria-expanded")'), 'true');
    assert.equal(await evaluate('(()=>{const panel=document.querySelector(".widget-settings-popover"),rect=panel.getBoundingClientRect();return rect.left>=0&&rect.right<=innerWidth&&rect.top>=0&&rect.bottom<=innerHeight})()'), true);
    const settingsStart = await evaluate('(()=>{const r=document.querySelector(".widget-settings-heading").getBoundingClientRect();return {x:r.left+40,y:r.top+16,panelX:document.querySelector(".widget-settings-popover").getBoundingClientRect().left}})()');
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: settingsStart.x, y: settingsStart.y, button: 'left', clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: settingsStart.x - 80, y: settingsStart.y + 30, button: 'left', buttons: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: settingsStart.x - 80, y: settingsStart.y + 30, button: 'left', clickCount: 1 });
    const settingsMoved = await evaluate('document.querySelector(".widget-settings-popover").getBoundingClientRect().left');
    assert.ok(settingsMoved < settingsStart.panelX - 40, 'Dragging the heading moves settings away from the widget');
    await evaluate('document.querySelector(".widget-settings-heading").dispatchEvent(new KeyboardEvent("keydown",{key:"ArrowRight",bubbles:true}))');
    assert.equal(await evaluate('document.querySelector(".widget-settings-popover").getBoundingClientRect().left'), settingsMoved + 10);
    await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 600, deviceScaleFactor: 1, mobile: false });
    await until(() => evaluate('(()=>{const p=document.querySelector(".widget-settings-popover").getBoundingClientRect(),nav=document.querySelector("#app>nav").getBoundingClientRect();return p.left>=12&&p.right<=innerWidth-12&&p.top>=12&&p.bottom<=nav.top-12})()'));
    await evaluate('document.querySelector(".widget-settings-heading").dispatchEvent(new KeyboardEvent("keydown",{key:"ArrowLeft",shiftKey:true,bubbles:true}))');
    assert.ok(await evaluate('document.querySelector(".widget-settings-popover").getBoundingClientRect().left>=12'));
    await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
    await evaluate('document.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}))');
    assert.equal(await evaluate('document.activeElement===document.querySelector(".calendar .widget-settings-toggle")'), true);
    assert.equal(await evaluate('document.querySelector(".widget-settings-popover").hidden'), true);
    await click('[data-widget="calendar"] .widget-settings-toggle');
    await evaluate('document.body.click()');
    assert.equal(await evaluate('document.querySelector(".widget-settings-popover").hidden'), true);
    assert.equal(await evaluate('(()=>{const cog=document.querySelector(".calendar .widget-settings-toggle"),drag=document.querySelector(".calendar .grid-move-handle");return !!(cog.compareDocumentPosition(drag)&Node.DOCUMENT_POSITION_FOLLOWING)})()'), true);
    assert.equal(await evaluate('document.querySelectorAll("[data-widget-eye]").length'), 4, 'Calendar cannot be hidden');
    const localBeforeCancel = await evaluate('localStorage.getItem("family-hub-dashboard-layout")');
    await click('[data-widget-eye="routines"]');
    assert.equal(await evaluate('document.querySelector("[data-widget-eye=routines]").getAttribute("aria-checked")'), 'false');
    assert.notEqual(await evaluate('getComputedStyle(document.querySelector("[data-grid-widget=routines]")).display'), 'none');
    await click('[data-widget="routines"] .widget-settings-toggle');
    assert.equal(await evaluate('getComputedStyle(document.querySelector(".widget-settings-popover")).opacity'), '1', 'Hidden widgets must not fade their settings');
    assert.equal(await evaluate('document.querySelector(".widget-settings-popover [data-widget-visible=routines]").checked'), false);
    await screenshot('home-hidden-widget-popover');
    await evaluate('document.querySelector(".grid-move-handle").dispatchEvent(new KeyboardEvent("keydown",{key:"ArrowRight",bubbles:true}))');
    await click('#home-cancel-layout');
    await until(() => evaluate('!document.querySelector("#remote-dashboard-layout")'));
    assert.equal(await evaluate('localStorage.getItem("family-hub-dashboard-layout")'), localBeforeCancel);
    assert.equal(await evaluate('document.querySelectorAll(".widget-settings-toggle").length'), 0);
    assert.equal(await evaluate('document.querySelectorAll(".widget-settings-popover").length'), 0);
    await click('#home-edit-layout');
    await until(() => evaluate('document.querySelector("#home-save-layout").disabled===false'));
    await click('#home-layout-options-toggle');
    assert.equal(await evaluate('getComputedStyle(document.querySelector("#home-layout-tools")).position'), 'fixed');
    await evaluate('document.querySelector(".home-layout-workspace .inline-display-settings").open=true');
    await evaluate(`(()=>{
      const panel=document.querySelector('#remote-dashboard-layout');
      for(const [name,value] of Object.entries({density:'comfortable',text:'extra-large',width:'wide'})){
        const control=panel.querySelector('[name="'+name+'"]');control.value=value;control.dispatchEvent(new Event('change',{bubbles:true}));
      }
    })()`);
    await click('[data-widget-eye="routines"]');
    await click('[data-nav="calendar"]');
    assert.equal(await evaluate('document.body.dataset.view'), 'home', 'Rejecting discard keeps the inline draft on Home');
    await click('#home-save-layout');
    await until(() => evaluate('!document.body.hasAttribute("data-home-editing")'));
    assert.equal(await evaluate('getComputedStyle(document.querySelector(\'[data-grid-widget="routines"]\')).display'), 'none');
    assert.equal(await evaluate('getComputedStyle(document.documentElement).fontSize'), '20px');
    assert.equal(await evaluate('JSON.parse(localStorage.getItem("family-hub-dashboard-layout")).cards.routines'), false);
    assert.equal(await evaluate('document.querySelector("[data-grid-widget=chores]").style.gridRowStart'), '1', 'Hidden and unavailable widgets must not leave empty rows above visible chores');
    assert.equal(await evaluate('JSON.parse(localStorage.getItem("family-hub-dashboard-layout")).grid.find(item=>item.id==="chores").y'), 6, 'Viewing compaction must not overwrite saved edit positions');
    await screenshot('home-hidden-widget-compaction');
    await click('[data-nav="routines"]');
    assert.notEqual(await evaluate('getComputedStyle(document.querySelector(\'aside [data-view="routines"]\')).display'), 'none');
    await click('[data-nav="home"]');
    await send('Emulation.setVirtualTimePolicy', { policy: 'advance' });
    await evaluate('window.dashboardBeforeReload=true');
    await send('Page.reload');
    await until(async () => {
      try {
        return await evaluate('!window.dashboardBeforeReload && !!document.querySelector("#appearance-tab-dashboard") && document.querySelector("#app")?.hidden===false && document.body?.dataset.view==="home"');
      } catch (error) {
        if (/target navigated|context.*destroyed/i.test(error.message)) return false;
        throw error;
      }
    });
    assert.equal(await evaluate('document.documentElement.dataset.dashboardText'), 'extra-large');
    await click('#home-edit-layout');
    await until(() => evaluate('!!document.querySelector("[data-widget-restore=routines]")'));
    await click('#home-layout-options-toggle');
    assert.equal(await evaluate('document.querySelector("[data-widget-restore=routines]").getAttribute("aria-checked")'), 'false');
    await click('[data-widget-restore="routines"]');
    await click('#home-save-layout');
    await until(() => evaluate('!document.body.hasAttribute("data-home-editing")'));
    assert.notEqual(await evaluate('getComputedStyle(document.querySelector("[data-grid-widget=routines]")).display'), 'none', 'The eye can restore an existing hidden widget');
    for (const count of [3, 5, 7]) {
      dashboardWeather = {
        place: 'Sample city', windUnit: 'mph', show: { current: true, feels: true, precip: true, wind: true, humidity: true },
        current: { temperature: 70, feelsLike: 69 },
        days: Array.from({ length: count }, (_, index) => ({ label: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][index], condition: 'clear', high: 72, low: 50, precip: 10, wind: 5, humidity: 60 })),
      };
      emitEvent('dashboard');
      await until(() => evaluate(`document.querySelectorAll(".weather-day").length===${count}`));
      for (const layout of ['compact', 'expanded']) {
        await click('#home-edit-layout');
        await until(() => evaluate('!!document.querySelector("#weather-card .widget-settings-toggle")'));
        await click('[data-widget="weather"] .widget-settings-toggle');
        await evaluate(`(()=>{const control=document.querySelector('.widget-settings-popover [name=forecast]');control.value=${JSON.stringify(layout)};control.dispatchEvent(new Event('change',{bubbles:true}))})()`);
        await click('#home-save-layout');
        await until(() => evaluate('!document.body.hasAttribute("data-home-editing")'));
        for (const width of [390, 1024, 1440, 1920]) {
          await send('Emulation.setDeviceMetricsOverride', { width, height: 1000, deviceScaleFactor: 1, mobile: false });
          assert.equal(await evaluate('document.documentElement.scrollWidth > innerWidth'), false, `${layout} ${count}-day forecast overflows at ${width}`);
          assert.equal(await evaluate('(()=>{const card=document.querySelector("#weather-card");return card.scrollWidth>card.clientWidth})()'), false);
          if (layout === 'expanded' && width >= 1440) {
            assert.ok(await evaluate('getComputedStyle(document.querySelector("#weather-days")).gridTemplateColumns.split(" ").length >= 2'), 'Expanded desktop forecast uses multiple columns');
          }
          await screenshot(`dashboard-${layout}-${count}-${width}`);
        }
      }
    }
    await click('#home-edit-layout');
    await until(() => evaluate('!!document.querySelector("#remote-dashboard-layout")'));
    await evaluate('document.querySelector("#remote-dashboard-layout button").click()');
    await click('#home-save-layout');
    await until(() => evaluate('!document.body.hasAttribute("data-home-editing")'));
    assert.equal(await evaluate('document.documentElement.dataset.dashboardText'), 'standard');
    assert.equal(await evaluate('document.documentElement.dataset.dashboardHideRoutines'), 'false');
    await click('#home-edit-layout');
    await until(() => evaluate('document.querySelector("#home-save-layout").disabled===false'));
    await evaluate(`(()=>{
      const original=Storage.prototype.setItem;
      Storage.prototype.setItem=()=>{throw new Error('Storage blocked')};
      document.querySelector('#home-save-layout').click();
      Storage.prototype.setItem=original;
    })()`);
    assert.match(await evaluate('document.querySelector("#home-layout-status").textContent'), /could not be saved/);
    await click('#home-cancel-layout');
    dashboardWeather = null;
    emitEvent('dashboard');
    await until(() => evaluate('document.querySelector("#weather-card").hidden'));
  });
  await t.test('Home and full Calendar stay separate, with quiet inline editing in holiday themes', async () => {
    const geometry = () => evaluate('(()=>{const box=node=>{const r=node.getBoundingClientRect();return [r.left,r.top,r.width,r.height]};return {scroll:[scrollX,scrollY],header:box(document.querySelector("#app>header")),widgets:Object.fromEntries([...document.querySelectorAll(".dashboard-grid>[data-grid-widget]")].filter(node=>node.getBoundingClientRect().height>0).map(node=>[node.dataset.gridWidget,box(node)]))}})()');
    const assertStable = (before, after, label) => {
      assert.deepEqual(after.scroll, before.scroll, `${label}: page scroll changed`);
      assert.deepEqual(Object.keys(after.widgets), Object.keys(before.widgets), `${label}: toggling edit mode revealed or hid widgets`);
      for (const key of Object.keys(before.widgets)) before.widgets[key].forEach((value,index)=>assert.ok(Math.abs(value-after.widgets[key][index])<=1, `${label}: ${key} moved or resized`));
      before.header.forEach((value,index)=>assert.ok(Math.abs(value-after.header[index])<=1, `${label}: header moved or resized`));
    };
    await click('#home-edit-layout');
    await until(() => evaluate('document.querySelector("#home-save-layout")?.disabled===false'));
    await evaluate('document.querySelector(".visual-grid-tile[data-widget=calendar] .grid-resize-bottom-right").dispatchEvent(new KeyboardEvent("keydown",{key:"ArrowDown",bubbles:true}))');
    await click('#home-save-layout');
    await until(() => evaluate('!document.body.hasAttribute("data-home-editing")'));
    assert.equal(await evaluate('JSON.parse(localStorage.getItem("family-hub-dashboard-layout")).grid.length'), 5);
    assert.equal(await evaluate('document.querySelectorAll("#app .dashboard-grid>[data-grid-widget]").length'), 5);
    await click('[data-nav="calendar"]');
    await until(() => evaluate('!document.documentElement.hasAttribute("data-dashboard-grid")'));
    assert.equal(await evaluate('!!document.querySelector(".layout>.calendar #month-grid")'), true);
    assert.equal(await evaluate('getComputedStyle(document.querySelector(".layout>aside")).display'), 'none');
    assert.equal(await evaluate('getComputedStyle(document.querySelector(".home-layout-actions")).display'), 'none');
    await click('[data-nav="routines"]');
    await until(() => evaluate('!document.documentElement.hasAttribute("data-dashboard-grid")'));
    assert.equal(await evaluate('!!document.querySelector("aside [data-view=routines] #routine-form")'), true);
    await click('[data-nav="home"]');
    await until(() => evaluate('document.documentElement.hasAttribute("data-dashboard-grid")'));
    for (const theme of ['christmas', 'christmas-photo', 'halloween', 'valentine', 'thanksgiving']) {
      await click('#appearance-menu-button');
      await click('#appearance-tab-holidays');
      await click(`[data-device-theme="${theme}"]`);
      await click('#appearance-close');
      for (const width of [390, 1440]) {
        await send('Emulation.setDeviceMetricsOverride', { width, height: 1000, deviceScaleFactor: 1, mobile: false });
        await evaluate('scrollTo(0,0)');
        // Wait for the viewport change to refit Home rows before taking the baseline.
        await evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
        const before = await geometry();
        await click('#home-edit-layout');
        await until(() => evaluate('!!document.querySelector(".dashboard-grid .widget-settings-toggle")'));
        assertStable(before, await geometry(), `${theme} ${width}px enter`);
        assert.equal(await evaluate('[...document.querySelectorAll(".dashboard-grid>.visual-grid-tile")].some(node=>getComputedStyle(node).overflowY==="auto"||getComputedStyle(node).overflowY==="scroll")'), false, 'Editing must not add widget scrollbars');
        await evaluate('document.querySelector("[data-widget=calendar] .widget-settings-toggle").scrollIntoView({block:"center"})');
        if (await evaluate('document.querySelector("[data-widget=calendar] .widget-settings-toggle").getAttribute("aria-expanded")!=="true"')) await click('[data-widget="calendar"] .widget-settings-toggle');
        assert.equal(await evaluate('document.documentElement.scrollWidth > innerWidth'), false);
        assert.equal(await evaluate('(()=>{const rect=document.querySelector(".widget-settings-popover").getBoundingClientRect();return rect.left>=0&&rect.right<=innerWidth&&rect.top>=0&&rect.bottom<=innerHeight})()'), true);
        assert.equal(await evaluate('(()=>{const a=document.querySelector("[data-widget=calendar] .widget-settings-toggle").getBoundingClientRect(),p=document.querySelector(".widget-settings-popover").getBoundingClientRect(),bottom=innerHeight-(innerWidth<=760?document.querySelector("#app>nav").getBoundingClientRect().height:0)-12;return bottom-a.bottom>=a.top-12?p.top>=a.bottom:p.bottom<=a.top})()'), true, 'Settings choose the side with more viewport space');
        assert.equal(await evaluate('document.querySelectorAll("dialog[open]").length'), 0);
        const quiet = await evaluate('(()=>{const button=document.querySelector(".dashboard-grid .widget-settings-toggle"),style=getComputedStyle(button),icon=button.querySelector("svg").getBoundingClientRect();return {background:style.backgroundColor,border:style.borderTopWidth,icon:icon.width}})()');
        assert.equal(quiet.background, 'rgba(0, 0, 0, 0)');
        assert.equal(quiet.border, '0px');
        assert.ok(quiet.icon <= 20);
        assert.equal(await evaluate('(()=>{const card=document.querySelector(".dashboard-grid>.calendar").getBoundingClientRect(),bar=document.querySelector(".dashboard-grid>.calendar .widget-edit-toolbar").getBoundingClientRect();return bar.top-card.top<=6&&card.right-bar.right<=28})()'), true, 'Widget tools stay in the upper-right corner');
        const modeControl = await evaluate('(()=>{const style=getComputedStyle(document.querySelector("#theme-toggle"));return {border:style.borderTopWidth,radius:style.borderRadius}})()');
        assert.deepEqual(modeControl, { border: '0px', radius: '0px' });
        if (width === 1440) {
          assert.equal(await evaluate('(()=>{const grid=document.querySelector("#month-grid"),height=parseFloat(getComputedStyle(grid).gridTemplateRows.split(" ")[0]);return [...grid.children].some(day=>day.getBoundingClientRect().height>height+1)})()'), false, 'Calendar day cells must not overlap adjacent rows after resizing');
        }
        assert.equal(await evaluate('(()=>{const buttons=[...document.querySelectorAll(".dashboard-grid>.calendar .widget-edit-toolbar button")].map(node=>node.getBoundingClientRect());return buttons[0].right>buttons[1].left})()'), false);
        assert.equal(await evaluate('(()=>{const save=document.querySelector("#home-save-layout").getBoundingClientRect(),cancel=document.querySelector("#home-cancel-layout").getBoundingClientRect();return save.right>cancel.left&&save.left<cancel.right&&save.bottom>cancel.top&&save.top<cancel.bottom})()'), false);
        await screenshot(`inline-home-${theme}-${width}`);
        if (theme === 'christmas' && width === 390) {
          const beforeOptions = await geometry();
          await click('#home-layout-options-toggle');
          assertStable(beforeOptions, await geometry(), 'Opening layout options');
          await evaluate('document.querySelector(".home-layout-workspace .inline-display-settings").open=true');
          assert.equal(await evaluate('document.documentElement.scrollWidth > innerWidth'), false);
          await screenshot('inline-home-display-settings-390');
          await evaluate('document.querySelector(".home-layout-workspace .inline-display-settings").open=false');
          await click('#home-layout-options-close');
        }
        const beforeCancel = await geometry();
        await click('#home-cancel-layout');
        await until(() => evaluate('!document.body.hasAttribute("data-home-editing")'));
        assertStable(beforeCancel, await geometry(), `${theme} ${width}px cancel`);
      }
    }
    await click('#appearance-menu-button');
    await click('#theme-household-default');
    await click('#appearance-close');
  });
  await t.test('planned meals are opt-in and show multiple escaped labels, empty days and stale status', async () => {
    mealPlan = { state: 'stale', days: [
      { date: '2026-10-25', meals: ['Soup', '<b>Salad</b>'] }, { date: '2026-10-26', meals: [] }, { date: '2026-10-27', meals: [], unavailable: true }
    ] };
    try {
      await click('[data-nav=calendar]');
      await click('[data-nav=home]');
      await until(() => evaluate('document.querySelectorAll("#meal-board .meal-day").length === 3'));
      assert.equal(await evaluate('document.querySelector("#meal-board").getClientRects().length'), 0);
      await click('#home-edit-layout');
      await until(() => evaluate('!!document.querySelector("[data-widget-restore=meals]")'));
      await click('#home-layout-options-toggle');
      await click('[data-widget-restore=meals]');
      await until(() => evaluate('document.querySelector("#meal-board").getClientRects().length > 0'));
      const rows = await evaluate('document.querySelector("#meal-board-list").textContent');
      assert.match(rows, /saved meals/i);
      assert.match(rows, /TodaySoup<b>Salad<\/b>/);
      assert.match(rows, /No meals planned/);
      assert.match(rows, /Meal data unavailable/);
      assert.equal(await evaluate('!!document.querySelector("#meal-board b")'), false);
    } finally {
      mealPlan = { state: 'unconfigured', days: [] };
      await evaluate('document.querySelector("#home-cancel-layout")?.click()');
      await click('[data-nav=home]');
      await until(() => evaluate('document.querySelector("#meal-board").hidden'));
    }
  });
  await t.test('remote editing waits for asynchronous token availability before freezing widget controls', async () => {
    household.tokenBoardEnabled = true;
    screens = [{ id: 3, device_name: 'Sample wall', viewport_width: 1280, viewport_height: 720, pixel_ratio: 1 }];
    await click('#menu-button');
    await tab('screens');
    await until(() => evaluate('!!document.querySelector("[data-edit-screen-layout]")'));
    try {
      for (const state of ['balances', 'empty', 'failed']) {
        tokenPeople = state === 'balances' ? [{ id: 2, name: 'Sample child', total: '1.00', available: '1.00', availableQuarters: 4 }] : [];
        failTokensLoad = state === 'failed';
        let release;
        holdTokens = new Promise(resolve => { release = resolve; });
        try {
          const readsBefore = editorTokenReads, streamsBefore = editorStreams;
          await click('[data-edit-screen-layout]');
          await until(() => editorTokenReads > readsBefore);
          // Live updates must connect while Home's balance request is still pending.
          await until(() => editorStreams > streamsBefore);
          // Give a premature readiness signal time to enable Save before checking it.
          await new Promise(resolve => setTimeout(resolve, 300));
          assert.equal(await evaluate('document.querySelector("[data-remote-layout-save]").disabled'), true, 'Do not enable editing while Home widgets are still loading');
        } finally { holdTokens = undefined; release(); }
        await until(() => evaluate('document.querySelector("#remote-dashboard-layout select")?.disabled===false'));
        const tokens = await editorEvaluate('(()=>{const node=document.querySelector("#token-board");return {hidden:node.hidden,omitted:node.dataset.editorOmitted,display:getComputedStyle(node).display,rows:node.querySelectorAll(".token-board-row").length}})()');
        const unavailable = state !== 'balances';
        assert.equal(tokens.hidden, unavailable);
        assert.equal(tokens.omitted, String(unavailable));
        assert.equal(tokens.display === 'none', unavailable);
        assert.equal(tokens.rows, unavailable ? 0 : 1);
        assert.equal(await evaluate('document.querySelector("[data-widget-restore=tokens]").disabled'), unavailable, 'Loaded balances must be available for editing');
        if (!unavailable) {
          await editorClick('[data-widget=tokens] .widget-settings-toggle');
          await evaluate('(()=>{const height=document.querySelector(".widget-settings-popover [data-grid-size=h]");height.value="3";height.dispatchEvent(new Event("change",{bubbles:true}))})()');
          assert.equal(await editorEvaluate('document.querySelector("[data-widget=tokens]").dataset.position.split(",")[3]'), '3', 'Loaded token balances can be resized, not only displayed');
        }
        assert.equal(savedScreenLayout, null, 'Loading balances never saves a layout');
        await click('.screen-layout-workspace [aria-label="Cancel layout changes"]');
      }
    } finally {
      // Restore shared test state and close any open editor so a failure cannot leak into later tests.
      tokenPeople = []; failTokensLoad = false; household.tokenBoardEnabled = false;
      await evaluate('document.querySelector(\'.screen-layout-workspace [aria-label="Cancel layout changes"]\')?.click()');
      await click('[data-nav=home]');
    }
  });
  await t.test('remote calendar samples keep themed ornaments bounded and calendar dates visible', async () => {
    screens = [{ id: 3, device_name: 'Sample wall', viewport_width: 1280, viewport_height: 720, pixel_ratio: 1 }];
    dashboardWeather = { place: 'Sample city', show: {}, days: Array.from({length:5},(_,index)=>({label:['Mon','Tue','Wed','Thu','Fri'][index],condition:'clear',high:72,low:50})) };
    for (const theme of ['christmas', 'christmas-photo', 'halloween', 'valentine', 'thanksgiving']) {
      await click('#appearance-menu-button');
      await click('#appearance-tab-holidays');
      await click(`[data-device-theme="${theme}"]`);
      await click('#appearance-close');
      await click('#menu-button');
      await until(() => evaluate('!!document.querySelector("#settings-tab-screens")'));
      await tab('screens');
      await until(() => evaluate('!!document.querySelector("[data-edit-screen-layout]")'));
      await click('[data-edit-screen-layout]');
      await until(() => evaluate('document.querySelector("#remote-dashboard-layout select")?.disabled===false'));
      for (const width of [390, 1440]) {
        await send('Emulation.setDeviceMetricsOverride', { width, height: 1000, deviceScaleFactor: 1, mobile: false });
        const calendar = await editorEvaluate(`(()=>{
          const card=document.querySelector('[data-widget=calendar]'),ornament=card.querySelector('.holiday-heading [aria-hidden=true]'),grid=card.querySelector('.month-grid'),ids=[...document.querySelectorAll('[id]')].map(node=>node.id);
          return {ornaments:[...ornament.querySelectorAll('svg')].filter(node=>getComputedStyle(node).display!=='none').length,ornamentHeight:ornament.offsetHeight,gridHeight:grid.offsetHeight,cardHeight:card.offsetHeight,days:grid.children.length,frame:getComputedStyle(card.querySelector('.holiday-frame')).display,duplicateIds:ids.length!==new Set(ids).size};
        })()`);
        assert.equal(calendar.ornaments, 1, `${theme} ${width}px: show only the selected ornament`);
        assert.ok(calendar.ornamentHeight <= 42, `${theme} ${width}px: ornament must not stretch the heading`);
        assert.ok(calendar.gridHeight > calendar.cardHeight / 2, `${theme} ${width}px: dates must fill the calendar, not disappear below decorations`);
        assert.ok(calendar.days >= 28);
        assert.equal(calendar.frame, 'block');
        assert.equal(calendar.duplicateIds, false, 'The isolated renderer must not duplicate identifiers');
        await editorEvaluate('document.querySelector("[data-widget=calendar]").scrollIntoView({block:"center"})');
        await screenshot(`remote-calendar-${theme}-${width}`);
      }
      await click('.screen-layout-workspace [aria-label="Cancel layout changes"]');
      await click('[data-nav=home]');
    }
    await click('#appearance-menu-button');
    await click('#theme-household-default');
    await click('#appearance-close');
  });
  await t.test('editable Home matches the registered renderer at half-screen, full-screen, and phone viewports', async () => {
    await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
    savedScreenLayout = null;
    screens = [{ id: 3, device_name: 'Sample wall', viewport_width: 960, viewport_height: 900, pixel_ratio: 1 }];
    for (const theme of ['green', 'christmas-photo', 'halloween']) {
      await click('#appearance-menu-button');
      await click(theme === 'green' ? '#appearance-tab-colors' : '#appearance-tab-holidays');
      await click(`[data-device-theme="${theme}"]`);
      await click('#appearance-close');
      await click('#menu-button');
      await tab('screens');
      await until(() => evaluate('!!document.querySelector("[data-edit-screen-layout]")'));
      await click('[data-edit-screen-layout]');
      await until(() => evaluate('document.querySelector("#remote-dashboard-layout select")?.disabled===false'));
      for (const [width, height] of [[960, 900], [2560, 1281], [640, 900]]) {
        Object.assign(screens[0], { viewport_width: width, viewport_height: height });
        emitEvent('layout');
        await until(() => evaluate(`(()=>{
          const frames=[document.querySelector('iframe[data-preview-screen]'),document.querySelector('.dashboard-editor-frame')];
          return frames.every(frame=>frame?.contentWindow?.innerWidth===${width} && frame?.contentWindow?.innerHeight===${height} && frame.contentDocument?.body?.dataset.view==='home' && frame.contentDocument.querySelectorAll('.weather-day').length===5);
        })()`));
        await evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
        const comparison = await evaluate(`(()=>{
          function describe(frame) {
            const doc=frame.contentDocument,win=frame.contentWindow,box=node=>{const r=node.getBoundingClientRect();return [r.left+win.scrollX,r.top+win.scrollY,r.width,r.height]};
            const widgets=Object.fromEntries([...doc.querySelectorAll('.dashboard-grid>[data-grid-widget]')].filter(node=>node.getBoundingClientRect().height>0).map(node=>[node.dataset.gridWidget,box(node)]));
            return {widgets,grid:box(doc.querySelector('.dashboard-grid')),wallpaper:win.getComputedStyle(doc.body).backgroundImage,weather:doc.querySelector('#weather-days').textContent,month:doc.querySelector('#month-title').textContent};
          }
          return {registered:describe(document.querySelector('iframe[data-preview-screen]')),editor:describe(document.querySelector('.dashboard-editor-frame'))};
        })()`);
        assert.deepEqual(Object.keys(comparison.editor.widgets), Object.keys(comparison.registered.widgets), `${theme} ${width}: same available widgets`);
        for (const [id, rect] of Object.entries(comparison.registered.widgets)) rect.forEach((value, axis) => assert.ok(Math.abs(value - comparison.editor.widgets[id][axis]) <= 1, `${theme} ${width}: ${id} bounds differ on axis ${axis}: ${value} vs ${comparison.editor.widgets[id][axis]}`));
        comparison.registered.grid.forEach((value, axis) => assert.ok(Math.abs(value-comparison.editor.grid[axis])<=1, `${theme} ${width}: grid bounds differ`));
        assert.equal(comparison.editor.wallpaper, comparison.registered.wallpaper);
        assert.equal(comparison.editor.weather, comparison.registered.weather, 'Use current weather, not stale content from the admin page');
        assert.equal(comparison.editor.month, comparison.registered.month);
        if (width === 2560) {
          assert.ok(comparison.editor.grid[0] > 400 && comparison.editor.grid[2] < 1500, 'Balanced Home remains centered rather than stretching across 2560 pixels');
          await evaluate('(()=>{const input=document.querySelector("#remote-dashboard-layout [name=width]");input.value="wide";input.dispatchEvent(new Event("change",{bubbles:true}))})()');
          assert.ok(await editorEvaluate('document.querySelector(".dashboard-grid").getBoundingClientRect().width>2400'), 'Wide drafts use the same Home width preference');
          assert.equal(await evaluate('document.querySelector("iframe[data-preview-screen]").contentDocument.documentElement.dataset.dashboardWidth'), 'balanced', 'Draft width must not change the registered preview before Save');
          await evaluate('(()=>{const input=document.querySelector("#remote-dashboard-layout [name=width]");input.value="balanced";input.dispatchEvent(new Event("change",{bubbles:true}))})()');
        }
        await evaluate('document.querySelector(".dashboard-editor-frame").scrollIntoView({block:"center"})');
        await screenshot(`matched-home-${theme}-${width}`);
      }
      await click('.screen-layout-workspace [aria-label="Cancel layout changes"]');
      assert.equal(savedScreenLayout, null, 'Opening and comparing an editor never saves a layout');
      await click('[data-nav=home]');
    }
    await click('#appearance-menu-button');
    await click('#theme-household-default');
    await click('#appearance-close');
  });
  await t.test('a failed editable frame can be cancelled and retried without saving', async () => {
    await click('#menu-button');
    await tab('screens');
    await until(() => evaluate('!!document.querySelector("[data-edit-screen-layout]")'));
    failEditablePreview = true;
    await click('[data-edit-screen-layout]');
    await until(() => evaluate('document.querySelector(".screen-layout-workspace>[role=status]")?.textContent.includes("could not start")'));
    assert.equal(await evaluate('document.querySelector("[data-remote-layout-save]").disabled'), true);
    await click('.screen-layout-workspace [aria-label="Cancel layout changes"]');
    assert.equal(await evaluate('document.querySelectorAll(".dashboard-editor-frame").length'), 0);
    failEditablePreview = false;
    let release;
    holdEditablePreview = new Promise(resolve => { release = resolve; });
    try {
      const requestsBefore = editablePreviewRequests;
      await click('[data-edit-screen-layout]');
      await until(() => editablePreviewRequests > requestsBefore);
      assert.equal(await evaluate('document.querySelector(".screen-layout-workspace [aria-label=\'Cancel layout changes\']").disabled'), false);
      await click('.screen-layout-workspace [aria-label="Cancel layout changes"]');
      assert.equal(await evaluate('document.querySelectorAll(".dashboard-editor-frame").length'), 0, 'Cancel removes an unfinished frame without waiting for its network request');
    } finally { holdEditablePreview = undefined; release(); }
    await click('[data-edit-screen-layout]');
    await until(() => evaluate('document.querySelector("#remote-dashboard-layout select")?.disabled===false'));
    await click('.screen-layout-workspace [aria-label="Cancel layout changes"]');
    assert.equal(savedScreenLayout, null);
    assert.equal(await evaluate('document.querySelectorAll(".widget-settings-popover").length'), 0, 'Closing the frame removes its external settings panel and listeners');
    await click('[data-nav=home]');
  });
  await t.test('screen previews follow paired viewport reports without discarding an open draft', async () => {
    savedScreenLayout = null;
    screens = [{ id: 3, device_name: 'Sample wall', screen_width: 2560, screen_height: 1440, viewport_width: 960, viewport_height: 900, pixel_ratio: 2 }];
    await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
    await click('#menu-button');
    await tab('screens');
    await until(() => evaluate('document.querySelector(".screen-preview").dataset.previewWidth==="960"'));
    await click('[data-edit-screen-layout]');
    await until(() => evaluate('document.querySelector("#remote-dashboard-layout select")?.disabled===false'));
    assert.equal(await evaluate('document.querySelector(".dashboard-editor-frame").style.width'), '960px', 'Use CSS viewport width, not physical screen resolution');
    await evaluate(`(()=>{
      window.viewportEditor=document.querySelector('.dashboard-editor-frame');
      const text=document.querySelector('#remote-dashboard-layout [name=text]');
      text.value='large';text.dispatchEvent(new Event('change',{bubbles:true}));
      document.querySelector('.dashboard-editor-frame').contentDocument.querySelector('[data-widget=weather] .grid-resize-bottom-right').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true}));
    })()`);
    const draftPositions = await editorEvaluate('[...document.querySelectorAll(".visual-grid-tile")].map(node=>node.dataset.position)');
    for (const [width, height] of [[1920, 1080], [960, 900], [640, 900], [1920, 720], [1920, 1080]]) {
      Object.assign(screens[0], { viewport_width: width, viewport_height: height });
      emitEvent('layout');
      await until(() => evaluate(`document.querySelector(".dashboard-editor-frame").style.width==="${width}px" && document.querySelector(".dashboard-editor-frame").style.height==="${height}px" && document.querySelector(".screen-preview").dataset.previewWidth==="${width}" && document.querySelector(".screen-preview").dataset.previewHeight==="${height}"`));
      assert.equal(await evaluate('document.querySelector(".dashboard-editor-frame")===window.viewportEditor'), true, 'Resize the existing editor rather than rebuilding it');
      assert.equal(await evaluate('document.querySelector(".dashboard-editor-frame").style.height'), `${height}px`);
      assert.equal(await evaluate('document.querySelector("iframe[data-preview-screen]").style.width'), `${width}px`);
      assert.equal(await evaluate('document.querySelector("#remote-dashboard-layout [name=text]").value'), 'large');
      assert.deepEqual(await editorEvaluate('[...document.querySelectorAll(".visual-grid-tile")].map(node=>node.dataset.position)'), draftPositions);
      await until(() => editorEvaluate(`getComputedStyle(document.querySelector(".visual-grid-stage")).display==="${width <= 760 ? 'flex' : 'grid'}"`));
      assert.match(await evaluate('document.querySelector(".grid-extra-tools summary").textContent'), new RegExp(`${width} × ${height}`));
      await screenshot(`reported-viewport-${width}-${height}`);
    }
    await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 1000, deviceScaleFactor: 1, mobile: false });
    assert.equal(await evaluate('document.querySelector(".dashboard-editor-frame").style.width'), '1920px', 'Changing the admin window must not change the paired viewport');
    await until(() => evaluate('(()=>{const scroll=document.querySelector(".visual-grid-scroll");return scroll.scrollWidth<=scroll.clientWidth})()'));
    await evaluate('(()=>{const zoom=document.querySelector("[aria-label=\'Preview zoom\']");zoom.value="actual";zoom.dispatchEvent(new Event("change"))})()');
    assert.equal(await evaluate('(()=>{const scroll=document.querySelector(".visual-grid-scroll");return scroll.scrollWidth>scroll.clientWidth})()'), true, '100% zoom still allows horizontal inspection');
    failScreenMetricsLoad = true;
    const failuresBefore = screenMetricsFailures;
    Object.assign(screens[0], { viewport_width: 960, viewport_height: 900 });
    emitEvent('layout');
    await until(() => screenMetricsFailures > failuresBefore);
    assert.equal(await evaluate('document.querySelector(".dashboard-editor-frame").style.width'), '1920px', 'Keep the last viewport when refresh fails');
    failScreenMetricsLoad = false;
    await click('[data-refresh-screen]');
    await until(() => evaluate('document.querySelector(".dashboard-editor-frame").style.width==="960px"'));
    assert.equal(await evaluate('document.querySelector("[aria-label=\'Preview zoom\']").value'), 'actual', 'Reports preserve the selected preview zoom');
    assert.deepEqual(await editorEvaluate('[...document.querySelectorAll(".visual-grid-tile")].map(node=>node.dataset.position)'), draftPositions);
    assert.equal(savedScreenLayout, null, 'Viewport reports must not save the draft');
    await click('.screen-layout-workspace [aria-label="Cancel layout changes"]');
    await click('[data-nav=home]');
  });
  await t.test('adults edit remote layouts without changing their browser and displays cannot edit', async () => {
    screens = [{ id: 3, device_name: 'Sample wall', viewport_width: 1280, viewport_height: 720, pixel_ratio: 1 }];
    savedScreenLayout = { text: 'extra-large', density: 'comfortable', width: 'wide', forecast: 'expanded', cards: { weather: true, routines: true, chores: true, tokens: true } };
    await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
    await click('#menu-button');
    await until(() => evaluate('!!document.querySelector("#settings-tab-screens")'));
    await tab('screens');
    await until(() => evaluate('!!document.querySelector("[data-edit-screen-layout]")'));
    await click('[data-edit-screen-layout]');
    await until(() => evaluate('document.querySelector("#remote-dashboard-layout select")?.disabled===false'));
    assert.equal(await evaluate('document.querySelectorAll("dialog[open]").length'), 0);
    assert.equal(await evaluate('!!document.querySelector("#settings-panel-screens .screen-card .screen-layout-workspace")'), true);
    assert.equal(await evaluate('document.querySelector(".dashboard-editor-frame").style.width'), '1280px');
    const remotePresentation = () => editorEvaluate(`(()=>{
      const stage=document.querySelector('.visual-grid-stage'),card=stage.querySelector('[data-widget=routines]'),days=stage.querySelector('.weather-days'),high=days.querySelector('strong');
      return {text:getComputedStyle(card).fontSize,padding:getComputedStyle(card).paddingTop,forecastGap:getComputedStyle(days).gap,forecastText:getComputedStyle(high).fontSize};
    })()`);
    assert.deepEqual(await remotePresentation(), { text: '20px', padding: '20px', forecastGap: '10px', forecastText: '25px' }, 'Remote samples render the selected screen preferences on entry');
    const adminPresentation = await evaluate('JSON.stringify([document.documentElement.dataset.dashboardText,document.documentElement.dataset.dashboardDensity,document.documentElement.dataset.dashboardForecast,getComputedStyle(document.documentElement).fontSize])');
    await editorClick('[data-widget=weather] .widget-settings-toggle');
    for (const [name, value] of [['text', 'large'], ['density', 'compact'], ['forecast', 'compact']]) {
      await evaluate(`(()=>{const input=document.querySelector('.screen-layout-workspace [name=${name}]')||document.querySelector('.widget-settings-popover [name=${name}]');input.value=${JSON.stringify(value)};input.dispatchEvent(new Event('change',{bubbles:true}));})()`);
    }
    assert.deepEqual(await remotePresentation(), { text: '18px', padding: '12px', forecastGap: '8px 4px', forecastText: '18px' }, 'Remote samples update before Save');
    assert.equal(await evaluate('JSON.stringify([document.documentElement.dataset.dashboardText,document.documentElement.dataset.dashboardDensity,document.documentElement.dataset.dashboardForecast,getComputedStyle(document.documentElement).fontSize])'), adminPresentation, 'Remote drafts leave the admin presentation unchanged');
    await evaluate('Object.assign(document.documentElement.dataset,{dashboardText:"extra-large",dashboardDensity:"comfortable",dashboardForecast:"expanded"})');
    assert.deepEqual(await remotePresentation(), { text: '18px', padding: '12px', forecastGap: '8px 4px', forecastText: '18px' }, 'Remote samples do not inherit different admin preferences');
    await evaluate(`(()=>{const [text,density,forecast]=JSON.parse(${JSON.stringify(adminPresentation)});Object.assign(document.documentElement.dataset,{dashboardText:text,dashboardDensity:density,dashboardForecast:forecast})})()`);
    await evaluate('document.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}))');
    for (const [key, column] of [['ArrowRight', '4'], ['ArrowLeft', '0'], ['ArrowRight', '4'], ['ArrowLeft', '0']]) {
      await editorEvaluate(`document.querySelector('.visual-grid-tile[data-widget=calendar] .grid-move-handle').dispatchEvent(new KeyboardEvent('keydown',{key:${JSON.stringify(key)},bubbles:true}))`);
      assert.equal(await editorEvaluate('document.querySelector(".visual-grid-tile[data-widget=calendar]").dataset.position.split(",")[0]'), column, 'Keyboard movement can return to an empty edge');
    }
    for (const [direction, column] of [['right', '4'], ['left', '0']]) {
      await click(`[aria-label="Move ${direction} selected widget"]`);
      assert.equal(await editorEvaluate('document.querySelector(".visual-grid-tile[data-widget=calendar]").dataset.position.split(",")[0]'), column, 'Move buttons can return to an empty edge');
    }
    const beforeDrag = await editorEvaluate('document.querySelector(".visual-grid-tile[data-widget=weather]").dataset.position');
    const calendarPosition = await editorEvaluate('document.querySelector(".visual-grid-tile[data-widget=calendar]").dataset.position');
    const drag = await editorPointer('.visual-grid-tile[data-widget=weather] .grid-move-handle');
    drag.step *= 6;
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: drag.x, y: drag.y, button: 'left', clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: drag.x, y: drag.y + drag.step, button: 'left', buttons: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: drag.x, y: drag.y + drag.step, button: 'left', clickCount: 1 });
    assert.notEqual(await editorEvaluate('document.querySelector(".visual-grid-tile[data-widget=weather]").dataset.position'), beforeDrag);
    const widgetOrder = () => editorEvaluate('[...document.querySelectorAll(".visual-grid-tile")].filter(node=>node.dataset.widget!=="calendar").sort((a,b)=>parseInt(a.style.gridRow)-parseInt(b.style.gridRow)).map(node=>node.dataset.widget)');
    assert.deepEqual(await widgetOrder(), ['routines', 'chores', 'weather', 'tokens']);
    assert.equal(await editorEvaluate('document.querySelector(".visual-grid-tile[data-widget=routines]").style.gridRowStart'), '1');
    assert.equal(await editorEvaluate('document.querySelector(".visual-grid-tile[data-widget=calendar]").dataset.position'), calendarPosition);
    for (const [key, order] of [
      ['ArrowUp', ['routines', 'weather', 'chores', 'tokens']],
      ['ArrowDown', ['routines', 'chores', 'weather', 'tokens']],
    ]) {
      await editorEvaluate(`document.querySelector('.visual-grid-tile[data-widget=weather] .grid-move-handle').dispatchEvent(new KeyboardEvent('keydown',{key:${JSON.stringify(key)},bubbles:true}))`);
      assert.deepEqual(await widgetOrder(), order);
    }
    const beforeResize = await editorEvaluate('document.querySelector(".visual-grid-tile[data-widget=weather]").dataset.position');
    await editorEvaluate(`(()=>{
      const handle=document.querySelector('.visual-grid-tile[data-widget=weather] .grid-resize-bottom-right');
      handle.focus();handle.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true}));
    })()`);
    assert.notEqual(await editorEvaluate('document.querySelector(".visual-grid-tile[data-widget=weather]").dataset.position'), beforeResize);
    await editorEvaluate(`new Promise(resolve=>{
      document.querySelector('.visual-grid-tile[data-widget=weather] .grid-resize-bottom-right').scrollIntoView({block:'center',behavior:'instant'});
      requestAnimationFrame(()=>requestAnimationFrame(resolve));
    })`);
    const resize = await editorPointer('.visual-grid-tile[data-widget=weather] .grid-resize-bottom-right');
    const beforeCornerDrag = await editorEvaluate('document.querySelector(".visual-grid-tile[data-widget=weather]").dataset.position');
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: resize.x, y: resize.y, button: 'left', clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: resize.x, y: resize.y - resize.step, button: 'left', buttons: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: resize.x, y: resize.y - resize.step, button: 'left', clickCount: 1 });
    assert.notEqual(await editorEvaluate('document.querySelector(".visual-grid-tile[data-widget=weather]").dataset.position'), beforeCornerDrag);
    await evaluate(`(()=>{
      const panel=document.querySelector('#remote-dashboard-layout'),text=panel.querySelector('[name=text]');
      text.value='large';text.dispatchEvent(new Event('change',{bubbles:true}));
    })()`);
    await editorClick('[data-widget-eye="chores"]');
    failLayoutSave = true;
    await click('[data-remote-layout-save]');
    await until(() => evaluate('document.querySelector(".screen-layout-workspace>[role=status]").textContent.includes("failed")'));
    assert.equal(await evaluate('document.querySelector("#remote-dashboard-layout [name=text]").value'), 'large');
    await tab('display');
    assert.equal(await evaluate('document.querySelector(".settings-grid").dataset.settingsTab'), 'screens', 'Rejecting discard keeps the selected screen draft');
    for (const width of [390, 1440]) {
      await send('Emulation.setDeviceMetricsOverride', { width, height: 1000, deviceScaleFactor: 1, mobile: false });
      assert.equal(await evaluate('document.documentElement.scrollWidth > innerWidth'), false);
      assert.deepEqual(await remotePresentation(), { text: '18px', padding: '12px', forecastGap: '8px 4px', forecastText: '18px' }, 'Remote presentation survives failed Save and admin viewport changes');
      if (width === 390) {
        await evaluate('document.querySelector(".screen-layout-workspace .inline-display-settings").open=true');
        assert.equal(await evaluate('document.documentElement.scrollWidth > innerWidth'), false);
        await evaluate('(()=>{const zoom=document.querySelector("[aria-label=\'Preview zoom\']");zoom.value="actual";zoom.dispatchEvent(new Event("change"))})()');
        assert.equal(await evaluate('document.querySelector(".visual-grid-scroll").scrollWidth > document.querySelector(".visual-grid-scroll").clientWidth'), true);
        assert.equal(await evaluate('document.documentElement.scrollWidth > innerWidth'), false);
        await evaluate('(()=>{const zoom=document.querySelector("[aria-label=\'Preview zoom\']");zoom.value="fit";zoom.dispatchEvent(new Event("change"))})()');
      }
      await editorEvaluate('document.querySelector("[data-widget=chores] .widget-settings-toggle").scrollIntoView({block:"center"})');
      if (await editorEvaluate('document.querySelector("[data-widget=chores] .widget-settings-toggle").getAttribute("aria-expanded")!=="true"')) await editorClick('[data-widget="chores"] .widget-settings-toggle');
      assert.equal(await evaluate('(()=>{const rect=document.querySelector(".widget-settings-popover").getBoundingClientRect();return rect.left>=0&&rect.right<=innerWidth&&rect.top>=0&&rect.bottom<=innerHeight})()'), true);
      assert.equal(await evaluate('getComputedStyle(document.querySelector(".widget-settings-popover")).fontSize'), '16px', 'External settings remain readable rather than shrinking with the frame');
      await screenshot(`inline-remote-screen-${width}`);
    }
    failLayoutSave = false;
    await click('[data-remote-layout-save]');
    await until(() => evaluate('!document.querySelector(".screen-layout-workspace")'));
    assert.equal(savedScreenLayout.text, 'large');
    assert.equal(savedScreenLayout.cards.chores, false);
    assert.equal(savedScreenLayout.grid.length, 5);
    const savedGrid = structuredClone(savedScreenLayout.grid);
    const savedPreferences = structuredClone(savedScreenLayout);
    await click('[data-edit-screen-layout]');
    await until(() => evaluate('document.querySelector("#remote-dashboard-layout select")?.disabled===false'));
    assert.deepEqual(await widgetOrder(), ['routines', 'weather', 'chores', 'tokens'], 'Reopening uses Home visibility compaction, keeping hidden widgets off canvas');
    assert.deepEqual(await remotePresentation(), { text: '18px', padding: '12px', forecastGap: '8px 4px', forecastText: '18px' }, 'Reopening renders saved presentation');
    await editorEvaluate("document.querySelector('.visual-grid-tile[data-widget=weather] .grid-move-handle').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowUp',bubbles:true}))");
    await evaluate('(()=>{const input=document.querySelector("#remote-dashboard-layout [name=text]");input.value="standard";input.dispatchEvent(new Event("change",{bubbles:true}))})()');
    assert.equal((await remotePresentation()).text, '16px');
    await click('.screen-layout-workspace [aria-label="Cancel layout changes"]');
    await until(() => evaluate('!document.querySelector(".screen-layout-workspace")'));
    assert.deepEqual(savedScreenLayout.grid, savedGrid);
    assert.deepEqual(savedScreenLayout, savedPreferences, 'Cancel preserves saved presentation as well as placement');
    assert.equal(await evaluate('document.documentElement.dataset.dashboardText'), 'standard');
    await until(() => evaluate('document.querySelector("iframe[data-preview-screen=\'3\']")?.contentDocument?.documentElement.dataset.dashboardText==="large" && !!document.querySelector("iframe[data-preview-screen=\'3\']").contentDocument.querySelector(".dashboard-grid")'));
    assert.equal(await evaluate('!!document.querySelector("iframe[data-preview-screen=\'3\']").contentDocument.querySelector(".dashboard-grid")'), true);
    assert.equal(await evaluate('document.documentElement.hasAttribute("data-dashboard-grid")'), false, 'Remote editing leaves the adult browser dashboard unchanged');
    pairedScreenId = 3;
    await send('Emulation.setVirtualTimePolicy', { policy: 'pauseIfNetworkFetchesPending', budget: 60000 });
    await send('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/?layout-admin-on-display=1#home` });
    await until(() => evaluate('document.querySelector("#home-edit-layout")?.hidden===false && document.body?.dataset.view==="home"'));
    for (const [width, height] of [[960, 900], [1920, 1080], [1440, 1000]]) {
      const reportsBefore = screenReports.length;
      await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
      await until(() => screenReports.length > reportsBefore && screenReports.at(-1).viewportWidth === width && screenReports.at(-1).viewportHeight === height);
      assert.equal(screens[0].viewport_width, width, 'Adults signed in on paired displays still report viewport changes');
    }
    await click('#home-edit-layout');
    await until(() => evaluate('document.querySelector("#remote-dashboard-layout select")?.disabled===false'));
    await evaluate(`(()=>{
      const control=document.querySelector('#remote-dashboard-layout [name=density]');
      control.value='comfortable';control.dispatchEvent(new Event('change',{bubbles:true}));
      document.querySelector('#home-save-layout').click();
    })()`);
    await until(() => evaluate('!document.body.hasAttribute("data-home-editing")'));
    assert.equal(savedScreenLayout.density, 'comfortable');
    assert.equal(await evaluate('document.documentElement.dataset.dashboardDensity'), 'comfortable');
    displayMode = true;
    await send('Emulation.setVirtualTimePolicy', { policy: 'pauseIfNetworkFetchesPending', budget: 60000 });
    await send('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/?layout-display=1#home` });
    await until(() => evaluate('document.body?.dataset.view==="home" && !document.body.classList.contains("is-adult") && document.documentElement.dataset.dashboardText==="large"'));
    assert.equal(await evaluate('document.querySelector("#appearance-tab-dashboard").hidden'), true);
    assert.equal(await evaluate('document.querySelector("#home-edit-layout").hidden'), true);
    assert.equal(await evaluate('document.querySelectorAll(".widget-settings-toggle").length'), 0);
    assert.equal(await evaluate('document.documentElement.dataset.dashboardHideChores'), 'true');
    await until(() => layoutDisplayConnected);
    assert.deepEqual(await evaluate('[...document.querySelectorAll("#app .dashboard-grid>[data-grid-widget]")].map(node=>node.dataset.gridWidget)'), [...savedScreenLayout.grid].sort((a,b)=>a.y-b.y||a.x-b.x).map(item=>item.id));
    savedScreenLayout = { ...savedScreenLayout, text: 'extra-large' };
    emitEvent('layout');
    await until(() => evaluate('document.documentElement.dataset.dashboardText==="extra-large"'));
    await send('Emulation.setVirtualTimePolicy', { policy: 'advance' });
    await evaluate(`(()=>{
      const frame=document.createElement('iframe');frame.id='unauthorized-editor';
      frame.src='/?preview=1&screen=3&layoutEditor=1#home';document.body.append(frame);
    })()`);
    await until(() => evaluate('!!document.querySelector("#unauthorized-editor").contentWindow.familyHubPreviewEditor')).catch(async error => { throw new Error(`${error.message}: ${exceptions.join('; ')} ${await evaluate('document.querySelector("#unauthorized-editor").contentDocument.body?.innerText.slice(0,250)')}`); });
    assert.match(await evaluate(`document.querySelector('#unauthorized-editor').contentWindow.familyHubPreviewEditor.ready.then(bridge=>bridge.attachPreview({},()=>{},null)).then(()=>'unexpected access',error=>error.message)`), /adult preview session/);
    await evaluate('document.querySelector("#unauthorized-editor").remove()');
    assert.deepEqual(exceptions, []);
  });
  assert.deepEqual(exceptions, []);
});
