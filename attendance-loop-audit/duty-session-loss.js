/* Duty-session loss — reproduction + FIX-VERIFICATION scenarios.
   Reported defect: manually recorded duty sessions in Duty Hours Intelligence
   (Requirements, Progress & Certification → Separated Rosters ledger) vanish
   after being recorded.

   Root cause model under test:
   d1-permission-revert — the server refuses the duty_hours column write (42501,
     role not permitted). cloud-staff-v8's permission-denied reconciliation used
     to REVERT the whole local duty column to the server snapshot after bounded
     retries, destroying every locally recorded session. Correct behavior: the
     record stays queued on the device, a clear status error is surfaced, and the
     change uploads once the role permission is granted.
   d2-write-honesty — when the local store refuses the duty write, the UI must
     show an error; it must never claim "Rendered duty added." for a save that
     stored nothing.
   d3-restore-from-log — sessions whose trace survives in the operations
     activity log (its own synced column) but are missing from the duty payload
     are reconstructed by the "Restore Missing Sessions" control, idempotently,
     and never resurrect entries deleted afterwards.

   Every check PASS = correct behavior (all three are FIX-VERIFICATION). */
const fs = require('fs');
const path = require('path');
const { JSDOM, ResourceLoader, VirtualConsole } = require('jsdom');

const seed = require('../responsive-audit/seed.js');
const { buildShim } = require('../responsive-audit/mock-supabase.js');

const ROOT = path.resolve(__dirname, '..');
const SCENARIO = process.argv[2] || 'all';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const nowIso = () => new Date().toISOString();

const SCENARIOS = {
  'd1-permission-revert': { rejectDutyWrites: true },
  'd2-write-honesty': {},
  'd3-restore-from-log': {}
};

const NOTES = {
  'd1-permission-revert': 'FIX-VERIFICATION — a refused duty_hours upload must never revert recorded sessions; they stay queued with a clear error status.',
  'd2-write-honesty': 'FIX-VERIFICATION — a refused local save must surface an error toast, never a false success.',
  'd3-restore-from-log': 'FIX-VERIFICATION — Restore Missing Sessions rebuilds ledger rows from activity-log traces, idempotently, respecting later deletions.'
};

function buildShimFor(spec) {
  let shim = buildShim({ state: JSON.parse(JSON.stringify(seed.state)), accounts: seed.accounts })
    .replace('window.__mockRpcLog = [];', 'window.__mockRpcLog = []; window.__mockServer = SEED;');

  if (spec.rejectDutyWrites) {
    // Model the broken production role check (pending server repair): every
    // duty_hours write — column writer and the Administrator replace fallback —
    // is refused with 42501, while every other column saves normally.
    shim = shim.replace(
      "case 'lso_update_state': case 'lso_update_state_v69': case 'lso_replace_state': return { ok: true, state: state() };",
      "case 'lso_update_state': case 'lso_update_state_v69': {" +
      "  if (params.p_column === 'duty_hours') { var dutyDeny = new Error('This account role cannot update the selected system area.'); dutyDeny.code = '42501'; throw dutyDeny; }" +
      "  SEED.state[params.p_column] = params.p_value; SEED.state.updated_at = new Date().toISOString(); return state();" +
      "}" +
      "case 'lso_replace_state': {" +
      "  var dutyDenyReplace = new Error('This account role cannot update the selected system area.');" +
      "  dutyDenyReplace.code = '42501'; throw dutyDenyReplace;" +
      "}"
    );
  } else {
    // Persist every column write so later reads (and assertions) see them.
    shim = shim.replace(
      "case 'lso_update_state': case 'lso_update_state_v69': case 'lso_replace_state': return { ok: true, state: state() };",
      "case 'lso_update_state': case 'lso_update_state_v69': { SEED.state[params.p_column] = params.p_value; SEED.state.updated_at = new Date().toISOString(); return state(); }" +
      "case 'lso_replace_state': { SEED.state = params.p_state; SEED.state.updated_at = new Date().toISOString(); return state(); }"
    );
  }
  return shim;
}

