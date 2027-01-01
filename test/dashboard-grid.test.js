import test from 'node:test';
import assert from 'node:assert/strict';
import { withMealsTile, defaultDashboardGrid, normalizeDashboardGrid, changeDashboardGrid, reorderDashboardGrid, compactDashboardGrid, editingDashboardGrid, fittedRowHeight } from '../public/dashboard-grid.js';

test('fitted row heights fill the visible canvas and keep a readable minimum', () => {
  // Desktop default: 1080 px viewport, 80 px canvas top, 12 px bottom padding, 11 rows, 8 px gaps.
  assert.equal(fittedRowHeight(988, 11), 82.54);
  assert.equal(fittedRowHeight(628, 11), 49.81);
  // Below the minimum, rows stop shrinking and the page scrolls instead.
  assert.equal(fittedRowHeight(300, 11), 48);
  assert.equal(fittedRowHeight(1100, 24), 48);
  for (const [available, rows] of [[988, 11], [808, 11], [628, 11], [1000, 12]]) {
    const height = fittedRowHeight(available, rows);
    assert.ok(height >= 48, `Rows must keep the 48 px minimum: ${height}`);
    assert.ok(rows * height + (rows - 1) * 8 <= available, `Rows must not exceed ${available} px for ${rows} rows`);
  }
  assert.ok(fittedRowHeight(988, 0) > 0, 'A zero-row count must still return a usable row height');
});

test('visual grids validate bounded rectangles without changing legacy defaults', () => {
  const grid = defaultDashboardGrid();
  assert.deepEqual(normalizeDashboardGrid(grid), grid);
  for (const value of [null, [], {}, [...grid, grid[0]], grid.map(item => ({ ...item, x: NaN })), grid.map(item => ({ ...item, y: 1000 }))]) {
    assert.equal(normalizeDashboardGrid(value), null);
  }
  for (const patch of [{ id: '__proto__' }, { w: 1 }, { h: 25 }, { x: .5 }, { unknown: true }]) {
    const invalid = defaultDashboardGrid();
    Object.assign(invalid[0], patch);
    assert.equal(normalizeDashboardGrid(invalid), null);
  }
  grid[1].x = 0;
  assert.equal(normalizeDashboardGrid(grid), null);
  assert.equal(defaultDashboardGrid()[1].x, 8);
});

test('resizing clamps edges, pushes collisions down, and rejects invalid coordinates', () => {
  const grid = defaultDashboardGrid();
  const moved = changeDashboardGrid(grid, 'weather', { x: 0, y: 0, w: 12 });
  assert.equal(moved.find(item => item.id === 'weather').y, 0);
  assert.equal(moved.find(item => item.id === 'calendar').y, 3);
  assert.deepEqual(normalizeDashboardGrid(moved), moved);
  const bounded = changeDashboardGrid(grid, 'weather', { x: -40, y: -40, w: 99, h: 99 });
  assert.deepEqual(bounded.find(item => item.id === 'weather'), { id: 'weather', x: 0, y: 0, w: 12, h: 24 });
  assert.deepEqual(changeDashboardGrid(grid, 'calendar', { x: Infinity }), grid);
  const full = defaultDashboardGrid();
  full[0].y = 85;
  assert.deepEqual(changeDashboardGrid(full, 'weather', { x: 0, y: 85, w: 12, h: 11 }), full, 'Reject moves that would push another widget beyond the row limit');
  assert.deepEqual(grid, defaultDashboardGrid(), 'Changes never mutate the saved layout');
});

test('dragging down inserts a widget after its target and closes its old slot', () => {
  const grid = defaultDashboardGrid();
  const reordered = reorderDashboardGrid(grid, 'weather', { x: 8, y: 6 });
  assert.equal(reordered.find(item => item.id === 'routines').y, 0);
  assert.equal(reordered.find(item => item.id === 'chores').y, 3);
  assert.equal(reordered.find(item => item.id === 'weather').y, 6);
  assert.deepEqual(reordered.find(item => item.id === 'calendar'), grid[0]);
  assert.deepEqual(grid, defaultDashboardGrid());
});

