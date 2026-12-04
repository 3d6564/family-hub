/** List manually selected holiday palettes; no calendar dates activate them. */
export const holidayThemes = [
  ['christmas', 'Christmas · Snowflakes'],
  ['christmas-photo', 'Christmas · Ornaments'],
  ['halloween', 'Halloween'],
  ['valentine', "Valentine’s Day"],
  ['thanksgiving', 'Thanksgiving'],
];

const holidayDescriptions = {
  christmas: 'Faded snowflakes, evergreen garlands, and cream-and-gold panels',
  'christmas-photo': 'Softly faded ornament photography with warm champagne accents',
  halloween: 'Pumpkins, midnight webs, and a violet-and-amber frame',
  valentine: 'Heart garlands, rose ribbons, and a blush frame',
  thanksgiving: 'Copper leaves, harvest berries, and a warm autumn frame',
};

/** Share Christmas framing while keeping each manually selected variant distinct. */
function holidayFamily(theme) {
  return theme.startsWith('christmas') ? 'christmas' : theme;
}

/** Group device colors, holiday themes, and dashboard controls in keyboard-accessible tabs. */
export function setupAppearanceTabs() {
  const dialog = document.querySelector('#appearance-dialog');
  const colors = document.querySelector('#device-theme-options');
  if (!dialog || !colors) return;
  document.querySelector('#appearance-title').textContent = 'Appearance';
  dialog.querySelector(':scope > .muted').textContent = 'Choose colors, a holiday theme, or a dashboard layout for this device.';
  const tabs = document.createElement('div');
  tabs.className = 'appearance-tabs';
  tabs.setAttribute('role', 'tablist');
  tabs.setAttribute('aria-label', 'Appearance categories');
  const holidays = document.createElement('div');
  holidays.id = 'holiday-theme-options';
  holidays.className = 'appearance-palettes holiday-theme-options';
  colors.before(tabs);
  colors.after(holidays);
  const panels = [colors, holidays, document.querySelector('#dashboard-layout-options')];
  const buttons = ['Colors', 'Holiday themes', 'Dashboard'].map((label, index) => {
    const tab = document.createElement('button');
    tab.type = 'button';
    tab.id = `appearance-tab-${['colors', 'holidays', 'dashboard'][index]}`;
    tab.textContent = label;
    tab.setAttribute('role', 'tab');
    tab.setAttribute('aria-controls', panels[index].id);
    panels[index].setAttribute('role', 'tabpanel');
    panels[index].setAttribute('aria-labelledby', tab.id);
    panels[index].removeAttribute('aria-label');
    tabs.append(tab);
    tab.onclick = () => select(index);
    tab.onkeydown = event => {
      let next;
      if (event.key === 'Home') next = 0;
      else if (event.key === 'End') next = panels.length - 1;
      else if (event.key === 'ArrowRight') next = (index + 1) % panels.length;
      else if (event.key === 'ArrowLeft') next = (index + panels.length - 1) % panels.length;
      else return;
      event.preventDefault();
      select(next);
      buttons[next].focus();
    };
    return tab;
  });
  function select(index) {
    panels.forEach((panel, position) => {
      panel.hidden = position !== index;
      buttons[position].setAttribute('aria-selected', String(position === index));
      buttons[position].tabIndex = position === index ? 0 : -1;
    });
  }
  for (const [name] of holidayThemes) {
    const button = colors.querySelector(`[data-device-theme="${name}"]`);
    if (!button) continue;
    button.classList.add('holiday-theme-choice');
    const preview = document.createElement('span');
    preview.className = 'holiday-preview-art';
    preview.dataset.holidayPreview = name;
    preview.setAttribute('aria-hidden', 'true');
    const description = document.createElement('small');
    description.textContent = holidayDescriptions[name];
    button.prepend(preview);
    button.append(description);
    holidays.append(button);
  }
  select(0);
}

