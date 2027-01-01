import test from 'node:test';
import assert from 'node:assert/strict';
import { createCalendarSettings } from '../public/calendar-settings.js';
import { createListsView } from '../public/lists-view.js';

test('a late calendar load cannot republish a removed meal source', async t => {
  const published = [];
  globalThis.document = { dispatchEvent: event => published.push(event.detail) };
  t.after(() => { delete globalThis.document; });
  const first = Promise.withResolvers();
  let calls = 0;
  const calendar = createCalendarSettings({
    api: path => path === '/api/calendar/feeds' ? (++calls === 1 ? first.promise : []) : {}
  });
  const pending = calendar.load();
  await calendar.load();
  first.resolve([{ id: 1, name: 'Removed' }]);
  await pending;
  assert.deepEqual(published, [[]]);
});

test('a late settings error cannot replace a newer provider status', async t => {
  const nodes = new Map();
  const querySelector = key => {
    if (!nodes.has(key)) nodes.set(key, { elements: [] });
    return nodes.get(key);
  };
  globalThis.document = { querySelector, addEventListener() {} };
  globalThis.matchMedia = () => ({ addEventListener() {} });
  t.mock.method(globalThis, 'setInterval', () => {});
  t.after(() => { delete globalThis.document; delete globalThis.matchMedia; });
  const first = Promise.withResolvers();
  let calls = 0;
  const lists = createListsView({
    getMe: () => ({ user: { role: 'adult' } }),
    settingsForms: { dirty: () => true, busy: () => false, update() {} },
    api: () => ++calls === 1 ? first.promise : { providerEnabled: false }
  });
  const pending = lists.settings();
  await lists.settings();
  first.reject(new Error('Old request failed'));
  await pending;
  assert.match(querySelector('#anylist-provider-status').textContent, /AnyList is off/);
});
