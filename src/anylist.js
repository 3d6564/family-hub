import crypto from 'node:crypto';
import { requireAdult } from './auth.js';
import { AnyListError, createAnyListClient, validAnyListSession } from './anylist-client.js';

const refreshMs = 60000;
const idText = value => typeof value === 'string' && value.length > 0 && value.length <= 160;

function encryptionKey(value) {
  if (typeof value !== 'string' || !/^[a-f0-9]{64}$/i.test(value)) throw new AnyListError('AnyList needs a server encryption key. Ask the host owner to set FAMILY_HUB_INTEGRATION_KEY.', 503);
  return Buffer.from(value, 'hex');
}

function seal(session, key, householdId) {
  const iv = crypto.randomBytes(12), cipher = crypto.createCipheriv('aes-256-gcm', encryptionKey(key), iv);
  cipher.setAAD(Buffer.from(`anylist:v1:${householdId}`));
  const data = Buffer.concat([cipher.update(JSON.stringify(session), 'utf8'), cipher.final()]);
  return JSON.stringify({ version: 1, iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: data.toString('base64') });
}

function unseal(value, key, householdId) {
  const bytes = encryptionKey(key);
  try {
    const saved = JSON.parse(value);
    if (saved.version !== 1) throw new Error('Unsupported secret');
    const decipher = crypto.createDecipheriv('aes-256-gcm', bytes, Buffer.from(saved.iv, 'base64'));
    decipher.setAAD(Buffer.from(`anylist:v1:${householdId}`));
    decipher.setAuthTag(Buffer.from(saved.tag, 'base64'));
    const session = JSON.parse(Buffer.concat([decipher.update(Buffer.from(saved.data, 'base64')), decipher.final()]).toString('utf8'));
    if (!validAnyListSession(session)) throw new Error('Invalid session');
    return session;
  } catch { throw new AnyListError('AnyList credentials cannot be opened. Ask the host owner to restore the encryption key, or ask an adult to reconnect.', 409); }
}

/** Return the household's saved capability choices, including defaults for existing households. */
export function anyListCapabilities(db, householdId) {
  const row = db.prepare('SELECT provider_enabled,meal_feed_id,meal_enabled FROM anylist_capabilities WHERE household_id=?').get(householdId);
  return { providerEnabled: row?.provider_enabled !== 0,
    mealPlan: { feedId: row?.meal_feed_id ?? null, enabled: !!row?.meal_feed_id && !!row.meal_enabled } };
}

