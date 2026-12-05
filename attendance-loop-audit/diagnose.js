/* Diagnostic harness for the attendance page defects:
   1) cannot create an activity
   2) buttons that do not respond (page appears frozen)
   3) attendance modifications that are not right
   Loads the real index.html + real scripts against the Supabase RPC mock. */
const fs = require('fs');
const path = require('path');
const { JSDOM, ResourceLoader, VirtualConsole } = require('jsdom');

const seed = require('../responsive-audit/seed.js');
const { buildShim } = require('../responsive-audit/mock-supabase.js');

const ROOT = path.resolve(__dirname, '..');
const ROLE = process.argv[2] || 'Administrator';
const shim = buildShim({ state: JSON.parse(JSON.stringify(seed.state)), accounts: seed.accounts })
  .replace(
    "case 'lso_update_state': case 'lso_update_state_v69': case 'lso_replace_state': return { ok: true, state: state() };",
    "case 'lso_update_state': case 'lso_update_state_v69': { SEED.state[params.p_column] = params.p_value; SEED.state.updated_at = new Date().toISOString(); return state(); }\n      case 'lso_replace_state': { SEED.state = params.p_state; SEED.state.updated_at = new Date().toISOString(); return state(); }"
  )
  .replace(
    "case 'lso_login': return { ok: true, token: 'mock-token-administrator', account: accounts()[0] };",
    "case 'lso_login': { var acc = accounts().filter(function(a){ return a.role === " + JSON.stringify(ROLE) + "; })[0] || accounts()[0]; return { ok: true, token: 'mock-token-' + acc.role, account: acc }; }"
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
try { Object.defineProperty(window, 'prompt', { value: function(){ return ''; }, writable: true, configurable: true }); } catch(e) {}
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

function clickBlocked(node) {
  // Reproduce the real hit-test concerns statically: disabled / aria-disabled / hidden.
  if (!node) return 'missing';
  if (node.disabled) return 'disabled';
  if (node.getAttribute('aria-disabled') === 'true') return 'aria-disabled';
  if (node.classList.contains('hidden') || node.getAttribute('aria-hidden') === 'true') return 'hidden';
  if (node.closest('[hidden], [inert]')) return 'ancestor-inert';
  return 'ok';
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
  window.addEventListener('error', (e) => console.log('PAGE ERROR:', String(e.message), e.filename, e.lineno));
  await new Promise((r) => window.addEventListener('load', r));
  await sleep(1000);

  // ---- login as the requested role -------------------------------------
  const u = doc.getElementById('loginUsername');
  const p = doc.getElementById('loginPassword');
  if (u && p) {
    const account = seed.accounts.filter((a) => a.role === ROLE)[0] || seed.accounts[0];
    u.value = account.username;
    p.value = 'Sup3rSecret!';
    doc.querySelector('.auth-submit')?.click();
  }
  await sleep(3000);
  if (doc.body?.dataset.authenticated !== 'true') { console.log('LOGIN FAILED'); process.exit(1); }
  console.log(`logged in as role: ${ROLE} (${window.LSOCurrentAccount?.username})`);

  // shell must not be locked/inert for an authenticated user
  const shell = doc.getElementById('appShell');
  check('app shell unlocked', !shell.hasAttribute('inert') && !shell.classList.contains('hidden'),
    `inert=${shell.hasAttribute('inert')} class=${shell.className}`);

  doc.querySelector('.nav-item[data-view="attendanceView"]')?.click();
  await sleep(1500);
  const active = doc.querySelector('.view.active:not(.hidden)')?.id;
  check('attendance view opens', active === 'attendanceView', `active=${active}`);

  // ---- 1. create an activity -------------------------------------------
  const addBtn = doc.getElementById('addEventButton');
  check('+ New Activity button present', Boolean(addBtn));
  console.log('  addEventButton state:', clickBlocked(addBtn), '| title:', addBtn?.title || '(none)');

  addBtn?.click();
  await sleep(400);
  const modal = doc.getElementById('eventModal');
  const modalOpen = modal && !modal.classList.contains('hidden');
  check('+ New Activity opens the create modal', Boolean(modalOpen),
    modalOpen ? '' : `modal class=${modal?.className}`);

  if (modalOpen) {
    doc.getElementById('eventTitle').value = 'Diagnostic Rehearsal';
    doc.getElementById('eventType').value = 'Rehearsal';
    const month = String(window.LSOAttendanceMonth || new Date().toISOString().slice(0, 7));
    doc.getElementById('eventDate').value = `${month}-15`;
    doc.getElementById('eventForm').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
    await sleep(600);
    const events = JSON.parse(window.localStorage.getItem('lso_events_v2') || '[]');
    const created = events.find((e) => e.title === 'Diagnostic Rehearsal');
    check('event is saved after submit', Boolean(created),
      `stored=${events.length} modalStillOpen=${!modal.classList.contains('hidden')} msg=${doc.getElementById('eventFormMessage')?.textContent || ''}`);
    if (modal.classList.contains('hidden') === false) {
      // grab the visible error for the report
      console.log('  form message:', doc.getElementById('eventFormMessage')?.textContent);
      doc.getElementById('cancelEventForm')?.click();
      await sleep(200);
    }
  }

  // ---- 2. button interactivity sweep -----------------------------------
  const attendanceButtons = [
    'addEventButton', 'createEventOnSelectedDate', 'editEventButton', 'deleteEventButton',
    'markAllPresent', 'saveAttendanceButton', 'reviewAttendanceMonthButton',
    'finalizeAttendanceMonthButton', 'reopenAttendanceMonthButton',
    'finalizeAttendanceButton', 'verifyAttendanceButton', 'exportAttendanceAnalyticsCsv',
    'printMonthlyAttendance', 'attendanceGroupPrintButton', 'refreshAttendanceArchiveButton'
  ];
  console.log('\nbutton states:');
  const dead = [];
  for (const id of attendanceButtons) {
    const node = doc.getElementById(id);
    const state = clickBlocked(node);
    console.log(`  ${id.padEnd(36)} ${state}${node?.title ? ` | ${node.title}` : ''}`);
    if (state === 'disabled' || state === 'aria-disabled') dead.push(`${id}(${state})`);
  }
  check('core attendance buttons are enabled', dead.length === 0, dead.join(', '));

  // capture-phase interceptors may still swallow clicks even when enabled
  const eventsBefore = JSON.parse(window.localStorage.getItem('lso_events_v2') || '[]').length;
  // verify a save-attendance click reaches its handler (draft month)
  const firstEvent = doc.querySelector('#eventList [data-event-id]');
  if (firstEvent) firstEvent.click();
  await sleep(300);
  const statusSel = doc.querySelector('#attendanceRosterBody .attendance-status');
  if (statusSel && !statusSel.disabled) {
    statusSel.value = 'Present';
    statusSel.dispatchEvent(new window.Event('change', { bubbles: true }));
  }
  doc.getElementById('saveAttendanceButton')?.click();
  await sleep(700);
  const stored = JSON.parse(window.localStorage.getItem('lso_attendance_v2') || '[]');
  check('Save Attendance persists a mark', stored.some((r) => r.status === 'Present'),
    `records=${stored.length} statusDisabled=${statusSel?.disabled}`);

  // ---- 3. data correctness: month scope & group scoping -----------------
  console.log('\nstate:', {
    month: window.LSOAttendanceMonth,
    semester: window.LSOAttendanceSemester,
    group: window.LSOAttendanceGroup,
    mode: window.LSOAttendanceRosterMode,
    tab: window.LSOAttendanceWorkspace?.getTab?.()
  });

  // switch group and make sure the create button / modal follow
  const groupBtn = doc.querySelector('[data-attendance-group="Trainee Members"]');
  groupBtn?.click();
  await sleep(600);
  const addAfterGroup = doc.getElementById('addEventButton');
  console.log('  after group switch addEventButton:', clickBlocked(addAfterGroup), '| title:', addAfterGroup?.title || '');
  const traineeBtn = doc.querySelector('[data-attendance-group="Official Members"]');
  traineeBtn?.click();
  await sleep(400);

  // month navigation: pick a Draft month and confirm create stays enabled
  const monthNav = doc.querySelector('#attendanceMonthPicker, [data-attendance-month-next], #attendanceMonthNext');
  console.log('  month control found:', Boolean(monthNav), monthNav?.id || monthNav?.className || '');

  // ---- overlay / freeze audit ------------------------------------------
  const visibleBackdrops = [...doc.querySelectorAll('.modal-backdrop')].filter((n) => !n.classList.contains('hidden'));
  check('no stuck modal backdrop', visibleBackdrops.length === 0,
    visibleBackdrops.map((n) => n.id).join(','));
  const bodyOverflow = doc.body.style.overflow;
  check('body scroll not locked', bodyOverflow !== 'hidden', `overflow=${bodyOverflow || '(none)'}`);
  const maintenanceBlocked = doc.body.dataset.maintenanceBlocked;
  check('maintenance lock off', maintenanceBlocked !== 'true', `blocked=${maintenanceBlocked}`);

  // pointer-events audit on the shell (inline styles only — jsdom has no layout)
  const pe = shell.style.getPropertyValue('pointer-events');
  check('shell pointer-events not disabled', pe !== 'none', `pointer-events=${pe || '(none set)'}`);

  console.log('\njsdom errors:', errors.slice(0, 10));
  console.log('console errors:', consoleErrors.slice(0, 10));
  const failed = results.filter((r) => !r.ok);
  console.log(`\n=== ${results.length - failed.length}/${results.length} checks passed ===`);
  if (failed.length) console.log('FAILED:', failed.map((f) => f.name).join(' | '));
  process.exit(failed.length ? 1 : 0);
})();
