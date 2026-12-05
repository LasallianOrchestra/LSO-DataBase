/* Lifecycle / interaction regression for the attendance page.
   Exercises the flows the user reported as broken:
     - creating an activity (before and after Review/Finalize/Reopen)
     - button responsiveness through the whole month workflow
     - workspace tab + group + semester switching
   against the REAL index.html + REAL scripts with the Supabase RPC mock. */
const fs = require('fs');
const path = require('path');
const { JSDOM, ResourceLoader, VirtualConsole } = require('jsdom');

const seed = require('../responsive-audit/seed.js');
const { buildShim } = require('../responsive-audit/mock-supabase.js');

const ROOT = path.resolve(__dirname, '..');
const shim = buildShim({ state: JSON.parse(JSON.stringify(seed.state)), accounts: seed.accounts })
  .replace(
    "case 'lso_update_state': case 'lso_update_state_v69': case 'lso_replace_state': return { ok: true, state: state() };",
    "case 'lso_update_state': case 'lso_update_state_v69': { SEED.state[params.p_column] = params.p_value; SEED.state.updated_at = new Date().toISOString(); return state(); }\n      case 'lso_replace_state': { SEED.state = params.p_state; SEED.state.updated_at = new Date().toISOString(); return state(); }"
  )
  .replace("window.__mockRpcLog = [];", "window.__mockRpcLog = []; window.__mockServer = SEED;");

const STUBS = `
try { Object.defineProperty(window, 'scrollTo', { value: function(){}, writable: true, configurable: true }); } catch(e) {}
try { Object.defineProperty(window, 'scrollBy', { value: function(){}, writable: true, configurable: true }); } catch(e) {}
if (typeof Element !== 'undefined') {
  Element.prototype.scrollIntoView = Element.prototype.scrollIntoView || function(){};
}
if (typeof window.matchMedia !== 'function') {
  window.matchMedia = function(query){
    return { matches: false, media: query, onchange: null, addListener(){}, removeListener(){}, addEventListener(){}, removeEventListener(){}, dispatchEvent(){ return false; } };
  };
}
window.ResizeObserver = window.ResizeObserver || class { observe(){} unobserve(){} disconnect(){} };
window.IntersectionObserver = window.IntersectionObserver || class { observe(){} unobserve(){} disconnect(){} takeRecords(){ return []; } };
try { Object.defineProperty(window, 'confirm', { value: function(){ return true; }, writable: true, configurable: true }); } catch(e) {}
try { Object.defineProperty(window, 'alert', { value: function(){}, writable: true, configurable: true }); } catch(e) {}
try { Object.defineProperty(window, 'prompt', { value: function(){ return 'correction reason'; }, writable: true, configurable: true }); } catch(e) {}
if (!window.crypto) window.crypto = {};
if (!window.crypto.randomUUID) window.crypto.randomUUID = function(){ return 'uuid-' + Math.random().toString(16).slice(2) + Date.now().toString(16); };
if (!window.crypto.getRandomValues) window.crypto.getRandomValues = function(a){ for (let i=0;i<a.length;i++) a[i] = Math.floor(Math.random()*256); return a; };
`;