test('dragging up reorders unequal heights while keeping unrelated columns and widget sizes', () => {
  const grid = defaultDashboardGrid();
  grid[0].y = 20;
  const reordered = reorderDashboardGrid(grid, 'tokens', { x: 8, y: 0 });
  assert.equal(reordered.find(item => item.id === 'tokens').y, 0);
  assert.equal(reordered.find(item => item.id === 'weather').y, 2);
  assert.equal(reordered.find(item => item.id === 'routines').y, 5);
  assert.equal(reordered.find(item => item.id === 'chores').y, 8);
  assert.deepEqual(reordered.find(item => item.id === 'calendar'), grid[0]);
  for (const item of reordered) assert.equal(item.h, grid.find(other=>other.id===item.id).h);
  assert.deepEqual(normalizeDashboardGrid(reordered), reordered);
  const tall = changeDashboardGrid(defaultDashboardGrid(), 'tokens', { h: 24 });
  const tallFirst = reorderDashboardGrid(tall, 'tokens', { x: 8, y: -11 });
  assert.equal(tallFirst.find(item => item.id === 'tokens').y, 0);
  assert.equal(tallFirst.find(item => item.id === 'weather').y, 24);
  assert.deepEqual(normalizeDashboardGrid(tallFirst), tallFirst);
});

test('reordering snaps column drift, ignores omitted targets, and rejects invalid moves', () => {
  const grid = defaultDashboardGrid();
  const reordered = reorderDashboardGrid(grid, 'weather', { x: 7, y: 6 });
  assert.equal(reordered.find(item=>item.id==='weather').x, 8);
  assert.equal(reordered.find(item=>item.id==='routines').y, 0);
  const omitted = editingDashboardGrid(grid, { weather: false, tokens: false });
  const result = reorderDashboardGrid(omitted, 'chores', { x: 8, y: 0 }, ['weather','tokens']);
  assert.equal(result.find(item=>item.id==='chores').y, 0);
  assert.equal(result.find(item=>item.id==='routines').y, 3);
  assert.deepEqual(normalizeDashboardGrid(result), result);
  for (const invalid of [{x:Infinity}, {y:NaN}, {w:12}, {x:0,unknown:true}]) assert.deepEqual(reorderDashboardGrid(grid, 'weather', invalid), grid);
  assert.deepEqual(reorderDashboardGrid(grid, 'missing', {x:0,y:0}), grid);
  const full = grid.map(item=>({...item,h:24,y:item.id==='calendar'?0:['weather','routines','chores','tokens'].indexOf(item.id)*24}));
  assert.deepEqual(reorderDashboardGrid(full, 'calendar', {x:4,y:0}), full);
});

test('cross-column reordering closes the source lane and stays bounded over repeated moves', () => {
  const grid = defaultDashboardGrid();
  let result = reorderDashboardGrid(grid, 'weather', { x: 0, y: 0 });
  assert.deepEqual(result.find(item => item.id === 'weather'), { id: 'weather', x: 0, y: 0, w: 4, h: 3 });
  assert.equal(result.find(item => item.id === 'calendar').y, 3);
  assert.equal(result.find(item => item.id === 'routines').y, 0);
  let seed = 19;
  const random = limit => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed % limit; };
  for (let step = 0; step < 500; step += 1) {
    const before = structuredClone(result);
    result = reorderDashboardGrid(result, result[random(5)].id, { x: random(12), y: random(96) });
    assert.deepEqual(normalizeDashboardGrid(result), result);
    for (const item of result) {
      const original = before.find(other => other.id === item.id);
      assert.equal(item.w, original.w);
      assert.equal(item.h, original.h);
    }
  }
  assert.deepEqual(grid, defaultDashboardGrid());
});

