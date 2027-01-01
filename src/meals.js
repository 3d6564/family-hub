import { anyListCapabilities } from './anylist.js';
import { localDate } from './domain.js';
import { validateFeedUrl } from './ical.js';
import { requireAdult } from './auth.js';

const dayMs = 86400000;
const inactive = state => ({ state, days: [], lastSuccessAt: null });

/** One bounded eight-day snapshot per household. Invalidation also detaches in-flight reads. */
export function createMeals(db, fetchEvents, changed) {
  const snapshots = new Map();
  function invalidate(home, id) {
    snapshots.delete(home);
    changed(home, id);
  }
  function allowed(home, id) {
    const { providerEnabled, mealPlan } = anyListCapabilities(db, home);
    return mealPlan.feedId !== id || (providerEnabled && mealPlan.enabled);
  }
  function read(home) {
    const { providerEnabled, mealPlan } = anyListCapabilities(db, home);
    if (!mealPlan.feedId) return inactive('unconfigured');
    if (!providerEnabled || !mealPlan.enabled) return inactive('disabled');
    const feed = db.prepare('SELECT id,name,url,color FROM calendar_feeds WHERE household_id=? AND id=?').get(home, mealPlan.feedId);
    if (!feed) return inactive('unconfigured');
    const { timezone } = db.prepare('SELECT timezone FROM households WHERE id=?').get(home);
    const today = localDate(new Date(), timezone);
    let entry = snapshots.get(home);
    if (entry?.pending && entry.today === today) return entry.pending;
    if (entry?.pending) snapshots.set(home, entry = { result: entry.result });
    if (!entry) snapshots.set(home, entry = {});
    entry.today = today;
    entry.pending = load().finally(() => { delete entry.pending; });
    return entry.pending;

    async function load() {
      const midnight = Date.parse(today);
      const days = Array.from({ length: 8 }, (_, i) => ({
        date: new Date(midnight + i * dayMs).toISOString().slice(0, 10), meals: []
      }));
      try {
        // Pad both ends for UTC offsets and DST. Date-only entries are already civil dates.
        const events = await fetchEvents({ ...feed, mealPlan: true }, new Date(midnight - dayMs), new Date(midnight + 9 * dayMs));
        const seen = new Set();
        let bytes = 0;
        for (const event of events) {
          const date = event.start.date || localDate(new Date(event.start.dateTime), timezone);
          const day = days.find(item => item.date === date);
          if (!day || !event.title || (event.id && seen.has(event.id))) continue;
          bytes += Buffer.byteLength(event.title);
          if (bytes > 256 * 1024 || seen.size >= 2048) throw new Error('Meal plan too large.');
          seen.add(event.id);
          day.meals.push(event.title);
        }
        entry.result = { days, state: days.some(day => day.meals.length) ? 'ok' : 'empty', lastSuccessAt: new Date().toISOString() };
      } catch {
        const previous = entry.result;
        entry.result = previous?.lastSuccessAt ? {
          state: 'stale', lastSuccessAt: previous.lastSuccessAt,
          days: days.map(day => previous.days.find(old => old.date === day.date) || { ...day, unavailable: true })
        } : inactive('error');
      }
      if (snapshots.get(home) !== entry) return inactive(anyListCapabilities(db, home).mealPlan.feedId ? 'disabled' : 'unconfigured');
      return entry.result;
    }
  }

  function mount(app, connector) {
    const path = '/api/integrations/anylist/meals';
    app.get('/api/meals', async (req, res) => res.json(await read(req.auth.household_id)));
    app.put(path, requireAdult, (req, res) => {
      const home = req.auth.household_id;
      const { feedId, enabled, url, name, color } = req.body || {};
      const before = anyListCapabilities(db, home).mealPlan;
      const current = before.feedId;
      if (typeof enabled !== 'boolean') return res.status(400).json({ error: 'Choose whether to enable meals.' });
      if (current && current !== feedId) return res.status(409).json({ error: 'Remove the linked meal calendar before replacing it.' });
      if (current && before.enabled === enabled && url === undefined) return res.json(connector.settings(home));
      const validation = validateFeedUrl(url);
      if (feedId !== undefined) {
        if (!Number.isSafeInteger(feedId) || url !== undefined) return res.status(400).json({ error: 'Choose one saved calendar.' });
        if (!db.prepare('SELECT 1 FROM calendar_feeds WHERE household_id=? AND id=?').get(home, feedId)) return res.status(404).json({ error: 'Calendar not found.' });
      } else {
        if (!validation.valid) return res.status(400).json({ error: validation.error });
        if (typeof name !== 'string' || !name.trim() || name.trim().length > 80 || typeof color !== 'string' || !/^#[0-9a-f]{6}$/i.test(color)) {
          return res.status(400).json({ error: 'Enter a calendar name and color.' });
        }
        if (db.prepare('SELECT 1 FROM calendar_feeds WHERE household_id=? AND url=?').get(home, validation.url)) {
          return res.status(409).json({ error: 'Select the existing calendar for this subscription.' });
        }
      }
      const id = db.transaction(() => {
        const selected = feedId ?? Number(db.prepare(`INSERT INTO calendar_feeds(household_id,name,url,color,sort_order)
          SELECT ?,?,?,?,COALESCE(MAX(sort_order),-1)+1 FROM calendar_feeds WHERE household_id=?`)
          .run(home, name.trim(), validation.url, color, home).lastInsertRowid);
        db.prepare(`INSERT INTO anylist_capabilities(household_id,meal_feed_id,meal_enabled) VALUES (?,?,?)
          ON CONFLICT(household_id) DO UPDATE SET meal_feed_id=excluded.meal_feed_id, meal_enabled=excluded.meal_enabled`)
          .run(home, selected, Number(enabled));
        return selected;
      })();
      invalidate(home, id);
      res.json(connector.settings(home));
    });
    app.delete(path, requireAdult, (req, res) => {
      const home = req.auth.household_id;
      const id = anyListCapabilities(db, home).mealPlan.feedId;
      if (!id || req.body?.feedId !== id) return res.status(409).json({ error: 'Confirm the current meal calendar before removing it.' });
      db.prepare('DELETE FROM calendar_feeds WHERE household_id=? AND id=?').run(home, id);
      invalidate(home, id);
      res.json(connector.settings(home));
    });
  }
  return { mount, allowed, invalidate, status: home => snapshots.get(home)?.result };
}
