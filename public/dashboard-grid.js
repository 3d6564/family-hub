export const widgetNames = { calendar: 'Calendar', weather: 'Weather', routines: 'Routines', chores: 'Chores', tokens: 'Token balances', meals: 'Planned meals' };
const columns = 12, maxRows = 96, gap = 8, minRowHeight = 48;
let settingsCount = 0;
const overlaps = (a, b) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;

/** Return a fresh twelve-column starting layout for Home. */
export function defaultDashboardGrid() {
  return [
    { id: 'calendar', x: 0, y: 0, w: 8, h: 11 },
    { id: 'weather', x: 8, y: 0, w: 4, h: 3 },
    { id: 'routines', x: 8, y: 3, w: 4, h: 3 },
    { id: 'chores', x: 8, y: 6, w: 4, h: 3 },
    { id: 'tokens', x: 8, y: 9, w: 4, h: 2 },
  ];
}

/** Accept five required widgets and an optional meals tile as bounded, non-overlapping widget rectangles, or return null. */
export function normalizeDashboardGrid(value) {
  if (!Array.isArray(value) || ![5, 6].includes(value.length)) return null;
  const ids = new Set();
  for (const item of value) {
    if (!item || typeof item.id !== 'string' || Object.keys(item).some(key => !['id', 'x', 'y', 'w', 'h'].includes(key)) ||
      !Object.hasOwn(widgetNames, item.id) || ids.has(item.id) ||
      !['x', 'y', 'w', 'h'].every(key => Number.isSafeInteger(item[key])) ||
      item.x < 0 || item.y < 0 || item.w < 2 || item.h < 2 || item.h > 24 ||
      item.x + item.w > columns || item.y + item.h > maxRows) return null;
    ids.add(item.id);
  }
  if (ids.has('meals') && ids.size !== 6) return null;
  if (value.some((item, index) => value.slice(index + 1).some(other => overlaps(item, other)))) return null;
  return value.map(item => ({ id: item.id, x: item.x, y: item.y, w: item.w, h: item.h }));
}

/** Add room for meals without changing saved widget positions. */
export function withMealsTile(grid) {
  if (grid.some(item => item.id === 'meals')) return grid;
  const tile = { id: 'meals', x: 8, y: Math.max(...grid.map(item => item.y + item.h)), w: 4, h: 4 };
  if (tile.y + tile.h <= maxRows) return [...grid, tile];
  for (tile.y = 0; tile.y <= maxRows - tile.h; tile.y++) {
    for (tile.x = columns - tile.w; tile.x >= 0; tile.x--) {
      if (!grid.some(item => overlaps(tile, item))) return [...grid, tile];
    }
  }
  return grid;
}

/** Resize a widget and push intersecting widgets down within 96 rows. */
export function changeDashboardGrid(value, id, changes) {
  const grid = normalizeDashboardGrid(value);
  if (!grid || !Object.hasOwn(widgetNames, id)) return grid;
  const item = grid.find(widget => widget.id === id);
  if (!item) return grid;
  const candidate = { ...item, ...changes, id };
  if (!['x', 'y', 'w', 'h'].every(key => Number.isSafeInteger(candidate[key]))) return grid;
  candidate.w = Math.max(2, Math.min(columns, candidate.w));
  candidate.h = Math.max(2, Math.min(24, candidate.h));
  candidate.x = Math.max(0, Math.min(columns - candidate.w, candidate.x));
  candidate.y = Math.max(0, Math.min(maxRows - candidate.h, candidate.y));
  const placed = [candidate];
  for (const other of grid.filter(widget => widget.id !== id).sort((a, b) => a.y - b.y || a.x - b.x)) {
    let collisions = placed.filter(widget => overlaps(widget, other));
    while (collisions.length) {
      other.y = Math.max(...collisions.map(widget => widget.y + widget.h));
      if (other.y + other.h > maxRows) return normalizeDashboardGrid(value);
      collisions = placed.filter(widget => overlaps(widget, other));
    }
    placed.push(other);
  }
  return grid.map(widget => placed.find(other => other.id === widget.id));
}

/** Reorder a dragged widget at a drop target, closing its old slot without moving unrelated columns.
 * Keep widget sizes, ignore omitted drop targets, and reject layouts exceeding 96 rows.
 */