test('horizontal dragging returns to empty left and right edges without snapping to itself', () => {
  const grid = defaultDashboardGrid();
  const right = reorderDashboardGrid(grid, 'calendar', { x: 4, y: 0 });
  assert.equal(right.find(item => item.id === 'calendar').x, 4);
  const left = reorderDashboardGrid(right, 'calendar', { x: 0, y: 0 });
  assert.equal(left.find(item => item.id === 'calendar').x, 0);
  assert.deepEqual(normalizeDashboardGrid(left), left);
  const rightAgain = reorderDashboardGrid(left, 'calendar', { x: 4, y: 0 });
  assert.equal(rightAgain.find(item => item.id === 'calendar').x, 4);
  assert.deepEqual(normalizeDashboardGrid(rightAgain), rightAgain);
  assert.deepEqual(grid, defaultDashboardGrid());
});

test('normal viewing packs hidden-widget gaps without changing saved editing positions', () => {
  const grid = defaultDashboardGrid();
  assert.deepEqual(compactDashboardGrid(grid), grid);
  const compact = compactDashboardGrid(grid, { routines: false });
  assert.equal(compact.find(item => item.id === 'chores').y, 3);
  assert.equal(compact.find(item => item.id === 'tokens').y, 6);
  assert.equal(compact.some(item => item.id === 'routines'), false);
  const onlyChores = compactDashboardGrid(grid, { weather: false, routines: false, tokens: false, calendar: false });
  assert.deepEqual(onlyChores.map(item => [item.id, item.y]), [['calendar', 0], ['chores', 0]]);
  assert.deepEqual(grid, defaultDashboardGrid());
  for (const item of compact) {
    assert.ok(item.y >= 0 && item.y + item.h <= 96);
    for (const other of compact.filter(other => other.id !== item.id)) {
      assert.equal(item.x < other.x + other.w && item.x + item.w > other.x && item.y < other.y + other.h && item.y + item.h > other.y, false);
    }
  }
});

test('editing starts at the viewing positions for every default visibility combination', () => {
  const grid = defaultDashboardGrid(), ids = ['weather', 'routines', 'chores', 'tokens'];
  for (let mask = 0; mask < 16; mask += 1) {
    const visible = Object.fromEntries(ids.map((id, index) => [id, !!(mask & (1 << index))]));
    const editing = editingDashboardGrid(grid, visible);
    assert.deepEqual(normalizeDashboardGrid(editing), editing);
    for (const item of compactDashboardGrid(grid, visible)) {
      assert.deepEqual(editing.find(other => other.id === item.id), item);
    }
  }
  assert.deepEqual(grid, defaultDashboardGrid());
});

test('editing keeps moved and resized visible widgets at their packed positions', () => {
  let grid = defaultDashboardGrid(), seed = 17;
  const random = limit => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed % limit; };
  const ids = ['calendar', 'weather', 'routines', 'chores', 'tokens'];
  for (let step = 0; step < 100; step += 1) {
    grid = changeDashboardGrid(grid, ids[random(5)], { x: random(12), y: random(90), w: 2 + random(11), h: 2 + random(23) });
    for (let mask = 0; mask < 16; mask += 1) {
      const visible = Object.fromEntries(ids.slice(1).map((id, index) => [id, !!(mask & (1 << index))]));
      const editing = editingDashboardGrid(grid, visible);
      assert.deepEqual(normalizeDashboardGrid(editing), editing);
      for (const item of compactDashboardGrid(grid, visible)) assert.deepEqual(editing.find(other => other.id === item.id), item);
    }
  }
});

test('optional meals keep the five required rectangles and pack away when unavailable', () => {
  const original = defaultDashboardGrid();
  const grid = withMealsTile(original);
  assert.equal(grid.length, 6);
  assert.deepEqual(grid.slice(0, 5), original);
  assert.deepEqual(normalizeDashboardGrid(grid), grid);
  assert.deepEqual(withMealsTile(grid), grid);
  assert.equal(normalizeDashboardGrid(grid.slice(1)), null);
  assert.deepEqual(compactDashboardGrid(grid, { meals: false }), compactDashboardGrid(original));
  const bottom = original.map(item => ({ ...item, y: item.y + 85 }));
  assert.deepEqual(normalizeDashboardGrid(withMealsTile(bottom)), withMealsTile(bottom));
});