class Loader extends ResourceLoader {
  fetch(url) {
    if (/cdn\.jsdelivr\.net/.test(url)) return Promise.resolve(Buffer.from(shim));
    if (url.startsWith('http://localhost/')) {
      const clean = decodeURIComponent(url.replace('http://localhost/', '').split('?')[0]);
      const p = path.join(ROOT, clean);
      if (p.startsWith(ROOT) && fs.existsSync(p) && fs.statSync(p).isFile() && /\.js$/i.test(p)) {
        return Promise.resolve(fs.readFileSync(p));
      }
      return Promise.resolve(Buffer.from(''));
    }
    return Promise.resolve(Buffer.from(''));
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`);
}
function stateOf(id) {
  const node = document.getElementById(id);
  return node ? (node.disabled ? 'disabled' : node.classList.contains('hidden') || node.getAttribute('aria-hidden') === 'true' ? 'hidden' : 'ok') : 'missing';
}

(async () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8')
    .replace('<head>', '<head>\n<script>' + STUBS + '</script>');

  const virtualConsole = new VirtualConsole();
  const errors = [];
  const consoleErrors = [];
  virtualConsole.on('jsdomError', (e) => errors.push(String(e.message || e).split('\n')[0]));
  virtualConsole.on('error', (...args) => consoleErrors.push(args.map(String).join(' ').slice(0, 300)));
  if (process.env.LSO_VERBOSE) virtualConsole.sendTo(console);

  const dom = new JSDOM(html, {
    url: 'http://localhost/index.html',
    runScripts: 'dangerously',
    resources: new Loader(),
    pretendToBeVisual: true,
    virtualConsole
  });
  const { window } = dom;
  const doc = window.document;
  global.document = doc;
  window.addEventListener('error', (e) => console.log('PAGE ERROR:', String(e.message), e.filename, e.lineno));
  await new Promise((r) => window.addEventListener('load', r));
  await sleep(800);

  const u = doc.getElementById('loginUsername');
  const p = doc.getElementById('loginPassword');
  u.value = 'lso.admin'; p.value = 'Sup3rSecret!';
  doc.querySelector('.auth-submit')?.click();
  await sleep(2500);
  if (doc.body?.dataset.authenticated !== 'true') { console.log('LOGIN FAILED'); process.exit(1); }

  doc.querySelector('.nav-item[data-view="attendanceView"]')?.click();
  await sleep(1200);

  const month = String(window.LSOAttendanceMonth || '');
  const events = JSON.parse(window.localStorage.getItem('lso_events_v2') || '[]');
  // ensure at least one COMPLETED activity in the active month
  if (!events.some((e) => String(e.date || '').slice(0, 7) === month && e.date <= new Date().toISOString().slice(0, 10))) {
    events.push({
      id: 'evt-lifecycle-1', title: 'Lifecycle Rehearsal', type: 'Rehearsal',
      semester: window.LSOAttendanceSemester || 'First Semester',
      attendanceGroup: 'Official Members', attendanceGroups: ['Official Members'],
      date: `${month}-01`, startTime: '15:00', endTime: '18:00', venue: 'Test Hall', notes: ''
    });
    window.localStorage.setItem('lso_events_v2', JSON.stringify(events));
    window.dispatchEvent(new window.CustomEvent('lso:operations-changed', { detail: { key: 'lso_events_v2', source: 'seed' } }));
    await sleep(600);
  }
  // refresh in-memory copy used by the page
  window.LSOOperations?.refreshAll?.();
  await sleep(400);

  console.log('month:', month, '| semester:', window.LSOAttendanceSemester, '| group:', window.LSOAttendanceGroup, '| mode:', window.LSOAttendanceRosterMode);

  // ---------- Phase 1: create activity on a Draft month ----------
  let addState = stateOf('addEventButton');
  check('P1 + New Activity enabled on Draft month', addState === 'ok', addState);
  doc.getElementById('addEventButton')?.click();
  await sleep(300);
  let modalOpen = !doc.getElementById('eventModal').classList.contains('hidden');
  check('P1 create modal opens', modalOpen);
  if (modalOpen) {
    doc.getElementById('eventTitle').value = 'Lifecycle Activity B';
    doc.getElementById('eventDate').value = `${month}-02`;
    doc.getElementById('eventForm').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
    await sleep(500);
    const stored = JSON.parse(window.localStorage.getItem('lso_events_v2') || '[]');
    check('P1 activity saved', stored.some((e) => e.title === 'Lifecycle Activity B'),
      `count=${stored.length} msg=${doc.getElementById('eventFormMessage')?.textContent || ''}`);
    check('P1 modal closed after save', doc.getElementById('eventModal').classList.contains('hidden'));
  }

  // ---------- Phase 2: record + save attendance for EVERY activity in the month ----------
  const monthEventIds = [...doc.querySelectorAll('#eventList [data-event-id]')].map((n) => n.dataset.eventId);
  check('P2 events listed for the month', monthEventIds.length > 0, `count=${monthEventIds.length}`);
  let anyRows = 0;
  let anySaved = 0;
  for (const id of monthEventIds) {
    doc.querySelector(`#eventList [data-event-id="${id}"]`)?.click();
    await sleep(250);
    const rows = [...doc.querySelectorAll('#attendanceRosterBody [data-attendance-member]')];
    anyRows = Math.max(anyRows, rows.length);
    rows.forEach((row) => { const s = row.querySelector('.attendance-status'); if (s && !s.disabled) s.value = 'Present'; });
    doc.getElementById('saveAttendanceButton')?.click();
    await sleep(350);
  }
  const saved = JSON.parse(window.localStorage.getItem('lso_attendance_v2') || '[]');
  anySaved = saved.filter((r) => r.status === 'Present').length;
  check('P2 roster rows render', anyRows > 0, `rows=${anyRows}`);
  check('P2 attendance saved', anySaved > 0, `records=${saved.length} present=${anySaved}`);