function buildDeps(spec) {
  const shim = buildShimFor(spec);

  const STUBS = `
try { Object.defineProperty(window, 'scrollTo', { value: function(){}, writable: true, configurable: true }); } catch(e) {}
try { Object.defineProperty(window, 'scrollBy', { value: function(){}, writable: true, configurable: true }); } catch(e) {}
if (typeof Element !== 'undefined') { Element.prototype.scrollIntoView = Element.prototype.scrollIntoView || function(){}; }
if (typeof window.matchMedia !== 'function') { window.matchMedia = function(query){ return { matches: false, media: query, onchange: null, addListener(){}, removeListener(){}, addEventListener(){}, removeEventListener(){}, dispatchEvent(){ return false; } }; }; }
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

  const virtualConsole = new VirtualConsole();
  const jsdomErrors = [];
  const consoleErrors = [];
  virtualConsole.on('jsdomError', (e) => jsdomErrors.push(String(e?.message || e).split('\n')[0]));
  virtualConsole.on('error', (...args) => consoleErrors.push(args.map(String).join(' ').slice(0, 300)));

  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8')
    .replace('<head>', '<head>\n<script>' + STUBS + '</script>');

  const dom = new JSDOM(html, {
    url: 'http://localhost/index.html',
    runScripts: 'dangerously',
    resources: new Loader(),
    pretendToBeVisual: true,
    virtualConsole,
    beforeParse(window) {
      window.addEventListener('error', (event) => jsdomErrors.push(String(event.error?.stack || event.message)));
    }
  });
  return { dom, jsdomErrors, consoleErrors };
}

function check(results, name, ok, detail = '') {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`);
}

async function waitFor(fn, timeoutMs = 3000, intervalMs = 100) {
  const start = Date.now();
  for (;;) {
    const value = fn();
    if (value) return value;
    if (Date.now() - start >= timeoutMs) return null;
    await sleep(intervalMs);
  }
}

