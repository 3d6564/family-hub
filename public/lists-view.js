import itemCatalog from './list-item-catalog.json' with { type: 'json' };

const $ = selector => document.querySelector(selector);
const MAX_ITEM_SUGGESTIONS = 8;

function buildItemSuggestionIndex(history) {
  const unique = new Map();
  const add = (value, source, aliases = []) => {
    const name = typeof value === 'string' ? value.trim() : '';
    const normalized = name.toLowerCase();
    if (!normalized) return;
    let item = unique.get(normalized);
    if (!item) {
      item = { name, normalized, source, searchTerms: new Set([normalized]) };
      unique.set(normalized, item);
    } else {
      item.source = Math.min(item.source, source);
    }
    for (const alias of Array.isArray(aliases) ? aliases : []) {
      const term = typeof alias === 'string' ? alias.trim().toLowerCase() : '';
      if (term) item.searchTerms.add(term);
    }
  };
  for (const name of Array.isArray(history) ? history : []) add(name, 0);
  for (const item of itemCatalog.items) add(item.name, 1, item.aliases);
  return [...unique.values()];
}

function getMatchRank(item, needle) {
  if (!needle || item.normalized.startsWith(needle)) return 0;
  for (const term of item.searchTerms) {
    if (term !== item.normalized && term.startsWith(needle)) return 1;
  }
  if (item.normalized.includes(needle)) return 2;
  for (const term of item.searchTerms) {
    if (term.includes(needle)) return 3;
  }
  return -1;
}

function compareSuggestions(left, rightItem, rightRank) {
  return left.rank - rightRank
    || left.item.source - rightItem.source
    || left.item.name.localeCompare(rightItem.name, undefined, { sensitivity: 'base' });
}

function matchItemSuggestions(query, index) {
  const needle = typeof query === 'string' ? query.trim().toLowerCase() : '';
  const matches = [];
  for (const item of index) {
    const rank = getMatchRank(item, needle);
    if (needle && (item.normalized === needle || rank < 0)) continue;
    let position = 0;
    while (position < matches.length && compareSuggestions(matches[position], item, rank) <= 0) position++;
    if (position >= MAX_ITEM_SUGGESTIONS) continue;
    matches.splice(position, 0, { item, rank });
    if (matches.length > MAX_ITEM_SUGGESTIONS) matches.pop();
  }
  return matches.map(({ item }) => item.name);
}

/** Return up to eight unique substring matches, ranking typed prefixes first.
 *
 * @param {string} query Text entered in a list's add-item field.
 * @param {string[]} history Names from lists already available to this session.
 * @returns {string[]} Unique matching names, with typed-prefix matches first.
 */
export function suggestListItemNames(query, history = []) {
  return matchItemSuggestions(query, buildItemSuggestionIndex(history));
}

