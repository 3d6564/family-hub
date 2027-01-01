import { withMealsTile, normalizeDashboardGrid, defaultDashboardGrid, createDashboardGrid, createVisualGridEditor } from './dashboard-grid.js';
import { createRemoteDashboardEditor } from './dashboard-preview-editor.js';

const storageKey = 'family-hub-dashboard-layout';
const cardDescriptions = [
  ['weather', 'Weather', 'Forecast for the household location. Adults set the provider, location, units, and forecast days in Settings > Weather.'],
  ['routines', 'Routines', 'Daily personal habits and school steps. Adults manage assignments and schedules in Routines.'],
  ['chores', 'Chores', 'Household jobs and rewards. Adults manage assignments and schedules in Chores.'],
  ['tokens', 'Token balances', 'Earned token balances. Requires the household token board to be enabled in Settings.'],
];
const displayOptions = [
  ['density', 'Card spacing', [['compact', 'Compact'], ['comfortable', 'Comfortable']]],
  ['text', 'Text size', [['standard', 'Standard'], ['large', 'Large'], ['extra-large', 'Extra large']]],
  ['width', 'Dashboard width', [['balanced', 'Balanced'], ['wide', 'Use available screen width']]],
  ['forecast', 'Weather layout', [['compact', 'Compact forecast'], ['expanded', 'Expanded forecast']]],
];

/** Validate device preferences and replace unsupported values with defaults. */
export function normalizeDashboardLayout(value) {
  const source = value && typeof value === 'object' ? value : {};
  const choice = (key, choices, fallback) => choices.includes(source[key]) ? source[key] : fallback;
  const grid = normalizeDashboardGrid(source.grid);
  return {
    density: choice('density', ['compact', 'comfortable'], 'compact'),
    text: choice('text', ['standard', 'large', 'extra-large'], 'standard'),
    width: choice('width', ['balanced', 'wide'], 'balanced'),
    forecast: choice('forecast', ['compact', 'expanded'], 'compact'),
    cards: {
      ...Object.fromEntries(cardDescriptions.map(([id]) => [id, source.cards?.[id] !== false])),
      ...(typeof source.cards?.meals === 'boolean' ? { meals: source.cards.meals } : {}),
    },
    ...(grid ? { grid: source.cards?.meals === true ? withMealsTile(grid) : grid } : {}),
  };
}