export function reorderDashboardGrid(value, id, changes, omitted = []) {
  const grid = normalizeDashboardGrid(value);
  const item = grid?.find(widget => widget.id === id);
  if (!item) return grid;
  if (!changes || Object.keys(changes).some(key => !['x', 'y'].includes(key))) return grid;
  const next = { ...item, ...changes, id };
  if (!['x', 'y'].every(key => Number.isSafeInteger(next[key])) || next.w !== item.w || next.h !== item.h) return grid;
  // Keep the requested center for ordering when a tall widget crosses a shorter first widget.
  const dropCenter = next.y + next.h / 2;
  const down = next.y > item.y;
  next.x = Math.max(0, Math.min(columns - next.w, next.x));
  next.y = Math.max(0, Math.min(maxRows - next.h, next.y));
  const ignored = new Set(omitted);
  const horizontal = (a, b) => a.x < b.x + b.w && a.x + a.w > b.x;
  const center = next.x + next.w / 2;
  const lane = grid.filter(widget => widget.id !== id && !ignored.has(widget.id) && center >= widget.x && center <= widget.x + widget.w)
    .sort((a, b) => Math.abs(a.x + a.w / 2 - center) - Math.abs(b.x + b.w / 2 - center) || Math.abs(a.w - next.w) - Math.abs(b.w - next.w))[0];
  if (lane && next.x !== 0 && next.x !== columns - next.w) next.x = Math.min(columns - next.w, lane.x);
  const ordered = grid.filter(widget => widget.id !== id && !ignored.has(widget.id)).sort((a, b) => a.y - b.y || a.x - b.x);
  const targets = ordered.filter(widget => horizontal(next, widget));
  const target = targets.find(widget => widget.y + widget.h / 2 > dropCenter || (!down && widget.y + widget.h / 2 === dropCenter));
  const insertion = target ? ordered.indexOf(target) : targets.length ? ordered.indexOf(targets.at(-1)) + 1 : ordered.length;
  ordered.splice(insertion, 0, next);
  const affected = widget => horizontal(widget, item) || horizontal(widget, next);
  const placed = ordered.filter(widget => !affected(widget)).map(widget => ({ ...widget }));
  for (const widget of [...ordered.filter(affected), ...grid.filter(widget => ignored.has(widget.id) && widget.id !== id)]) {
    const position = { ...widget, y: 0 };
    let collisions = placed.filter(other => overlaps(position, other));
    while (collisions.length) {
      position.y = Math.max(...collisions.map(other => other.y + other.h));
      collisions = placed.filter(other => overlaps(position, other));
    }
    if (position.y + position.h > maxRows) return grid;
    placed.push(position);
  }
  return grid.map(widget => placed.find(other => other.id === widget.id));
}

/** Pack visible widgets upward without changing saved positions, widths, or order within a column. */
export function compactDashboardGrid(value, visibility = {}) {
  const grid = normalizeDashboardGrid(value) || defaultDashboardGrid();
  const placed = [];
  for (const item of grid.filter(widget => widget.id === 'calendar' || visibility[widget.id] !== false).sort((a, b) => a.y - b.y || a.x - b.x)) {
    const next = { ...item, y: 0 };
    let collisions = placed.filter(other => overlaps(next, other));
    while (collisions.length) {
      next.y = Math.max(...collisions.map(other => other.y + other.h));
      collisions = placed.filter(other => overlaps(next, other));
    }
    placed.push(next);
  }
  return placed;
}

/** Start editing at the visible packed positions and fit hidden widgets without moving visible ones. */
export function editingDashboardGrid(value, visibility = {}) {
  const grid = normalizeDashboardGrid(value) || defaultDashboardGrid();
  const placed = compactDashboardGrid(grid, visibility);
  for (const item of grid.filter(widget => !placed.some(other => other.id === widget.id))) {
    const next = { ...item, y: 0 };
    let collisions = placed.filter(other => overlaps(next, other));
    while (collisions.length) {
      next.y = Math.max(...collisions.map(other => other.y + other.h));
      collisions = placed.filter(other => overlaps(next, other));
    }
    if (next.y + next.h > maxRows) return grid;
    placed.push(next);
  }
  return grid.map(item => placed.find(other => other.id === item.id));
}

/** Return the row height that fills the visible canvas, never below the readable minimum.
 * Rows and gaps share the available height. Below the minimum, the page scrolls instead.
 */
export function fittedRowHeight(available, rows, spacing = gap) {
  const count = Math.max(1, rows);
  return Math.max(minRowHeight, Math.floor(((available - (count - 1) * spacing) / count) * 100) / 100);
}

/** Size the used grid rows to fill the space from the canvas top to the viewport bottom.
 * Skip the update while a pointer gesture freezes the row height, so drag math stays stable.
 */
export function fitGridRows(stage, rows = Number(stage.dataset.gridRows) || 1) {
  if (!stage.isConnected || stage.dataset.gridPitchFrozen === 'true') return;
  stage.dataset.gridRows = String(rows);
  const padding = Number.parseFloat(getComputedStyle(stage.parentElement).paddingBottom) || 0;
  const top = stage.getBoundingClientRect().top + window.scrollY;
  const available = document.documentElement.clientHeight - top - padding;
  stage.style.setProperty('--dashboard-row-height', `${fittedRowHeight(available, rows)}px`);
}

/** Read the current row height so drag distances convert to rows at the visible scale. */
function rowPitch(stage) {
  return Number.parseFloat(stage.style.getPropertyValue('--dashboard-row-height')) || minRowHeight;
}