function readJson(win, key, fallback) {
  try {
    const raw = win.LSOStorage?.getItem?.(key) ?? win.localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function findToast(doc, pattern) {
  return [...doc.querySelectorAll('#toastRegion .toast')].find((t) => pattern.test(t.textContent || ''));
}

async function openDutyView(win, doc) {
  doc.querySelector('.nav-item[data-view="dutyHoursView"]')?.click();
  const rosterButton = await waitFor(() => doc.querySelector('button.duty-roster-person'), 5000);
  if (!rosterButton) return null;
  rosterButton.click();
  const controlsVisible = await waitFor(
    () => doc.getElementById('dutyHoursAdminControls')
      && !doc.getElementById('dutyHoursAdminControls').classList.contains('hidden'),
    3000
  );
  return controlsVisible ? rosterButton : null;
}

// Event constructors must come from the jsdom realm that owns the form.
function submitForm(win, formId) {
  const form = win.document.getElementById(formId);
  form.dispatchEvent(new win.Event('submit', { bubbles: true, cancelable: true }));
}

function fillRendered(win, doc, overrides = {}) {
  const value = (id, v) => { const node = doc.getElementById(id); if (node) node.value = v; };
  value('dutyRenderedDate', overrides.date || '2026-12-04');
  value('dutyRenderedTimeIn', overrides.timeIn || '08:00');
  value('dutyRenderedTimeOut', overrides.timeOut || '12:00');
  value('dutyRenderedManualReason', overrides.reason || 'Manual session regression test');
  submitForm(win, 'dutyRenderedForm');
}

function storedEntry(duty, { timeIn, timeOut, date }) {
  return (duty?.entries || []).find((e) => e.timeIn === timeIn && e.timeOut === timeOut && (!date || e.date === date));
}

async function runScenario(name) {
  const spec = SCENARIOS[name];
  if (!spec) { console.log(`unknown scenario: ${name}`); return null; }
  console.log(`\n=== ${name} ===`);
  console.log(`    ${NOTES[name]}`);
  const { dom, jsdomErrors, consoleErrors } = buildDeps(spec);
  const win = dom.window;
  const doc = win.document;
  const results = [];

  const statuses = [];
  const deniedEvents = [];
  win.addEventListener('lso:cloud-status', (e) => statuses.push(e.detail || {}));
  win.addEventListener('lso:permission-denied', (e) => deniedEvents.push(e.detail || {}));

  try {
    await new Promise((resolve) => win.addEventListener('load', resolve, { once: true }));
    await sleep(300);

    // Login as Administrator.
    doc.getElementById('loginUsername').value = 'lso.admin';
    doc.getElementById('loginPassword').value = 'Sup3rSecret!';
    doc.querySelector('.auth-submit')?.click();
    await waitFor(() => doc.body?.dataset.authenticated === 'true', 5000);
    check(results, 'login authenticated', doc.body?.dataset.authenticated === 'true',
      `authenticated=${doc.body?.dataset.authenticated}`);
    await sleep(1500);

    const rosterButton = await openDutyView(win, doc);
    check(results, 'duty roster rendered and member selected', Boolean(rosterButton),
      rosterButton ? '' : 'no .duty-roster-person or admin controls stayed hidden');
    if (!rosterButton) return { name, results, jsdomErrors, consoleErrors };

    const beforeRows = doc.querySelectorAll('#dutyLedgerTableBody tr').length;

    if (name === 'd1-permission-revert') {
      fillRendered(win, doc);
      await sleep(150);
      let duty = readJson(win, 'lso_duty_hours_v1', {});
      check(results, 'session stored locally right after save', Boolean(storedEntry(duty, { timeIn: '08:00', timeOut: '12:00', date: '2026-12-04' })),
        `entries=${(duty.entries || []).length}`);
      check(results, 'success toast shown for the local save', Boolean(findToast(doc, /Rendered duty added/)),
        [...doc.querySelectorAll('#toastRegion .toast')].map((t) => t.textContent).join(' | ') || 'no toast');

      // Let the save loop flush: 180 ms debounce + bounded permission retries.
      await sleep(2500);

      duty = readJson(win, 'lso_duty_hours_v1', {});
      const survived = Boolean(storedEntry(duty, { timeIn: '08:00', timeOut: '12:00', date: '2026-12-04' }));
      check(results, 'recorded session survives the refused upload', survived,
        survived ? `entries=${(duty.entries || []).length}` : 'entry was reverted to the server snapshot (data loss)');

      const rowVisible = (doc.getElementById('dutyLedgerTableBody')?.innerHTML || '').includes('8:00');
      check(results, 'ledger still shows the recorded session', rowVisible,
        `rows=${doc.querySelectorAll('#dutyLedgerTableBody tr').length} (was ${beforeRows})`);

      const statusError = statuses.find((s) => s.kind === 'error' && /duty hours/i.test(String(s.message || '')));
      check(results, 'permission refusal surfaced as a status error', Boolean(statusError),
        statusError ? statusError.message : `statuses=${JSON.stringify(statuses.slice(-3))}`);

      const denied = deniedEvents.find((e) => String(e.column || '').includes('duty'));
      check(results, 'permission-denied event emitted for duty_hours', Boolean(denied),
        denied ? JSON.stringify(denied) : `events=${deniedEvents.length}`);

      const pending = win.LSOCloud?.getPendingChanges?.() || [];
      check(results, 'change stays queued for upload', pending.includes('duty_hours'),
        `pending=${JSON.stringify(pending)}`);

      const marker = win.localStorage.getItem('lso_cloud_pending_v1') || '';
      check(results, 'pending marker persisted for reload survival', marker.includes('duty_hours'),
        `marker=${marker || '(none)'}`);

      const serverDuty = win.__mockServer?.state?.duty_hours || {};
      check(results, 'server copy unchanged (upload was refused)',
        !storedEntry(serverDuty, { timeIn: '08:00', timeOut: '12:00' }),
        'documents that the server never accepted this write');
    }

    if (name === 'd2-write-honesty') {
      // Make the local store refuse the duty write (storage/permission failure).
      const original = win.LSOStorage.setItem.bind(win.LSOStorage);
      win.LSOStorage.setItem = (key, value) => (key === 'lso_duty_hours_v1' ? false : original(key, value));

      fillRendered(win, doc);
      await sleep(400);

      const errorToast = findToast(doc, /could not be saved|not stored|cannot be saved/i);
      const successToast = findToast(doc, /Rendered duty added/);
      check(results, 'refused local save shows an error toast', Boolean(errorToast),
        [...doc.querySelectorAll('#toastRegion .toast')].map((t) => `${t.className}:${t.textContent}`).join(' | ') || 'no toast');
      check(results, 'no false success toast for the refused save', !successToast,
        successToast ? `success toast: ${successToast.textContent}` : 'clean');

      const duty = readJson(win, 'lso_duty_hours_v1', {});
      check(results, 'nothing phantom stored', !storedEntry(duty, { timeIn: '08:00', timeOut: '12:00' }),
        `entries=${(duty.entries || []).length}`);

      const afterRows = doc.querySelectorAll('#dutyLedgerTableBody tr').length;
      check(results, 'ledger unchanged (no phantom row)', afterRows === beforeRows,
        `rows=${afterRows} (was ${beforeRows})`);
    }

    if (name === 'd3-restore-from-log') {
      const title = doc.getElementById('dutySelectedTitle')?.textContent || '';
      const context = doc.getElementById('dutySelectedContext')?.textContent || '';
      const contextParts = context.split('•').map((s) => s.trim());
      const semester = contextParts[1] || 'First Semester';
      const period = contextParts[2] || 'Trainee Period';
      check(results, 'member profile selected', Boolean(title) && contextParts.length >= 3,
        `title=${title} context=${context}`);

      // The traced session exists only in the operations activity log (its own
      // synced column) — the duty payload lost it (e.g. legacy filter, partial loss).
      const clockFmt = new Intl.DateTimeFormat('en-PH', { hour: 'numeric', minute: '2-digit', hour12: true });
      const at = (h, m) => clockFmt.format(new Date(2000, 0, 1, h, m, 0, 0));
      const trace = {
        id: 'act-restore-test',
        action: 'Recorded clock-based duty time',
        category: 'Duty Hours',
        details: `${title} • ${semester} • ${period} • ${at(18, 30)}–${at(20, 0)} • 1 hr 30 min`,
        timestamp: '2026-12-03T10:00:00.000Z',
        account: 'Amadeus Testado',
        username: 'lso.admin',
        role: 'Administrator'
      };
      const activityRaw = win.localStorage.getItem('lso_activity_log_v2') || '[]';
      let activity = [];
      try { activity = JSON.parse(activityRaw); } catch { activity = []; }
      if (!Array.isArray(activity)) activity = [];
      activity.unshift(trace);
      win.localStorage.setItem('lso_activity_log_v2', JSON.stringify(activity));

      const restoreButton = doc.getElementById('dutyRestoreFromLog');
      check(results, 'Restore Missing Sessions control visible for the manager',
        Boolean(restoreButton) && !restoreButton.classList.contains('hidden'),
        restoreButton ? `hidden=${restoreButton.classList.contains('hidden')}` : 'button missing from the ledger header');

      const dutyBefore = readJson(win, 'lso_duty_hours_v1', {});
      const countBefore = (dutyBefore.entries || []).length;

      restoreButton?.click();
      await sleep(300);

      const duty = readJson(win, 'lso_duty_hours_v1', {});
      const restored = (duty.entries || []).find((e) => e.timeIn === '18:30' && e.timeOut === '20:00');
      check(results, 'traced session restored into the ledger payload', Boolean(restored),
        restored ? `id=${restored.id} minutes=${restored.minutes}` : `entries=${(duty.entries || []).length} (was ${countBefore})`);
      if (restored) {
        check(results, 'restored entry keeps member, semester, period and duration',
          restored.semester === semester && restored.period === period && restored.minutes === 90 && Boolean(restored.memberId),
          `semester=${restored.semester} period=${restored.period} minutes=${restored.minutes}`);
      } else {
        check(results, 'restored entry keeps member, semester, period and duration', false, 'no restored entry to inspect');
      }
      check(results, 'restore reported its result', Boolean(findToast(doc, /Restored 1 missing session/i)),
        [...doc.querySelectorAll('#toastRegion .toast')].map((t) => t.textContent).join(' | ') || 'no toast');

      const countAfterFirst = (readJson(win, 'lso_duty_hours_v1', {}).entries || []).length;
      restoreButton?.click();
      await sleep(300);
      const countAfterSecond = (readJson(win, 'lso_duty_hours_v1', {}).entries || []).length;
      check(results, 'restore is idempotent (second run restores nothing)',
        countAfterSecond === countAfterFirst && Boolean(findToast(doc, /No missing sessions/i)),
        `counts=${countBefore}->${countAfterFirst}->${countAfterSecond}`);

      const afterRows = doc.querySelectorAll('#dutyLedgerTableBody tr').length;
      check(results, 'restored session visible in the ledger', afterRows >= beforeRows + 1,
        `rows=${afterRows} (was ${beforeRows})`);
    }
  } catch (error) {
    check(results, 'scenario ran without throwing', false, String(error?.stack || error).split('\n')[0]);
  } finally {
    dom.window.close();
  }
  return { name, results, jsdomErrors, consoleErrors };
}

(async () => {
  const names = SCENARIO === 'all' ? Object.keys(SCENARIOS) : [SCENARIO];
  const runs = [];
  for (const name of names) {
    const run = await runScenario(name);
    if (run) runs.push(run);
  }
  console.log('\n================ SUMMARY ================');
  let failed = 0;
  let total = 0;
  for (const run of runs) {
    const bad = run.results.filter((r) => !r.ok);
    total += run.results.length;
    failed += bad.length;
    console.log(`${run.name}: ${run.results.length - bad.length}/${run.results.length} passed`);
    bad.forEach((r) => console.log(`   FAIL ${r.name}${r.detail ? ` — ${r.detail}` : ''}`));
    const realErrors = run.jsdomErrors.filter((e) => !/Could not load|Not implemented|resource/i.test(e));
    if (realErrors.length) console.log(`   jsdom errors: ${realErrors.slice(0, 3).join(' | ')}`);
    const consoleErr = run.consoleErrors.filter((e) => !/favicon|Not implemented/i.test(e));
    if (consoleErr.length) console.log(`   console errors: ${consoleErr.slice(0, 3).join(' | ')}`);
  }
  console.log(`TOTAL: ${total - failed}/${total} passed`);
  process.exit(failed ? 1 : 0);
})();