  // ---------- Phase 3: Review month ----------
  const reviewState = stateOf('reviewAttendanceMonthButton');
  check('P3 Review Month visible', reviewState === 'ok', reviewState);
  doc.getElementById('reviewAttendanceMonthButton')?.click();
  await sleep(700);
  console.log('  P3 toasts:', [...doc.querySelectorAll('#toastRegion .toast')].map((n) => n.textContent.trim()));
  console.log('  P3 month state:', JSON.stringify(window.LSOAttendanceGovernance?.getMonthState?.()));
  let gov = JSON.parse(window.localStorage.getItem('lso_system_settings_v2') || '{}').attendancePeriodGovernance || {};
  const reviewKey = Object.keys(gov.monthFinalizations || {}).find((k) => k.endsWith(`::${month}`));
  check('P3 month entered In Review', gov.monthFinalizations?.[reviewKey]?.state === 'In Review',
    `key=${reviewKey} state=${gov.monthFinalizations?.[reviewKey]?.state}`);

  // While In Review: create must be blocked (by design) but the UNBLOCK path must work.
  addState = stateOf('addEventButton');
  check('P3 + New Activity disabled during Review (by design)', addState !== 'ok', addState);
  const returnState = stateOf('returnAttendanceMonthToDraftButton');
  check('P3 Return for Corrections visible during Review', returnState === 'ok', returnState);
  const finalizeState = stateOf('finalizeAttendanceMonthButton');
  check('P3 Finalize button visible during Review', finalizeState === 'ok', finalizeState);

  // ---------- Phase 4: Finalize month ----------
  doc.getElementById('finalizeAttendanceMonthButton')?.click();
  await sleep(1500);
  gov = JSON.parse(window.localStorage.getItem('lso_system_settings_v2') || '{}').attendancePeriodGovernance || {};
  const finKey = Object.keys(gov.monthFinalizations || {}).find((k) => k.endsWith(`::${month}`));
  check('P4 month finalized', gov.monthFinalizations?.[finKey]?.state === 'Finalized',
    `state=${gov.monthFinalizations?.[finKey]?.state} archives=${(gov.archives || []).length}`);
  check('P4 auto-switched to Archive mode', window.LSOAttendanceRosterMode === 'Archive',
    `mode=${window.LSOAttendanceRosterMode} tab=${window.LSOAttendanceWorkspace?.getTab?.()}`);
  check('P4 + New Activity hidden/blocked in Archive view', stateOf('addEventButton') !== 'ok', stateOf('addEventButton'));