/** Keep AnyList credentials, selected-list cache, and serialized provider operations household-scoped. */
export function createAnyListConnector(db, { key = process.env.FAMILY_HUB_INTEGRATION_KEY, clientFactory = createAnyListClient, notify = () => {}, notifyProvider = () => {}, mealStatus = () => null } = {}) {
  const queues = new Map(), attempts = new Map();
  const selectedFor = householdId => db.prepare('SELECT * FROM anylist_selected_lists WHERE household_id=? ORDER BY sort_order,list_id').all(householdId);
  const rowFor = householdId => db.prepare('SELECT * FROM anylist_connections WHERE household_id=?').get(householdId);
  let keyReady = false;
  try { encryptionKey(key); keyReady = true; } catch {}

  async function exclusive(householdId, work) {
    const queue = queues.get(householdId) || { tail: Promise.resolve(), count: 0 };
    if (queue.count >= 12) throw new AnyListError('The list is busy. Wait a moment and try again.', 429);
    queues.set(householdId, queue); queue.count++;
    const result = queue.tail.then(work);
    queue.tail = result.catch(() => {});
    try { return await result; } finally { if (--queue.count === 0) queues.delete(householdId); }
  }

  function providerEnabled(householdId) {
    return anyListCapabilities(db, householdId).providerEnabled;
  }

  function requireProvider(householdId) {
    if (!providerEnabled(householdId)) throw new AnyListError('AnyList is disabled. Ask an adult to enable it.', 409);
  }

  function client(householdId, row) {
    return clientFactory({ session: unseal(row.credentials, key, householdId), saveSession: session => {
      db.prepare('UPDATE anylist_connections SET credentials=? WHERE household_id=?').run(seal(session, key, householdId), householdId);
    } });
  }

  // A lost response is not proof that an item was added. Keep retry records private.
  function visibleItems(items) {
    return items.filter(item => item.syncPending !== 'uncertain').map(({ syncPending, ...item }) => item);
  }

  function syncLegacy(householdId) {
    // Keep the first selection available to 0.4.0 clients during an application update.
    const first = selectedFor(householdId)[0];
    const items = first ? JSON.stringify(visibleItems(JSON.parse(first.items_json))) : '[]';
    db.prepare('UPDATE anylist_connections SET list_id=?,list_name=?,items_json=?,last_success_at=? WHERE household_id=?')
      .run(first?.list_id || null, first?.list_name || null, items, first?.last_success_at || null, householdId);
  }

  function cache(householdId, row, lists) {
    const now = new Date().toISOString();
    db.transaction(() => {
      db.prepare('UPDATE anylist_connections SET lists_json=? WHERE household_id=?')
        .run(JSON.stringify(lists.map(({ id, name }) => ({ id, name }))), householdId);
      for (const selected of selectedFor(householdId)) {
        const list = lists.find(entry => entry.id === selected.list_id);
        if (list) {
          // Keep pending adds until a later provider read includes them.
          const pending = JSON.parse(selected.items_json).filter(item => item.syncPending);
          for (const item of pending) {
            if (!list.items.some(entry => entry.id === item.id || (item.syncPending !== 'uncertain' && entry.name.toLowerCase() === item.name.toLowerCase()))) list.items.push(item);
          }
          db.prepare('UPDATE anylist_selected_lists SET list_name=?,items_json=?,last_success_at=?,unavailable=0 WHERE household_id=? AND list_id=?')
            .run(list.name, JSON.stringify(list.items), now, householdId, list.id);
        }
        else db.prepare('UPDATE anylist_selected_lists SET unavailable=1 WHERE household_id=? AND list_id=?').run(householdId, selected.list_id);
      }
      syncLegacy(householdId);
    })();
    attempts.set(householdId, { at: Date.now(), failed: false });
  }

  function settings(householdId) {
    const row = rowFor(householdId), attempt = attempts.get(householdId), selected = selectedFor(householdId);
    const { providerEnabled, mealPlan } = anyListCapabilities(db, householdId);
    const status = mealPlan.feedId === null ? null : mealStatus(householdId);
    const state = mealPlan.feedId === null ? 'unconfigured' : !providerEnabled || !mealPlan.enabled ? 'disabled' : status?.state ?? 'pending';
    return { providerEnabled, mealPlan: { ...mealPlan, state, lastSuccessAt: status?.lastSuccessAt ?? null }, keyReady, connected: !!row, enabled: !!row?.enabled, listId: selected[0]?.list_id || '', listIds: selected.map(list => list.list_id), lists: row ? JSON.parse(row.lists_json) : [],
      source: 'AnyList', lastSuccessAt: row?.last_success_at || null,
      state: !row ? 'unconfigured' : !providerEnabled || !row.enabled ? 'disabled' : attempt?.failed || selected.some(list => list.unavailable) ? 'error' : 'ok' };
  }

  function snapshot(householdId) {
    const row = rowFor(householdId), attempt = attempts.get(householdId);
    const selected = row?.enabled && providerEnabled(householdId) ? selectedFor(householdId) : [];
    const lists = selected.map(list => {
      const cachedItems = JSON.parse(list.items_json), pending = cachedItems.some(item => item.syncPending === true);
      return { id: list.list_id, name: list.list_name, items: visibleItems(cachedItems), lastSuccessAt: list.last_success_at,
        stale: !!attempt?.failed || pending || !!list.unavailable || !list.last_success_at || Date.now() - Date.parse(list.last_success_at) >= refreshMs };
    });
    const first = lists[0];
    return { enabled: !!first, lists, name: first?.name || '', items: first?.items || [], stale: first?.stale || false, lastSuccessAt: first?.lastSuccessAt || null };
  }

  // Provider auth failures use 409 too. Keep local validation conflicts out of sync status.
  async function providerRequest(householdId, request) {
    try { return await request(); }
    catch (error) {
      attempts.set(householdId, { at: Date.now(), failed: true });
      throw error;
    }
  }

  return {
    settings,
    setProvider(householdId, enabled) { return exclusive(householdId, async () => {
      if (typeof enabled !== 'boolean') throw new AnyListError('Choose whether to enable AnyList.', 400);
      if (enabled === providerEnabled(householdId)) return settings(householdId);
      db.prepare(`INSERT INTO anylist_capabilities(household_id,provider_enabled) VALUES (?,?)
        ON CONFLICT(household_id) DO UPDATE SET provider_enabled=excluded.provider_enabled`).run(householdId, Number(enabled));
      // A selection may have changed while provider reads were suspended.
      if (enabled) attempts.delete(householdId);
      notify(householdId);
      await notifyProvider(householdId);
      return settings(householdId);
    }); },
    read(householdId, force = false) { return exclusive(householdId, async () => {
      const row = rowFor(householdId), attempt = attempts.get(householdId);
      const due = !attempt || Date.now() - attempt.at >= (force ? 5000 : refreshMs);
      if (row?.enabled && due && providerEnabled(householdId) && selectedFor(householdId).length) {
        try {
          const lists = await providerRequest(householdId, () => client(householdId, row).lists());
          cache(householdId, row, lists);
        } catch { /* Keep the last selected-list cache available during provider failure. */ }
      }
      return snapshot(householdId);
    }); },
    connect(householdId, email, password) { return exclusive(householdId, async () => {
      requireProvider(householdId);
      encryptionKey(key);
      if (typeof email !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254 || typeof password !== 'string' || !password || password.length > 4096) throw new AnyListError('Enter your AnyList email and password.', 400);
      // A reconnect replaces the account and clears old list data only after login and fetch succeed.
      let session;
      const provider = clientFactory({ saveSession: value => { session = value; } });
      const loggedIn = await provider.login(email.trim(), password);
      session ||= loggedIn;
      if (!validAnyListSession(session)) throw new AnyListError();
      const lists = await provider.lists();
      db.transaction(() => {
        db.prepare(`INSERT INTO anylist_connections(household_id,credentials,lists_json) VALUES (?,?,?)
          ON CONFLICT(household_id) DO UPDATE SET credentials=excluded.credentials,lists_json=excluded.lists_json,
          enabled=0,list_id=NULL,list_name=NULL,items_json='[]',last_success_at=NULL`)
          .run(householdId, seal(session, key, householdId), JSON.stringify(lists.map(({ id, name }) => ({ id, name }))));
        db.prepare('DELETE FROM anylist_selected_lists WHERE household_id=?').run(householdId);
      })();
      attempts.delete(householdId); notify(householdId);
      return settings(householdId);
    }); },
    configure(householdId, listIds, enabled) { return exclusive(householdId, async () => {
      const row = rowFor(householdId), previous = selectedFor(householdId);
      if (!row) throw new AnyListError('Connect AnyList before selecting lists.', 409);
      // A scalar selection is still accepted from 0.4.0 clients.
      const ids = listIds === undefined || listIds === '' ? previous.map(list => list.list_id) : typeof listIds === 'string' ? [listIds] : listIds;
      if (typeof enabled !== 'boolean' || !Array.isArray(ids) || ids.length > 200 || ids.some(id => !idText(id)) || new Set(ids).size !== ids.length || (enabled && !ids.length)) throw new AnyListError('Select available lists and choose whether to enable them.', 400);
      const fetch = enabled && providerEnabled(householdId);
      const lists = fetch ? await providerRequest(householdId, () => client(householdId, row).lists()) : JSON.parse(row.lists_json);
      if (ids.some(id => !lists.some(list => list.id === id) && (enabled || !previous.some(list => list.list_id === id)))) throw new AnyListError('Select an available AnyList list.', 400);
      db.transaction(() => {
        db.prepare('DELETE FROM anylist_selected_lists WHERE household_id=?').run(householdId);
        const insert = db.prepare('INSERT INTO anylist_selected_lists(household_id,list_id,list_name,sort_order,items_json,last_success_at,unavailable) VALUES (?,?,?,?,?,?,?)');
        ids.forEach((id, order) => {
          const old = previous.find(list => list.list_id === id), list = lists.find(entry => entry.id === id);
          insert.run(householdId, id, list?.name || old.list_name, order, old?.items_json || '[]', old?.last_success_at || null, old?.unavailable || 0);
        });
        db.prepare('UPDATE anylist_connections SET enabled=? WHERE household_id=?').run(enabled ? 1 : 0, householdId);
        if (fetch) cache(householdId, row, lists);
        else syncLegacy(householdId);
      })();
      notify(householdId); return settings(householdId);
    }); },
    refreshCatalog(householdId) { return exclusive(householdId, async () => {
      const row = rowFor(householdId);
      if (!row) throw new AnyListError('Connect AnyList first.', 409);
      requireProvider(householdId);
      // Discovery must still work when a previously selected list has been removed.
      const lists = await providerRequest(householdId, () => client(householdId, row).lists());
      db.prepare('UPDATE anylist_connections SET lists_json=? WHERE household_id=?').run(JSON.stringify(lists.map(({ id, name }) => ({ id, name }))), householdId);
      return settings(householdId);
    }); },
    disconnect(householdId) { return exclusive(householdId, () => {
      db.prepare('DELETE FROM anylist_connections WHERE household_id=?').run(householdId);
      attempts.delete(householdId); notify(householdId);
    }); },
    mutate(householdId, action, input) { return exclusive(householdId, async () => {
      const row = rowFor(householdId);
      requireProvider(householdId);
      if (!row?.enabled || !selectedFor(householdId).length) throw new AnyListError('The AnyList list is disabled. Ask an adult to enable it.', 409);
      const listId = input.listId === undefined ? selectedFor(householdId)[0].list_id : input.listId;
      if (!idText(listId) || !selectedFor(householdId).some(list => list.list_id === listId)) throw new AnyListError('This list is not shared. Refresh Lists or ask an adult to select it.', 404);
      const notes = input.notes;
      if (notes !== undefined && (typeof notes !== 'string' || notes.length > 10000 || action === 'check' && input.checked !== undefined)) {
        throw new AnyListError('Send a note of up to 10,000 characters separately from a check change.', 400);
      }
      if (action === 'check' && notes !== undefined) action = 'notes';
      try {
        let provider;
        const lists = await providerRequest(householdId, () => {
          provider = client(householdId, row);
          return provider.lists();
        });
        cache(householdId, row, lists);
        const selected = lists.find(list => list.id === listId);
        if (!selected) throw new AnyListError('This AnyList list is unavailable. Ask an adult to check the selection.', 409);
        let item, retry, originalValue;
        if (action === 'add') {
          if (typeof input.name !== 'string' || !input.name.trim() || input.name.trim().length > 500) throw new AnyListError('Enter an item name of up to 500 characters.', 400);
          const name = input.name.trim();
          item = selected.items.find(entry => entry.name.toLowerCase() === name.toLowerCase());
          if (item?.syncPending === 'uncertain') {
            // A fresh read found no match. Allow recovery even if the original draft was lost.
            // Reuse the original identity even if the provider is still lagging.
            if (Date.now() - item.sentAt < 5000) {
              throw new AnyListError('AnyList has not confirmed this item. Wait five seconds and refresh before retrying.', 409);
            }
            retry = item;
            selected.items = selected.items.filter(entry => entry !== item);
            item = { id: item.id, name: item.name, notes: notes || '', checked: false, quantity: '' };
          } else {
            if (item?.syncPending && (notes || item.notes)) throw new AnyListError('AnyList has not confirmed this item yet. Refresh before trying again.', 409);
            if (item && notes && notes !== item.notes) throw new AnyListError('This item already exists. Edit its note on the list.', 409);
            if (item && !item.checked) return snapshot(householdId);
            if (item) { action = 'check'; item = { ...item, checked: false }; }
            else item = { id: crypto.randomUUID().replaceAll('-', ''), name, checked: false, notes: notes || '', quantity: '' };
          }
        } else {
          if (!idText(input.id)) throw new AnyListError('Choose a valid list item.', 400);
          item = selected.items.find(entry => entry.id === input.id);
          if (!item || item.syncPending === 'uncertain') throw new AnyListError('This item is no longer on the list. Refresh the list.', 404);
          if (action === 'notes') {
            if (item.syncPending) throw new AnyListError('Refresh after AnyList confirms this item.', 409);
            if (item.notes === notes) return snapshot(householdId);
            if (input.previousNotes !== item.notes) throw new AnyListError('The note changed in AnyList. Refresh and review before editing again.', 409);
            originalValue = item.notes;
            item = { ...item, notes };
          } else if (action === 'check') {
            if (typeof input.checked !== 'boolean') throw new AnyListError('Choose checked or unchecked.', 400);
            if (item.checked === input.checked) return snapshot(householdId);
            item = { ...item, checked: input.checked };
          } else if (action !== 'delete' || !item.checked) throw new AnyListError('Only completed items can be deleted.', 409);
        }
        const storeItems = items => db.prepare('UPDATE anylist_selected_lists SET items_json=? WHERE household_id=? AND list_id=?')
          .run(JSON.stringify(items), householdId, listId);
        // Record the ID before sending, including across process restarts.
        let operationId;
        if (action === 'add') {
          // A revised payload is a new operation on the same item identity.
          operationId = retry && retry.notes === item.notes ? retry.operationId : crypto.randomUUID().replaceAll('-', '').toUpperCase();
          storeItems([...selected.items, { ...item, syncPending: 'uncertain', operationId, sentAt: Date.now() }]);
        }
        try {
          await providerRequest(householdId, () => provider.change(listId, action, item, { operationId, originalValue }));
        } catch (error) {
          if (action === 'add' && error instanceof AnyListError && error.status < 500) storeItems(retry ? [...selected.items, retry] : selected.items);
          throw error;
        }
        if (action === 'notes' || (action === 'add' && (notes || retry))) {
          // Keep the draft private until the provider returns it. Reconcile even
          // on a mismatch, before reporting failure to the editing client.
          const fresh = await providerRequest(householdId, () => provider.lists());
          const confirmed = fresh.find(list => list.id === listId)?.items.find(entry => entry.id === item.id);
          cache(householdId, row, fresh);
          if (!confirmed || confirmed.notes !== item.notes) {
            notify(householdId);
            throw new AnyListError('AnyList could not confirm the note.', 502);
          }
        } else {
          if (action === 'add') storeItems([...selected.items, { ...item, syncPending: true }]);
          if (action === 'delete') storeItems(selected.items.filter(entry => entry.id !== item.id));
          if (action === 'check') storeItems(selected.items.map(entry => entry.id === item.id ? item : entry));
          syncLegacy(householdId);
        }
        attempts.set(householdId, { at: Date.now(), failed: false });
        notify(householdId);
        return snapshot(householdId);
      } catch (error) {
        if (!(error instanceof AnyListError) || error.status >= 500) {
          attempts.set(householdId, { at: Date.now(), failed: true });
          throw new AnyListError('AnyList could not confirm the change. Refresh the list before trying again.');
        }
        throw error;
      }
    }); },
  };
}