/** Draw one repeatable frame motif using only local, decorative vector shapes. */
function frameArtwork(theme) {
  const berries = (x, y) => `<g fill="#b73f49"><circle cx="${x}" cy="${y}" r="3"/><circle cx="${x + 5}" cy="${y + 3}" r="3"/><circle cx="${x - 1}" cy="${y + 6}" r="3"/></g>`;
  let shapes = '';
  if (theme === 'christmas-photo') {
    shapes = '<path d="M0 5Q85 24 170 6T340 6" fill="none" stroke="#c9ac70" stroke-width="1"/>';
    for (const [x, y, radius, color] of [[35, 28, 12, '#9e293b'], [105, 18, 9, '#dabd7c'], [192, 33, 14, '#a93240'], [279, 21, 10, '#d4b775']]) {
      shapes += `<path d="M${x} 0v${y - radius - 4}" stroke="#b8a070" stroke-width=".8"/><rect x="${x - 3}" y="${y - radius - 4}" width="6" height="5" rx="1" fill="#cbb17a"/><circle cx="${x}" cy="${y}" r="${radius}" fill="${color}" stroke="#d7bd82" stroke-width=".8"/><path d="M${x - radius * .5} ${y - radius * .25}q2-5 6-5" fill="none" stroke="#fff1ca" stroke-width="1.5" stroke-linecap="round" opacity=".75"/>`;
    }
    shapes += '<g fill="#d7bd82" opacity=".6"><circle cx="68" cy="14" r="2"/><circle cx="151" cy="24" r="1.5"/><circle cx="238" cy="12" r="2"/><circle cx="320" cy="29" r="1.5"/></g>';
  } else if (theme === 'christmas') {
    shapes = '<path d="M-20 4Q75 65 160 8T340 8" fill="none" stroke="#123e2d" stroke-width="16"/><path d="M-20 1Q75 58 160 5T340 5" fill="none" stroke="#2e6948" stroke-width="7"/>';
    for (let x = 0; x < 340; x += 16) {
      const y = 8 + 19 * Math.sin(x * Math.PI / 170) ** 2;
      shapes += `<path d="m${x} ${y} -9 -10m9 10 1 -13m-1 13 8 7m-8-7-9 5" fill="none" stroke="${x % 32 ? '#2c6545' : '#467f55'}" stroke-width="3" stroke-linecap="round"/>`;
    }
    shapes += '<path d="M-10 8Q75 60 170 12T350 12" fill="none" stroke="#b59759" stroke-width="1.2"/>';
    for (const [x, y] of [[20, 22], [92, 37], [170, 13], [247, 3], [315, 19]]) {
      shapes += `<circle cx="${x}" cy="${y}" r="4" fill="#f8da87" stroke="#fff2c1" stroke-width="1.5"/>`;
    }
    for (const [x, y, color] of [[55, 32, '#b83b49'], [135, 22, '#d3ae62'], [275, 12, '#b83b49']]) {
      shapes += `<path d="M${x} ${y}v8" stroke="#b59759"/><rect x="${x - 3}" y="${y + 7}" width="6" height="4" rx="1" fill="#d8bb78"/><circle cx="${x}" cy="${y + 19}" r="10" fill="${color}" stroke="#e6c986"/><path d="M${x - 5} ${y + 15}q2-4 6-3" fill="none" stroke="#fff4d7" stroke-width="1.5"/>`;
    }
    shapes += berries(10, 10) + berries(194, 6);
  } else if (theme === 'halloween') {
    shapes = '<g fill="none" stroke="#b59bc8" stroke-width="1.1" opacity=".8"><path d="M0 0h74M0 0v65M0 0l62 46M0 0l31 58M0 0l70 22M0 20q17 0 19-14M0 40q30 0 39-28M0 60q46 0 59-41"/><path d="M340 0h-54M340 0v50M340 0l-44 39M340 0l-20 48M340 16q-13 0-14-12M340 34q-24 0-28-25"/></g><path d="M48 5Q150 44 300 8" fill="none" stroke="#70517e" stroke-width="1.5"/><g fill="#573561"><path d="m105 26-14-7 5 12-7 5 16-1 5 8 3-10 16-3-10-4 1-12z"/><path d="m227 21-12-6 4 10-6 5 14-2 5 7 1-9 14-3-9-4v-9z"/></g>';
    for (const x of [54, 175, 293]) {
      shapes += `<g transform="translate(${x} 39)"><path d="M0-13q0-7 5-7" fill="none" stroke="#69805a" stroke-width="3"/><ellipse rx="16" ry="13" fill="#dd842e" stroke="#9b5127"/><ellipse rx="8" ry="13" fill="none" stroke="#b96124"/><path d="m-10-3 6-2-1 6zm20 0-6-2 1 6zM-7 5l5 2 2-2 2 2 5-2-4 5h-6z" fill="#462c4d"/></g>`;
    }
    shapes += '<g fill="#e6bc76"><path d="m150 7 2 4 4 1-4 2-2 4-1-4-4-2 4-1z"/><circle cx="81" cy="44" r="2"/><circle cx="264" cy="39" r="2"/></g>';
  } else if (theme === 'valentine') {
    shapes = '<path d="M-10 3Q78 62 170 8T350 8" fill="none" stroke="#be6c82" stroke-width="1.5"/><path d="M-10 10Q80 58 170 14T350 14" fill="none" stroke="#e3b7c5" stroke-width="2"/>';
    for (const [x, y, color] of [[30, 25, '#b83f65'], [100, 39, '#e59cae'], [170, 14, '#b83f65'], [241, 6, '#d77d96'], [306, 26, '#b83f65']]) {
      shapes += `<path d="M${x} ${y - 3}v7" stroke="#ba7c8c"/><path d="M0 5C-16-6-13-17-6-17c4 0 6 3 6 5 0-2 2-5 6-5 7 0 10 11-6 22z" transform="translate(${x} ${y + 19}) scale(.8)" fill="${color}" stroke="#f2d0d8" stroke-width=".8"/>`;
    }
    shapes += '<path d="M163 9q-18-18-22-5t22 5q18-18 22-5t-22 5l-10 20 10-5 10 5z" fill="#a63659" stroke="#d78da1" stroke-width="1"/>';
  } else {
    shapes = '<path d="M-10 13Q85 46 170 13T350 13" fill="none" stroke="#95713d" stroke-width="2"/>';
    for (let x = 10; x < 340; x += 28) {
      const y = 11 + 13 * Math.sin(x * Math.PI / 170) ** 2;
      const color = ['#b45b32', '#c48f3f', '#9d4830', '#8b7538'][Math.floor(x / 28) % 4];
      shapes += `<g transform="translate(${x} ${y}) rotate(${x % 56 ? 35 : -35})"><path d="M0 0Q-20-2-18 18Q-2 21 0 0" fill="${color}"/><path d="m0 0-13 14m6-8-6-1m6 1 2 6" fill="none" stroke="#e7bd76" stroke-width=".8"/><path d="M0 0Q20-2 18 18Q2 21 0 0" fill="${color}"/><path d="m0 0 13 14" stroke="#e7bd76" stroke-width=".8"/></g>`;
    }
    shapes += berries(64, 26) + berries(210, 12) + '<g fill="#bb884d"><ellipse cx="128" cy="35" rx="7" ry="9"/><ellipse cx="295" cy="29" rx="7" ry="9"/></g><g fill="#715236"><path d="M120 33q8-12 16 0zM287 27q8-12 16 0z"/></g>';
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="340" height="72" viewBox="0 0 340 72">${shapes}</svg>`;
}

/** Draw a low-contrast wallpaper tile; content panels remain solid above it. */
function wallpaperArtwork(theme) {
  let shapes;
  if (theme === 'christmas') {
    shapes = '';
    for (const [x, y, size] of [[48, 48, 1], [144, 144, .8]]) {
      shapes += `<g transform="translate(${x} ${y}) scale(${size})" fill="none" stroke="#d6e6d2" stroke-opacity=".13" stroke-width="1.2" stroke-linecap="round">`;
      for (let angle = 0; angle < 360; angle += 60) {
        shapes += `<path transform="rotate(${angle})" d="M0 0v-35m0 7-6-5m6 5 6-5m-6 14-10-8m10 8 10-8M0-10l-8-6m8 6 8-6"/>`;
      }
      shapes += '</g>';
    }
  } else if (theme === 'halloween') {
    shapes = '<g fill="none" stroke="#b49bc7" stroke-opacity=".17" stroke-width=".8"><path d="M0 0h72M0 0v72M0 0l65 35M0 0l35 65M0 22q20 0 22-22M0 44q38 0 44-44M0 66q58 0 66-66"/></g><g fill="#d1a46f" fill-opacity=".19"><path d="m124 55 2 5 5 2-5 2-2 5-2-5-5-2 5-2z"/><circle cx="36" cy="136" r="1.8"/><circle cx="163" cy="156" r="1.3"/></g><path d="m112 126-14-8 5 13-8 4 18-1 5 8 3-10 17-3-10-5 1-10z" fill="#b49bc7" fill-opacity=".17"/>';
  } else if (theme === 'valentine') {
    shapes = '<g stroke="#e2b4bb" stroke-opacity=".13" fill="none" stroke-width=".8"><path d="M0 96Q48 0 96 96T192 96M96 0Q0 48 96 96T96 192"/><path d="M0 96Q48 192 96 96T192 96M96 0Q192 48 96 96T96 192"/></g><g fill="#e8bac3" fill-opacity=".18"><path d="M48 57C26 41 35 30 43 36l5 5 5-5c8-6 17 5-5 21zM144 153c-22-16-13-27-5-21l5 5 5-5c8-6 17 5-5 21z"/></g><g fill="#d4b079" fill-opacity=".24"><circle cx="96" cy="96" r="2"/><circle cx="0" cy="0" r="2"/></g>';
  } else {
    shapes = '<g fill="none" stroke="#d7bb85" stroke-opacity=".09" stroke-width=".8"><path d="M0 0h192v192H0zM0 96h192M96 0v192M8 8h176v176H8z"/></g>';
    for (const [x, y, angle] of [[48, 48, -25], [144, 144, 155]]) {
      shapes += `<g transform="translate(${x} ${y}) rotate(${angle})"><path d="m0-19 5 11 7-5-1 10 9 2-9 8-1 8-10-3-10 3-1-8-9-8 9-2-1-10 7 5z" fill="#d2a16b" fill-opacity=".19"/><path d="M0-12v31m0-15 8-6M0 7l-8-6" fill="none" stroke="#ead0a0" stroke-opacity=".2"/></g>`;
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="192" height="192" viewBox="0 0 192 192">${shapes}</svg>`;
}

/** Show only the selected holiday ornament without changing dates, layout, or focus. */
export function setupHolidayDecoration() {
  // A removed preview choice must not leave a stale preference on local test devices.
  if (localStorage.getItem('family-hub-device-theme') === 'christmas-grinch') localStorage.removeItem('family-hub-device-theme');
  const root = document.documentElement;
  const ornament = document.querySelector('#holiday-ornament');
  if (!ornament) return;
  // Keep decoration styling separate from the identifier used to find this element.
  ornament.classList.add('holiday-ornament');
  ornament.setAttribute('aria-hidden', 'true');
  const pumpkin = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  pumpkin.setAttribute('class', 'ornament ornament-halloween');
  pumpkin.setAttribute('viewBox', '0 0 64 80');
  pumpkin.innerHTML = '<path class="stem" d="M29 23c-2-9 3-15 9-14l-3 15z"/><ellipse class="pumpkin" cx="32" cy="46" rx="25" ry="22"/><ellipse class="rib" cx="32" cy="46" rx="13" ry="22"/><path class="rib" d="M32 24v44"/><path class="face" d="m17 42 9-3-3 8zm30 0-9-3 3 8zM20 52l8 4 4-3 4 3 8-4-5 9H25z"/>';
  ornament.append(pumpkin);
  const title = document.querySelector('.calendar .section-head > div');
  title?.classList.add('holiday-heading');
  title?.append(ornament);
  const calendar = document.querySelector('.calendar');
  const frame = document.createElement('div');
  frame.className = 'holiday-frame';
  frame.setAttribute('aria-hidden', 'true');
  frame.innerHTML = '<div class="holiday-frame-top"></div><div class="holiday-frame-bottom"></div>';
  calendar?.prepend(frame);
  const artwork = new Map(holidayThemes.map(([name]) => [name, `url("data:image/svg+xml,${encodeURIComponent(frameArtwork(name))}")`]));
  const wallpapers = new Map(holidayThemes.map(([name]) => [name, `url("data:image/svg+xml,${encodeURIComponent(wallpaperArtwork(holidayFamily(name)))}")`]));
  for (const [name, image] of artwork) {
    document.querySelector(`[data-holiday-preview="${name}"]`)?.style.setProperty('--holiday-art', image);
    document.querySelector(`[data-holiday-preview="${name}"]`)?.style.setProperty('--holiday-wallpaper', wallpapers.get(name));
  }
  const update = () => {
    const theme = root.dataset.theme;
    const selected = holidayThemes.some(([name]) => name === theme);
    ornament.hidden = !selected;
    if (selected) {
      root.dataset.holiday = holidayFamily(theme);
      root.dataset.holidayVariant = theme;
    } else {
      delete root.dataset.holiday;
      delete root.dataset.holidayVariant;
    }
    frame.hidden = !selected;
    if (selected) {
      frame.style.setProperty('--holiday-art', artwork.get(theme));
      root.style.setProperty('--holiday-wallpaper', wallpapers.get(theme));
    } else root.style.removeProperty('--holiday-wallpaper');
  };
  new MutationObserver(update).observe(root, { attributes: true, attributeFilter: ['data-theme'] });
  update();
}