/** Edit Home widgets in place and registered screens inside their Screens workspace. */
export function setupDashboardLayout(api, onSaved = () => {}) {
  let adult = false, managedLayout = null, currentScreen = null, appliedLayout, session = null;
  const runtimeGrid = createDashboardGrid();
  const editButton = document.querySelector('#home-edit-layout');
  const homeSave = document.querySelector('#home-save-layout');
  const homeCancel = document.querySelector('#home-cancel-layout');
  const homeStatus = document.querySelector('#home-layout-status');
  const homeTools = document.querySelector('#home-layout-tools');
  const optionsButton = document.querySelector('#home-layout-options-toggle');
  const appHeader = document.querySelector('#app>header');
  appHeader.querySelector('.header-actions').prepend(document.querySelector('.home-layout-actions'));
  function positionOptions() {
    if (homeTools.hidden) return;
    const rect = optionsButton.getBoundingClientRect();
    if (rect.bottom < 0 || rect.top > innerHeight) { closeOptions(); return; }
    homeTools.style.left = `${Math.max(12, Math.min(rect.right - homeTools.offsetWidth, innerWidth - homeTools.offsetWidth - 12))}px`;
    homeTools.style.top = `${Math.max(12, Math.min(rect.bottom + 8, innerHeight - homeTools.offsetHeight - 76))}px`;
  }
  function closeOptions(restoreFocus = false) {
    homeTools.hidden = true;
    optionsButton.setAttribute('aria-expanded', 'false');
    if (restoreFocus) optionsButton.focus({ preventScroll: true });
  }
  function showOptions() {
    if (!session?.local) return;
    homeTools.hidden = false;
    optionsButton.setAttribute('aria-expanded', 'true');
    positionOptions();
  }
  optionsButton.onclick = () => {
    if (homeTools.hidden) { showOptions(); homeTools.querySelector('summary,button,select')?.focus({ preventScroll: true }); }
    else closeOptions(true);
  };
  document.querySelector('#home-layout-options-close').onclick = () => closeOptions(true);
  const outsideOptions = event => { if (!homeTools.hidden && !homeTools.contains(event.target) && !optionsButton.contains(event.target)) closeOptions(); };
  document.addEventListener('pointerdown', outsideOptions, true);
  document.addEventListener('click', outsideOptions, true);
  document.addEventListener('keydown', event => { if (!homeTools.hidden && event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closeOptions(true); } }, true);
  window.addEventListener('resize', positionOptions);
  window.addEventListener('scroll', positionOptions, true);
  new ResizeObserver(positionOptions).observe(homeTools);
  const previewQuery = new URLSearchParams(location.search);
  const preview = previewQuery.has('preview');
  const editorPreview = preview && previewQuery.has('layoutEditor') && window.parent !== window;
  let previewNotify = () => {}, previewOverlay;
  let resolveReady;
  const previewReady = new Promise(resolve => { resolveReady = resolve; });
  if (editorPreview) {
    document.documentElement.classList.add('layout-editor-preview');
    window.familyHubPreviewEditor = { ready: previewReady };
  }
  const previewScreen = preview && /^[1-9]\d*$/.test(previewQuery.get('screen') || '') ? Number(previewQuery.get('screen')) : null;
  const panel = document.createElement('div');
  panel.id = 'dashboard-layout-options';
  panel.className = 'dashboard-layout-options';
  const intro = document.createElement('p');
  intro.textContent = 'Use Edit layout on Home to move, resize, and configure widgets in place.';
  panel.append(intro);
  const editVisual = document.createElement('button');
  editVisual.type = 'button';
  editVisual.dataset.editVisualLayout = 'true';
  editVisual.textContent = 'Edit Home layout';
  panel.append(editVisual);
  document.querySelector('#device-theme-options').after(panel);

  function apply(value) {
    const preferences = normalizeDashboardLayout(value);
    appliedLayout = preferences;
    if (!session?.local) runtimeGrid.update(preferences.grid, preferences.cards);
    const root = document.documentElement;
    for (const key of ['density', 'text', 'width', 'forecast']) {
      root.dataset[`dashboard${key[0].toUpperCase()}${key.slice(1)}`] = preferences[key];
    }
    root.dataset.dashboardHideMeals = String(preferences.cards.meals !== true);
    for (const [id, enabled] of Object.entries(preferences.cards)) {
      root.dataset[`dashboardHide${id[0].toUpperCase()}${id.slice(1)}`] = String(!enabled);
    }
  }
  function read() {
    if (session?.local) return;
    if (managedLayout) { apply(managedLayout); return; }
    try { apply(JSON.parse(localStorage.getItem(storageKey))); }
    catch { apply(null); }
  }
  window.addEventListener('storage', event => { if (event.key === storageKey || event.key === null) read(); });
  read();
  window.addEventListener('beforeunload', event => { if (session?.dirty || session?.busy) { event.preventDefault(); event.returnValue = ''; } });
  const controller = {
    /** Signal that Home data and widget availability have finished loading. */
    ready() { resolveReady(controller); },
    /** Attach draft-only editing for a same-origin, adult-authenticated preview frame. */
    async attachPreview(value, notify, overlay) {
      if (!editorPreview || !adult || session) throw new Error('An adult preview session is required.');
      previewNotify = notify;
      previewOverlay = overlay;
      apply(value);
      await controller.editRemote(null, 'Home', true);
      if (!session?.previewControls) throw new Error('The editable preview could not start.');
      return session.previewControls;
    },
    /** Apply the authenticated role and fetch only this display's saved layout. */
    async sync(me) {
      adult = me?.user?.role === 'adult' && (!preview || editorPreview);
      currentScreen = adult && me.screenId ? me.screenId : null;
      if (!adult && session) session.finish(false);
      editButton.hidden = !adult || !!session?.local;
      const tab = document.querySelector('#appearance-tab-dashboard');
      if (tab) {
        if (!adult && tab.getAttribute('aria-selected') === 'true') document.querySelector('#appearance-tab-colors').click();
        tab.hidden = !adult;
      }
      panel.inert = !adult;
      if (session?.local) return;
      if (!me?.device && !currentScreen && !previewScreen) { managedLayout = null; read(); return; }
      try {
        const target = previewScreen || currentScreen;
        const result = await api(target ? `/api/devices/${target}/layout` : '/api/device/layout');
        managedLayout = previewScreen ? (result.layout || normalizeDashboardLayout(null)) : result.layout;
        read();
      } catch {
        // Keep the last visible layout when the display is offline.
      }
    },
    /** Guard navigation so an unsaved inline draft is not lost silently. */
    guardView(name) {
      if (!session || (session.local ? name === 'home' : name === 'settings')) return true;
      if (session.busy) return false;
      if (session.dirty && !confirm('Discard unsaved layout changes?')) return false;
      session.finish(false);
      return true;
    },
    remoteEditing: () => !!session && !session.local,
    /** Apply reported paired-display viewports to the open remote editor without replacing its draft. */
    screenViewports(devices) {
      if (!session || session.local) return;
      const device = devices.find(device => device.id === session.id);
      if (device) session.updateViewport({ width: device.viewport_width || device.screen_width, height: device.viewport_height || device.screen_height });
    },
    /** Edit a registered screen inside Screens, or edit the live Home grid. */
    async editRemote(id, name, local = false) {
      if (!adult || session || (local && document.body.dataset.view !== 'home')) return;
      const workspace = document.createElement('section');
      workspace.className = local ? 'home-layout-workspace' : 'screen-layout-workspace';
      const previous = normalizeDashboardLayout(appliedLayout);
      const state = { id, local, dirty: false, busy: false, finish: () => {}, updateViewport: () => {} };
      const loading = new AbortController();
      session = state;
      const heading = document.createElement('h2');
      heading.id = 'remote-layout-title';
      heading.textContent = `Layout: ${name}`;
      if (local) workspace.setAttribute('aria-label', 'Home layout editing');
      else workspace.setAttribute('aria-labelledby', heading.id);
      const description = document.createElement('p');
      description.textContent = local ? 'Move and resize widgets here. Cogs expand widget settings. Save keeps your changes.' : 'Edit this screen here. Save updates its preview immediately and its display when connected.';
      const copy = document.createElement('div');
      copy.id = 'remote-dashboard-layout';
      for (const [key, title, choices] of displayOptions) {
        const label = document.createElement('label');
        label.textContent = title;
        const select = document.createElement('select');
        select.name = key;
        for (const [value, text] of choices) select.add(new Option(text, value));
        label.append(select); copy.append(label);
      }
      const resetButton = document.createElement('button');
      resetButton.type = 'button';
      resetButton.textContent = 'Reset layout';
      copy.append(resetButton);
      const message = local ? homeStatus : document.createElement('p');
      message.setAttribute('role', 'status');
      message.textContent = 'Loading display layout…';
      const saveButton = local ? homeSave : document.createElement('button');
      saveButton.type = 'button';
      saveButton.textContent = local ? 'Save' : 'Save layout';
      if (local) saveButton.setAttribute('aria-label', 'Save Home layout');
      if (!local) saveButton.dataset.remoteLayoutSave = 'true';
      const close = local ? homeCancel : document.createElement('button');
      close.type = 'button';
      close.textContent = 'Cancel';
      close.setAttribute('aria-label', 'Cancel layout changes');
      const inputs = [...copy.querySelectorAll('input,select')];
      let editor, draftCards = { ...previous.cards }, baseGrid = previous.grid || defaultDashboardGrid(), gridChanged = false;
      let reportedViewport = null;
      state.updateViewport = next => { reportedViewport = next; editor?.viewport(next); };
      const setDisabled = disabled => {
        [...inputs, resetButton, saveButton, close].forEach(input => { input.disabled = disabled; });
        editor?.disabled(disabled);
      };
      const fill = value => {
        const normalized = normalizeDashboardLayout(value);
        baseGrid = normalized.grid || defaultDashboardGrid();
        draftCards = { ...normalized.cards };
        editor?.update(normalized.grid);
        editor?.cards(normalized.cards);
        for (const input of inputs) input.value = normalized[input.name];
        if (!local) editor?.presentation(normalized);
        for (const input of workspace.querySelectorAll('[data-widget-visible]')) input.checked = draftCards[input.dataset.widgetVisible];
      };
      const draft = () => normalizeDashboardLayout({
        grid: gridChanged ? editor.value() : baseGrid,
        ...Object.fromEntries(inputs.map(input => [input.name, input.value])),
        cards: draftCards,
      });
      const changed = () => {
        state.dirty = true;
        message.textContent = 'Unsaved layout changes.';
        if (local && editor) apply(draft());
        else if (editor) editor.presentation(draft());
        if (editorPreview && editor) previewNotify(draft());
      };
      const returnFocus = document.activeElement;
      state.finish = (saved, value) => {
        if (session !== state) return;
        loading.abort();
        editor?.destroy();
        workspace.remove();
        session = null;
        if (local) {
          document.body.removeAttribute('data-home-editing');
          homeSave.hidden = homeCancel.hidden = true;
          closeOptions();
          optionsButton.hidden = true;
          editButton.hidden = !adult;
          if (saved && id) managedLayout = value;
          apply(saved ? value : previous);
          homeStatus.textContent = saved ? 'Home layout saved.' : 'Layout changes cancelled.';
          editButton.focus({ preventScroll: true });
        } else {
          if (saved && id === currentScreen) { managedLayout = value; apply(value); }
          returnFocus?.focus({ preventScroll: true });
        }
      };
      close.onclick = () => { if (!state.busy) state.finish(false); };
      copy.addEventListener('change', changed);
      inputs.find(input => input.name === 'forecast').onchange = changed;
      resetButton.onclick = () => { fill(null); gridChanged = true; changed(); };
      saveButton.onclick = async () => {
        if (session !== state || state.busy || !editor || !adult || editorPreview) return;
        state.busy = true;
        setDisabled(true);
        saveButton.textContent = 'Saving…';
        message.textContent = 'Saving…';
        try {
          const value = draft();
          if (id) {
            await api(`/api/devices/${id}/layout`, { method: 'PUT', body: JSON.stringify(value) });
            onSaved(id);
          } else {
            localStorage.setItem(storageKey, JSON.stringify(value));
          }
          state.finish(true, value);
        } catch (error) { message.textContent = id ? error.message : 'Layout could not be saved. Allow browser storage and try again.'; if (local) showOptions(); }
        finally {
          state.busy = false;
          if (session === state) { saveButton.textContent = local ? 'Save' : 'Save layout'; setDisabled(false); }
        }
      };
      const header = document.createElement('div');
      header.className = 'workspace-heading';
      if (!local) header.append(heading, saveButton, close);
      const displaySettings = document.createElement('details');
      displaySettings.className = 'inline-display-settings';
      const summary = document.createElement('summary');
      summary.textContent = 'Display settings';
      displaySettings.append(summary, copy);
      if (!local) workspace.append(description);
      workspace.append(displaySettings);
      if (!local) { workspace.prepend(header); workspace.append(message); }
      const editorHost = document.createElement('div');
      editorHost.className = 'visual-editor-host';
      workspace.append(editorHost);
      if (local) {
        document.querySelector('#home-layout-options').append(workspace);
        closeOptions();
        optionsButton.hidden = false;
        document.body.setAttribute('data-home-editing', '');
        homeSave.hidden = homeCancel.hidden = false;
        editButton.hidden = true;
      } else {
        const target = document.querySelector(`[data-edit-screen-layout="${id}"]`)?.closest('.screen-card');
        if (!target) { session = null; return; }
        target.append(workspace);
        workspace.scrollIntoView({ block: 'start' });
      }
      let viewport = { width: innerWidth, height: innerHeight };
      setDisabled(true);
      close.disabled = false;
      try {
        const result = id ? await api(`/api/devices/${id}/layout`) : { layout: appliedLayout };
        if (session !== state) return;
        viewport = reportedViewport || result.viewport || viewport;
        const initial = result.layout || (local ? previous : null);
        if (local) runtimeGrid.update(initial?.grid, normalizeDashboardLayout(initial).cards);
        editor = local ? createVisualGridEditor({
          parent: editorHost, grid: initial?.grid,
          liveStage: runtimeGrid.element(),
          overlay: previewOverlay,
          onChange: () => { gridChanged = true; changed(); },
          initialCards: normalizeDashboardLayout(initial).cards,
          configure(widget, settings) {
            const help = document.createElement('p');
            help.textContent = widget === 'meals' ? 'Planned meals for today and the next seven days.' : cardDescriptions.find(([id]) => id === widget)?.[2] || 'Use Calendar for the full calendar. This widget shares the same events.';
            settings.append(help);
            if (widget !== 'calendar') {
              const label = document.createElement('label');
              label.className = 'check-label';
              const input = document.createElement('input');
              input.type = 'checkbox'; input.dataset.widgetVisible = widget;
              input.checked = normalizeDashboardLayout(initial).cards[widget] === true;
              input.onchange = () => { draftCards[widget] = input.checked; editor.cards(draftCards); changed(); };
              label.append(input, document.createTextNode(' Show on Home'));
              settings.append(label);
            }
            if (widget === 'weather') settings.append(inputs.find(input => input.name === 'forecast').closest('label'));
          },
          onVisibility(widget, visible) {
            draftCards[widget] = visible;
            changed();
          },
        }) : await createRemoteDashboardEditor({
          parent: editorHost, id, layout: normalizeDashboardLayout(initial), viewport, signal: loading.signal,
          onChange(value) {
            if (session !== state) return;
            const normalized = normalizeDashboardLayout(value);
            draftCards = { ...normalized.cards };
            for (const input of inputs) input.value = normalized[input.name];
            gridChanged = true;
            state.dirty = true;
            message.textContent = 'Unsaved layout changes.';
          },
        });
        if (session !== state) { editor.destroy(); return; }
        if (!local && reportedViewport) editor.viewport(reportedViewport);
        if (editorPreview) state.previewControls = {
          value: draft,
          tools: editorHost.querySelector('.grid-extra-tools'),
          widgets: editorHost.querySelector('.grid-visibility-list'),
          update(grid) {
            baseGrid = normalizeDashboardGrid(grid) || defaultDashboardGrid();
            gridChanged = false;
            editor.update(baseGrid);
            apply(draft());
          },
          cards(cards) { draftCards = { ...cards }; editor.cards(cards); apply(draft()); },
          presentation(value) {
            for (const input of inputs) input.value = value[input.name];
            apply(draft());
          },
          disabled: setDisabled,
          destroy: () => state.finish(false),
        };
        fill(initial);
        message.textContent = local ? 'Editing Home. Changes are not saved yet.' : 'Editing this screen only. Save updates its preview and connected display.';
        setDisabled(false);
        saveButton.focus({ preventScroll: true });
      } catch (error) {
        if (session !== state) return;
        message.textContent = error.message;
        if (local) showOptions();
        close.disabled = false;
      }
    },
  };
  editButton.onclick = () => controller.editRemote(currentScreen, 'Home', true);
  editVisual.onclick = () => {
    document.querySelector('#appearance-dialog').close();
    document.querySelector('[data-nav="home"]').click();
    requestAnimationFrame(() => editButton.click());
  };
  return controller;
}
