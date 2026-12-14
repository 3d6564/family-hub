import test from 'node:test';
import assert from 'node:assert/strict';
import itemCatalog from '../public/list-item-catalog.json' with { type: 'json' };
import { suggestListItemNames } from '../public/lists-view.js';

test('list suggestions match partial names case-insensitively and remove duplicates', () => {
  const suggestions = suggestListItemNames('MIL', ['Milk', ' milk ', 'Milk 2%', 'Oat milk', 'Mild soap']);
  const normalized = suggestions.map(name => name.toLowerCase());
  assert.ok(suggestions.includes('Milk'));
  assert.ok(suggestions.includes('Oat milk'));
  assert.ok(suggestions.includes('Mild soap'));
  assert.equal(normalized.filter(name => name === 'milk').length, 1);
  assert.ok(suggestions.every(name => name.toLowerCase().includes('mil')));
});

test('list suggestions include local catalog names with no history and return no unrelated matches', () => {
  assert.ok(suggestListItemNames('pea', []).includes('Peanut butter'));
  assert.equal(suggestListItemNames('pea', [])[0], 'Peanut butter');
  assert.deepEqual(suggestListItemNames('not-in-the-catalog', []), []);
});

test('catalog covers household variants and matches aliases to display names', () => {
  const names = new Set(itemCatalog.items.map(item => item.name));
  assert.ok(names.has('AA batteries'));
  assert.ok(names.has('AAA batteries'));
  assert.ok(names.has('CR2032 battery'));
  assert.ok(suggestListItemNames('app', []).includes('Apples'));
  assert.ok(suggestListItemNames('CR2032', []).includes('CR2032 battery'));
  assert.ok(suggestListItemNames('diet', []).includes('Diet Coke'));
  assert.ok(suggestListItemNames('alani', []).includes('Alani Nu Energy Drink'));
  const ziplockSuggestions = suggestListItemNames('ZIPLOCK', []);
  assert.ok(ziplockSuggestions.includes('Ziploc Freezer Bags'));
  assert.ok(ziplockSuggestions.every(name => name.startsWith('Ziploc')));
  assert.ok(suggestListItemNames('freezer bags', []).includes('Ziploc Freezer Bags'));
  assert.ok(suggestListItemNames('courgette', []).includes('Zucchini'));
});

test('catalog entries have a display name, category, and valid aliases', () => {
  assert.ok(itemCatalog.items.length > 100);
  assert.equal(new Set(itemCatalog.items.map(item => item.name.toLowerCase())).size, itemCatalog.items.length);
  const sources = new Set(['curated', 'usda', 'foodon', 'open-food-facts']);
  for (const item of itemCatalog.items) {
    assert.equal(typeof item.name, 'string');
    assert.ok(item.name.trim());
    assert.equal(typeof item.category, 'string');
    assert.ok(item.category.trim());
    assert.ok(Array.isArray(item.aliases));
    assert.ok(item.aliases.every(alias => typeof alias === 'string' && alias.trim()));
    assert.ok(sources.has(item.source));
  }
  assert.equal(itemCatalog.attributions.length, 4);
});

test('list suggestions return at most eight names', () => {
  const history = Array.from({ length: 20 }, (_, index) => `Mi item ${index}`);
  const suggestions = suggestListItemNames('mi', history);
  assert.equal(suggestions.length, 8);
  assert.ok(suggestions.every(name => name.toLowerCase().startsWith('mi')));
});
