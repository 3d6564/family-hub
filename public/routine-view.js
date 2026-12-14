const PERIOD_ORDER = ['morning', 'after_school', 'bedtime'];

/** How long a just-checked past-period routine stays visible so it can be unchecked again. */
export const ROUTINE_UNDO_WINDOW_MS = 30000;

/** Return the undo-window key for one assigned routine completion. */
export function routineUndoKey(routine) {
  return `${routine?.id}:${routine?.child_id}`;
}

/** Track past-period completions that stay visible briefly after checkoff.

 * add(key) starts or restarts the window for that completion. remove(key) ends
 * the window early, for example when the item is unchecked again. keys()
 * returns the keys to pass to routinePeriodGroups. onExpire runs when a
 * window lapses so the caller can re-render.
 */
export function createRecentRoutineCompletions({ windowMs = ROUTINE_UNDO_WINDOW_MS, onExpire, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  const timers = new Map();
  const cancel = (key) => {
    if (!timers.has(key)) return;
    clearTimer(timers.get(key));
    timers.delete(key);
  };
  return {
    add(key) {
      cancel(key);
      timers.set(key, setTimer(() => { timers.delete(key); onExpire?.(); }, windowMs));
    },
    remove(key) { cancel(key); },
    keys() { return new Set(timers.keys()); },
  };
}

/** Return routine groups for the display. A past period drops completed items and stays open when unfinished items remain.
 *
 * A completed past-period item whose key is in recentlyCompleted stays
 * visible until the caller removes the key, which gives a mistaken checkoff
 * time to be undone by unchecking the item.
 */
export function routinePeriodGroups(routines, currentPeriod, earlierPeriods = [], recentlyCompleted) {
  const keepVisible = recentlyCompleted instanceof Set || recentlyCompleted instanceof Map ? recentlyCompleted : new Set(recentlyCompleted ?? []);
  const current = PERIOD_ORDER.includes(currentPeriod) ? currentPeriod : 'morning';
  const earlier = new Set(earlierPeriods.filter((period) => PERIOD_ORDER.includes(period) && period !== current));
  const start = PERIOD_ORDER.indexOf(current);
  const wrapped = [...PERIOD_ORDER.slice(start), ...PERIOD_ORDER.slice(0, start)];
  const groups = wrapped.flatMap((period) => {
    const past = earlier.has(period);
    const items = routines.filter((routine) => (routine.period || 'morning') === period && (!past || !routine.completed || keepVisible.has(routineUndoKey(routine))));
    if (past && !items.length) return [];
    return [{ period, items, open: period === current || past }];
  });
  return [...groups.filter((group) => earlier.has(group.period)), ...groups.filter((group) => !earlier.has(group.period))];
}
