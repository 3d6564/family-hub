import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeDashboardLayout } from '../public/dashboard-layout.js';
import { defaultDashboardGrid } from '../public/dashboard-grid.js';

test('dashboard layout defaults preserve cards and compact standard text', () => {
  const defaults = normalizeDashboardLayout(null);
  assert.equal(defaults.density, 'compact');
  assert.equal(defaults.text, 'standard');
  assert.equal(defaults.forecast, 'compact');
  assert.deepEqual(defaults.cards, { weather: true, routines: true, chores: true, tokens: true });
  for (const value of [undefined, [], 'invalid', 3, { density: 'invalid', text: '<script>', cards: false }]) {
    assert.deepEqual(normalizeDashboardLayout(value), defaults);
  }
});

test('dashboard layout accepts supported choices and only explicit false hides cards', () => {
  assert.deepEqual(normalizeDashboardLayout({
    density: 'comfortable', text: 'extra-large', width: 'wide', forecast: 'expanded',
    cards: { weather: false, routines: false, chores: 0, tokens: 'false', unknown: false },
  }), {
    density: 'comfortable', text: 'extra-large', width: 'wide', forecast: 'expanded',
    cards: { weather: false, routines: false, chores: true, tokens: true },
  });
  const first = normalizeDashboardLayout(null);
  first.cards.weather = false;
  assert.equal(normalizeDashboardLayout(null).cards.weather, true);
});

test('meal preferences round-trip for screens and require explicit opt-in', () => {
  const legacy = normalizeDashboardLayout(null);
  const grid = defaultDashboardGrid();
  const enabled = normalizeDashboardLayout({ grid, cards: { meals: true } });
  assert.equal(enabled.grid.length, 6);
  assert.equal(enabled.cards.meals, true);
  assert.deepEqual(normalizeDashboardLayout(JSON.parse(JSON.stringify(enabled))), enabled);
  const disabled = normalizeDashboardLayout({ ...enabled, cards: { meals: false } });
  assert.deepEqual(disabled.grid, enabled.grid);
  assert.equal(disabled.cards.meals, false);
  assert.deepEqual(normalizeDashboardLayout({ grid, cards: { meals: 'true' } }), { ...legacy, grid });
});

test('available meals can be shown in the visual editor and disappear when availability changes', {
  skip: !process.env.FAMILY_HUB_TEST_BROWSER,
}, async t => {
  const { mkdtemp, writeFile, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { pathToFileURL } = await import('node:url');
  const { execFileSync } = await import('node:child_process');
  const dir = await mkdtemp(join(tmpdir(), 'dashboard-meals-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const page = join(dir, 'index.html');
  const assets = new URL('../public/', import.meta.url);
  await writeFile(page, `<!doctype html><link rel="stylesheet" href="${assets}dashboard-layout.css">
    <body data-view="home"><main id="app"><div class="layout"><section class="calendar"></section>
    <aside><section id="weather-card"></section><section data-view="routines"></section>
    <section data-view="chores"></section><section id="token-board"></section>
    <section id="meal-board" class="card" hidden></section></aside></div></main><div id="tools"></div>
    <script type="module">
      import { createDashboardGrid, createVisualGridEditor, defaultDashboardGrid } from '${assets}dashboard-grid.js';
      const runtime = createDashboardGrid();
      const root = document.documentElement, meal = document.querySelector('#meal-board');
      const check = ok => { if (!ok) throw new Error('Unexpected meal tile state'); };
      root.dataset.dashboardHideMeals = 'true';
      runtime.update(null);
      check(runtime.element().children.length === 5);

      document.body.dataset.homeEditing = '';
      const editor = createVisualGridEditor({ parent: document.querySelector('#tools'),
        liveStage: runtime.element(), onChange() {} });
      editor.cards({});
      const toggle = document.querySelector('[data-widget-restore="meals"]');
      check(toggle.hidden && toggle.disabled && editor.value().length === 5);
      check(document.querySelectorAll('.visual-grid-tile').length === 5);
      meal.hidden = false;
      await Promise.resolve();
      check(!toggle.hidden && !toggle.disabled && editor.value().length === 5);
      check(toggle.getAttribute('aria-checked') === 'false' && !meal.offsetWidth);
      toggle.click();
      check(toggle.getAttribute('aria-checked') === 'true' && meal.offsetWidth);
      const grid = editor.value();
      meal.hidden = true;
      await Promise.resolve();
      check(toggle.disabled && !meal.offsetWidth);
      meal.hidden = false;
      await Promise.resolve();
      check(!toggle.disabled && meal.offsetWidth);
      editor.update(null);
      editor.cards({});
      check(!meal.offsetWidth && editor.value().length === 5);
      editor.destroy();
      delete document.body.dataset.homeEditing;
      root.dataset.dashboardHideMeals = 'false';
      runtime.update(grid, { meals: true });
      check(meal.offsetWidth && grid.length === 6);
      meal.hidden = true;
      await Promise.resolve();
      check(!meal.offsetWidth);
      const full = defaultDashboardGrid().map(({ id }, index) => ({
        id, x: index === 4 ? 6 : 0, y: Math.min(index, 3) * 24, w: index < 3 ? 12 : 6, h: 24,
      }));
      meal.hidden = false;
      runtime.update(full);
      document.body.dataset.homeEditing = '';
      const legacy = createVisualGridEditor({ parent: document.querySelector('#tools'),
        grid: full, liveStage: runtime.element(), onChange() {} });
      legacy.cards({});
      for (let attempt = 0; attempt < 2; attempt++) {
        check(JSON.stringify(legacy.value()) === JSON.stringify(full));
        check(document.querySelectorAll('.visual-grid-tile').length === 5);
        legacy.update(null);
        legacy.cards({});
        const restore = document.querySelector('[data-widget-restore="meals"]');
        check(!restore.hidden && !restore.disabled);
        restore.click();
        check(meal.offsetWidth && legacy.value().length === 6);
        legacy.update(full);
        legacy.cards({});
        check(!meal.offsetWidth && restore.hidden);
      }
      legacy.destroy();
      root.dataset.mealTest = 'passed';
    </script>`);
  for (const width of [390, 1280]) {
    const html = execFileSync(process.env.FAMILY_HUB_TEST_BROWSER, [
      '--headless', '--no-sandbox', '--disable-dev-shm-usage', '--allow-file-access-from-files',
      `--user-data-dir=${join(dir, String(width))}`, `--window-size=${width},800`,
      '--dump-dom', pathToFileURL(page).href,
    ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 15000 });
    assert.match(html, /<html[^>]*data-meal-test="passed"/, `Meal tile at ${width}px`);
  }
});
