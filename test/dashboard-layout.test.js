import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeDashboardLayout } from '../public/dashboard-layout.js';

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