const widgetSelectors = {
  calendar: '.layout > .calendar', weather: '#weather-card',
  routines: 'aside [data-view="routines"]', chores: 'aside [data-view="chores"]', tokens: '#token-board', meals: '#meal-board',
};

/** Place widgets on Home and restore the full calendar and task pages elsewhere. */
export function createDashboardGrid() {
  const layout = document.querySelector('#app .layout');
  const stage = document.createElement('div');
  stage.className = 'dashboard-grid';
  const widgets = Object.entries(widgetSelectors).map(([id, selector]) => {
    const node = document.querySelector(selector);
    const slot = document.createComment(`Dashboard slot: ${id}`);
    node.before(slot);
    return { id, node, slot };
  });
  const meal = widgets.find(widget => widget.id === 'meals');
  let grid = defaultDashboardGrid(), cards = {};
  function render() {
    if (stage.classList.contains('visual-grid-stage') && document.body.dataset.view === 'home') return;
    const active = document.body.dataset.view === 'home';
    document.documentElement.toggleAttribute('data-dashboard-grid', active);
    if (!active) {
      for (const { node, slot } of widgets) {
        if (slot.nextSibling !== node) slot.after(node);
        node.removeAttribute('data-grid-widget');
        node.style.removeProperty('grid-column');
        node.style.removeProperty('grid-row');
      }
      stage.remove();
      return;
    }
    layout.append(stage);
    const displayedGrid = meal.node.hidden ? grid : withMealsTile(grid);
    if (!displayedGrid.some(item => item.id === 'meals') && meal.node.parentElement === stage) meal.slot.after(meal.node);
    const visibility = Object.fromEntries(widgets.map(({ id, node }) => [id, (id === 'meals' ? cards.meals === true : cards[id] !== false) && !node.hidden]));
    const packed = compactDashboardGrid(displayedGrid, visibility);
    for (const [index, item] of [...displayedGrid].sort((a, b) => a.y - b.y || a.x - b.x).entries()) {
      const { node } = widgets.find(widget => widget.id === item.id);
      const position = packed.find(widget => widget.id === item.id) || item;
      node.dataset.gridWidget = item.id;
      node.style.gridColumn = `${position.x + 1} / span ${position.w}`;
      node.style.gridRow = `${position.y + 1} / span ${position.h}`;
      if (stage.children[index] !== node) stage.insertBefore(node, stage.children[index] || null);
    }
    fitGridRows(stage, Math.max(...packed.map(widget => widget.y + widget.h)));
  }
  new MutationObserver(render).observe(document.body, { attributes: true, attributeFilter: ['data-view'] });
  // Refit when the viewport or the header height changes, so the canvas keeps filling the screen.
  window.addEventListener('resize', () => fitGridRows(stage));
  const header = document.querySelector('#app>header');
  if (header && window.ResizeObserver) new ResizeObserver(() => fitGridRows(stage)).observe(header);
  const availability = new MutationObserver(render);
  for (const { node } of widgets) availability.observe(node, { attributes: true, attributeFilter: ['hidden'] });
  return {
    update(value, visibility = {}) { grid = normalizeDashboardGrid(value) || defaultDashboardGrid(); cards = { ...visibility }; render(); },
    element: () => stage,
  };
}

/** Attach editing to the live Home widgets with anchored settings and draft visibility controls.
 * Return draft, visibility, disabled, and cleanup controls; callers own Save and Cancel.
 * An optional overlay supplies the settings document and anchor coordinates for a scaled frame.
 */