/** Build selected-list panels with local catalog/history autocomplete, draft-preserving forms, and adult connection settings. */
export function createListsView({ api, settingsForms, getMe }) {
  let busy = false, loading = false, refreshAgain = false, revision = 0, saved, activeId, nextPanel = 0, itemSuggestionIndex = buildItemSuggestionIndex([]);
  const panels = new Map(), drafts = new Map(), wide = matchMedia('(min-width:1000px)');
  const adult = () => getMe()?.user?.role === 'adult';
  const status = (message, state = 'ready') => {
    const node = $('#list-status');
    node.textContent = message;
    node.dataset.state = state;
  };
  const endpoint = listId => `/api/lists/anylist/${encodeURIComponent(listId)}/items`;

  function closeSuggestions(panel) {
    panel.activeSuggestion = -1;
    panel.suggestions.hidden = true;
    panel.input.setAttribute('aria-expanded', 'false');
    panel.input.removeAttribute('aria-activedescendant');
    panel.suggestions.querySelectorAll('[role="option"]').forEach(option => option.setAttribute('aria-selected', 'false'));
  }

  function updateSuggestions(panel, open = true) {
    const names = matchItemSuggestions(panel.input.value, itemSuggestionIndex);
    panel.activeSuggestion = -1;
    panel.suggestions.replaceChildren(...names.map((name, index) => {
      const option = document.createElement('div');
      option.className = 'list-item-suggestion'; option.id = `${panel.suggestions.id}-option-${index}`;
      option.dataset.kioskSuggestion = 'true'; option.setAttribute('role', 'option'); option.setAttribute('aria-selected', 'false');
      option.textContent = name;
      option.onpointerdown = event => event.preventDefault();
      option.onclick = () => {
        panel.input.value = name;
        drafts.set(panel.input.dataset.listDraft, name);
        closeSuggestions(panel);
        panel.input.focus({ preventScroll: true });
      };
      return option;
    }));
    panel.suggestions.hidden = !open || !names.length;
    panel.input.setAttribute('aria-expanded', String(!panel.suggestions.hidden));
    panel.input.removeAttribute('aria-activedescendant');
  }

  function setActiveSuggestion(panel, index) {
    const options = [...panel.suggestions.querySelectorAll('[role="option"]')];
    if (!options.length) return;
    panel.activeSuggestion = (index + options.length) % options.length;
    options.forEach((option, optionIndex) => option.setAttribute('aria-selected', String(optionIndex === panel.activeSuggestion)));
    const active = options[panel.activeSuggestion];
    panel.input.setAttribute('aria-activedescendant', active.id);
    active.scrollIntoView({ block: 'nearest' });
  }

  function layout() {
    const entries = [...panels.values()], tabbed = entries.length > 1 && (!wide.matches || entries.length > 3);
    if (!panels.has(activeId)) activeId = panels.keys().next().value;
    $('#list-tabs').hidden = !tabbed;
    $('#list-panels').dataset.mode = tabbed ? 'tabs' : 'columns';
    $('#list-panels').style.setProperty('--list-columns', String(Math.max(1, entries.length)));
    for (const [id, panel] of panels) {
      const selected = id === activeId;
      panel.tab.classList.toggle('active', selected); panel.tab.setAttribute('aria-selected', String(selected)); panel.tab.tabIndex = selected ? 0 : -1;
      panel.root.hidden = tabbed && !selected;
      panel.root.setAttribute('role', tabbed ? 'tabpanel' : 'region');
      panel.root.setAttribute('aria-labelledby', tabbed ? panel.tab.id : panel.heading.id);
    }
  }

  function noteField() {
    const field = document.createElement('textarea');
    field.name = 'notes'; field.rows = 2; field.maxLength = 10000;
    field.autocomplete = 'off';
    return field;
  }

  // Keep the open form connected while refreshing the rows on either side of it.
  function createNoteEditor(listId) {
    const form = document.createElement('form'), label = document.createElement('label');
    const field = noteField(), save = document.createElement('button'), cancel = document.createElement('button');
    let current, submitted;
    form.className = 'list-note-editor'; form.hidden = true;
    save.type = 'submit'; save.textContent = 'Save note';
    cancel.type = 'button'; cancel.className = 'cancel-note'; cancel.textContent = 'Cancel';
    const warning = document.createElement('p');
    warning.setAttribute('role', 'status');
    const resolve = document.createElement('button');
    resolve.type = 'button'; resolve.className = 'review-note'; resolve.textContent = 'Keep my draft for saving';
    warning.style.maxHeight = '25vh';
    warning.style.overflowY = 'auto';
    warning.tabIndex = 0;
    warning.style.whiteSpace = 'pre-wrap';
    warning.style.overflowWrap = 'anywhere';
    label.append(field); form.append(warning, resolve, label, save, cancel);
    function reconcile(latest, fresh = false) {
      if (fresh && latest && submitted === field.value && submitted === latest.notes) {
        const restore = form.contains(document.activeElement);
        const id = current.id;
        close();
        if (restore) returnTarget(id)?.focus();
        return;
      }
      const focused = document.activeElement;
      const conflict = !!latest && latest.notes !== current.notes;
      save.hidden = !latest || conflict;
      resolve.hidden = !conflict;
      warning.hidden = !save.hidden;
      cancel.textContent = latest ? 'Cancel' : 'Discard draft';
      let message = '';
      if (!latest) message = `“${current.name}” is no longer on this list. Copy your draft before discarding it.`;
      else if (conflict) message = `AnyList changed this note. Review the latest version before saving your draft:\n${latest.notes || '(empty note)'}`;
      if (warning.textContent !== message) warning.textContent = message;
      resolve.onclick = conflict ? () => {
        current = latest;
        reconcile(latest);
        field.focus({ preventScroll: true });
      } : null;
      if ((focused === save && save.hidden) || (focused === resolve && resolve.hidden)) {
        (conflict ? resolve : field).focus();
      }
    }
    function returnTarget(id) {
      const panel = panels.get(listId);
      return panel && ([...panel.items.querySelectorAll('[data-note-item]')].find(button => button.dataset.noteItem === id) || panel.input);
    }
    function close() {
      current = submitted = undefined; field.value = ''; form.hidden = true;
    }
    cancel.onclick = () => {
      const target = returnTarget(current.id);
      close();
      target?.focus({ preventScroll: true });
    };
    form.onsubmit = event => {
      event.preventDefault();
      if (!current || save.hidden) return;
      const id = current.id;
      submitted = field.value;
      const body = JSON.stringify({ notes: submitted, previousNotes: current.notes || '' });
      action(async () => {
        const data = await api(`${endpoint(listId)}/${encodeURIComponent(current.id)}`, { method: 'PATCH', body });
        close();
        return data;
      }, () => current ? field : returnTarget(id));
    };
    function open(item, row) {
      if (current && current.id !== item.id) {
        status('Save or cancel the open note first.', 'error');
      } else if (!current) {
        current = item;
        reconcile(item);
        field.setAttribute('aria-label', `Note for ${item.name}`);
        row.after(form);
        field.value = item.notes || ''; form.hidden = false;
      }
      field.focus({ preventScroll: true });
      field.scrollIntoView({ block: 'nearest' });
    }
    return { form, open, close, reconcile, returnTarget, get itemId() { return current?.id; } };
  }

  function createPanel(list) {
    const index = nextPanel++, root = document.createElement('section'); root.className = 'shared-list-panel'; root.dataset.listId = list.id; root.id = `shared-list-${index}`;
    const heading = document.createElement('h3'); heading.id = `shared-list-heading-${index}`;
    const connection = document.createElement('p'); connection.className = 'connection-status'; connection.setAttribute('role', 'status');
    const form = document.createElement('form'); form.className = 'list-add-form'; form.dataset.listAdd = list.id;
    const field = document.createElement('div'); field.className = 'list-add-field';
    const label = document.createElement('label'); label.append('New item');
    const input = document.createElement('input'); input.name = 'name'; input.maxLength = 500; input.autocomplete = 'off'; input.required = true; input.dataset.listDraft = list.id;
    input.value = drafts.get(list.id) || '';
    const suggestions = document.createElement('div'); suggestions.id = `list-item-suggestions-${index}`;
    suggestions.className = 'list-item-suggestions'; suggestions.setAttribute('role', 'listbox');
    suggestions.setAttribute('aria-label', `Suggestions for ${list.name}`); suggestions.hidden = true;
    input.setAttribute('role', 'combobox'); input.setAttribute('aria-autocomplete', 'list');
    input.setAttribute('aria-controls', suggestions.id); input.setAttribute('aria-expanded', 'false');
    label.append(input); field.append(label);
    const entry = document.createElement('div'); entry.className = 'list-entry';
    const note = noteField(), editor = createNoteEditor(list.id);
    note.rows = 1; note.placeholder = 'Note (optional)';
    note.setAttribute('aria-label', 'New item note (optional)');
    entry.append(field, note, suggestions);
    const add = document.createElement('button'); add.type = 'submit'; add.textContent = 'Add item';
    form.append(entry, add);
    const panel = { root, heading, connection, form, input, note, editor, items: null, tab: null, suggestions, activeSuggestion: -1 };
    input.oninput = () => { drafts.set(list.id, input.value); updateSuggestions(panel); };
    input.onfocus = () => updateSuggestions(panel);
    input.onblur = () => closeSuggestions(panel);
    input.onkeydown = event => {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        if (suggestions.hidden) updateSuggestions(panel);
        const count = suggestions.querySelectorAll('[role="option"]').length;
        if (!suggestions.hidden && count) {
          event.preventDefault();
          const next = panel.activeSuggestion < 0
            ? event.key === 'ArrowDown' ? 0 : count - 1
            : panel.activeSuggestion + (event.key === 'ArrowDown' ? 1 : -1);
          setActiveSuggestion(panel, next);
        }
      } else if (event.key === 'Enter' && panel.activeSuggestion >= 0) {
        event.preventDefault();
        suggestions.querySelectorAll('[role="option"]')[panel.activeSuggestion]?.click();
      } else if (event.key === 'Escape' && !suggestions.hidden) {
        event.preventDefault(); closeSuggestions(panel);
      } else if (event.key === 'Tab') closeSuggestions(panel);
    };
    form.onsubmit = event => {
      event.preventDefault(); closeSuggestions(panel); const name = input.value;
      action(async () => {
        const data = await api(endpoint(list.id), { method: 'POST', body: JSON.stringify({ name, notes: note.value || undefined }) });
        drafts.delete(list.id); input.value = ''; note.value = '';
        return data;
      }, input);
    };
    const items = document.createElement('div'); items.className = 'list-items'; panel.items = items;
    if (!panels.size) { form.id = 'list-add-form'; items.id = 'list-items'; }
    items.append(editor.form);
    root.append(heading, connection, form, items);
    const tab = document.createElement('button'); tab.type = 'button'; tab.dataset.listTab = list.id; tab.id = `shared-list-tab-${index}`; tab.setAttribute('role', 'tab'); tab.setAttribute('aria-controls', root.id);
    tab.onclick = () => { activeId = list.id; layout(); };
    tab.onkeydown = event => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault(); const ids = [...panels.keys()], position = ids.indexOf(list.id);
      activeId = event.key === 'Home' ? ids[0] : event.key === 'End' ? ids.at(-1) : ids[(position + (event.key === 'ArrowRight' ? 1 : -1) + ids.length) % ids.length];
      layout(); panels.get(activeId).tab.focus();
    };
    panel.tab = tab;
    updateSuggestions(panel, false);
    return panel;
  }

  function render(data, refreshed = false) {
    saved = data;
    const focused = document.activeElement, focusList = focused?.closest('[data-list-id]')?.dataset.listId, focusItem = focused?.dataset.listItem;
    const focusNote = focused?.dataset.noteItem;
    const lists = data.enabled ? data.lists : [];
    itemSuggestionIndex = buildItemSuggestionIndex(lists.flatMap(list => Array.isArray(list.items) ? list.items.map(item => item?.name) : []));
    $('#list-name').textContent = lists.length === 1 ? lists[0].name : 'Lists';
    status(!lists.length ? 'No shared lists are enabled. An adult can connect AnyList in Settings → Connections.' : 'Changes are shared with AnyList.', lists.length ? 'ready' : 'empty');
    for (const [id, panel] of panels) if (!lists.some(list => list.id === id)) {
      drafts.set(id, panel.input.value); panel.root.remove(); panel.tab.remove(); panels.delete(id);
    }
    for (const list of lists) {
      let panel = panels.get(list.id);
      if (!panel) { panel = createPanel(list); panels.set(list.id, panel); }
      panel.heading.textContent = list.name; panel.tab.textContent = list.name;
      updateSuggestions(panel, document.activeElement === panel.input);
      panel.connection.textContent = list.stale ? 'Showing saved items. This list has not refreshed. Ask an adult to check the connection.' : list.lastSuccessAt ? `Updated ${new Date(list.lastSuccessAt).toLocaleString()}` : 'Waiting for an update.';
      panel.connection.dataset.state = list.stale ? 'stale' : list.lastSuccessAt ? 'ready' : 'pending';
      const editor = panel.editor;
      // Keep the draft recoverable while its list is still shared.
      for (const child of [...panel.items.children]) if (child !== editor.form) child.remove();
      let anchor = editor.form;

      for (const checked of [false, true]) {
        const items = list.items.filter(item => item.checked === checked);
        if (!items.length) continue;
        const heading = document.createElement('h4'); heading.textContent = checked ? 'Completed' : 'To buy'; panel.items.insertBefore(heading, anchor);
        for (const item of items) {
          const row = document.createElement('div'); row.className = 'check-row list-row';
          const label = document.createElement('label'), input = document.createElement('input'), copy = document.createElement('span');
          input.type = 'checkbox'; input.checked = checked; input.dataset.listItem = item.id;
          const quantity = [item.quantity, item.quantityUnit].filter(Boolean).join(' ');
          copy.textContent = `${quantity ? `${quantity} ` : ''}${item.name}`;
          if (item.notes) { const note = document.createElement('small'); note.className = 'muted'; note.textContent = item.notes; copy.append(note); }
          label.append(input, copy); row.append(label);
          input.onchange = () => action(() => api(`${endpoint(list.id)}/${encodeURIComponent(item.id)}`, { method: 'PATCH', body: JSON.stringify({ checked: input.checked }) }));
          const edit = document.createElement('button'); edit.type = 'button';
          edit.textContent = item.notes ? 'Edit note' : 'Add note';
          edit.setAttribute('aria-label', `${edit.textContent} for ${item.name}`);
          edit.dataset.noteItem = item.id;
          edit.onclick = () => editor.open(item, row);
          row.append(edit);
          if (checked && adult()) {
            const button = document.createElement('button'); button.type = 'button'; button.className = 'adult-only'; button.textContent = 'Delete'; button.setAttribute('aria-label', `Delete completed item ${item.name}`);
            button.onclick = () => { if (confirm(`Delete completed item “${item.name}” from ${list.name} in AnyList?`)) action(() => api(`${endpoint(list.id)}/${encodeURIComponent(item.id)}`, { method: 'DELETE' })); };
            row.append(button);
          }
          panel.items.insertBefore(row, anchor);
          if (item.id === editor.itemId) anchor = null;
        }
      }
      if (editor.itemId) editor.reconcile(list.items.find(item => item.id === editor.itemId), refreshed && !list.stale);
      if (!list.items.length) { const message = document.createElement('p'); message.textContent = 'The list is empty. Add an item above.'; panel.items.append(message); }
      // Avoid moving the focused add form: doing so would close the kiosk keyboard.
      if (panel.root.parentElement !== $('#list-panels')) $('#list-panels').append(panel.root);
      if (panel.tab.parentElement !== $('#list-tabs')) $('#list-tabs').append(panel.tab);
    }
    const ordered = lists.map(list => [list.id, panels.get(list.id)]);
    panels.clear();
    ordered.forEach(([id, panel], index) => {
      panels.set(id, panel);
      panel.form.id = index === 0 ? 'list-add-form' : `${panel.root.id}-add`;
      panel.items.id = index === 0 ? 'list-items' : `${panel.root.id}-items`;
      if ($('#list-panels').children[index] !== panel.root) $('#list-panels').insertBefore(panel.root, $('#list-panels').children[index] || null);
      if ($('#list-tabs').children[index] !== panel.tab) $('#list-tabs').insertBefore(panel.tab, $('#list-tabs').children[index] || null);
    });
    layout();
    if (focusNote) panels.get(focusList)?.editor.returnTarget(focusNote)?.focus({ preventScroll: true });
    if (focusItem && panels.has(focusList)) [...panels.get(focusList).items.querySelectorAll('[data-list-item]')].find(input => input.dataset.listItem === focusItem)?.focus({ preventScroll: true });
  }

  async function action(work, returnFocus) {
    if (busy) return;
    const focused = returnFocus || document.activeElement;
    busy = true; revision++; $('#shared-list').setAttribute('aria-busy', 'true');
    for (const control of document.querySelectorAll('#shared-list input,#shared-list textarea,#shared-list button')) control.disabled = true;
    status('Saving to AnyList…', 'saving');
    try { render(await work()); }
    catch (error) { if (saved) render(saved); status(error.message, 'error'); }
    finally {
      busy = false; $('#shared-list').removeAttribute('aria-busy');
      for (const control of document.querySelectorAll('#shared-list input,#shared-list textarea,#shared-list button')) control.disabled = false;
      const target = typeof focused === 'function' ? focused() : focused;
      if (target?.isConnected && target.getClientRects().length) target.focus({ preventScroll: true });
      if (refreshAgain) { refreshAgain = false; refresh(); }
    }
  }

  async function refresh(force = false) {
    if (busy || loading) { refreshAgain = true; return; }
    loading = true; const version = revision;
    if (!saved) status('Loading lists…', 'loading');
    try { const data = await api(`/api/lists/anylist${force ? '?refresh=1' : ''}`); if (!busy && version === revision) render(data, true); }
    catch (error) { if (!busy && version === revision) status(error.message, 'error'); }
    finally { loading = false; if (refreshAgain) { refreshAgain = false; refresh(); } }
  }

  function clearDrafts() {
    drafts.clear(); for (const panel of panels.values()) {
      panel.input.value = ''; panel.note.value = ''; panel.editor.close();
    }
    revision++; saved = undefined;
  }

  function renderSettings(data) {
    const connect = $('#anylist-connect-form'), configure = $('#anylist-config-form');
    $('#anylist-status').textContent = !data.keyReady ? 'Host setup needed: set FAMILY_HUB_INTEGRATION_KEY before connecting.' : !data.connected ? 'Not connected.' : `${data.state === 'disabled' ? 'Disabled' : data.state === 'error' ? 'Update failed. Check the connection or reconnect.' : 'Connected'}${data.lastSuccessAt ? ` · Last updated ${new Date(data.lastSuccessAt).toLocaleString()}` : ''}. AnyList is the source of truth.`;
    if (!settingsForms.busy(connect)) { for (const field of connect.elements) field.disabled = !data.keyReady; settingsForms.update(connect); }
    configure.hidden = !data.connected; $('#anylist-actions').hidden = !data.connected;
    if (!settingsForms.dirty(configure) && !settingsForms.busy(configure)) {
      const choices = $('#anylist-list-choices'), ids = data.listIds;
      choices.replaceChildren();
      const lists = [...data.lists, ...ids.filter(id => !data.lists.some(list => list.id === id)).map(id => ({ id, name: `Unavailable list (${id})` }))];
      for (const list of lists) {
        const label = document.createElement('label'); label.className = 'check-label';
        const input = document.createElement('input'); input.type = 'checkbox'; input.name = 'listIds'; input.value = list.id; input.checked = ids.includes(list.id);
        label.append(input, document.createTextNode(list.name)); choices.append(label);
      }
      configure.elements.enabled.checked = data.enabled; settingsForms.mark(configure);
    }
  }

  async function settings() {
    if (!adult()) return;
    let form = $('#anylist-connect-form');
    if (!form) {
      const root = $('#integrations-grid');
      const panel = document.createElement('section');
      panel.id = 'anylist-integration';
      panel.className = 'integration-card';
      panel.setAttribute('aria-labelledby', 'anylist-integration-title');
      panel.innerHTML = '<div class="integration-card-heading"><div><h4 id="anylist-integration-title">AnyList</h4><p class="muted">Share selected grocery or household lists. Adults and paired displays can add and check items; only adults can delete completed items.</p></div></div><p class="muted">This is an unofficial connection. Family Hub stores only items from selected lists. Your password is used for sign-in and is not saved.</p><p id="anylist-status" role="status">Loading connection…</p><form id="anylist-connect-form" class="settings-form"><label>AnyList email<input name="email" type="email" maxlength="254" autocomplete="username" required></label><label>AnyList password<input name="password" type="password" maxlength="4096" autocomplete="current-password" required></label><button>Connect / reconnect</button></form><form id="anylist-config-form" class="settings-form" hidden><fieldset><legend>Shared lists</legend><div id="anylist-list-choices"></div></fieldset><p class="muted">Up to three lists appear together on wide screens. Larger selections and phones use tabs.</p><label class="check-label"><input name="enabled" type="checkbox"> Enable shared lists</label><button>Save list settings</button></form><div id="anylist-actions" class="screen-card-actions" hidden><button id="anylist-discover" type="button">Refresh available lists</button><button id="anylist-disconnect" type="button">Disconnect AnyList</button></div>';
      root.append(panel);
      form = $('#anylist-connect-form');
      form.onsubmit = event => {
        event.preventDefault(); settingsForms.run(form, async () => {
          const data = await api('/api/integrations/anylist/connect', { method: 'POST', body: JSON.stringify(Object.fromEntries(new FormData(form))) });
          form.reset(); settingsForms.mark($('#anylist-config-form')); renderSettings(data); clearDrafts(); await refresh();
        });
      };
      const configure = $('#anylist-config-form');
      configure.onsubmit = event => {
        event.preventDefault(); settingsForms.run(configure, async () => {
          const listIds = [...configure.querySelectorAll('[name=listIds]:checked')].map(input => input.value);
          const data = await api('/api/integrations/anylist', { method: 'PUT', body: JSON.stringify({ listIds, enabled: configure.elements.enabled.checked }) });
          renderSettings(data); revision++; saved = undefined; await refresh();
        });
      };
      const control = (selector, work) => { $(selector).onclick = async () => {
        const button = $(selector); if (button.disabled || !settingsForms.guard(root)) return;
        button.disabled = true; root.setAttribute('aria-busy', 'true');
        try { await work(); } catch (error) { $('#anylist-status').textContent = error.message; }
        finally { button.disabled = false; root.removeAttribute('aria-busy'); }
      }; };
      control('#anylist-discover', async () => renderSettings(await api('/api/integrations/anylist/refresh', { method: 'POST' })));
      control('#anylist-disconnect', async () => {
        if (!confirm('Disconnect AnyList and remove saved tokens and list data from Family Hub?')) return;
        await api('/api/integrations/anylist', { method: 'DELETE' });
        configure.reset(); settingsForms.mark(configure); form.reset(); settingsForms.mark(form);
        await settings(); clearDrafts(); await refresh();
      });
      settingsForms.watch(root);
    }
    try { renderSettings(await api('/api/integrations/anylist')); }
    catch (error) { $('#anylist-status').textContent = `${error.message} Reopen Connections to retry.`; }
  }

  wide.addEventListener('change', layout);
  $('#list-refresh').onclick = () => refresh(true);
  setInterval(() => { if (document.body.dataset.view === 'lists' && !$('#app').hidden) refresh(); }, 60000);
  return { refresh, settings, isBusy: () => busy };
}