  // ---------- Phase 5: get back to Current and create again ----------
  doc.querySelector('[data-attendance-workspace-tab="current"]')?.click();
  await sleep(700);
  check('P5 back to Current tab', window.LSOAttendanceWorkspace?.getTab?.() === 'current' && window.LSOAttendanceRosterMode === 'Current',
    `tab=${window.LSOAttendanceWorkspace?.getTab?.()} mode=${window.LSOAttendanceRosterMode}`);
  const reopenState = stateOf('reopenAttendanceMonthButton');
  check('P5 Reopen Month visible on finalized month', reopenState === 'ok', reopenState);
  doc.getElementById('reopenAttendanceMonthButton')?.click();
  await sleep(900);
  gov = JSON.parse(window.localStorage.getItem('lso_system_settings_v2') || '{}').attendancePeriodGovernance || {};
  const reKey = Object.keys(gov.monthFinalizations || {}).find((k) => k.endsWith(`::${month}`));
  check('P5 month reopened', ['Reopened', 'Draft'].includes(gov.monthFinalizations?.[reKey]?.state),
    `state=${gov.monthFinalizations?.[reKey]?.state}`);
  addState = stateOf('addEventButton');
  check('P5 + New Activity enabled after reopen', addState === 'ok', addState);
  doc.getElementById('addEventButton')?.click();
  await sleep(300);
  modalOpen = !doc.getElementById('eventModal').classList.contains('hidden');
  check('P5 create modal opens after reopen', modalOpen);
  if (modalOpen) {
    doc.getElementById('eventTitle').value = 'Lifecycle Activity C';
    doc.getElementById('eventDate').value = `${month}-03`;
    doc.getElementById('eventForm').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
    await sleep(500);
    const stored = JSON.parse(window.localStorage.getItem('lso_events_v2') || '[]');
    check('P5 activity saved after reopen', stored.some((e) => e.title === 'Lifecycle Activity C'),
      `msg=${doc.getElementById('eventFormMessage')?.textContent || ''}`);
  }

  // ---------- Phase 6: workspace tab / group / semester switching ----------
  doc.querySelector('[data-attendance-workspace-tab="archive"]')?.click();
  await sleep(500);
  doc.querySelector('[data-attendance-workspace-tab="current"]')?.click();
  await sleep(500);
  addState = stateOf('addEventButton');
  check('P6 + New Activity after tab round-trip', addState === 'ok', addState);

  doc.querySelector('[data-attendance-group="Trainee Members"]')?.click();
  await sleep(600);
  addState = stateOf('addEventButton');
  check('P6 + New Activity after group switch', addState === 'ok', addState);
  doc.querySelector('[data-attendance-group="Official Members"]')?.click();
  await sleep(500);

  doc.querySelector('[data-attendance-semester="Second Semester"]')?.click();
  await sleep(600);
  addState = stateOf('addEventButton');
  check('P6 + New Activity after semester switch', addState === 'ok', addState);
  doc.querySelector('[data-attendance-semester="First Semester"]')?.click();
  await sleep(500);

  // ---------- Phase 7: freeze audit ----------
  const visibleBackdrops = [...doc.querySelectorAll('.modal-backdrop')].filter((n) => !n.classList.contains('hidden'));
  check('P7 no stuck modal backdrop', visibleBackdrops.length === 0, visibleBackdrops.map((n) => n.id).join(','));
  check('P7 body scroll not locked', doc.body.style.overflow !== 'hidden', `overflow=${doc.body.style.overflow || '(none)'}`);
  const shell = doc.getElementById('appShell');
  check('P7 shell not inert', !shell.hasAttribute('inert'), `inert=${shell.hasAttribute('inert')}`);
  check('P7 shell pointer-events ok', shell.style.getPropertyValue('pointer-events') !== 'none',
    `pe=${shell.style.getPropertyValue('pointer-events') || '(none set)'}`);
  // a disabled/hidden sweep over the primary attendance controls
  const dead = [];
  ['addEventButton', 'createEventOnSelectedDate', 'saveAttendanceButton', 'markAllPresent',
   'reviewAttendanceMonthButton', 'exportAttendanceAnalyticsCsv', 'attendanceGroupPrintButton',
   'refreshAttendanceArchiveButton'].forEach((id) => {
    const s = stateOf(id);
    if (s !== 'ok') dead.push(`${id}=${s}`);
  });
  check('P7 primary controls enabled after all switching', dead.length === 0, dead.join(', '));

  console.log('\njsdom errors:', errors.slice(0, 12));
  console.log('console errors:', consoleErrors.slice(0, 12));
  const failed = results.filter((r) => !r.ok);
  console.log(`\n=== ${results.length - failed.length}/${results.length} checks passed ===`);
  if (failed.length) console.log('FAILED:', failed.map((f) => `${f.name} (${f.detail})`).join(' | '));
  process.exit(failed.length ? 1 : 0);
})();