/** Mount the selected-list API after authentication and CSRF middleware. */
export function mountAnyList(app, db, options) {
  const connector = createAnyListConnector(db, options);
  const route = work => (req, res, next) => Promise.resolve().then(() => work(req, res)).catch(error => {
    if (error instanceof AnyListError) res.status(error.status).json({ error: error.message });
    else next(error);
  });
  const home = req => req.auth.household_id;
  app.get('/api/integrations/anylist', requireAdult, route((req, res) => res.json(connector.settings(home(req)))));
  app.post('/api/integrations/anylist/connect', requireAdult, route(async (req, res) => res.json(await connector.connect(home(req), req.body.email, req.body.password))));
  app.put('/api/integrations/anylist/provider', requireAdult, route(async (req, res) => res.json(await connector.setProvider(home(req), req.body?.enabled))));
  app.put('/api/integrations/anylist', requireAdult, route(async (req, res) => res.json(await connector.configure(home(req), req.body.listIds ?? req.body.listId, req.body.enabled))));
  app.post('/api/integrations/anylist/refresh', requireAdult, route(async (req, res) => res.json(await connector.refreshCatalog(home(req)))));
  app.delete('/api/integrations/anylist', requireAdult, route(async (req, res) => { await connector.disconnect(home(req)); res.status(204).end(); }));
  app.get('/api/lists/anylist', route(async (req, res) => res.json(await connector.read(home(req), req.query.refresh === '1'))));
  app.post('/api/lists/anylist/:listId/items', route(async (req, res) => res.json(await connector.mutate(home(req), 'add', { listId: req.params.listId, name: req.body.name, notes: req.body.notes }))));
  app.patch('/api/lists/anylist/:listId/items/:id', route(async (req, res) => res.json(await connector.mutate(home(req), 'check', { listId: req.params.listId, id: req.params.id, checked: req.body.checked, notes: req.body.notes, previousNotes: req.body.previousNotes }))));
  app.delete('/api/lists/anylist/:listId/items/:id', requireAdult, route(async (req, res) => res.json(await connector.mutate(home(req), 'delete', { listId: req.params.listId, id: req.params.id }))));
  app.post('/api/lists/anylist/items', route(async (req, res) => res.json(await connector.mutate(home(req), 'add', { name: req.body.name, notes: req.body.notes }))));
  app.patch('/api/lists/anylist/items/:id', route(async (req, res) => res.json(await connector.mutate(home(req), 'check', { id: req.params.id, checked: req.body.checked, notes: req.body.notes, previousNotes: req.body.previousNotes }))));
  app.delete('/api/lists/anylist/items/:id', requireAdult, route(async (req, res) => res.json(await connector.mutate(home(req), 'delete', { id: req.params.id }))));
  return connector;
}