export function createVisualGridEditor({ parent, grid, onChange, liveStage, configure = () => {}, onVisibility = () => {}, initialCards = {}, overlay }) {
  const shell = document.createElement('section');
  shell.className = 'visual-grid-editor';
  const help = document.createElement('p');
  help.textContent = 'Drag handles to move; drag corners to resize. Arrow keys also work on handles. Use the eye to hide or show a widget; use its cog for settings.';
  const stage = liveStage;
  stage.classList.add('visual-grid-stage');
  stage.dataset.viewportWide = String(innerWidth > 760);
  const status = document.createElement('p');
  status.setAttribute('role', 'status');
  const tools = document.createElement('div');
  tools.className = 'visual-grid-tools';
  const selected = document.createElement('select');
  selected.setAttribute('aria-label', 'Widget to move or resize');
  // A meal response can arrive after the local or preview editor opens.
  const meal = document.querySelector('#meal-board');
  const tileFor = id => id === 'meals' ? meal : [...stage.children].find(node => node.dataset.gridWidget === id);
  let savedMeals;
  const editorGrid = input => {
    const base = normalizeDashboardGrid(input) || defaultDashboardGrid();
    savedMeals = base.some(item => item.id === 'meals');
    return meal ? withMealsTile(base) : base;
  };
  let original = editorGrid(grid);
  // Reset can make room for meals even when the initial grid fills all 96 rows.
  const controls = meal && !original.some(item => item.id === 'meals') ? [...original, { id: 'meals' }] : original;
  const names = Object.entries(widgetNames).filter(([id]) => controls.some(item => item.id === id));
  for (const [id, name] of names) selected.add(new Option(name, id));
  tools.append(selected);
  const zoom = document.createElement('select');
  zoom.setAttribute('aria-label', 'Preview zoom');
  zoom.add(new Option('Fit preview', 'fit'));
  zoom.add(new Option('100% preview', 'actual'));
  zoom.onchange = () => fit();
  tools.append(zoom);
  for (const [text, key, delta] of [['←', 'x', -1], ['→', 'x', 1], ['↑', 'y', -1], ['↓', 'y', 1], ['Narrower', 'w', -1], ['Wider', 'w', 1], ['Shorter', 'h', -1], ['Taller', 'h', 1]]) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = text;
    button.setAttribute('aria-label', `${{ '←': 'Move left', '→': 'Move right', '↑': 'Move up', '↓': 'Move down' }[text] || text} selected widget`);
    button.onclick = () => {
      if (disabled) return;
      const item = value.find(widget => widget.id === selected.value);
      if (key === 'x' || key === 'y') moveStep(item.id, key === 'x' ? delta : 0, key === 'y' ? delta : 0);
      else change(item.id, { [key]: item[key] + delta });
    };
    tools.append(button);
  }
  const extra = document.createElement('details');
  extra.className = 'grid-extra-tools';
  const summary = document.createElement('summary');
  summary.textContent = 'Move and size controls';
  extra.append(summary, help, tools);
  shell.append(extra);
  shell.append(status);
  parent.append(shell);
  let disabled = false, gesture = null, moved = false;
  const available = Object.fromEntries(controls.map(item => [item.id, !tileFor(item.id).hidden]));
  const enabled = (cards, id) => id === 'meals' ? cards.meals === true : cards[id] !== false;
  const effectiveVisibility = next => Object.fromEntries(original.map(item => [item.id, item.id === 'calendar' || (enabled(next, item.id) && available[item.id])]));
  const startingVisibility = effectiveVisibility(initialCards);
  let value = editingDashboardGrid(original, startingVisibility);
  const omitted = new Set(original.filter(item => !startingVisibility[item.id]).map(item => item.id));
  const tiles = new Map();
  const cleanup = [];
  const panels = new Map(), eyes = new Map(), labels = new Map();
  let visibility = { ...initialCards }, openSettings = null;
  const visibilityList = document.createElement('div');
  visibilityList.className = 'grid-visibility-list';
  const visibilityTitle = document.createElement('p');
  visibilityTitle.textContent = 'Widgets';
  visibilityList.append(visibilityTitle);
  const visibilityButtons = new Map();
  for (const [id, name] of names.filter(([id]) => id !== 'calendar')) {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.widgetRestore = id;
    button.setAttribute('role', 'switch');
    button.setAttribute('aria-label', `Show ${name} on Home`);
    button.textContent = `${name}${available[id] ? '' : ' — unavailable'}`;
    button.disabled = !available[id];
    button.onclick = () => {
      if (disabled || !available[id]) return;
      const visible = !enabled(visibility, id);
      setCards({ ...visibility, [id]: visible });
      onVisibility(id, visible);
    };
    visibilityList.append(button);
    visibilityButtons.set(id, button);
  }
  shell.prepend(visibilityList);
  const popover = document.createElement('section');
  popover.id = `widget-settings-popover-${++settingsCount}`;
  popover.className = 'widget-settings-popover';
  popover.hidden = true;
  popover.setAttribute('role', 'dialog');
  popover.setAttribute('aria-modal', 'false');
  const popoverHeader = document.createElement('div');
  popoverHeader.className = 'widget-settings-heading';
  popoverHeader.tabIndex = 0;
  popoverHeader.setAttribute('aria-label', 'Move widget settings with arrow keys');
  popoverHeader.title = 'Drag to move; use arrow keys when focused';
  const popoverTitle = document.createElement('h2');
  const popoverClose = document.createElement('button');
  popoverClose.type = 'button';
  popoverClose.textContent = '×';
  popoverClose.setAttribute('aria-label', 'Close widget settings');
  popoverHeader.append(popoverTitle, popoverClose);
  const popoverBody = document.createElement('div');
  popover.append(popoverHeader, popoverBody);
  const overlayDocument = overlay?.document || document;
  const overlayWindow = overlayDocument.defaultView;
  const eventDocuments = [...new Set([document, overlayDocument])];
  const eventWindows = [...new Set([window, overlayWindow])];
  overlayDocument.body.append(popover);
  function closeSettings(restoreFocus = false) {
    if (!openSettings) return;
    const { id, cog } = openSettings;
    openSettings = null;
    settingsDrag = null;
    cog.setAttribute('aria-expanded', 'false');
    panels.get(id).hidden = true;
    panels.get(id).remove();
    popover.hidden = true;
    if (restoreFocus && cog.isConnected && !disabled) cog.focus({ preventScroll: true });
  }
  /** Keep settings inside the visible viewport and prefer the roomier side of the cog. */
  function positionSettings() {
    if (!openSettings) return;
    const viewport = overlayWindow.visualViewport;
    const left = (viewport?.offsetLeft || 0) + 12;
    const topEdge = (viewport?.offsetTop || 0) + 12;
    const right = left + (viewport?.width || overlayWindow.innerWidth) - 24;
    const nav = overlayWindow.innerWidth <= 760 ? overlayDocument.querySelector('#app>nav')?.getBoundingClientRect() : null;
    const bottom = Math.min(topEdge + (viewport?.height || overlayWindow.innerHeight) - 24, nav?.height ? nav.top - 12 : Infinity);
    const anchor = overlay ? overlay.anchorRect(openSettings.cog) : openSettings.cog.getBoundingClientRect();
    if (!openSettings.position && (anchor.bottom < topEdge || anchor.top > bottom || anchor.right < left || anchor.left > right)) { closeSettings(); return; }
    const above = Math.max(0, anchor.top - 8 - topEdge);
    const below = Math.max(0, bottom - anchor.bottom - 8);
    const placeBelow = below >= above;
    const available = openSettings.position ? bottom - topEdge : Math.max(above, below);
    popover.style.maxWidth = `${Math.max(0, right - left)}px`;
    popover.style.maxHeight = `${Math.max(0, available)}px`;
    const panelWidth = popover.offsetWidth, panelHeight = popover.offsetHeight;
    const desired = openSettings.position || { x: anchor.right - panelWidth, y: placeBelow ? anchor.bottom + 8 : anchor.top - panelHeight - 8 };
    const position = { x: Math.max(left, Math.min(desired.x, right - panelWidth)), y: Math.max(topEdge, Math.min(desired.y, bottom - panelHeight)) };
    popover.style.left = `${position.x}px`;
    popover.style.top = `${position.y}px`;
    if (openSettings.position) openSettings.position = position;
  }
  let settingsDrag = null;
  popoverHeader.addEventListener('pointerdown', event => {
    if (!openSettings || event.button !== 0 || event.target.closest('button')) return;
    event.preventDefault();
    popoverHeader.focus({ preventScroll: true });
    const rect = popover.getBoundingClientRect();
    settingsDrag = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, left: rect.left, top: rect.top };
    popoverHeader.setPointerCapture(event.pointerId);
  });
  popoverHeader.addEventListener('pointermove', event => {
    if (!openSettings || settingsDrag?.pointerId !== event.pointerId) return;
    openSettings.position = { x: settingsDrag.left + event.clientX - settingsDrag.x, y: settingsDrag.top + event.clientY - settingsDrag.y };
    positionSettings();
  });
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) popoverHeader.addEventListener(type, () => { settingsDrag = null; });
  popoverHeader.addEventListener('keydown', event => {
    if (!openSettings || event.target !== popoverHeader || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
    event.preventDefault();
    const rect = popover.getBoundingClientRect(), step = event.shiftKey ? 40 : 10;
    openSettings.position = { x: rect.left + (event.key === 'ArrowLeft' ? -step : event.key === 'ArrowRight' ? step : 0), y: rect.top + (event.key === 'ArrowUp' ? -step : event.key === 'ArrowDown' ? step : 0) };
    positionSettings();
  });
  function outsideSettings(event) {
    if (openSettings && !popover.contains(event.target) && !openSettings.cog.contains(event.target)) closeSettings();
  }
  function escapeSettings(event) {
    if (openSettings && event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closeSettings(true); }
  }
  popoverClose.onclick = () => closeSettings(true);
  for (const target of eventDocuments) {
    target.addEventListener('pointerdown', outsideSettings, true);
    target.addEventListener('click', outsideSettings, true);
    target.addEventListener('focusin', outsideSettings);
    target.addEventListener('keydown', escapeSettings, true);
  }
  for (const target of eventWindows) {
    target.addEventListener('resize', positionSettings);
    target.addEventListener('scroll', positionSettings, true);
    target.visualViewport?.addEventListener('resize', positionSettings);
    target.visualViewport?.addEventListener('scroll', positionSettings);
  }
  const popoverSize = new ResizeObserver(positionSettings);
  popoverSize.observe(popover);
  function announce(id) {
    const item = value.find(widget => widget.id === id);
    status.textContent = `${widgetNames[id]}: column ${item.x + 1}, row ${item.y + 1}, width ${item.w}, height ${item.h}. Unsaved.`;
  }
  function fit() {
    stage.dataset.viewportWide = String(innerWidth > 760);
  }
  /** Rows used by widgets on screen. Omitted widgets stay off the canvas and do not add rows. */
  function displayedRows() {
    return Math.max(1, ...value.filter(item => !omitted.has(item.id)).map(item => item.y + item.h));
  }
  /** End a pointer gesture, then fit rows again to the final layout. */
  function releaseGesture() {
    gesture = null;
    delete stage.dataset.gridPitchFrozen;
    render();
  }
  function render() {
    const order = [...value].sort((a, b) => a.y - b.y || a.x - b.x);
    for (const item of value) {
      const tile = tiles.get(item.id);
      tile.style.gridColumn = `${item.x + 1} / span ${item.w}`;
      tile.style.gridRow = `${item.y + 1} / span ${item.h}`;
      tile.dataset.position = `${item.x},${item.y},${item.w},${item.h}`;
      tile.style.order = String(order.findIndex(widget => widget.id === item.id));
      for (const input of panels.get(item.id).querySelectorAll('[data-grid-size]')) input.value = item[input.dataset.gridSize];
    }
    fit();
    fitGridRows(stage, displayedRows());
    positionSettings();
  }
  function change(id, changes, base = value, kind = 'resize') {
    const next = kind === 'move' ? reorderDashboardGrid(base, id, changes, [...omitted]) : changeDashboardGrid(base, id, changes);
    if (next.every((item, index) => ['x', 'y', 'w', 'h'].every(key => item[key] === value[index][key]))) return;
    moved = true;
    value = next;
    render();
    announce(id);
    onChange(value);
  }
  function moveStep(id, dx, dy) {
    const item = value.find(widget => widget.id === id);
    if (dy) {
      const peers = value.filter(other => other.id !== id && !omitted.has(other.id) && item.x < other.x + other.w && item.x + item.w > other.x).sort((a, b) => a.y - b.y);
      const target = dy > 0 ? peers.find(other => other.y > item.y) : peers.reverse().find(other => other.y < item.y);
      if (!target) return;
      const center = target.y + target.h / 2 - item.h / 2;
      change(id, { x: item.x, y: dy > 0 ? Math.ceil(center) : Math.floor(center) }, value, 'move');
    } else {
      const lanes = [...new Set([0, columns - item.w, ...value.filter(other => other.id !== id && !omitted.has(other.id)).map(other => Math.min(columns - item.w, other.x))])].sort((a, b) => a - b);
      const x = dx > 0 ? lanes.find(x => x > item.x) : lanes.reverse().find(x => x < item.x);
      if (x !== undefined) change(id, { x, y: item.y }, value, 'move');
    }
  }
  function handle(item, kind, corner) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = kind === 'move' ? 'grid-move-handle' : `grid-resize-handle grid-resize-${corner}`;
    button.innerHTML = kind === 'move'
      ? '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M5 3h.1M10 3h.1M5 8h.1M10 8h.1M5 13h.1M10 13h.1" stroke-width="3" stroke-linecap="round"/></svg>'
      : '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 12h8V4M8 12l4-4"/></svg>';
    button.setAttribute('aria-label', `${kind === 'move' ? 'Move' : 'Resize'} ${widgetNames[item.id]}${corner ? ` ${corner} corner` : ''}`);
    button.addEventListener('keydown', event => {
      if (disabled || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
      event.preventDefault();
      const current = value.find(widget => widget.id === item.id);
      const dx = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0;
      const dy = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0;
      if (kind === 'move') moveStep(item.id, dx, dy);
      else change(item.id, adjustment(current, kind, corner, dx, dy));
    });
    button.addEventListener('pointerdown', event => {
      if (disabled || event.button !== 0) return;
      event.preventDefault();
      button.focus();
      if (kind === 'move') tiles.get(item.id).setAttribute('data-widget-dragging', 'true');
      stage.dataset.gridPitchFrozen = 'true';
      button.setPointerCapture(event.pointerId);
      gesture = { id: event.pointerId, x: event.clientX, y: event.clientY, base: value.map(widget => ({ ...widget })), item: { ...value.find(widget => widget.id === item.id) } };
    });
    button.addEventListener('pointermove', event => {
      if (!gesture || gesture.id !== event.pointerId || disabled) return;
      const dx = Math.round((event.clientX - gesture.x) / ((stage.clientWidth + gap) / columns));
      const dy = Math.round((event.clientY - gesture.y) / (rowPitch(stage) + gap));
      change(item.id, adjustment(gesture.item, kind, corner, dx, dy), gesture.base, kind);
    });
    button.addEventListener('pointerup', () => { tiles.get(item.id).removeAttribute('data-widget-dragging'); releaseGesture(); });
    button.addEventListener('pointercancel', () => {
      if (gesture) { value = gesture.base; render(); onChange(value); }
      tiles.get(item.id).removeAttribute('data-widget-dragging');
      releaseGesture();
    });
    button.addEventListener('lostpointercapture', () => { tiles.get(item.id).removeAttribute('data-widget-dragging'); releaseGesture(); });
    return button;
  }
  function adjustment(item, kind, corner, dx, dy) {
    if (kind === 'move') return { x: item.x + dx, y: item.y + dy };
    const left = corner.includes('left'), top = corner.includes('top');
    const x = left ? Math.max(0, Math.min(item.x + item.w - 2, item.x + dx)) : item.x;
    const y = top ? Math.max(0, Math.min(item.y + item.h - 2, item.y + dy)) : item.y;
    return { x, y, w: left ? item.w + item.x - x : item.w + dx, h: top ? item.h + item.y - y : item.h + dy };
  }
  let mealControls;
  for (const item of controls) {
    const tile = tileFor(item.id);
    if (tile !== meal) {
      tile.classList.add('visual-grid-tile');
      tile.dataset.widget = item.id;
    }
    tile.dataset.editorOmitted = String(omitted.has(item.id));
    const title = document.createElement('div');
    title.className = 'widget-edit-toolbar';
    const name = document.createElement('strong');
    name.textContent = widgetNames[item.id]; labels.set(item.id, name);
    const cog = document.createElement('button');
    cog.type = 'button';
    cog.className = 'widget-settings-toggle';
    cog.setAttribute('aria-label', `${widgetNames[item.id]} widget settings`);
    cog.setAttribute('aria-expanded', 'false');
    cog.setAttribute('aria-controls', popover.id);
    cog.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 3-.6 2.2-1.7 1L4.5 6 2 10l1.7 1.7v2L2 15.5l2.5 4 2.2-.3 1.7 1L9 22h5l.6-1.8 1.7-1 2.2.3 2.5-4-1.7-1.8v-2L21 10l-2.5-4-2.2.2-1.7-1L14 3Z"/><circle cx="11.5" cy="12.5" r="3.5"/></svg>';
    title.append(name);
    if (item.id !== 'calendar') {
      const eye = document.createElement('button');
      eye.type = 'button';
      eye.className = 'widget-visibility-toggle';
      eye.dataset.widgetEye = item.id;
      eye.setAttribute('role', 'switch');
      eye.setAttribute('aria-label', `Show ${widgetNames[item.id]} on Home`);
      eye.onclick = event => {
        event.stopPropagation();
        if (disabled) return;
        const visible = !enabled(visibility, item.id);
        setCards({ ...visibility, [item.id]: visible });
        onVisibility(item.id, visible);
      };
      title.append(eye);
      eyes.set(item.id, eye);
    }
    title.append(cog, handle(item, 'move'));
    const settings = document.createElement('fieldset');
    settings.className = 'widget-settings-fields';
    settings.hidden = true;
    const legend = document.createElement('legend');
    legend.textContent = `${widgetNames[item.id]} settings`;
    settings.append(legend);
    configure(item.id, settings);
    for (const [key, text, max] of [['w', 'Width (columns)', 12], ['h', 'Height (rows)', 24]]) {
      const label = document.createElement('label');
      label.textContent = text;
      const input = document.createElement('input');
      input.type = 'number'; input.min = '2'; input.max = String(max); input.step = '1';
      input.dataset.gridSize = key;
      input.onchange = () => {
        if (disabled) return;
        const number = Number(input.value);
        if (input.validity.valid && Number.isSafeInteger(number)) change(item.id, { [key]: number });
        else render();
      };
      label.append(input); settings.append(label);
    }
    cog.onclick = event => {
      event.stopPropagation();
      if (disabled) return;
      if (openSettings?.id === item.id) { closeSettings(true); return; }
      closeSettings();
      openSettings = { id: item.id, cog };
      popoverTitle.textContent = `${widgetNames[item.id]} settings`;
      popover.setAttribute('aria-label', `${widgetNames[item.id]} settings`);
      settings.hidden = false;
      popoverBody.replaceChildren(settings);
      popover.hidden = false;
      cog.setAttribute('aria-expanded', 'true');
      positionSettings();
      settings.querySelector('input,select')?.focus({ preventScroll: true });
    };
    const original = [...tile.children].map(node => [node, node.inert]);
    original.forEach(([node]) => {
      // Forecast entries have no actions and must remain reachable when the card is short.
      if (node.id !== 'weather-days') node.inert = true;
    });
    cleanup.push(() => original.forEach(([node, inert]) => { node.inert = inert; }));
    tile.prepend(title);
    const corners = ['top-left', 'top-right', 'bottom-left', 'bottom-right'].map(corner => handle(item, 'resize', corner));
    tile.append(...corners);
    if (tile === meal) mealControls = { title, corners };
    cleanup.push(() => { title.remove(); settings.remove(); corners.forEach(node => node.remove()); tile.classList.remove('visual-grid-tile'); tile.style.removeProperty('order'); tile.removeAttribute('data-widget'); tile.removeAttribute('data-position'); tile.removeAttribute('data-widget-enabled'); tile.removeAttribute('data-editor-omitted'); });
    tiles.set(item.id, tile);
    panels.set(item.id, settings);
  }
  const observer = new ResizeObserver(fit);
  observer.observe(stage);
  function syncMealControls() {
    if (!tiles.has('meals')) return;
    const hidden = meal.hidden || !original.some(item => item.id === 'meals');
    available.meals = !hidden;
    const button = visibilityButtons.get('meals');
    button.disabled = disabled || hidden;
    button.textContent = widgetNames.meals;
    if (hidden) {
      omitted.add('meals');
      meal.dataset.editorOmitted = 'true';
      if (openSettings?.id === 'meals') closeSettings();
    } else if (meal.parentElement !== stage) {
      meal.dataset.gridWidget = 'meals';
      stage.append(meal);
    }
    const { title, corners } = mealControls;
    if (hidden) {
      title.remove();
      for (const corner of corners) corner.remove();
    } else if (!title.parentElement) {
      meal.prepend(title);
      meal.append(...corners);
    }
    meal.classList.toggle('visual-grid-tile', !hidden);
    if (hidden) delete meal.dataset.widget;
    else meal.dataset.widget = 'meals';
    button.hidden = hidden;
    const option = selected.querySelector('option[value="meals"]');
    option.hidden = option.disabled = hidden;
    if (hidden && selected.value === 'meals') selected.value = 'calendar';
  }
  syncMealControls();
  const availability = new MutationObserver(() => {
    for (const [id, button] of visibilityButtons) {
      const tile = tiles.get(id);
      if (id === 'meals' || available[id] === !tile.hidden) continue;
      available[id] = !tile.hidden;
      button.disabled = disabled || tile.hidden;
      button.textContent = widgetNames[id] + (tile.hidden ? ' — unavailable' : '');
      if (tile.hidden) {
        omitted.add(id);
        if (openSettings?.id === id) closeSettings();
      }
    }
    syncMealControls();
    setCards(visibility);
    render();
  });
  for (const tile of tiles.values()) availability.observe(tile, { attributes: true, attributeFilter: ['hidden'] });
  function setCards(next) {
    let restored = false;
    for (const id of omitted) if (enabled(next, id) && available[id]) { omitted.delete(id); restored = true; }
    visibility = { ...next };
    if (restored) value = editingDashboardGrid(moved ? value : original, effectiveVisibility(next));
    for (const [id, tile] of tiles) {
      tile.dataset.editorOmitted = String(omitted.has(id));
      const visible = id === 'calendar' || enabled(next, id);
      tile.dataset.widgetEnabled = String(visible);
      labels.get(id).textContent = `${widgetNames[id]}${visible ? '' : ' (hidden)'}`;
      const input = panels.get(id).querySelector('[data-widget-visible]');
      if (input) input.checked = visible;
      const eye = eyes.get(id);
      if (eye) {
        eye.setAttribute('aria-checked', String(visible));
        eye.title = `${visible ? 'Hide' : 'Show'} ${widgetNames[id]}`;
        eye.innerHTML = `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M1 8s3-5 7-5 7 5 7 5-3 5-7 5-7-5-7-5Z"/><circle cx="8" cy="8" r="2"/>${visible ? '' : '<path d="m2 2 12 12"/>'}</svg>`;
      }
      const restore = visibilityButtons.get(id);
      if (restore) restore.setAttribute('aria-checked', String(visible));
    }
    if (restored) render();
  }
  render();
  return {
    // Keep legacy saves at five widgets until meals are explicitly selected.
    value: () => value.filter(item => item.id !== 'meals' || savedMeals || visibility.meals === true).map(item => ({ ...item })),
    update(next) {
      original = editorGrid(next);
      syncMealControls();
      for (const item of original) omitted.add(item.id);
      value = editingDashboardGrid(original, effectiveVisibility(visibility));
      moved = false;
      render();
    },
    cards: setCards,
    disabled(next) {
      disabled = next;
      if (next) closeSettings();
      for (const node of [...shell.querySelectorAll('button,select'), ...stage.querySelectorAll('.widget-edit-toolbar button,.grid-resize-handle'), ...[...panels.values()].flatMap(panel => [...panel.querySelectorAll('input,select')])]) node.disabled = next;
      for (const [id, button] of visibilityButtons) button.disabled = next || !available[id];
    },
    destroy() {
      closeSettings();
      for (const target of eventDocuments) {
        target.removeEventListener('pointerdown', outsideSettings, true);
        target.removeEventListener('click', outsideSettings, true);
        target.removeEventListener('focusin', outsideSettings);
        target.removeEventListener('keydown', escapeSettings, true);
      }
      for (const target of eventWindows) {
        target.removeEventListener('resize', positionSettings);
        target.removeEventListener('scroll', positionSettings, true);
        target.visualViewport?.removeEventListener('resize', positionSettings);
        target.visualViewport?.removeEventListener('scroll', positionSettings);
      }
      availability.disconnect();
      popoverSize.disconnect(); popover.remove();
      observer.disconnect(); cleanup.forEach(work => work()); stage.classList.remove('visual-grid-stage'); delete stage.dataset.gridPitchFrozen; shell.remove();
    },
  };
}
