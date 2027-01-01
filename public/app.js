import { calendarFetchRange, calendarGridWindow, eventSpanDays } from './calendar-view.js';
import { createRecentRoutineCompletions, routinePeriodGroups, routineUndoKey } from './routine-view.js';
import { createSettingsForms } from './settings-forms.js';
import { createListsView } from './lists-view.js';
import { createKioskInput } from './kiosk-input.js';
import { createCalendarSettings } from './calendar-settings.js';
import { createActivityForms } from './activity-forms.js';
import { holidayThemes, setupHolidayDecoration, setupAppearanceTabs } from './holiday-theme.js';
import { setupDashboardLayout } from './dashboard-layout.js';
const $=(s,p=document)=>p.querySelector(s), $$=(s,p=document)=>[...p.querySelectorAll(s)];
let me, dashboard, members=[], routineCatalog=[], choreCatalog=[], calendarEvents=[], weatherKeys={}, deploymentVersion, cursor=new Date(), openEvent, pinnedMonth=false, shownDay=new Date().toLocaleDateString('en-CA'), shownRoutinePeriod, setupMode=false;
let weatherHasKeys = {};
const settingsForms = createSettingsForms({
  extraState: form => form.id === 'weather-form' ? JSON.stringify(weatherKeys) : '',
  onDiscard: form => { if (form.id === 'weather-form') { weatherKeys = {}; form.dataset.activeProvider = ''; showWeatherProvider(form.elements.weatherProvider.value); } if(form.id==='screen-pair-form')syncScreenPairMode(); },
});
const settingsRoot = () => $('.settings');
const activityForms = createActivityForms({
  onSaved: async form => { await refresh(); if (me.user?.role === 'adult') await loadSettings(); if (form.id === 'edit-item-form' && form.dataset.kind === 'reminder') await renderCalendar(); },
  onCalendarSaved: renderCalendar,
  onDiscard: form => { if (form.id === 'chore-form') syncChoreDays(); if (form.id === 'edit-item-form') syncChoreEditDays(); },
});
const calendarSettings = createCalendarSettings({ api, settingsForms, getMe: () => me, onEventsChanged: renderCalendar });
const listsView = createListsView({ api, settingsForms, getMe: () => me });
const kioskInput = createKioskInput({
  enabled: () => !!me?.device && !me.user && !$('#app').hidden,
  active: () => document.body.dataset.view === 'lists',
  busy: listsView.isBusy,
  onIdle: () => openView('home'),
});
const editableSettings = form => !settingsForms.dirty(form) && !settingsForms.busy(form);
window.addEventListener('beforeunload', event => { if (settingsForms.pending(settingsRoot()).length || settingsRoot().querySelector('[aria-busy="true"]') || activityForms.pending(document).length || document.querySelector('[data-activity-form][aria-busy="true"]')) { event.preventDefault(); event.returnValue = ''; } });
cursor=new Date(cursor.getFullYear(),cursor.getMonth(),1);
function toast(message){const el=$('#toast');el.textContent=message;el.classList.add('show');setTimeout(()=>el.classList.remove('show'),2500)}
async function api(url,options={}){const response=await fetch(url,{...options,headers:{'Content-Type':'application/json','X-CSRF-Token':'1',...options.headers}});if(response.status===401){if(!setupMode)showAuth();throw new Error('Sign in is required.')}if(!response.ok){const body=await response.json().catch(()=>({}));throw new Error(body.error||`The request failed (HTTP ${response.status}).`)}return response.status===204?null:response.json()}
function formJson(form){return Object.fromEntries(new FormData(form))}
function showAuth(fromDevice=false){$('#app').hidden=true;kioskInput.viewChanged();$('#auth').hidden=false;$('#setup-panel').hidden=true;$('#auth-tabs').hidden=true;$('#auth h1').textContent='Welcome home';$('#auth-intro').textContent='Sign in on a phone, or add this screen from Settings, then Screens.';$('#auth-cancel').hidden=!fromDevice;$('#login-form').hidden=false;startDisplayPairing()}
function showSetup(){setupMode=true;stopDisplayPairing();$('#app').hidden=true;kioskInput.viewChanged();$('#auth').hidden=false;$('#setup-panel').hidden=false;$('#auth-tabs').hidden=true;$('#login-form').hidden=true;$('#display-pair').hidden=true;$('#auth-cancel').hidden=true;$('#auth h1').textContent='Set up Family Hub';$('#auth-intro').textContent='This Family Hub is empty. Restore a backup or start a new household.'}
let displayPairTimer=0;
function stopDisplayPairing(){clearTimeout(displayPairTimer);displayPairTimer=0}
function readStoredPair(){try{return JSON.parse(sessionStorage.getItem('family-hub-display-pair')||'null')}catch{return null}}
function storePair(pairing){try{sessionStorage.setItem('family-hub-display-pair',JSON.stringify(pairing))}catch{}}
async function startDisplayPairing(){if(setupMode||previewMode)return;stopDisplayPairing();const panel=$('#display-pair'),codeNode=$('#display-pair-code'),statusNode=$('#display-pair-status');if(!panel||!codeNode)return;panel.hidden=false;let pairing=readStoredPair();if(!pairing?.secret||!pairing.expiresAt||Date.parse(pairing.expiresAt)<=Date.now()){try{const response=await fetch('/api/display-pairings',{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':'1'}});const body=await response.json().catch(()=>({}));if(!response.ok)throw new Error(body.error||'This screen could not start pairing.');pairing=body;storePair(pairing)}catch(error){statusNode.textContent=error.message;displayPairTimer=setTimeout(startDisplayPairing,5000);return}}codeNode.textContent=pairing.code;statusNode.textContent='Waiting for approval.';const poll=async()=>{if($('#app').hidden===false)return stopDisplayPairing();try{const response=await fetch('/api/display-pairings/status',{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':'1'},body:JSON.stringify({secret:pairing.secret,...screenReport()})});const body=await response.json().catch(()=>({}));if(body.status==='paired'){try{sessionStorage.removeItem('family-hub-display-pair')}catch{}return load()}if(body.status==='expired'){try{sessionStorage.removeItem('family-hub-display-pair')}catch{}return startDisplayPairing()}}catch{}displayPairTimer=setTimeout(poll,3000)};displayPairTimer=setTimeout(poll,3000)}
function empty(label){return `<p class="empty">${label}</p>`}
function escape(value=''){const div=document.createElement('div');div.textContent=value;return div.innerHTML}
function escapeAttribute(value){return escape(value).replaceAll('"','&quot;').replaceAll("'",'&#39;')}

async function load(){
  const setup=await fetch('/api/setup').then(response=>response.ok?response.json():null).catch(()=>null);if(setup?.needsSetup)return showSetup();setupMode=false;
  try{me=await api('/api/me');stopDisplayPairing();$('#display-pair').hidden=true;$('#auth').hidden=true;$('#app').hidden=false;if(me.device||me.screenId)reportScreen();$('#home-name').textContent=me.household.name.toUpperCase();$('#identity').textContent=me.user?`${me.user.name} · ${me.user.role}`:`${me.device} · paired display`;document.body.classList.toggle('is-adult',me.user?.role==='adult');$$('.adult-only').forEach(e=>e.hidden=me.user?.role!=='adult');$$('.user-only').forEach(e=>e.hidden=!me.user);$('#menu-button').hidden=false;$('#menu-button [data-account-label]').textContent=me.user?'Settings':'Admin sign in';members=[];fillMembers();syncRewardAwardForm();await Promise.all([refresh(),renderCalendar(),loadSettings()]);const widgetsReady=openView(location.hash.slice(1)||'home');connectEvents();await widgetsReady;
  }catch(error){if(!$('#app').hidden)toast(error.message)}
}
async function refresh(){dashboard=await api('/api/dashboard');await dashboardLayout.sync(me);if(dashboard.dim&&me?.household)Object.assign(me.household,{dimEnabled:dashboard.dim.enabled,dimStart:dashboard.dim.start,dimEnd:dashboard.dim.end,timezone:dashboard.dim.timezone,theme:dashboard.dim.theme,displayTitle:dashboard.dim.displayTitle,tokenBoardEnabled:dashboard.dim.tokenBoardEnabled,routineMorningStart:dashboard.dim.routineMorningStart,routineAfternoonStart:dashboard.dim.routineAfternoonStart,routineBedtimeStart:dashboard.dim.routineBedtimeStart});updateHouseholdTitle();renderTasks();renderPlans();renderWeather();if(document.body.dataset.view==='tokens')await renderTokens();await renderTokenBoard();applyDim()}
function fillMembers(){
  for(const select of $$('select[name=childId],select[name=assigneeId]')){const form=select.closest('form');if(activityForms.dirty(form)||activityForms.busy(form))continue;const value=select.value,first=select.name==='assigneeId'?'<option value="">Anyone</option>':'';select.innerHTML=first+members.filter(m=>select.name!=='childId'||m.role==='child').map(m=>`<option value="${m.id}">${escape(m.name)}</option>`).join('');select.value=value}
  const selected=$$('[name=childId]:checked',$('#routine-children')).map(input=>input.value);
  const routineForm=$('#routine-form');
  if(!activityForms.dirty(routineForm)&&!activityForms.busy(routineForm)){
    $('#routine-children').innerHTML=members.filter(m=>m.role==='child').map(m=>`<label><input type="checkbox" name="childId" value="${m.id}" ${selected.includes(String(m.id))?'checked':''}> ${escape(m.name)}</label>`).join('')||'<p class="muted">Add a child before creating a routine.</p>';
    activityForms.mark(routineForm);
  }
  const target=$('#members'),old=new Map($$('[data-member-row]',target).map(row=>[Number(row.dataset.memberRow),row]));
  for(const member of members){
    let row=old.get(member.id);
    if(!row||editableSettings($('form',row))){
      const focusedName=row?.contains(document.activeElement)?document.activeElement.name:'';
      const next=document.createElement('details');next.dataset.memberRow=member.id;next.open=!!row?.open;
      next.innerHTML=`<summary>${escape(member.name)} · ${escape(member.role)}${member.has_email?' · login set':''}</summary><form class="settings-form member-edit" data-member-edit="${member.id}"><label>Name<input name="name" value="${escapeAttribute(member.name)}" required></label><label>Role<select name="role"><option value="child" ${member.role==='child'?'selected':''}>Child</option><option value="adult" ${member.role==='adult'?'selected':''}>Adult</option></select></label><label>Replacement email<input name="email" type="email" placeholder="Leave blank to keep current email"></label><label>Replacement password<input name="password" type="password" autocomplete="new-password" minlength="12" placeholder="Password when adding email"></label><button>Save member</button></form>`;
      row?.replaceWith(next);row=next;
      if(focusedName)$('form',next).elements.namedItem(focusedName)?.focus();
    }
    target.append(row);old.delete(member.id);
  }
  for(const row of old.values())if(editableSettings($('form',row)))row.remove();
  settingsForms.watch(settingsRoot());
}
async function reloadMembers(savedId){await loadSettings(['members']);const form=savedId&&$(`[data-member-edit="${savedId}"]`);if(form)settingsForms.mark(form,'Saved.')}
const taskOverrides=new Map(),renderedMarkup=new WeakMap();
const recentRoutineCompletions=createRecentRoutineCompletions({onExpire:()=>{if(dashboard)renderTasks()}});
/** Write markup only when it changed, so unchanged widgets keep their controls, focus, and open groups. */
function paintMarkup(el,html){if(!el||renderedMarkup.get(el)===html)return;el.innerHTML=html;renderedMarkup.set(el,html)}
function taskKey(kind,item){return kind==='routine'?`routine:${item.id}:${item.child_id}`:`chore:${item.id}`}
/** Checked state for a routine or chore. A save still in flight keeps the state the user chose. */
function taskDone(kind,item){const key=taskKey(kind,item);return taskOverrides.has(key)?taskOverrides.get(key):!!item.completed}
/** Set checkbox state from task data without replacing the checkbox. Boxes with a save in flight are skipped. */
function syncTaskChecks(){
  for(const input of $$('#routines [data-routine]')){if(input.dataset.pending)continue;const routine=dashboard.routines.find(r=>String(r.id)===input.dataset.routine&&String(r.child_id)===input.dataset.child);if(routine)input.checked=taskDone('routine',routine)}
  for(const input of $$('#chores [data-chore]')){if(input.dataset.pending)continue;const chore=dashboard.chores.find(c=>String(c.id)===input.dataset.chore);if(chore)input.checked=taskDone('chore',chore)}
}
function renderTasks(){
  const routines=dashboard.routines.map(r=>({...r,completed:taskDone('routine',r)})),chores=dashboard.chores.map(c=>({...c,completed:taskDone('chore',c)}));
  $('#routine-count').textContent=`${routines.filter(r=>r.completed).length} / ${routines.length}`;$('#chore-count').textContent=`${chores.filter(c=>c.completed).length} / ${chores.length}`;
  const periodLabels={morning:'Morning',after_school:'Afternoon',bedtime:'Bedtime'},currentPeriod=routinePeriod();shownRoutinePeriod=currentPeriod;
  const groups=routinePeriodGroups(routines,currentPeriod,earlierRoutinePeriods(),recentRoutineCompletions.keys());
  paintMarkup($('#routines'),groups.length?groups.map(({period,items,open})=>`<details class="routine-period" ${open?'open':''}><summary><span>${periodLabels[period]}</span><small class="muted">${items.length}</small></summary>${items.length?items.map(r=>`<div class="check-row"><label><input type="checkbox" data-routine="${r.id}" data-child="${r.child_id}"><span>${escape(r.title)} <small class="muted">${escape(r.child_name)}</small></span></label></div>`).join(''):empty('No routines in this period.')}</details>`).join(''):empty('No routines are due today.'));
  paintMarkup($('#chores'),chores.length?chores.map(c=>`<div class="check-row"><label><input type="checkbox" data-chore="${c.id}" data-reward="${Number(c.reward_quarters)||0}" data-title="${escapeAttribute(c.title)}" ${c.assignee_id?`data-assignee="${c.assignee_id}"`:''} ${c.assignee_id===null?'data-unassigned="1"':''}><span>${escape(c.title)} ${(c.assignee_name||c.earner_name)?`<small class="muted">${escape(c.assignee_name||c.earner_name)}</small>`:''}${rewardLabel(c)}</span></label></div>`).join(''):empty('No chores are due.'));
  syncTaskChecks();
}
/** Apply a confirmed change to the loaded task data. A one-time chore leaves the list, as it does on the server. */
function commitTask(kind,input,completed,userId){
  if(kind==='routine'){
    const row=dashboard.routines.find(r=>String(r.id)===input.dataset.routine&&String(r.child_id)===input.dataset.child);
    if(row){
      row.completed=completed;
      const key=routineUndoKey(row);
      // A past-period checkoff stays visible briefly so it can be unchecked again; any other outcome ends that window.
      if(completed&&earlierRoutinePeriods().includes(row.period||'morning'))recentRoutineCompletions.add(key);else recentRoutineCompletions.remove(key);
    }
    return;
  }
  const chore=dashboard.chores.find(c=>String(c.id)===input.dataset.chore);if(!chore)return;
  if(chore.recurrence==='once'&&completed){dashboard.chores=dashboard.chores.filter(c=>c!==chore);return}
  chore.completed=completed;
  if(userId)chore.earner_name=members.find(m=>m.id===userId)?.name||chore.earner_name;
}
function rewardLabel(chore){const quarters=Number(chore.reward_quarters)||0;return quarters>0?` <small class="reward-value">$${(quarters/4).toFixed(2)}</small>`:''}
function routineStarts(){return {morning:me?.household?.routineMorningStart||'00:00',after_school:me?.household?.routineAfternoonStart||'15:00',bedtime:me?.household?.routineBedtimeStart||'19:00'}}
function householdClock(date=new Date()){const parts=new Intl.DateTimeFormat('en-GB',{timeZone:me?.household?.timezone||'UTC',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(date),hour=parts.find(part=>part.type==='hour').value;return `${hour==='24'?'00':hour}:${parts.find(part=>part.type==='minute').value}`}
function routinePeriod(date=new Date()){const starts=routineStarts(),now=householdClock(date);return now>=starts.bedtime?'bedtime':now>=starts.after_school?'after_school':now>=starts.morning?'morning':'bedtime'}
function earlierRoutinePeriods(date=new Date()){const starts=routineStarts(),now=householdClock(date);return now<starts.after_school?[]:now>=starts.bedtime?['morning','after_school']:['morning']}
function renderPlans(){paintMarkup($('#plans'),dashboard.plans.length?dashboard.plans.map(p=>me.user?.role==='adult'?`<div class="plan-edit"><input aria-label="Plan name" value="${escape(p.name)}"><input aria-label="Plan target" value="${escape(p.target)}"><button data-remove-plan aria-label="Remove ${escape(p.name)}">×</button></div>`:`<div class="plan"><span>${escape(p.name)}</span><strong>${escape(p.target)}</strong></div>`).join(''):empty('No family targets yet.'))}
const weatherCloud='<g fill="#8ea4b8"><circle cx="13" cy="14" r="5"/><circle cx="19" cy="15" r="4.2"/><rect x="9" y="14" width="14" height="6" rx="3"/></g>';
const weatherIcons={
  clear:'<g fill="#e0a106" stroke="#e0a106" stroke-width="2" stroke-linecap="round"><circle cx="16" cy="16" r="5.5" stroke="none"/><path d="M16 4v3.2M16 24.8V28M4 16h3.2M24.8 16H28M7.2 7.2l2.2 2.2M22.6 22.6l2.2 2.2M24.8 7.2l-2.2 2.2M9.4 22.6l-2.2 2.2"/></g>',
  cloudy:weatherCloud,
  rain:weatherCloud+'<g fill="#3d7eab"><path d="M11 23.5c0 1.4.8 2.2 1.5 2.2s1.5-.8 1.5-2.2-1.5-2.6-1.5-2.6-1.5 1.2-1.5 2.6z"/><path d="M16.2 23.2c0 1.2.7 1.9 1.3 1.9s1.3-.7 1.3-1.9-1.3-2.2-1.3-2.2-1.3 1-1.3 2.2z"/><path d="M20.6 23.4c0 1.1.6 1.8 1.2 1.8s1.2-.7 1.2-1.8-1.2-2-1.2-2-1.2.9-1.2 2z"/></g>',
  storm:weatherCloud+'<path fill="#e0a106" d="M17.2 21.2 13.6 26h2.5l-.8 3.6 4.6-5.4h-2.6z"/>',
  snow:'<g fill="none" stroke="#7aa4c4" stroke-width="1.8" stroke-linecap="round"><path d="M16 6v20M7 10.5l18 11M7 21.5l18-11"/><path d="M16 9.2 14.4 6.8 17.6 6.8zM16 22.8 14.4 25.2 17.6 25.2z" fill="#7aa4c4" stroke="none"/></g>',
  unknown:'<circle cx="16" cy="16" r="3" fill="#8ea4b8"/>'
};
function weatherIcon(condition){return `<svg class="weather-icon" viewBox="0 0 32 32" aria-hidden="true">${weatherIcons[condition]||weatherIcons.unknown}</svg>`}
function stashWeatherKey(){const form=$('#weather-form');if(form?.dataset.activeProvider){const value=form.elements.weatherApiKey.value;if(value)weatherKeys[form.dataset.activeProvider]=value;else delete weatherKeys[form.dataset.activeProvider]}}
function showWeatherProvider(provider){const form=$('#weather-form');if(!form)return;stashWeatherKey();form.dataset.activeProvider=provider;form.elements.weatherProvider.value=provider;form.elements.weatherApiKey.value=weatherKeys[provider]||'';form.elements.weatherApiKey.placeholder=weatherHasKeys[provider]?'Saved key · leave blank to keep':'Enter API key';form.elements.weatherApiKey.type='password';form.elements.revealWeatherKey.checked=false;const notes={openweathermap:'OpenWeatherMap needs an API key. Up to 5 forecast days.', 'open-meteo':'Open-Meteo works without an API key. Up to 7 forecast days.', weatherapi:'WeatherAPI.com needs an API key. Forecast days depend on your plan.', pirateweather:'Pirate Weather needs an API key. Up to 7 forecast days.'};const note=$('#weather-provider-note');if(note)note.textContent=`${notes[provider]||''} ${weatherHasKeys[provider]?'A key is saved.':'No key is saved.'} Saved keys are not sent to this browser. Enter a replacement only when changing it.`}
function renderWeather(){const card=$('#weather-card'),weather=dashboard?.weather,show=document.body.dataset.view==='home'&&weather?.days?.length;if(!card)return;card.hidden=!show;if(!show)return;const flags=weather.show||{},now=weather.current,nowEl=$('#weather-now');$('#weather-place').textContent=weather.place||'';const nowParts=[];if(flags.current&&now)nowParts.push(`<strong>${now.temperature??'–'}°</strong>`);if(flags.feels&&now&&Number.isFinite(now.feelsLike))nowParts.push(`<small>Feels ${now.feelsLike}°</small>`);if(nowEl){nowEl.hidden=!nowParts.length;paintMarkup(nowEl,nowParts.join(''))}paintMarkup($('#weather-days'),weather.days.map(day=>{const extra=[];if(flags.precip)extra.push(`<small class="weather-extra">Rain ${day.precip??'–'}%</small>`);if(flags.wind)extra.push(`<small class="weather-extra">${day.wind??'–'} ${escape(weather.windUnit||'mph')}</small>`);if(flags.humidity)extra.push(`<small class="weather-extra">Hum ${day.humidity??'–'}%</small>`);return `<div class="weather-day"><span>${escape(day.label)}</span>${weatherIcon(day.condition)}<strong>${day.high??'–'}°</strong><small>${day.low??'–'}°</small>${extra.join('')}</div>`}).join(''))}

function monthRange(){const start=new Date(cursor.getFullYear(),cursor.getMonth(),1),end=new Date(cursor.getFullYear(),cursor.getMonth()+1,1);return{start,end}}
let calendarRequest = 0;
async function renderCalendar(){
  const request = ++calendarRequest;
  const {start,end}=monthRange(),weekStartsOn=me.household.weekStartsOn,{gridStart,cellCount,rollingForward}=calendarGridWindow(start,new Date(),weekStartsOn,pinnedMonth);const titleFormat=new Intl.DateTimeFormat(undefined,{month:'long',year:'numeric'});$('#month-title').textContent=rollingForward?`${new Intl.DateTimeFormat(undefined,{month:'long'}).format(start)} – ${titleFormat.format(new Date(start.getFullYear(),start.getMonth()+1,1))}`:titleFormat.format(start);$('.weekdays').innerHTML=Array.from({length:7},(_,i)=>['Sun','Mon','Tue','Wed','Thu','Fri','Sat'][(weekStartsOn+i)%7]).map(d=>`<div>${d}</div>`).join('');
  const { from, to } = calendarFetchRange(gridStart, cellCount);
  let calendarData={events:[],errors:[]};try{calendarData=await api(`/api/calendar/events?from=${encodeURIComponent(from.toISOString())}&to=${encodeURIComponent(to.toISOString())}`)}catch(error){calendarData.errors=[{message:error.message}]}
  if (request !== calendarRequest) return;
  const warning=$('#calendar-errors');warning.hidden=!calendarData.errors.length;warning.textContent=calendarData.errors.map(e=>e.message).join(' ');
  const staleFeedIds=new Set(calendarData.errors.filter(error=>Number.isSafeInteger(error.feedId)).map(error=>error.feedId));
  calendarEvents=calendarData.events.map(e=>{const feedMatch=e.source==='ical'&&typeof e.id==='string'?/^(\d+):/.exec(e.id):null;return {...e,stale:!!feedMatch&&staleFeedIds.has(Number(feedMatch[1])),spans:eventSpanDays(e),startValue:e.start.dateTime||e.start.date,endValue:e.end?.dateTime||e.end?.date,local:e.source==='local reminder'}});
  const today=new Date().toLocaleDateString('en-CA');let html='';for(let i=0;i<cellCount;i++){const day=new Date(gridStart);day.setDate(gridStart.getDate()+i);const key=[day.getFullYear(),String(day.getMonth()+1).padStart(2,'0'),String(day.getDate()).padStart(2,'0')].join('-');html+=`<div class="day ${day.getMonth()!==cursor.getMonth()?'outside':''} ${key===today?'today':''}" aria-label="${day.toDateString()}"><span>${day.getDate()}</span><div class="day-events">${calendarEvents.flatMap(e=>e.spans.filter(span=>span.date===key).map(span=>eventButton(e,span))).join('')}</div></div>`}$('#month-grid').style.gridTemplateRows=`repeat(${cellCount/7},minmax(0,1fr))`;$('#month-grid').innerHTML=html;
  const dateKey=d=>[d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-');const monthEvents=calendarEvents.flatMap(e=>e.spans.filter(span=>span.date>=dateKey(start)&&span.date<dateKey(end)).map(span=>({event:e,span})));const days=[...new Set(monthEvents.map(item=>item.span.date))];$('#month-agenda').innerHTML=days.length?days.map(date=>`<section class="agenda-day"><h3>${new Intl.DateTimeFormat(undefined,{weekday:'long',month:'long',day:'numeric'}).format(new Date(`${date}T12:00:00`))}</h3>${monthEvents.filter(item=>item.span.date===date).map(item=>eventButton(item.event,item.span).replace('class="event','class="agenda-event')).join('')}</section>`).join(''):empty('No events this month.');
}
function eventButton(event,span={position:'single'}){
  const index=calendarEvents.indexOf(event),color=/^#[0-9a-f]{6}$/i.test(event.color||'')?event.color:'',continued=span.position!=='single',stale=event.stale===true;
  const time=!continued||span.position==='start'?event.start.dateTime?new Intl.DateTimeFormat(undefined,{hour:'numeric',minute:'2-digit',timeZone:event.mealTimezone}).format(new Date(event.start.dateTime)):'':'',mark=span.position==='start'?'›':span.position==='middle'?'‹›':span.position==='end'?'‹':'';
  const classes=['event',event.local?'local':'',stale?'stale':'',continued?`span-${span.position}`:''].filter(Boolean).join(' ');
  const continuation=continued?`, ${span.position==='end'?'ends':span.position==='start'?'starts and continues':'continues'}`:'';
  const freshness=stale?', saved calendar data that may be out of date':'';
  return `<button class="${classes}" data-event="${index}" aria-label="${escapeAttribute(`${event.title}${continuation}${freshness}`)}" ${stale?'title="Saved calendar data may be out of date."':''} style="${color?`border-left:3px solid ${color}`:''}">${mark?`<span class="span-mark" aria-hidden="true">${mark}</span>`:''}${time?`<small class="event-time">${escape(time)}</small>`:''}<span class="event-title">${escape(event.title)}</span></button>`;
}
function connectionStatus(status = {}, kind = 'calendar') {
  const labels = { disabled: 'Disabled', unconfigured: 'Setup needed', not_checked: 'Not checked yet', ok: 'Connected', stale: 'Update due', error: 'Update failed' };
  let text = labels[status.state] || 'Status unavailable';
  if (status.lastSuccessAt) text += ` · Last updated ${new Date(status.lastSuccessAt).toLocaleString()}`;
  if (status.state === 'error') text += kind === 'weather' && status.lastSuccessAt ? '. Showing the last saved forecast. Check the provider settings.' : '. Check the connection settings and try again.';
  if (status.state === 'not_checked' && kind === 'calendar') text += '. Checks run when the calendar loads; status history resets on restart.';
  return text;
}
function settingsLoadNotice(name, target, message = '') {
  let notice = $(`[data-settings-load="${name}"]`);
  if (!notice) { notice = document.createElement('div'); notice.dataset.settingsLoad = name; notice.setAttribute('role', 'status'); target.before(notice); }
  notice.replaceChildren();
  notice.hidden = !message;
  if (message) { notice.append(`${message} `); if (message !== 'Loading…') { const retry = document.createElement('button'); retry.type = 'button'; retry.textContent = 'Retry'; retry.onclick = () => name === 'screens' ? setupScreensSettings() : loadSettings([name]); notice.append(retry); } }
}
async function loadSettings(sections = ['release', 'weather', 'display', 'feeds', 'members', 'tasks']) {
  if (me.user?.role !== 'adult') return;
  const jobs = {
    members: ['#member-form', async () => { members = await api('/api/members'); fillMembers(); }],
    release: ['#release-info', async () => { const release = await api('/api/release'); $('#release-info').textContent = `Installed version: ${release.version}`; }],
    weather: ['#weather-form', async () => {
      const weather = await api('/api/household/weather'), form = $('#weather-form');
      weatherHasKeys = weather.hasKey || {};
      let status = $('#weather-status');
      if (!status) { status = document.createElement('p'); status.id = 'weather-status'; status.setAttribute('role', 'status'); form.before(status); }
      if (!$('#weather-status-refresh')) { const button = document.createElement('button'); button.id = 'weather-status-refresh'; button.type = 'button'; button.textContent = 'Refresh status'; button.onclick = () => settingsAction(button, async () => { await refresh(); await loadSettings(['weather']); }); status.after(button); }
      status.textContent = `${connectionStatus(weather.status, 'weather')} · Refresh interval: ${weather.refreshMinutes} minutes`;
      if (!editableSettings(form)) return;
      weatherKeys = {};
      for (const [name, value] of Object.entries({ weatherEnabled: weather.enabled, weatherLocation: weather.location || '', weatherUnits: weather.units || 'f', weatherDays: weather.days || 5, weatherRefreshMinutes: weather.refreshMinutes || 30, weatherShowPrecip: weather.showPrecip, weatherShowWind: weather.showWind, weatherShowHumidity: weather.showHumidity, weatherShowCurrent: weather.showCurrent, weatherShowFeels: weather.showFeels })) {
        const field = form.elements[name]; if (field.type === 'checkbox') field.checked = !!value; else field.value = value;
      }
      form.dataset.activeProvider = ''; showWeatherProvider(weather.provider || 'openweathermap'); settingsForms.mark(form);
    }],
    display: ['#theme-form', async () => {
      const values = { '#dim-form': { dimEnabled: !!me.household.dimEnabled, dimStart: me.household.dimStart || '21:00', dimEnd: me.household.dimEnd || '07:00' }, '#theme-form': { theme: me.household.theme || 'green' }, '#week-start-form': { weekStartsOn: me.household.weekStartsOn } };
      for (const [selector, entries] of Object.entries(values)) { const form = $(selector); if (!editableSettings(form)) continue; for (const [name, value] of Object.entries(entries)) { const field = form.elements[name]; if (field.type === 'checkbox') field.checked = value; else field.value = value; } settingsForms.mark(form); }
    }],
    feeds: ['#calendar-integration, #calendar-feeds', async () => { await calendarSettings.load(); }],
    tasks: ['#routine-order', async () => {
      const results = await Promise.allSettled([api('/api/routines'), api('/api/chores'), api('/api/routines/history'), api('/api/chores/history')]);
      if (results[0].status === 'fulfilled') { routineCatalog = results[0].value; $('#routine-order').innerHTML = itemEditor(routineCatalog, 'routine'); }
      if (results[1].status === 'fulfilled') { choreCatalog = results[1].value; $('#chore-order').innerHTML = itemEditor(choreCatalog, 'chore'); }
      for (const [index, selector, render] of [[2, '#routine-history', r => `${escape(r.completed_on)} · ${escape(r.child_name)} · ${escape(r.title)}`], [3, '#chore-history', c => `${escape(c.period_key)} · ${escape(c.assignee_name || 'Anyone')} · ${escape(c.title)}`]]) {
        if (results[index].status === 'fulfilled') $(selector).innerHTML = results[index].value.map(item => `<div class="history-row">${render(item)}</div>`).join('') || empty('No completions yet.');
        else $(selector).textContent = 'History could not load. Try again.';
      }
      if (results.some(result => result.status === 'rejected')) throw new Error('Some task settings could not load.');
    }],
  };
  await Promise.all(sections.map(async name => {
    const [selector, work] = jobs[name], target = $(selector);
    settingsLoadNotice(name, target, 'Loading…');
    try {
      await work();
      if (target.tagName === 'FORM') {
        if (target.dataset.loadFailed === 'true') for (const field of target.elements) field.disabled = false;
        target.dataset.loadFailed = 'false'; target.dataset.loaded = 'true'; settingsForms.update(target);
      }
      settingsLoadNotice(name, target);
    } catch {
      if (target.tagName === 'FORM' && !target.dataset.loaded) { target.dataset.loadFailed = 'true'; for (const field of target.elements) field.disabled = true; }
      settingsLoadNotice(name, target, 'This section could not load. Check the connection and retry.');
    }
  }));
  settingsForms.watch(settingsRoot());
}
function frequencyLabel(item){if(item.recurrence==='once'||!item.days)return 'One time';const names=['Sun','Mon','Tue','Wed','Thu','Fri','Sat'],days=item.days.split(',');if(days.length===7)return 'Every day';if(item.days==='1,2,3,4,5')return 'Weekdays';if(item.days==='0,6')return 'Weekends';return days.map(day=>names[+day]).join(' ')}
function taskTooltip(item,kind){const person=kind==='routine'?(item.child_names||item.child_name):item.assignee_name||'Anyone';const time=kind==='routine'?` · ${{morning:'Morning',after_school:'Afternoon',bedtime:'Bedtime'}[item.period]||'Morning'}`:'';return `${item.title} · ${person}${time} · ${frequencyLabel(item)}. ${kind==='routine'?'Personal habit, checked for each child.':'Household job, checked once.'}`}
function itemEditor(items,kind){return items.length?items.map((item,index)=>`<div class="item-edit" title="${escapeAttribute(taskTooltip(item,kind))}"><div class="item-edit-main"><span class="item-edit-move"><button data-move="${kind}" data-id="${item.id}" data-direction="up" ${index?'':'disabled'} aria-label="Move ${escapeAttribute(item.title)} up">↑</button><button data-move="${kind}" data-id="${item.id}" data-direction="down" ${index===items.length-1?'disabled':''} aria-label="Move ${escapeAttribute(item.title)} down">↓</button></span><span class="item-edit-copy">${escape(item.title)} <small class="muted">${escape(kind==='routine'?(item.child_names||item.child_name):(item.assignee_name||'Anyone'))} · ${kind==='routine'?`${{morning:'Morning',after_school:'Afternoon',bedtime:'Bedtime'}[item.period]||'Morning'} · `:''}${frequencyLabel(item)}${kind==='chore'?rewardLabel(item):''}</small></span></div><span class="item-edit-actions"><button data-edit-${kind}="${item.id}">Edit</button><button data-delete-${kind}="${item.id}">Delete</button></span></div>`).join(''):empty('None yet.')}
function updateHouseholdTitle(){if(me?.household)$('#home-name').textContent=me.household.displayTitle?.trim()||me.household.name.toUpperCase()}
function setupRoutineScheduleSetting(){if(me.user?.role!=='adult')return;let form=$('#routine-schedule-form');if(!form){const panel=document.createElement('section');panel.id='settings-panel-routines';panel.className='settings-panel';panel.dataset.settingsCategory='routines';panel.setAttribute('role','tabpanel');panel.setAttribute('aria-labelledby','settings-tab-routines');panel.innerHTML='<h3>Routine periods</h3><p class="muted">Household-wide widget settings. The display starts each period at these times. Bedtime stays active until Morning begins. Finished items leave a period after it ends. Unfinished items stay open.</p><form id="routine-schedule-form" class="settings-form"><label>Morning starts<input name="morningStart" type="time" required></label><label>Afternoon starts<input name="afternoonStart" type="time" required></label><label>Bedtime starts<input name="bedtimeStart" type="time" required></label><button>Save routine times</button></form>';$('.settings-grid').append(panel);form=$('#routine-schedule-form');form.onsubmit=e=>{e.preventDefault();settingsForms.run(form,async()=>{const saved=await api('/api/household/routine-times',{method:'PUT',body:JSON.stringify(formJson(form))});Object.assign(me.household,saved);renderTasks()})}}if(editableSettings(form)){form.elements.morningStart.value=me.household.routineMorningStart||'00:00';form.elements.afternoonStart.value=me.household.routineAfternoonStart||'15:00';form.elements.bedtimeStart.value=me.household.routineBedtimeStart||'19:00';settingsForms.mark(form)}}
function addRoutineSettingsTab(){const tabs=$('#settings-tabs');if(!tabs||$('#settings-tab-routines'))return;const button=document.createElement('button');button.id='settings-tab-routines';button.type='button';button.dataset.settingsTab='routines';button.setAttribute('role','tab');button.setAttribute('aria-controls','settings-panel-routines');button.textContent='Routines';button.onclick=()=>activateSettingsTab('routines');tabs.querySelector('[data-settings-tab="calendars"]').after(button)}
function screenPreview(device,refreshKey){
  const width=device.viewport_width||device.screen_width,height=device.viewport_height||device.screen_height;
  const seen=device.last_seen_at?new Date(`${device.last_seen_at}Z`).toLocaleString():'Not reported';
  const resolution=device.screen_width&&device.screen_height?`${device.screen_width} × ${device.screen_height}`:'Not reported',viewport=device.viewport_width&&device.viewport_height?`${device.viewport_width} × ${device.viewport_height}`:'Not reported';
  const preview=width&&height?`<div class="screen-preview" data-preview-width="${width}" data-preview-height="${height}"><iframe data-preview-screen="${device.id}" src="/?preview=1&screen=${device.id}&refresh=${refreshKey}#home" title="${escapeAttribute(device.device_name)} layout preview" tabindex="-1"></iframe></div>`:'<p class="muted">Open Family Hub on this display to register its resolution.</p>';
  return `${preview}<dl class="screen-details"><div><dt>Resolution</dt><dd>${resolution}</dd></div><div><dt>Layout viewport</dt><dd>${viewport}</dd></div><div><dt>Scale</dt><dd>${Number(device.pixel_ratio||1).toFixed(2)}×</dd></div><div><dt>Last seen</dt><dd>${escape(seen)}</dd></div></dl>`;
}
function sizeScreenPreviews(){for(const preview of $$('.screen-preview')){const width=+preview.dataset.previewWidth,height=+preview.dataset.previewHeight,frame=$('iframe',preview);if(!width||!height||!frame||!preview.clientWidth||!preview.clientHeight)continue;const scale=Math.min(preview.clientWidth/width,preview.clientHeight/height);frame.style.width=`${width}px`;frame.style.height=`${height}px`;frame.style.transform=`translate(${(preview.clientWidth-width*scale)/2}px,${(preview.clientHeight-height*scale)/2}px) scale(${scale})`}}
/** Compare reported dimensions without reloading previews for last-seen-only changes. */
function screenViewportKey(device) {
  return ['screen_width', 'screen_height', 'viewport_width', 'viewport_height', 'pixel_ratio'].map(key => device[key] || 0).join(':');
}
let screenViewportRefresh = null, screenViewportRefreshAgain = false;
/** Refresh screen dimensions in place so live reports cannot discard an editor draft. */
async function refreshScreenViewports() {
  if (me?.user?.role !== 'adult' || document.body.dataset.view !== 'settings' || $('.settings-grid')?.dataset.settingsTab !== 'screens') return;
  screenViewportRefreshAgain = true;
  if (screenViewportRefresh) return screenViewportRefresh;
  screenViewportRefresh = (async () => {
    try {
      do {
        screenViewportRefreshAgain = false;
        const devices = await api('/api/devices');
        for (const device of devices) {
          const content = $(`[data-screen-metrics="${device.id}"]`);
          const key = screenViewportKey(device);
          if (content && content.dataset.metricsKey !== key) {
            content.innerHTML = screenPreview(device, Date.now());
            content.dataset.metricsKey = key;
          }
        }
        dashboardLayout.screenViewports(devices);
        sizeScreenPreviews();
      } while (screenViewportRefreshAgain);
      return true;
    } catch {
      // Keep the last preview dimensions and the open draft when reports cannot be refreshed.
      return false;
    } finally { screenViewportRefresh = null; }
  })();
  return screenViewportRefresh;
}
async function setupScreensSettings() {
  if (me.user?.role !== 'adult') return;
  if (dashboardLayout.remoteEditing()) return;
  const grid = $('.settings-grid'), tabs = $('#settings-tabs'); if (!grid || !tabs) return;
  let panel = $('#settings-panel-screens');
  if (!panel) {
    const button = document.createElement('button'); button.id = 'settings-tab-screens'; button.type = 'button'; button.dataset.settingsTab = 'screens'; button.setAttribute('role', 'tab'); button.setAttribute('aria-controls', 'settings-panel-screens'); button.textContent = 'Screens'; button.onclick = () => activateSettingsTab('screens'); tabs.querySelector('[data-settings-tab="display"]').after(button);
    panel = document.createElement('section'); panel.id = 'settings-panel-screens'; panel.className = 'settings-panel screens-panel'; panel.dataset.settingsCategory = 'screens'; panel.setAttribute('role', 'tabpanel'); panel.setAttribute('aria-labelledby', 'settings-tab-screens'); grid.append(panel);
    panel.innerHTML = '<h3>Add or reconnect a screen</h3><p class="muted">After changing the Hub address or resetting a browser, reconnect its existing screen instead of adding a duplicate.</p><form id="screen-pair-form" class="settings-form"><label>Action<select name="reconnectId"><option value="">Add a new screen</option></select></label><p id="screen-pair-help" class="muted">Open Family Hub on the display, then enter its code below.</p><label>Code shown on the display<input name="code" autocomplete="one-time-code" maxlength="12" required></label><label id="screen-name-field">Display name<input name="name" maxlength="60" value="Wall display" required></label><button>Add screen</button></form><p id="screen-pair-result" role="status"></p><h3>Registered screens</h3><p class="muted">Layout previews use the reported viewport. They are not live screenshots. Last seen is the last report, not a connection guarantee.</p><div class="screen-list"></div>';
    const form = $('#screen-pair-form');
    form.elements.reconnectId.onchange = syncScreenPairMode;
    form.onsubmit = async event => {
      event.preventDefault(); const reconnect = !!form.elements.reconnectId.value;
      const saved = await settingsForms.run(form, () => { const values = formJson(form); if(values.reconnectId)values.reconnectId=Number(values.reconnectId);else delete values.reconnectId;return api('/api/screens/pair', { method: 'POST', body: JSON.stringify(values) }); }, { reset: true });
      if(saved){syncScreenPairMode();settingsForms.mark(form,'Approved.');$('#screen-pair-result').textContent=reconnect?'Reconnect approved. Keep the new display page open. Its name and screen record stay the same. Old access is replaced when the new display collects its connection.':'Screen approved. Keep its page open; it will sign in shortly.';await setupScreensSettings()}
    };
    settingsForms.watch(panel);
  }
  const list = $('.screen-list', panel); settingsLoadNotice('screens', list, 'Loading…');
  try {
    const devices = await api('/api/devices'), refreshKey = Date.now();
    if (dashboardLayout.remoteEditing()) return;
    const form=$('#screen-pair-form');
    if(editableSettings(form)){form.elements.reconnectId.innerHTML='<option value="">Add a new screen</option>'+devices.map(device=>`<option value="${device.id}">Reconnect ${escape(device.device_name)}</option>`).join('');syncScreenPairMode();settingsForms.mark(form)}
    list.innerHTML = devices.map(device => `<article class="screen-card"><div class="screen-card-heading"><h4>${escape(device.device_name)}</h4><button type="button" data-refresh-screen aria-label="Refresh ${escapeAttribute(device.device_name)} layout preview">↻</button></div><div data-screen-metrics="${device.id}" data-metrics-key="${screenViewportKey(device)}">${screenPreview(device, refreshKey)}</div><div class="screen-card-actions"><button type="button" data-edit-screen-layout="${device.id}" data-screen-name="${escapeAttribute(device.device_name)}">Edit layout</button><button type="button" data-reconnect-screen="${device.id}" aria-label="Reconnect ${escapeAttribute(device.device_name)}">Reconnect</button><button type="button" data-device="${device.id}" data-name="${escapeAttribute(device.device_name)}">Revoke screen access</button></div></article>`).join('') || empty('No paired screens yet.');
    settingsLoadNotice('screens', list); requestAnimationFrame(sizeScreenPreviews);
  } catch { settingsLoadNotice('screens', list, 'Screens could not load. Check the connection and retry.'); }
}
function syncScreenPairMode(){
  const form=$('#screen-pair-form');if(!form)return;
  const reconnect=!!form.elements.reconnectId.value;
  $('#screen-name-field').hidden=reconnect;form.elements.name.disabled=reconnect;
  $('button',form).textContent=reconnect?'Reconnect screen':'Add screen';
  $('#screen-pair-help').textContent=reconnect?'Open the new Hub address on that display and enter its code. Its name stays the same. The old connection is not revoked until the new display collects its connection.':'Open Family Hub on the display, then enter its code below.';
}
document.addEventListener('click',event=>{
  const button=event.target.closest('[data-reconnect-screen]');if(!button)return;
  const form=$('#screen-pair-form');
  if(form.elements.reconnectId.value!==button.dataset.reconnectScreen&&!settingsForms.guard(form))return;
  form.elements.reconnectId.value=button.dataset.reconnectScreen;syncScreenPairMode();settingsForms.update(form);
  form.elements.code.focus();form.scrollIntoView({block:'center'});
});
function setupTokenBoardSetting(){if(me.user?.role!=='adult')return;let form=$('#token-board-form');if(!form){form=document.createElement('form');form.id='token-board-form';form.className='settings-form';form.innerHTML='<label class="check-label"><input name="tokenBoardEnabled" type="checkbox"> Show token balances on the calendar</label><button>Save token display</button>';$('#theme-form').after(form);form.onsubmit=e=>{e.preventDefault();settingsForms.run(form,async()=>{const result=await api('/api/household/token-board',{method:'PUT',body:JSON.stringify({enabled:form.elements.tokenBoardEnabled.checked})});me.household.tokenBoardEnabled=result.tokenBoardEnabled;await renderTokenBoard()})}}if(editableSettings(form)){form.elements.tokenBoardEnabled.checked=!!me.household.tokenBoardEnabled;settingsForms.mark(form)}}
function setupDisplayTitleSetting(){if(me.user?.role!=='adult')return;let form=$('#display-title-form');if(!form){form=document.createElement('form');form.id='display-title-form';form.className='settings-form display-title-setting adult-only';form.innerHTML='<label>Header title<input name="displayTitle" maxlength="60" placeholder="Leave blank to use household name"></label><button>Save title</button>';form.onsubmit=e=>{e.preventDefault();settingsForms.run(form,async()=>{const result=await api('/api/household/display-title',{method:'PUT',body:JSON.stringify({displayTitle:form.elements.displayTitle.value})});me.household.displayTitle=result.displayTitle;updateHouseholdTitle()})};$('#theme-form').before(form)}if(editableSettings(form)){form.elements.displayTitle.value=me.household.displayTitle||'';settingsForms.mark(form)}}
function setupSettingsTabs() {
  const grid = $('.settings-grid');
  if (!grid || $('#settings-tabs')) return;
  const categories = [['display', 'Display', '#theme-form'], ['calendars', 'Calendars', '#week-start-form'], ['weather', 'Weather', '#weather-form'], ['household', 'Household', '#member-form'], ['access', 'Access', '#password-form']];
  const weatherPanel = document.createElement('section'); weatherPanel.className = 'settings-panel';
  const weatherForm = $('#weather-form'); weatherPanel.innerHTML = '<h3>Weather</h3>'; weatherForm.closest('.settings-panel').after(weatherPanel);
  weatherForm.elements.weatherApiKey.parentElement.firstChild.textContent = 'Replacement API key';
  weatherForm.elements.revealWeatherKey.parentElement.lastChild.textContent = ' Show replacement key';
  $('#weather-status') && weatherPanel.append($('#weather-status'));
  $('#weather-status-refresh') && weatherPanel.append($('#weather-status-refresh'));
  weatherPanel.append(weatherForm);
  const weatherNotice = $('[data-settings-load="weather"]'); if (weatherNotice) weatherPanel.prepend(weatherNotice);
  for (const [id, , selector] of categories) { const panel = $(selector).closest('.settings-panel'); panel.dataset.settingsCategory = id; panel.id = `settings-panel-${id}`; panel.setAttribute('role', 'tabpanel'); panel.setAttribute('aria-labelledby', `settings-tab-${id}`); }
  const integrations = document.createElement('section'); integrations.className = 'settings-panel'; integrations.id = 'settings-panel-integrations'; integrations.dataset.settingsCategory = 'integrations'; integrations.setAttribute('role', 'tabpanel'); integrations.setAttribute('aria-labelledby', 'settings-tab-integrations');
  integrations.innerHTML = '<h3>Integrations</h3><div id="integrations-grid" class="integrations-grid"></div>';
  grid.append(integrations);
  const calendarPanel = $('#settings-panel-calendars');
  const calendarGrid = document.createElement('div'); calendarGrid.className = 'integrations-grid';
  calendarPanel.prepend(calendarGrid);
  calendarSettings.mount(calendarGrid);
  const calendarPreferences = document.createElement('details'); calendarPreferences.className = 'calendar-preferences';
  calendarPreferences.innerHTML = '<summary>Calendar display preferences</summary>';
  calendarPreferences.append($('#week-start-form'));
  calendarPanel.append(calendarPreferences);
  const tabs = document.createElement('div'); tabs.id = 'settings-tabs'; tabs.className = 'settings-tabs'; tabs.setAttribute('role', 'tablist'); tabs.setAttribute('aria-label', 'Settings sections');
  for (const [id, label] of [...categories, ['integrations', 'Integrations']]) { const button = document.createElement('button'); button.id = `settings-tab-${id}`; button.type = 'button'; button.dataset.settingsTab = id; button.setAttribute('role', 'tab'); button.setAttribute('aria-controls', `settings-panel-${id}`); button.textContent = label; button.onclick = () => activateSettingsTab(id); tabs.append(button); }
  const sidebarLayout = window.matchMedia('(min-width:901px)');
  const updateTabOrientation = () => tabs.setAttribute('aria-orientation', sidebarLayout.matches ? 'vertical' : 'horizontal');
  updateTabOrientation(); sidebarLayout.addEventListener('change', updateTabOrientation);
  tabs.onkeydown = event => { if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return; event.preventDefault(); const buttons = $$('[role="tab"]', tabs), current = buttons.indexOf(document.activeElement); if (current < 0) return; const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : (current + (['ArrowRight', 'ArrowDown'].includes(event.key) ? 1 : -1) + buttons.length) % buttons.length; if (activateSettingsTab(buttons[next].dataset.settingsTab)) buttons[next].focus(); };
  const workspace = document.createElement('div'); workspace.className = 'settings-workspace';
  grid.before(workspace); workspace.append(tabs, grid);
  setupAccessGroups();
  activateSettingsTab('display');
}

/** Present existing forms as labelled settings rows without replacing their state or handlers. */
function setupSettingsPresentation() {
  const root = settingsRoot(), tabs = $('#settings-tabs');
  if (!tabs) return;
  if (!$('.settings-navigation', root)) {
    const navigation = document.createElement('div'); navigation.className = 'settings-navigation';
    tabs.before(navigation);
    const title = document.createElement('h2'); title.textContent = 'Settings';
    const description = document.createElement('p'); description.className = 'settings-navigation-description'; description.textContent = 'Make room for your everyday.';
    navigation.append(title, description, tabs, $('#identity'));
    root.querySelector(':scope > h2')?.remove();
  }
  const pages = {
    display: ['Display settings', 'Make Family Hub feel at home. Choose how your household display looks.'],
    screens: ['Your screens', 'Connect and manage the displays around your home.'],
    calendars: ['Calendar settings', 'All your household calendars, together in one place.'],
    routines: ['Routine settings', 'Set the daily rhythm for your household.'],
    weather: ['Weather settings', 'A useful forecast, for the place you call home.'],
    household: ['Your household', 'Manage the people who share this space.'],
    access: ['Account & data', 'Your sign-in, household backups, and recovery options.'],
    integrations: ['Connections', 'Connect the services your household already uses.'],
  };
  const icons = {
    display: '<rect x="3" y="4" width="18" height="13" rx="2"/><path d="M8 21h8m-4-4v4"/>',
    screens: '<rect x="2" y="3" width="14" height="12" rx="2"/><rect x="16" y="9" width="6" height="12" rx="1"/><path d="M5 19h8m-4-4v4"/>',
    calendars: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M7 3v4m10-4v4M3 11h18m-14 4h3m4 0h3"/>',
    routines: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    weather: '<path d="M7 17a5 5 0 1 1 9-4 3 3 0 1 1 1 6H7a3 3 0 0 1 0-6M8 2v2M2 8h2m-.2-4.2 1.4 1.4M12.8 5.2l1.4-1.4"/>',
    household: '<circle cx="9" cy="8" r="3"/><path d="M3 21v-3a6 6 0 0 1 12 0v3m2-16a3 3 0 0 1 0 6m1 3a5 5 0 0 1 3 5v2"/>',
    access: '<rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V6a4 4 0 0 1 8 0v4m-4 5v2"/>',
    integrations: '<path d="M8 3v5m8-5v5M5 8h14v3a7 7 0 0 1-14 0V8m7 10v4"/>',
  };
  for (const [id, [title, description]] of Object.entries(pages)) {
    const panel = $(`#settings-panel-${id}`);
    if (!panel || $('.settings-page-heading', panel)) continue;
    const heading = document.createElement('header'); heading.className = 'settings-page-heading';
    const h2 = document.createElement('h2'); h2.textContent = title;
    const copy = document.createElement('p'); copy.textContent = description;
    heading.append(h2, copy); panel.prepend(heading);
    const oldHeading = heading.nextElementSibling;
    if (oldHeading?.tagName === 'H3' && id !== 'access' && id !== 'screens') oldHeading.remove();
    if (id === 'calendars') $$(':scope > h3', panel).forEach(node => node.remove());
    const button = $(`#settings-tab-${id}`);
    if (button) {
      const label = document.createElement('span'); label.textContent = id === 'access' ? 'Account & data' : id === 'integrations' ? 'Connections' : button.textContent;
      button.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">${icons[id]}</svg>`;
      button.append(label);
    }
  }
  const rows = {
    'display-title-form': ['Display title', 'A familiar name for the top of your screen.'],
    'theme-form': ['Color palette', 'Set the default palette for your household. Each device can choose its own.'],
    'token-board-form': ['Token balances', 'Let children see their progress on the calendar.'],
    'dim-form': ['Scheduled dark mode', 'A softer display when the day winds down. This overrides the device toggle during the selected hours.'],
    'routine-schedule-form': ['Daily periods', 'Choose when Morning, Afternoon, and Bedtime begin. Times apply to the whole household.'],
    'weather-form': ['Forecast', 'Choose a provider, location, and how often to update.'],
    'member-form': ['Add a person', 'Invite an adult or add a child to your household.'],
    'password-form': ['Change password', 'Use a unique password to protect your account.'],
    'reward-pin-form': ['Reward PIN', 'A 6-digit PIN for recording one-off rewards from a paired display. Corrections still require an adult sign-in.'],
    'screen-pair-form': ['Add or reconnect', 'Open Family Hub on your display and enter the code shown there.'],
  };
  for (const [id, [title, description]] of Object.entries(rows)) {
    const form = $(`#${id}`);
    if (!form || form.closest('.settings-detail-row')) continue;
    const row = document.createElement('section'); row.className = 'settings-detail-row';
    const copy = document.createElement('div'); copy.className = 'settings-row-copy';
    const heading = document.createElement('h3'); heading.textContent = title;
    const help = document.createElement('p'); help.textContent = description;
    copy.append(heading, help); form.before(row); row.append(copy, form);
  }
}
function setupAccessGroups() {
  // Retain Access, but separate account actions from maintenance and restoration.
  const panel = $('#settings-panel-access');
  $('#devices').previousElementSibling.remove(); $('#devices').remove();
  $('#update-info')?.remove();
  const headings = $$(':scope > h3', panel);
  for (const heading of headings) {
    const group = document.createElement('section'); group.className = 'settings-group'; heading.before(group); group.append(heading);
    while (group.nextElementSibling && group.nextElementSibling.tagName !== 'H3') group.append(group.nextElementSibling);
  }
  const account = $('#password-form').closest('.settings-group'); $('h3', account).textContent = 'Your account'; account.append($('#logout'));
  $('h3', $('#release-info').closest('.settings-group')).textContent = 'Installed version';
  const danger = document.createElement('section'); danger.className = 'settings-group danger-zone'; danger.innerHTML = '<h3>Restore household data</h3><p>Restoring replaces all household data and restarts Family Hub. Save a current backup first. Changes made since the selected backup will be lost.</p>';
  danger.append($('#backup-restore'), $('#backup-file')); panel.append(danger);
}
function activateSettingsTab(id) {
  if (id !== 'screens' && dashboardLayout.remoteEditing() && !dashboardLayout.guardView('home')) return false;
  const grid = $('.settings-grid'); if (!grid) return false;
  const current = grid.dataset.settingsTab;
  if (current && current !== id && !settingsForms.guard($(`[data-settings-category="${current}"]`))) return false;
  grid.dataset.settingsTab = id;
  $$('[data-settings-tab]').forEach(button => { const active = button.dataset.settingsTab === id; button.classList.toggle('active', active); button.setAttribute('aria-selected', String(active)); button.tabIndex = active ? 0 : -1; });
  if (id === 'screens') { requestAnimationFrame(sizeScreenPreviews); refreshScreenViewports(); }
  return true;
}
/** Switch views immediately and return pending widget rendering so startup can await availability. */
function openView(name) {
  if (name === 'plans' || !['home', 'calendar', 'chores', 'routines', 'settings', 'tokens', 'lists'].includes(name)) name = 'home';
  if (!dashboardLayout.guardView(name)) { location.hash = document.body.dataset.view || 'home'; return; }
  if (document.body.dataset.view === 'settings' && name !== 'settings' && !settingsForms.guard(settingsRoot())) { location.hash = 'settings'; return; }
  const currentView = document.body.dataset.view;
  if (currentView && currentView !== name && !activityForms.guard(document)) { location.hash = currentView; return; }
  document.body.dataset.view = name;
  $$('.view').forEach(view => view.classList.toggle('mobile-active', view.dataset.view === name));
  $$('[data-nav]').forEach(button => { const active = button.dataset.nav === name; button.classList.toggle('active', active); if (active) button.setAttribute('aria-current', 'page'); else button.removeAttribute('aria-current'); });
  if (name === 'settings' && me.user?.role === 'adult') { setupDisplayTitleSetting(); setupRoutineScheduleSetting(); setupSettingsTabs(); addRoutineSettingsTab(); setupTokenBoardSetting(); setupScreensSettings(); listsView.settings(); setupSettingsPresentation(); settingsForms.watch(settingsRoot()); }
  if (name === 'lists') listsView.refresh();
  if (name === 'chores') syncRewardAwardForm();
  const widgetsReady = name === 'tokens' ? renderTokens() : name === 'home' ? Promise.all([renderTokenBoard(), renderMealBoard()]) : undefined;
  if (dashboard) renderWeather(); location.hash = name; kioskInput.viewChanged();
  return widgetsReady;
}
let stream;async function refreshCalendar(){me=await api('/api/me');await Promise.all([renderCalendar(),renderMealBoard()])}function connectEvents(){stream?.close();stream=new EventSource('/api/events/stream');for(const name of ['tasks','dashboard'])stream.addEventListener(name,refresh);stream.addEventListener('layout',()=>{dashboardLayout.sync(me);refreshScreenViewports()});stream.addEventListener('open',refreshScreenViewports);stream.addEventListener('calendar',refreshCalendar);stream.addEventListener('lists',()=>{if(document.body.dataset.view==='lists')listsView.refresh()})}

$('#login-form').onsubmit=async e=>{e.preventDefault();try{await api('/api/login',{method:'POST',body:JSON.stringify(formJson(e.target))});$('#auth-error').textContent='';await load()}catch(error){$('#auth-error').textContent=error.message}};
document.addEventListener('change',async e=>{
  const input=e.target;if(!input.dataset.routine&&!input.dataset.chore)return;
  if(input.dataset.pending){input.checked=!input.checked;return}
  const routine=!!input.dataset.routine,kind=routine?'routine':'chore',wanted=input.checked,root=input.closest('.view');
  const key=routine?`routine:${input.dataset.routine}:${input.dataset.child}`:`chore:${input.dataset.chore}`;
  let body={};
  try{
    if(!routine&&wanted&&input.dataset.unassigned&&Number(input.dataset.reward)>0){
      const userId=await chooseChoreRewardChild(input);
      if(!userId){input.checked=false;return}
      body={userId};
    }
    // Keep the box in place. A save in flight sets aria-busy only: no disabled state and no status row.
    input.dataset.pending='1';input.setAttribute('aria-busy','true');taskOverrides.set(key,wanted);
    const result=routine
      ?await api(`/api/routines/${input.dataset.routine}/toggle`,{method:'POST',body:JSON.stringify({childId:+input.dataset.child})})
      :await api(`/api/chores/${input.dataset.chore}/toggle`,{method:'POST',body:JSON.stringify(body)});
    commitTask(kind,input,typeof result?.completed==='boolean'?result.completed:wanted,body.userId);
    actionFeedback(root,'');
    if(me.user?.role==='adult')loadSettings(['tasks']).catch(()=>{});
  }catch(error){
    input.checked=!wanted;
    actionFeedback(root,`${error.message} Your change was not saved. Try again.`,true);
  }finally{
    taskOverrides.delete(key);delete input.dataset.pending;input.removeAttribute('aria-busy');
    renderTasks();
  }
});
/** Keep action failures beside the affected view until a retry or navigation. */
function actionFeedback(root,message,error=false){
  if(!root)return;
  let status=$(':scope > .view-action-status',root);
  if(!status){if(!message)return;status=document.createElement('p');status.className='view-action-status';root.querySelector('.card-title')?.after(status)}
  status.textContent=message;status.classList.toggle('error',error);status.setAttribute('role',error?'alert':'status');
}
async function settingsAction(button, work) {
  if(button.disabled)return;
  button.disabled=true;button.setAttribute('aria-busy','true');
  const root=button.closest('.screen-card,.feed-order-row,.settings-group,.settings-panel')||settingsRoot();
  let status=$(':scope > .action-status',root);if(!status){status=document.createElement('p');status.className='action-status';status.setAttribute('role','status');root.append(status)}
  status.textContent='Working…';
  try{await work();status.textContent='Done.'}catch(error){status.textContent=`${error.message} Try again.`}finally{button.disabled=false;button.removeAttribute('aria-busy')}
}
document.addEventListener('click',async e=>{
  const button=e.target.closest('[data-device],[data-delete-feed]');
  if(button){
    if(button.disabled)return;
    const screen=!!button.dataset.device,root=button.closest('.screen-card,.feed-order-row');
    if(screen&&dashboardLayout.remoteEditing()&&!dashboardLayout.guardView('home'))return;
    if(!confirm(screen?`Revoke access for “${button.dataset.name}”? This screen will need approval to reconnect.`:`Delete calendar “${button.dataset.name}”? Its events will leave Family Hub. The source calendar is unchanged.`)||!settingsForms.guard(root))return;
    await settingsAction(button,async()=>{await api(screen?`/api/devices/${button.dataset.device}`:`/api/calendar/feeds/${button.dataset.deleteFeed}`,{method:'DELETE'});if(screen)await setupScreensSettings();else{await renderCalendar();await loadSettings(['feeds'])}});return;
  }
  try{const eventButton=e.target.closest('[data-event]');if(eventButton)showEvent(calendarEvents[+eventButton.dataset.event]);if(e.target.hasAttribute('data-remove-plan'))e.target.parentElement.remove();const nav=e.target.closest('[data-nav]');if(nav)openView(nav.dataset.nav)}catch(error){toast(error.message)}
});
document.addEventListener('click',async e=>{const button=e.target.closest('[data-refresh-screen]');if(!button)return;button.disabled=true;try{if(dashboardLayout.remoteEditing()){if(await refreshScreenViewports()===false){toast('Screen dimensions could not refresh. Check the connection and retry.');return}}else await setupScreensSettings();toast('Screen preview refreshed.')}catch(error){toast(error.message)}finally{button.disabled=false}});
document.addEventListener('submit',async e=>{if(!e.target.dataset.memberEdit)return;e.preventDefault();const form=e.target;const saved=await settingsForms.run(form,async()=>{const values=formJson(form);if(!values.email)delete values.email;if(!values.password)delete values.password;await api(`/api/members/${form.dataset.memberEdit}`,{method:'PATCH',body:JSON.stringify(values)});form.elements.email.value='';form.elements.password.value=''});if(saved)await reloadMembers(form.dataset.memberEdit)});
function showEvent(event){const format=value=>value?new Intl.DateTimeFormat(undefined,value.length===10?{dateStyle:'full'}:{dateStyle:'full',timeStyle:'short',timeZone:event.mealTimezone}).format(new Date(value.length===10?`${value}T12:00:00`:value)):'Not specified';openEvent=event;const editable=event.local&&me.user,source=event.source==='ical'?`Calendar feed · ${event.calendar}`:event.source==='google'?`Google Calendar · ${event.calendar}`:'Local reminder · Family Hub';$('#event-title').textContent=event.title;$('#event-source').textContent=`${source}${event.stale?' · Saved data; may be out of date':''}`;$('#event-start').textContent=format(event.startValue);$('#event-end').textContent=format(event.endValue);$('#edit-reminder').hidden=!editable;$('#delete-reminder').hidden=!editable;$('#event-dialog').showModal()}
$('#event-dialog').addEventListener('click',event=>{const rect=event.currentTarget.getBoundingClientRect();if(event.clientX<rect.left||event.clientX>rect.right||event.clientY<rect.top||event.clientY>rect.bottom)event.currentTarget.close()});
$('#add-reminder').onclick=()=>activityForms.opened($('#reminder-dialog'),$('#add-reminder'));
function setEditSection(id,enabled){const section=$(id);section.hidden=!enabled;section.querySelectorAll('input,select').forEach(control=>control.disabled=!enabled)}
function openItemEditor(kind,id){
  const form=$('#edit-item-form');form.dataset.kind=kind;form.elements.itemId.value=id||'';
  setEditSection('#edit-routine-fields',kind==='routine');setEditSection('#edit-chore-fields',kind==='chore');setEditSection('#edit-reminder-fields',kind==='reminder');
  let item;
  if(kind==='routine'){
    item=routineCatalog.find(r=>r.id===id);$('#edit-item-kicker').textContent='EDIT ROUTINE';$('#edit-item-heading').textContent='Edit routine';$('#edit-item-title').value=item.title;
    $('#edit-routine-days').value=item.days;form.elements.routinePeriod.value=item.period||'morning';
    $('#edit-routine-children').innerHTML=members.filter(member=>member.role==='child').map(member=>`<label><input type="checkbox" name="routineChild" value="${member.id}" ${item.child_ids.includes(member.id)?'checked':''}> ${escape(member.name)}</label>`).join('');
  }else if(kind==='chore'){
    item=choreCatalog.find(c=>c.id===id);$('#edit-item-kicker').textContent='EDIT CHORE';$('#edit-item-heading').textContent='Edit chore';$('#edit-item-title').value=item.title;
    form.elements.choreAssignee.innerHTML='<option value="">Anyone</option>'+members.map(member=>`<option value="${member.id}">${escape(member.name)}</option>`).join('');
    form.elements.choreAssignee.value=item.assignee_id||'';form.elements.choreRecurrence.value=item.recurrence==='once'?'once':'scheduled';$('#edit-chore-days').value=item.days||'';form.elements.rewardAmount.value=(item.reward_quarters/4).toFixed(2);syncChoreEditDays();
  }else{
    item=openEvent;form.elements.itemId.value=item.id.slice(6);$('#edit-item-kicker').textContent='EDIT REMINDER';$('#edit-item-heading').textContent='Edit reminder';$('#edit-item-title').value=item.title;
    const date=new Date(item.startValue);date.setMinutes(date.getMinutes()-date.getTimezoneOffset());form.elements.reminderStartsAt.value=date.toISOString().slice(0,16);
  }
  const trigger=kind==='reminder'?$('#add-reminder'):$(`[data-edit-${kind}="${id}"]`);
  activityForms.opened($('#edit-item-dialog'),trigger);
}
function syncChoreEditDays(){const scheduled=$('#edit-item-form').elements.choreRecurrence.value==='scheduled';$('#edit-chore-days-field').hidden=!scheduled;$('#edit-chore-days').required=scheduled}
$('#edit-item-form').elements.choreRecurrence.onchange=syncChoreEditDays;
activityForms.bind($('#edit-item-form'),form=>{
  const kind=form.dataset.kind,id=form.elements.itemId.value,title=form.elements.itemTitle.value.trim();
  if(!title)throw new Error('Enter a title.');
  if(kind==='routine'){
    const childIds=$$('[name="routineChild"]:checked',form).map(input=>+input.value);
    if(!childIds.length)throw new Error('Choose at least one child.');
    return api(`/api/routines/${id}`,{method:'PATCH',body:JSON.stringify({title,days:form.elements.routineDays.value,period:form.elements.routinePeriod.value,childIds})});
  }
  if(kind==='chore')return api(`/api/chores/${id}`,{method:'PATCH',body:JSON.stringify({title,assigneeId:form.elements.choreAssignee.value?+form.elements.choreAssignee.value:null,recurrence:form.elements.choreRecurrence.value,days:form.elements.choreDays.value,rewardAmount:Number(form.elements.rewardAmount.value)})});
  return api(`/api/reminders/${id}`,{method:'PATCH',body:JSON.stringify({title,startsAt:new Date(form.elements.reminderStartsAt.value).toISOString()})});
},{dialog:$('#edit-item-dialog')});
document.addEventListener('click',async e=>{const routineEdit=e.target.closest('[data-edit-routine]'),choreEdit=e.target.closest('[data-edit-chore]');if(routineEdit){openItemEditor('routine',+routineEdit.dataset.editRoutine);return}if(choreEdit){openItemEditor('chore',+choreEdit.dataset.editChore);return}const button=e.target.closest('[data-delete-routine],[data-delete-chore]');if(!button)return;const routine=button.dataset.deleteRoutine!=null,id=+(button.dataset.deleteRoutine||button.dataset.deleteChore);if(!confirm(`Delete this ${routine?'routine':'chore'}?`))return;try{await api(`/${routine?'api/routines':'api/chores'}/${id}`,{method:'DELETE'});await refresh();await loadSettings()}catch(error){toast(error.message)}});
$('#edit-reminder').onclick=()=>{$('#event-dialog').close();openItemEditor('reminder')};
$('#delete-reminder').onclick=async()=>{if(!openEvent||!confirm('Delete this reminder?'))return;try{await api(`/api/reminders/${openEvent.id.slice(6)}`,{method:'DELETE'});$('#event-dialog').close();await renderCalendar()}catch(error){toast(error.message)}};
function syncChoreDays(){const form=$('#chore-form'),scheduled=form.elements.recurrence.value==='scheduled';$('#add-chore-days-field').hidden=!scheduled;form.elements.days.required=scheduled}
$('#chore-form').elements.recurrence.onchange=syncChoreDays;syncChoreDays();
for(const [id,path] of [['routine-form','/api/routines'],['chore-form','/api/chores']]){
  const form=$(`#${id}`);form.dataset.activityForm='true';activityForms.cancelButton(form);
  activityForms.bind(form,()=>{
    const values=formJson(form);
    if(id==='routine-form'){
      values.childIds=$$('[name=childId]:checked',form).map(input=>+input.value);
      if(!values.childIds.length)throw new Error('Choose at least one child.');
    }
    return api(path,{method:'POST',body:JSON.stringify(values)});
  },{reset:true});
}
$('#reminder-form').dataset.activityForm='true';$('#edit-item-form').dataset.activityForm='true';
activityForms.bind($('#reminder-form'),form=>{
  const values=formJson(form);
  return api('/api/reminders',{method:'POST',body:JSON.stringify({...values,startsAt:new Date(values.startsAt).toISOString()})});
},{reset:true,calendar:true,dialog:$('#reminder-dialog')});
$('#member-form').onsubmit=async e=>{e.preventDefault();if(await settingsForms.run(e.target,()=>api('/api/members',{method:'POST',body:JSON.stringify(formJson(e.target))}),{reset:true}))await reloadMembers()};
$('#password-form').onsubmit=e=>{e.preventDefault();settingsForms.run(e.target,async()=>{const values=formJson(e.target);if(values.newPassword!==values.confirmPassword)throw new Error('New passwords do not match.');await api('/api/password',{method:'POST',body:JSON.stringify(values)})},{reset:true})};
$('#reward-pin-form').onsubmit=e=>{e.preventDefault();settingsForms.run(e.target,async()=>{const values=formJson(e.target);if(values.pin!==values.confirmPin)throw new Error('Reward PINs do not match.');if(!/^\d{6}$/.test(values.pin))throw new Error('Reward PIN must be exactly 6 digits.');await api('/api/account/reward-pin',{method:'POST',body:JSON.stringify({currentPassword:values.currentPassword,pin:values.pin})})},{reset:true})};
$('#reward-pin-remove').onclick=async()=>{const form=$('#reward-pin-form');if(!settingsForms.guard(form))return;await settingsAction($('#reward-pin-remove'),async()=>{await api('/api/account/reward-pin/remove',{method:'POST',body:JSON.stringify({currentPassword:form.elements.currentPassword.value})});form.reset()})};
$('#week-start-form').onsubmit=e=>{e.preventDefault();settingsForms.run(e.target,async()=>{const {weekStartsOn}=await api('/api/household/week-start',{method:'PUT',body:JSON.stringify(formJson(e.target))});me.household.weekStartsOn=weekStartsOn;await renderCalendar()})};
$('#theme-form').onsubmit=e=>{e.preventDefault();settingsForms.run(e.target,async()=>{const {theme}=await api('/api/household/theme',{method:'PUT',body:JSON.stringify(formJson(e.target))});me.household.theme=theme;applyDim()})};
$('#theme-toggle').onclick=()=>{const {dimEnabled,dimStart,dimEnd,timezone}=me.household,scheduled=!!dimEnabled&&isDimTime(dimStart,dimEnd,new Date(),timezone||'UTC'),mode=document.documentElement.classList.contains('display-dim')?'light':'dark';if(scheduled)localStorage.setItem('family-hub-theme-schedule-override',mode);else{localStorage.setItem('family-hub-theme-mode',mode);localStorage.removeItem('family-hub-theme-schedule-override')}applyDim()};
const deviceThemeKey='family-hub-device-theme';
const deviceThemes=[['green','Green'],['slate','Slate'],['blue','Blue'],['warm','Warm'],['teal','Teal'],['purple','Purple'],['rose','Rose'],['ocean','Ocean'],['forest','Forest'],['midnight','Midnight'],['sunset','Sunset'],['monochrome','Monochrome'],['lavender','Lavender'],['coral','Coral'],['berry','Berry'],['sand','Sand']];
function renderDeviceThemes(){const root=$('#device-theme-options');for(const [name,label] of deviceThemes){const button=document.createElement('button');button.type='button';button.className=`appearance-choice palette-${name}`;button.dataset.deviceTheme=name;button.setAttribute('aria-pressed','false');const preview=document.createElement('span');preview.className=`palette-preview palette-${name}`;preview.setAttribute('aria-hidden','true');for(let index=0;index<3;index++)preview.append(document.createElement('i'));button.append(preview,document.createTextNode(label));button.onclick=()=>{localStorage.setItem(deviceThemeKey,name);applyDim()};root.append(button)}}
deviceThemes.push(...holidayThemes);
renderDeviceThemes();
const dashboardLayout = setupDashboardLayout(api, id => {
  const frame = document.querySelector(`iframe[data-preview-screen="${id}"]`);
  if (frame) {
    const url = new URL(frame.src);
    url.searchParams.set('refresh', String(Date.now()));
    frame.src = url.href;
  }
});
setupAppearanceTabs();
setupHolidayDecoration();
function applyDim(){if(!me?.household)return;const householdTheme=['green','slate','blue','warm'].includes(me.household.theme)?me.household.theme:'green',savedTheme=localStorage.getItem(deviceThemeKey),theme=deviceThemes.some(([name])=>name===savedTheme)?savedTheme:householdTheme,scheduled=!!me.household.dimEnabled&&isDimTime(me.household.dimStart,me.household.dimEnd,new Date(),me.household.timezone||'UTC');if(!scheduled)localStorage.removeItem('family-hub-theme-schedule-override');const override=localStorage.getItem('family-hub-theme-schedule-override'),dark=scheduled&&override?override==='dark':scheduled||localStorage.getItem('family-hub-theme-mode')==='dark';document.documentElement.dataset.theme=theme;document.body.dataset.theme=theme;document.documentElement.classList.toggle('display-dim',dark);document.body.classList.toggle('display-dim',dark);const meta=$('meta[name="theme-color"]');if(meta)meta.content=getComputedStyle(document.documentElement).getPropertyValue('--bg').trim();const toggle=$('#theme-toggle');if(toggle){toggle.querySelector('[data-theme-icon="light"]').hidden=!dark;toggle.querySelector('[data-theme-icon="dark"]').hidden=dark;toggle.setAttribute('aria-label',`Switch to ${dark?'light':'dark'} mode`);toggle.setAttribute('aria-pressed',String(dark));toggle.title=scheduled&&override?'Override scheduled dark mode':`Switch to ${dark?'light':'dark'} mode`}const status=$('#appearance-status');if(status)status.textContent=`Using ${savedTheme?`${theme} on this device`:`${householdTheme} household default`} · ${dark?'dark':'light'} mode`;$('#theme-household-default')?.setAttribute('aria-pressed',String(!savedTheme));$$('[data-device-theme]').forEach(button=>button.setAttribute('aria-pressed',String(button.dataset.deviceTheme===savedTheme)))}
$('#theme-household-default').onclick=()=>{localStorage.removeItem(deviceThemeKey);applyDim()};
$('#appearance-menu-button').onclick=()=>{applyDim();$('#appearance-dialog').showModal()};
$('#appearance-close').onclick=()=>$('#appearance-dialog').close();
$('#appearance-dialog').addEventListener('click',event=>{if(event.target!==event.currentTarget)return;const rect=event.currentTarget.getBoundingClientRect();if(event.clientX<rect.left||event.clientX>rect.right||event.clientY<rect.top||event.clientY>rect.bottom)event.currentTarget.close()});
window.addEventListener('storage',event=>{if(event.key===deviceThemeKey||event.key==='family-hub-theme-mode'||event.key==='family-hub-theme-schedule-override')applyDim()});
function isDimTime(start,end,date,timezone){if(!/^([01]\d|2[0-3]):[0-5]\d$/.test(start||'')||!/^([01]\d|2[0-3]):[0-5]\d$/.test(end||'')||start===end)return false;const parts=new Intl.DateTimeFormat('en-GB',{timeZone:timezone,hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(date),hour=parts.find(part=>part.type==='hour').value,now=`${hour==='24'?'00':hour}:${parts.find(part=>part.type==='minute').value}`;return start<end?now>=start&&now<end:now>=start||now<end}
$('#add-plan').onclick=()=>{$('#plans').insertAdjacentHTML('beforeend','<div class="plan-edit"><input aria-label="Plan name"><input aria-label="Plan target"><button data-remove-plan aria-label="Remove plan">×</button></div>')};$('#save-plans').onclick=async()=>{try{const plans=$$('.plan-edit',$('#plans')).map(row=>({name:$('input:first-child',row).value,target:$('input:nth-child(2)',row).value}));await api('/api/plans',{method:'PUT',body:JSON.stringify({plans})});await refresh();toast('Plans saved.')}catch(error){toast(error.message)}};
document.addEventListener('click',async e=>{if(e.target.dataset.move!=='routine'&&e.target.dataset.move!=='chore')return;const list=[...$$(`[data-move="${e.target.dataset.move}"][data-direction="up"]`)].map(button=>+button.dataset.id),index=list.indexOf(+e.target.dataset.id),swap=index+(e.target.dataset.direction==='up'?-1:1);if(swap<0||swap>=list.length)return;const ids=list.slice();[ids[index],ids[swap]]=[ids[swap],ids[index]];try{await api(`/api/${e.target.dataset.move}-order`,{method:'PUT',body:JSON.stringify({ids})});await Promise.all([refresh(),loadSettings(['tasks'])])}catch(error){toast(error.message)}});
$('#setup-new').onclick=()=>{$('#setup-account').hidden=false;$('#setup-new').hidden=true};$('#setup-account').onsubmit=async e=>{e.preventDefault();try{const response=await fetch('/api/setup/account',{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':'1'},body:JSON.stringify(formJson(e.target))});const body=await response.json().catch(()=>({}));if(!response.ok)throw new Error(body.error||'Family Hub could not be created.');$('#auth-error').textContent='';await load()}catch(error){$('#auth-error').textContent=error.message}};
$('#setup-restore').onclick=()=>$('#setup-backup').click();$('#setup-backup').onchange=async e=>{const file=e.target.files?.[0];e.target.value='';if(!file)return;try{const response=await fetch('/api/setup/restore',{method:'POST',headers:{'Content-Type':'application/octet-stream','X-CSRF-Token':'1'},body:file});const body=await response.json().catch(()=>({}));if(!response.ok)throw new Error(body.error||'Choose a Family Hub backup file.');$('#auth-error').textContent='Backup restored. Sign in after Family Hub restarts.';for(let attempt=0;attempt<20;attempt++){await new Promise(resolve=>setTimeout(resolve,500));const setup=await fetch('/api/setup').then(item=>item.ok?item.json():null).catch(()=>null);if(setup&&!setup.needsSetup)return showAuth()}showAuth()}catch(error){$('#auth-error').textContent=error.message}};
$('#logout').onclick=async()=>{if(!settingsForms.guard(settingsRoot()))return;await settingsAction($('#logout'),async()=>{await api('/api/logout',{method:'POST'});await load()})};
$('#backup-download').onclick=()=>settingsAction($('#backup-download'),async()=>{const response=await fetch('/api/household/backup',{headers:{'X-CSRF-Token':'1'}});if(response.status===401){showAuth();throw new Error('Sign in before downloading a backup.')}if(!response.ok){const body=await response.json().catch(()=>({}));throw new Error(body.error||'The backup failed.')}const blob=await response.blob(),url=URL.createObjectURL(blob),link=document.createElement('a');link.href=url;link.download=(response.headers.get('content-disposition')||'').match(/filename="([^"]+)"/)?.[1]||'family-hub-backup.sqlite';link.click();URL.revokeObjectURL(url);toast('Backup downloaded. Keep the file private.')});
$('#backup-restore').onclick=()=>{if(!$('#backup-restore').disabled)$('#backup-file').click()};
$('#backup-file').onchange=async e=>{
  const file=e.target.files?.[0];e.target.value='';if(!file||$('#backup-restore').disabled)return;
  if(!confirm(`Restore “${file.name}”? This replaces all household data and restarts Family Hub. Changes since this backup will be lost. Continue only after saving a current backup.`)||!settingsForms.guard(settingsRoot()))return;
  await settingsAction($('#backup-restore'),async()=>{const response=await fetch('/api/household/restore',{method:'POST',headers:{'Content-Type':'application/octet-stream','X-CSRF-Token':'1'},body:file});const body=await response.json().catch(()=>({}));if(!response.ok)throw new Error(body.error||'Restore failed.');toast('Restore started. Sign in again after Family Hub restarts.')});
};
$('#menu-button').onclick=()=>me.user?openView('settings'):showAuth(true);$('#auth-cancel').onclick=()=>load();$('#prev-month').onclick=()=>{pinnedMonth=true;cursor.setMonth(cursor.getMonth()-1);renderCalendar()};$('#next-month').onclick=()=>{pinnedMonth=true;cursor.setMonth(cursor.getMonth()+1);renderCalendar()};$('#today').onclick=()=>{pinnedMonth=false;cursor=new Date();cursor=new Date(cursor.getFullYear(),cursor.getMonth(),1);renderCalendar()};
async function checkDeployment(){try{const response=await fetch('/api/version',{cache:'no-store'});if(!response.ok)return;const {version}=await response.json();if(deploymentVersion&&deploymentVersion!==version){if(settingsForms.pending(settingsRoot()).length||settingsRoot().querySelector('[aria-busy="true"]')||activityForms.pending(document).length||document.querySelector('[data-activity-form][aria-busy="true"]'))return;if(window.caches){const keys=await caches.keys();await Promise.all(keys.map(key=>caches.delete(key)))}const next=new URL(location.href);next.searchParams.set('deployed',version);location.replace(next.href);return}deploymentVersion=version}catch{}}
async function refreshLive(){if($('#app').hidden)return;const today=new Date(),day=today.toLocaleDateString('en-CA');if(!pinnedMonth&&(cursor.getFullYear()!==today.getFullYear()||cursor.getMonth()!==today.getMonth()))cursor=new Date(today.getFullYear(),today.getMonth(),1);shownDay=day;await Promise.all([refresh(),renderCalendar(),renderMealBoard()])}
$('#dim-form').onsubmit=e=>{e.preventDefault();settingsForms.run(e.target,async()=>{const values=formJson(e.target);values.dimEnabled=e.target.elements.dimEnabled.checked;const saved=await api('/api/household/dim',{method:'PUT',body:JSON.stringify(values)});Object.assign(me.household,saved);applyDim()})};
$('#weather-form').elements.weatherProvider.onchange=()=>showWeatherProvider($('#weather-form').elements.weatherProvider.value);
$('#weather-form').elements.revealWeatherKey.onchange=()=>{$('#weather-form').elements.weatherApiKey.type=$('#weather-form').elements.revealWeatherKey.checked?'text':'password'};
$('#weather-form').onsubmit=async e=>{
  e.preventDefault(); const form=e.target;
  const saved=await settingsForms.run(form,async()=>{
    stashWeatherKey();
    const result=await api('/api/household/weather',{method:'PUT',body:JSON.stringify({enabled:form.elements.weatherEnabled.checked,location:form.elements.weatherLocation.value,units:form.elements.weatherUnits.value,provider:form.elements.weatherProvider.value,days:Number(form.elements.weatherDays.value),refreshMinutes:Number(form.elements.weatherRefreshMinutes.value),showPrecip:form.elements.weatherShowPrecip.checked,showWind:form.elements.weatherShowWind.checked,showHumidity:form.elements.weatherShowHumidity.checked,showCurrent:form.elements.weatherShowCurrent.checked,showFeels:form.elements.weatherShowFeels.checked,keys:weatherKeys})});
    weatherKeys={};weatherHasKeys=result.hasKey;form.elements.weatherApiKey.value='';showWeatherProvider(form.elements.weatherProvider.value);
  });
  if(saved){try{await refresh()}catch{toast('Weather settings saved. The display could not refresh. Reload when the connection returns.')}await loadSettings(['weather']);settingsForms.mark(form,'Saved.')}
};
let tokenState={people:[],userId:null,screen:'list',counts:{copper:0,silver:0,gold:0},requestId:'',ledger:null};
function tokenMoney(quarters){return `$${(quarters/4).toFixed(2)}`}
function selectedQuarters(){return tokenState.counts.copper+tokenState.counts.silver*2+tokenState.counts.gold*4}

/** Ask which child earned an unassigned chore reward. Cancel leaves the chore incomplete. */
async function chooseChoreRewardChild(input){
  const people=(await api('/api/tokens')).people||[];
  if(!people.length)throw new Error('Add a child before crediting this reward.');
  const dialog=$('#reward-assignee-dialog'),form=$('#reward-assignee-form');
  $('#reward-assignee-copy').textContent=`${input.dataset.title} is worth ${tokenMoney(Number(input.dataset.reward))}. Choose who earned it. The chore stays available to anyone.`;
  form.elements.userId.innerHTML=people.map(person=>`<option value="${person.id}">${escape(person.name)}</option>`).join('');
  if(dialog.open)dialog.close();
  dialog.showModal();
  return new Promise(resolve=>{
    const finish=value=>{dialog.close();form.onsubmit=null;dialog.oncancel=null;$$('[data-close-reward]',dialog).forEach(button=>button.onclick=null);resolve(value)};
    form.onsubmit=event=>{event.preventDefault();finish(Number(form.elements.userId.value))};
    dialog.oncancel=event=>{event.preventDefault();finish(null)};
    $$('[data-close-reward]',dialog).forEach(button=>button.onclick=()=>finish(null));
  });
}
function renderLedger(){const ledger=tokenState.ledger,entries=$('#token-ledger-entries'),summary=$('#token-ledger-summary'),adjust=$('#token-adjustment');if(!ledger||!entries)return;if(summary)summary.innerHTML=`<div><span>Total earned</span><strong>${escape(ledger.person.total)}</strong></div><div><span>Available</span><strong>${escape(ledger.person.available)}</strong></div>`;if(adjust)adjust.hidden=me.user?.role!=='adult';const lines=ledger.lines||[];entries.innerHTML=lines.length?lines.map(item=>`<tr class="${item.reversed?'is-reversed':''}"><td>${escape(item.date)}</td><td>${escape(item.description)}${item.reversed?' <small class="muted">Reversed</small>':''}${item.reason?`<small class="ledger-reason">${escape(item.reason)}</small>`:''}</td><td class="money ${item.kind}">${escape(item.amount)}</td><td class="money">${escape(item.available)}</td><td class="money">${escape(item.total)}</td><td>${item.canReverse?`<button type="button" class="ledger-reverse" data-token-reverse="${item.id}" data-token-type="${escapeAttribute(item.type)}">Reverse</button>`:''}</td></tr>`).join(''):'<tr><td colspan="6">No ledger lines yet.</td></tr>'}
function renderTokenScreen(){const person=tokenState.people.find(item=>item.id===tokenState.userId),people=$('#token-people'),session=$('#token-session'),ledger=$('#token-ledger-panel'),back=$('#token-back'),ledgerButton=$('#token-ledger'),heading=$('#token-heading');if(!people||!session)return;if(!person){tokenState.screen='list';session.hidden=true;if(ledger)ledger.hidden=true;people.hidden=false;if(back)back.hidden=true;if(ledgerButton)ledgerButton.hidden=true;if(heading)heading.textContent='Withdraw tokens';people.innerHTML=tokenState.people.length?tokenState.people.map(item=>`<button type="button" class="token-person" data-token-person="${item.id}"><span><strong>${escape(item.name)}</strong><small>Total ${escape(item.total)}</small></span><b>${escape(item.available)}</b></button>`).join(''):empty('No children yet.');return}people.hidden=true;if(back)back.hidden=false;if(ledgerButton)ledgerButton.hidden=tokenState.screen==='ledger';if(heading)heading.textContent=tokenState.screen==='ledger'?`${person.name} ledger`:person.name;if(tokenState.screen==='ledger'){session.hidden=true;if(ledger)ledger.hidden=false;renderLedger();return}if(ledger)ledger.hidden=true;session.hidden=false;$('#token-total').textContent=person.total;$('#token-available').textContent=person.available;for(const token of ['copper','silver','gold'])$(`[data-count="${token}"]`).textContent=tokenState.counts[token];const quarters=selectedQuarters(),message=$('#token-message'),dispense=$('#token-dispense');$('#token-selection').textContent=quarters?`Selected ${tokenMoney(quarters)}`:'Tap a token to add it.';dispense.disabled=!quarters||quarters>person.availableQuarters;dispense.textContent=quarters?`Dispense ${tokenMoney(quarters)}`:'Dispense';if(quarters>person.availableQuarters)message.textContent='That is more than the available amount.';else if(!message.dataset.sticky)message.textContent=''}
async function renderTokens(){if(document.body.dataset.view!=='tokens')return;try{tokenState.people=(await api('/api/tokens')).people;if(tokenState.userId&&!tokenState.people.some(item=>item.id===tokenState.userId))tokenState.userId=null;renderTokenScreen()}catch(error){toast(error.message)}}
let mealRequest = 0;
async function renderMealBoard() {
  const request = ++mealRequest;
  const board = $('#meal-board');
  if (document.body.dataset.view !== 'home') { board.hidden = true; return; }
  let plan;
  try { plan = await api('/api/meals'); }
  catch { plan = { state: 'error', days: [] }; }
  if (request !== mealRequest || document.body.dataset.view !== 'home') return;
  board.hidden = ['disabled', 'unconfigured'].includes(plan.state);
  const message = { error: 'Meals unavailable.', stale: 'Showing saved meals. Refresh failed.', empty: 'No meals planned for the next eight days.' }[plan.state];
  const dates = new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
  const rows = plan.days.map(({ date, meals, unavailable }, index) => {
    const label = index ? dates.format(new Date(date)) : 'Today';
    return `<div class="meal-day"><strong>${escape(label)}</strong><span>${unavailable ? 'Meal data unavailable' : meals.map(escape).join('<br>') || 'No meals planned'}</span></div>`;
  });
  paintMarkup($('#meal-board-list'), (message ? `<p role="status">${message}</p>` : '') + rows.join(''));
}
async function renderTokenBoard(){const board=$('#token-board');if(!board)return;if(document.body.dataset.view!=='home'||!me?.household?.tokenBoardEnabled){board.hidden=true;return}try{const people=(await api('/api/tokens')).people;board.hidden=!people.length;paintMarkup($('#token-board-list'),people.map(person=>`<div class="token-board-row"><span>${escape(person.name)}</span><strong>${escape(person.total)}</strong></div>`).join(''))}catch{board.hidden=true}}
document.addEventListener('click',e=>{const personButton=e.target.closest('[data-token-person]');if(personButton){tokenState.userId=+personButton.dataset.tokenPerson;tokenState.screen='session';tokenState.counts={copper:0,silver:0,gold:0};tokenState.requestId='';$('#token-message').textContent='';renderTokenScreen();return}const less=e.target.closest('[data-token-less]');if(less){const name=less.dataset.tokenLess;tokenState.counts[name]=Math.max(0,tokenState.counts[name]-1);$('#token-message').textContent='';renderTokenScreen();return}const coin=e.target.closest('[data-token]');if(!coin||document.body.dataset.view!=='tokens')return;tokenState.counts[coin.dataset.token]+=1;$('#token-message').textContent='';renderTokenScreen()});
$('#token-board').onclick=()=>openView('tokens');$('#token-clear').onclick=()=>{tokenState.counts={copper:0,silver:0,gold:0};$('#token-message').textContent='';renderTokenScreen()};$('#token-back').onclick=()=>{if(tokenState.screen==='ledger'){tokenState.screen='session';renderTokenScreen();return}tokenState.userId=null;tokenState.screen='list';tokenState.counts={copper:0,silver:0,gold:0};tokenState.requestId='';$('#token-message').textContent='';renderTokenScreen()};async function openTokenLedger(){tokenState.ledger=await api(`/api/tokens/ledger?userId=${tokenState.userId}`);tokenState.screen='ledger';renderTokenScreen()}
$('#token-ledger').onclick=async()=>{if(!tokenState.userId)return;try{await openTokenLedger()}catch(error){toast(error.message)}};
$('#token-adjustment-form').onsubmit=async event=>{event.preventDefault();const form=event.target,status=$('.form-status',form),quarters=Math.round(Number(form.elements.amount.value)*4);status.classList.remove('error');if(!Number.isInteger(quarters)||!quarters){status.textContent='Use a non-zero amount in $0.25 increments.';status.classList.add('error');return}status.textContent='Saving…';try{await api('/api/tokens/adjustments',{method:'POST',body:JSON.stringify({userId:tokenState.userId,quarters,reason:form.elements.reason.value,requestId:crypto.randomUUID()})});form.reset();status.textContent='Saved.';await openTokenLedger()}catch(error){status.textContent=`${error.message} Your change was not saved. Try again.`;status.classList.add('error')}};
document.addEventListener('click',async event=>{const button=event.target.closest('[data-token-reverse]');if(!button||me.user?.role!=='adult')return;const reason=prompt('Reason for reversing this transaction');if(!reason)return;button.disabled=true;try{await api('/api/tokens/reversals',{method:'POST',body:JSON.stringify({userId:tokenState.userId,transactionType:button.dataset.tokenType,transactionId:Number(button.dataset.tokenReverse),reason,requestId:crypto.randomUUID()})});await openTokenLedger()}catch(error){button.disabled=false;toast(error.message)}});$('#token-dispense').onclick=async()=>{const person=tokenState.people.find(item=>item.id===tokenState.userId);if(!person||$('#token-dispense').disabled)return;if(!tokenState.requestId)tokenState.requestId=crypto.randomUUID();const button=$('#token-dispense');button.disabled=true;try{const result=await api('/api/tokens/withdraw',{method:'POST',body:JSON.stringify({userId:person.id,requestId:tokenState.requestId,copper:tokenState.counts.copper,silver:tokenState.counts.silver,gold:tokenState.counts.gold})});tokenState.requestId='';tokenState.counts={copper:0,silver:0,gold:0};await renderTokens();$('#token-message').textContent=`Dispensed ${result.dispensed.amount} for ${result.person.name}.`}catch(error){$('#token-message').textContent=error.message;renderTokenScreen()}};
let rewardAwardState={requestId:'',pin:'',busy:false};
/** Load the children who can receive a one-off reward into the award form select. */
async function loadRewardAwardChildren(){
  const form=$('#reward-award-form');if(!form)return;
  try{
    const people=(await api('/api/tokens')).people||[],selected=form.elements.childId.value;
    form.elements.childId.innerHTML='<option value="">Choose a child</option>'+people.map(person=>`<option value="${person.id}">${escape(person.name)}</option>`).join('');
    if(people.some(person=>String(person.id)===selected))form.elements.childId.value=selected;
  }catch{}
}
/** Wire the one-off reward form: review first, PIN pad on paired displays, one requestId per review. */
function setupRewardAwardForm(){
  const form=$('#reward-award-form');if(!form||form.dataset.ready)return;form.dataset.ready='1';
  const confirm=$('#reward-award-confirm'),cancel=$('#reward-award-cancel'),review=$('.reward-award-review',form),pad=$('.reward-pin-pad',form),summary=$('.reward-award-summary',form),status=$('.form-status',form),reviewButton=$('button[type=submit]',form),fields=[form.elements.childId,form.elements.description,form.elements.rewardAmount];
  const isDevice=()=>!!me?.device&&!me.user;
  const showStatus=(message,error=false)=>{status.textContent=message;status.classList.toggle('error',error);status.setAttribute('role',error?'alert':'status')};
  const pinDots=()=>{$('.reward-pin-dots',form).textContent='●'.repeat(rewardAwardState.pin.length)+'○'.repeat(6-rewardAwardState.pin.length)};
  const setBusy=busy=>{rewardAwardState.busy=busy;confirm.disabled=busy;cancel.disabled=busy;reviewButton.disabled=busy};
  const resetReview=()=>{review.hidden=true;pad.hidden=true;reviewButton.hidden=false;fields.forEach(field=>field.disabled=false);rewardAwardState.pin='';pinDots();setBusy(false)};
  const amountQuarters=()=>{const match=/^(\d+)(?:\.(\d{1,2}))?$/.exec(form.elements.rewardAmount.value.trim());if(!match)return null;const cents=Number(match[1])*100+Number((match[2]||'0').padEnd(2,'0'));return cents%25||cents<25||cents>1000000?null:cents/25};
  async function submitAward(){
    if(rewardAwardState.busy)return;
    const quarters=amountQuarters(),childName=form.elements.childId.selectedOptions[0]?.textContent||'';
    setBusy(true);showStatus('Saving…');
    try{
      await api('/api/tokens/awards',{method:'POST',body:JSON.stringify({userId:Number(form.elements.childId.value),description:form.elements.description.value.trim(),rewardAmount:form.elements.rewardAmount.value,requestId:rewardAwardState.requestId,...(isDevice()?{pin:rewardAwardState.pin}:{})})});
      form.reset();rewardAwardState.requestId='';resetReview();showStatus(`Recorded ${tokenMoney(quarters)} for ${childName}.`);
      try{await refresh()}catch{toast('Reward recorded. Reload to see updated balances.')}
    }catch(error){
      showStatus(`${error.message} Your change was not saved. Try again.`,true);
      rewardAwardState.pin='';pinDots();
    }finally{setBusy(false)}
  }
  form.onsubmit=event=>{
    event.preventDefault();if(!review.hidden)return;
    const quarters=amountQuarters();
    if(quarters===null){showStatus('Enter an amount in $0.25 increments, from $0.25 to $10,000.',true);return}
    if(!form.elements.childId.value){showStatus('Choose a child.',true);return}
    if(!form.elements.description.value.trim()){showStatus('Describe what they did.',true);return}
    if(!rewardAwardState.requestId)rewardAwardState.requestId=crypto.randomUUID();
    summary.textContent=`Credit ${form.elements.childId.selectedOptions[0]?.textContent||''} ${tokenMoney(quarters)} for “${form.elements.description.value.trim()}”?`;
    showStatus('');review.hidden=false;reviewButton.hidden=true;fields.forEach(field=>field.disabled=true);
    if(isDevice()){kioskInput.viewChanged();pad.hidden=false;rewardAwardState.pin='';pinDots()}
  };
  confirm.onclick=()=>{
    if(isDevice()&&rewardAwardState.pin.length!==6){showStatus('Enter the 6-digit reward PIN.',true);return}
    submitAward();
  };
  cancel.onclick=()=>{rewardAwardState.requestId='';resetReview();showStatus('')};
  $$('[data-pin-key]',form).forEach(button=>button.onclick=()=>{
    const key=button.dataset.pinKey;
    if(key==='clear')rewardAwardState.pin='';else if(key==='backspace')rewardAwardState.pin=rewardAwardState.pin.slice(0,-1);else if(rewardAwardState.pin.length<6)rewardAwardState.pin+=key;
    pinDots();
  });
  document.addEventListener('keydown',event=>{
    if(pad.hidden||rewardAwardState.busy)return;
    if(/^\d$/.test(event.key)){event.preventDefault();if(rewardAwardState.pin.length<6){rewardAwardState.pin+=event.key;pinDots()}}
    else if(event.key==='Backspace'){event.preventDefault();rewardAwardState.pin=rewardAwardState.pin.slice(0,-1);pinDots()}
  });
  form.elements.childId.addEventListener('focus',()=>loadRewardAwardChildren());
  resetReview();
}
/** Show the one-off reward form only to adult sessions and paired displays. */
function syncRewardAwardForm(){
  const form=$('#reward-award-form');if(!form)return;
  setupRewardAwardForm();
  form.hidden=!(me?.user?.role==='adult'||me?.device);
  if(!form.hidden)loadRewardAwardChildren();
}
function screenReport(){const ratio=window.devicePixelRatio||1;return {screenWidth:Math.round(screen.width*ratio),screenHeight:Math.round(screen.height*ratio),viewportWidth:innerWidth,viewportHeight:innerHeight,pixelRatio:ratio}}
let screenReportPending = null, screenReportAgain = false;
/** Report paired browser viewports even during adult sign-in, with one request in flight. */
async function reportScreen() {
  if (previewMode || (!me?.device && !me?.screenId)) return;
  screenReportAgain = true;
  if (screenReportPending) return screenReportPending;
  screenReportPending = (async () => {
    try {
      do {
        screenReportAgain = false;
        await api('/api/device/screen', { method: 'POST', body: JSON.stringify(screenReport()) });
      } while (screenReportAgain);
    } catch {
      // A later resize or heartbeat retries a failed report.
    } finally { screenReportPending = null; }
  })();
  return screenReportPending;
}
const previewMode=new URLSearchParams(location.search).has('preview');if(previewMode)document.documentElement.classList.add('preview-mode');
document.addEventListener('click', event => {
  const button = event.target.closest('[data-edit-screen-layout]');
  if (button && me?.user?.role === 'adult') dashboardLayout.editRemote(Number(button.dataset.editScreenLayout), button.dataset.screenName);
});
/** Render the clock on startup and resize so header height stays consistent across previews. */
function updateClock() {
  $('#clock').textContent=new Intl.DateTimeFormat(undefined,matchMedia('(max-width:760px)').matches?{weekday:'short',month:'short',day:'numeric',year:'numeric'}:{weekday:'short',month:'short',day:'numeric',year:'numeric',hour:'numeric',minute:'2-digit'}).format(new Date()).toUpperCase();
  const period=routinePeriod();if(dashboard&&period!==shownRoutinePeriod)renderTasks();applyDim();
}
updateClock();
setInterval(updateClock,1000);setInterval(()=>{if(new Date().toLocaleDateString('en-CA')!==shownDay)refreshLive()},60000);setInterval(refreshLive,300000);document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')refreshLive()});setInterval(checkDeployment,30000);setInterval(()=>reportScreen(),60000);window.addEventListener('resize',()=>{updateClock();reportScreen();sizeScreenPreviews()});if(window.ResizeObserver)new ResizeObserver(()=>sizeScreenPreviews()).observe(document.body);window.addEventListener('hashchange',()=>openView(location.hash.slice(1)));if('serviceWorker'in navigator)navigator.serviceWorker.register('/service-worker.js');load().then(()=>{dashboardLayout.ready();reportScreen();checkDeployment()});
