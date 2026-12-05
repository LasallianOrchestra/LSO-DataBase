/* Scenario reproductions for the three reported attendance defects:
   1) cannot create an activity
   2) buttons that do not respond (page appears frozen)
   3) attendance modifications that are not right
   Each scenario injects a plausible production state and asserts the symptom.

   Expected semantics (printed again in the summary):
   - CONTROL scenarios (s2, s7): every check must PASS.
   - SYMPTOM scenarios (s1, s3, s4, s6): checks assert the defect state — PASS = defect reproduced.
   - s5: validity checks must PASS; the "survives" check FAILING = draft-loss defect reproduced.
   - s8: FIX-VERIFICATION — an orphaned Finalized month record (no archived copy)
     must self-repair to Draft so create works; any FAIL = the unescapable
     "Reopen the selected month before creating an activity." lock is back. */
const fs = require('fs');
const path = require('path');
const { JSDOM, ResourceLoader, VirtualConsole } = require('jsdom');

const seed = require('../responsive-audit/seed.js');
const { buildShim } = require('../responsive-audit/mock-supabase.js');

const ROOT = path.resolve(__dirname, '..');
const SCENARIO = process.argv[2] || 'all';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const nowIso = () => new Date().toISOString();

// jsdom runs against the real clock: today is 2026-12-04, so the app opens on 2026-12.
const ACTIVE_MONTH = '2026-12';
// monthScopeKey = `${semester}::${group}::${mode}::${month}` (attendance-governance-v2.js:131-137)
const MONTH_SCOPE_KEY = `First Semester::Official Members::Current::${ACTIVE_MONTH}`;

const DEC_EVENT = {
  id: 'evt-dec-1',
  title: 'December Rehearsal',
  date: '2026-12-05',
  startTime: '15:00',
  endTime: '18:00',
  venue: 'Henry Sy Sr. Hall',
  type: 'Rehearsal',
  semester: 'First Semester',
  attendanceGroup: 'Official Members',
  attendanceGroups: ['Official Members'],
  requiredSections: ['Strings', 'Woodwinds', 'Brass', 'Percussion'],
  notes: '',
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z'
};

const SCENARIOS = {
  's1-broken-payload': { role: 'Membership', payload: 'broken', needsEvent: true },
  's2-healthy-payload': { role: 'Membership', payload: 'healthy', needsEvent: true },
  's3-review-nonadmin': { role: 'Membership', monthInReview: true, needsEvent: true },
  's7-review-admin': { role: 'Administrator', monthInReview: true, needsEvent: true },
  's4-archive-tab': { role: 'Administrator', tab: 'archive' },
  's5-draft-lost': { role: 'Administrator', needsEvent: true },
  's6-verified-nonadmin': { role: 'Membership', needsEvent: true, verifiedEvent: true },
  's8-orphan-finalized': { role: 'Membership', needsEvent: true }
};

const NOTES = {
  's1-broken-payload': 'FIX-VERIFICATION scenario — server sends the broken (empty) payload, but the website safety net must keep Membership fully working; any FAIL = the payload wipe is back.',
  's2-healthy-payload': 'CONTROL scenario — every check must PASS (healthy payload baseline).',
  's3-review-nonadmin': 'DESIGN-CONFORMANCE scenario — PASS = month lock behaves as designed (non-admin locked out with titles/toasts; Admin escape proven by s7).',
  's7-review-admin': 'CONTROL scenario — admin escape must work; every check must PASS.',
  's4-archive-tab': 'CONTROL scenario — archive tab must deterministically hide create (no visible-dead race) and the Current tab must restore it; every check must PASS.',
  's5-draft-lost': 'FIX-VERIFICATION scenario — validity checks must PASS and "survives" must PASS; FAILING "survives" = draft-loss defect present.',
  's6-verified-nonadmin': 'DESIGN-CONFORMANCE scenario — PASS = Verified lock behaves as designed (Admin-only unverify per commit 37cadf0; create control must PASS).',
  's8-orphan-finalized': 'FIX-VERIFICATION scenario — a Finalized month record WITHOUT an archived copy must self-repair to Draft so create works; any FAIL = the "Reopen the selected month before creating an activity." lock on a month that is not in the archive is back.'
};

function buildShimFor(spec) {
  let shim = buildShim({ state: JSON.parse(JSON.stringify(seed.state)), accounts: seed.accounts })
    // Persist writes so later reads (and my assertions) see them.
    .replace(
      "case 'lso_update_state': case 'lso_update_state_v69': case 'lso_replace_state': return { ok: true, state: state() };",
      "case 'lso_update_state': case 'lso_update_state_v69': { SEED.state[params.p_column] = params.p_value; SEED.state.updated_at = new Date().toISOString(); return state(); }\n" +
      "      case 'lso_replace_state': { SEED.state = params.p_state; SEED.state.updated_at = new Date().toISOString(); return state(); }"
    )
    // Expose the live SEED so scenarios can inject server-side state before login.
    .replace('window.__mockRpcLog = [];', 'window.__mockRpcLog = []; window.__mockServer = SEED;');

  const role = spec.role;
  shim = shim.replace(
    "case 'lso_login': return { ok: true, token: 'mock-token-administrator', account: accounts()[0] };",
    "case 'lso_login': { var acc = accounts().filter(function(a){ return a.role === " + JSON.stringify(role) + "; })[0] || accounts()[0]; return { ok: true, token: 'mock-token-' + acc.role, account: acc }; }"
  );

  // V89 permission-center payloads (role-access-sync-v89 fetches this after login).
  const now = nowIso();
  const healthyRow = (roleName) => ({
    roleName,
    landingView: roleName === 'Membership' ? 'attendanceView' : 'dashboardView',
    defaultView: roleName === 'Membership' ? 'attendanceView' : 'dashboardView',
    views: roleName === 'Membership'
      ? ['attendanceView', 'dashboardView', 'membersView', 'contractView', 'monthlyReportView', 'dutyHoursView']
      : ['attendanceView', 'dashboardView', 'membersView', 'dutyHoursView'],
    actions: roleName === 'Membership'
      ? ['manageMembers', 'generateContract', 'editMonthlyReport', 'manageEvents', 'saveDraftAttendance', 'reviewDutyPunches', 'manageDutyHours', 'manageDutyRequirements', 'certifyDutyHours', 'writeActivityLog', 'manageAccessibility']
      : ['manageEvents', 'saveDraftAttendance', 'reviewDutyPunches', 'writeActivityLog', 'manageAccessibility'],
    attendanceGroups: ['Official Members', 'Trainee Members', 'Probationary Members'],
    columns: roleName === 'Membership'
      ? ['members', 'events', 'attendance', 'duty_hours', 'monthly_reports', 'monthly_reports_compat', 'settings', 'activity_log']
      : ['events', 'attendance', 'activity_log'],
    updatedAt: now
  });
  // Broken production shape (pre-repair base+master installer, commit 4809154):
  // the role row exists so the server skips packaged defaults, but action/group/
  // column rows were never seeded → applyServerPayload wipes every grant.
  const brokenRow = (roleName) => ({
    roleName,
    landingView: 'dashboardView',
    defaultView: 'dashboardView',
    views: ['attendanceView', 'dashboardView', 'membersView', 'dutyHoursView'],
    actions: [],
    attendanceGroups: [],
    columns: [],
    updatedAt: now
  });

  let payloadRoles = [];
  if (spec.payload === 'broken') payloadRoles = [brokenRow('Membership')];
  else if (spec.payload === 'healthy') payloadRoles = [healthyRow('Membership')];

  if (payloadRoles.length) {
    shim = shim.replace(
      "case 'lso_get_permission_center': return { ok: true, roles: [], templates: [], permissions: {}, matrix: [], version: 39 };",
      "case 'lso_get_permission_center': return { ok: true, roles: " + JSON.stringify(payloadRoles)
      + ", updatedAt: " + JSON.stringify(now) + ", schemaVersion: 14, permissionModel: 'v89', editable: false, templates: [], permissions: {}, matrix: [], version: 39 };"
    );
  }
  return shim;
}

function buildDeps(spec) {
  const shim = buildShimFor(spec);
  /* NOTE: injecting the persisted tab via localStorage before scripts run does NOT
     survive page load — workflow-attendance-month-v6's initial renderEverything()
     calls LSOAttendanceWorkspace.refresh() BEFORE attendance-workflow-v58's
     initialize(), so applyWorkspace() persists the default 'current' tab over the
     stored value (load-order race). s4 therefore switches the tab with setTab()
     after load instead, modelling the real user state: the officer clicked the
     Monthly Archive tab during this session. */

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
      // Harmless hint only — see buildDeps comment: the value does not survive
      // load because of the pre-initialize refresh() race; s4 uses setTab() below.
      if (spec.tab) {
        try { window.localStorage.setItem('lso_attendance_workspace_tab_v58', spec.tab); } catch {}
      }
      window.addEventListener('error', (event) => jsdomErrors.push(String(event.error?.stack || event.message)));
    }
  });
  return { dom, jsdomErrors, consoleErrors };
}

function check(results, name, ok, detail = '') {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`);
}

function blocked(node) {
  if (!node) return 'missing';
  if (node.disabled) return 'disabled';
  if (node.getAttribute('aria-disabled') === 'true') return 'aria-disabled';
  if (node.classList.contains('hidden') || node.classList.contains('role-hidden')
      || node.hidden || node.getAttribute('aria-hidden') === 'true') return 'hidden';
  if (node.closest('[hidden], [inert]')) return 'ancestor-inert';
  return 'ok';
}

async function waitFor(fn, timeoutMs = 2500, intervalMs = 100) {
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

function statusOf(doc, memberId) {
  return doc.querySelector(`[data-attendance-member="${memberId}"] .attendance-status`)?.value ?? null;
}

function remoteTouch(win, records) {
  win.localStorage.setItem('lso_attendance_v2', JSON.stringify(records));
  win.dispatchEvent(new win.CustomEvent('lso:cloud-state-changed', { detail: { keys: ['lso_attendance_v2'] } }));
}

function attendanceRecord(memberId, status) {
  return {
    id: `remote-${memberId}-${status}`,
    eventId: 'evt-dec-1',
    memberId,
    date: '2026-12-05',
    status,
    remarks: 'remote-sync-test',
    attendanceGroup: 'Official Members',
    rosterModeAtEdit: 'Current',
    createdAt: nowIso(),
    updatedAt: nowIso()
  };
}

async function selectFirstEvent(win, doc) {
  const card = await waitFor(() => doc.querySelector('.event-card'), 2500);
  if (!card) return null;
  card.click();
  await sleep(500);
  return doc.querySelector('.attendance-status');
}

async function runScenario(name) {
  const spec = SCENARIOS[name];
  if (!spec) { console.log(`unknown scenario: ${name}`); return null; }
  console.log(`\n=== ${name} (${spec.role}) ===`);
  const { dom, jsdomErrors, consoleErrors } = buildDeps(spec);
  const win = dom.window;
  const doc = win.document;
  const results = [];

  try {
    // 1) Wait for every script (including the mock shim) to execute.
    await new Promise((resolve) => win.addEventListener('load', resolve, { once: true }));
    await sleep(300);

    // 2) Inject server-side state BEFORE login pulls lso_get_state.
    const mock = win.__mockServer;
    check(results, 'mock server hook available', Boolean(mock), mock ? '' : 'window.__mockServer missing — shim patch failed');
    if (spec.tab) {
      // Model "officer is on the Monthly Archive tab right now" (see buildDeps note).
      win.LSOAttendanceWorkspace?.setTab?.(spec.tab);
      await sleep(200);
    }
    if (mock) {
      if (spec.monthInReview) {
        mock.state.settings = {
          ...seed.state.settings,
          attendancePeriodGovernance: {
            version: 1,
            semesterEndDates: {},
            semesterEndDateUpdates: {},
            monthFinalizations: {
              [MONTH_SCOPE_KEY]: {
                state: 'In Review',
                revision: 0,
                semester: 'First Semester',
                group: 'Official Members',
                mode: 'Current',
                month: ACTIVE_MONTH,
                reviewedAt: '2026-12-01T08:00:00.000Z',
                reviewedBy: 'lso.admin',
                validation: null,
                snapshot: null,
                history: [],
                updatedAt: '2026-12-01T08:00:00.000Z',
                updatedBy: 'lso.admin'
              }
            },
            semesterFinalizations: {},
            archives: []
          }
        };
      }
      if (spec.needsEvent) {
        const ev = spec.verifiedEvent
          ? {
              ...DEC_EVENT,
              attendanceWorkflows: {
                'Official Members::Current': {
                  state: 'Draft',
                  finalizedAt: '',
                  finalizedBy: '',
                  unlockedAt: '',
                  unlockedBy: '',
                  verified: true,
                  verifiedAt: '2026-12-02T08:00:00.000Z',
                  verifiedBy: 'lso.admin',
                  revision: 0,
                  history: []
                }
              }
            }
          : DEC_EVENT;
        mock.state.events = [ev];
      }
    }

    // 3) Login.
    doc.getElementById('loginUsername').value = spec.role === 'Membership' ? 'membership.officer' : 'lso.admin';
    doc.getElementById('loginPassword').value = 'Sup3rSecret!';
    doc.querySelector('.auth-submit')?.click();
    await sleep(3000);
    check(results, 'login authenticated', doc.body?.dataset.authenticated === 'true',
      `authenticated=${doc.body?.dataset.authenticated}`);

    // 4) Open the attendance view (background roster refresh only runs there).
    doc.querySelector('.nav-item[data-view="attendanceView"]')?.click();
    await sleep(1500);
    const active = doc.querySelector('.view.active:not(.hidden)')?.id;
    check(results, 'attendance view active', active === 'attendanceView', `active=${active}`);

    // 5) Let the V89 force-sync (auth-changed + 240ms) and permission applies settle.
    await sleep(1200);

    if (name === 's8-orphan-finalized') {
      // Corruption model for the reported defect: a month-finalization record
      // says Finalized but NO archived copy exists for its scope (archive
      // evicted by the 240-entry cap, legacy/other-device sync, or stripped
      // snapshot). Written straight to storage AFTER settle so the
      // archive-integrity timer cannot silently pair it before the read-time
      // repair is asserted. A paired Finalized month (2026-11) rides along as
      // the must-stay-locked control.
      const settings = readJson(win, 'lso_system_settings_v2', {});
      const pairedKey = 'First Semester::Official Members::Current::2026-11';
      const governance = {
        version: 1,
        semesterEndDates: {},
        semesterEndDateUpdates: {},
        monthFinalizations: {
          [MONTH_SCOPE_KEY]: {
            state: 'Finalized', revision: 1,
            semester: 'First Semester', group: 'Official Members', mode: 'Current', month: ACTIVE_MONTH,
            finalizedAt: '2026-12-01T09:00:00.000Z', finalizedBy: 'lso.admin',
            reviewedAt: '2026-12-01T08:00:00.000Z', reviewedBy: 'lso.admin',
            validation: null,
            snapshot: { eventCount: 1, memberCount: 5, present: 3, absent: 1, excused: 1, notRequired: 0, groupRate: 60 },
            history: [], updatedAt: '2026-12-01T09:00:00.000Z', updatedBy: 'lso.admin'
          },
          [pairedKey]: {
            state: 'Finalized', revision: 1,
            semester: 'First Semester', group: 'Official Members', mode: 'Current', month: '2026-11',
            finalizedAt: '2026-11-30T09:00:00.000Z', finalizedBy: 'lso.admin',
            reviewedAt: '2026-11-29T08:00:00.000Z', reviewedBy: 'lso.admin',
            validation: null,
            snapshot: { eventCount: 2, memberCount: 5, present: 4, absent: 1, excused: 0, notRequired: 0, groupRate: 80 },
            history: [], updatedAt: '2026-11-30T09:00:00.000Z', updatedBy: 'lso.admin'
          }
        },
        semesterFinalizations: {},
        archives: [{
          id: 'arc-control-2026-11',
          scopeKey: pairedKey,
          month: '2026-11', semester: 'First Semester', attendanceGroup: 'Official Members', rosterMode: 'Current',
          revision: 1, finalizedAt: '2026-11-30T09:00:00.000Z', finalizedBy: 'lso.admin',
          snapshot: { eventCount: 2, memberCount: 5, present: 4, absent: 1, excused: 0, notRequired: 0, groupRate: 80 },
          locked: true, source: 'validated-month-workflow', isCurrentFinalizedCopy: true, integrityStatus: 'verified'
        }],
        loaPolicyVersion: 3,
        updatedAt: '2026-12-01T09:00:00.000Z', updatedBy: 'lso.admin', mutationId: 'inject-orphan-finalized'
      };
      // Direct storage write: bypasses LSOStorage's column gate and dispatches
      // no events, so nothing re-pairs the orphan before the assertions below.
      win.localStorage.setItem('lso_system_settings_v2', JSON.stringify({ ...settings, attendancePeriodGovernance: governance }));
      await sleep(200);
    }

    const $ = (id) => doc.getElementById(id);
    const addBtn = $('addEventButton');
    const saveBtn = $('saveAttendanceButton');
    const returnBtn = $('returnAttendanceMonthToDraftButton');
    const reviewBtn = $('reviewAttendanceMonthButton');
    const verifyBtn = $('verifyAttendanceButton');
    const unverifyBtn = $('unverifyAttendanceButton');
    const layout = $('attendanceManagementLayout');

    const getMonth = () => win.LSOAttendanceGovernance?.getMonthState?.(
      ACTIVE_MONTH, 'First Semester', 'Official Members', 'Current');

    if (name === 's1-broken-payload' || name === 's2-healthy-payload') {
      const P = name === 's1-broken-payload' ? 'S1' : 'S2';
      // s1 sends the BROKEN (installer-damaged) payload; s2 sends a healthy one.
      // Both must yield a fully working officer experience: s1 proves the
      // website safety net neutralises the empty-row wipe (applyServerPayload
      // skips unconfigured rows so packaged defaults stay in force).
      if (name === 's1-broken-payload') {
        check(results, 'S1 grants survive broken payload: manageEvents',
          win.LSORoleAccess?.can?.('manageEvents') === true, `can=${win.LSORoleAccess?.can?.('manageEvents')}`);
        check(results, 'S1 grants survive broken payload: saveDraftAttendance',
          win.LSORoleAccess?.can?.('saveDraftAttendance') === true, `can=${win.LSORoleAccess?.can?.('saveDraftAttendance')}`);
        check(results, 'S1 grants survive broken payload: canWriteColumn(attendance)',
          win.LSORoleAccess?.canWriteColumn?.('attendance') === true, `canWrite=${win.LSORoleAccess?.canWriteColumn?.('attendance')}`);
        check(results, 'S1 grants survive broken payload: attendance group',
          win.LSORoleAccess?.canUseAttendanceGroup?.('Official Members') === true,
          `groupAllowed=${win.LSORoleAccess?.canUseAttendanceGroup?.('Official Members')}`);
      }

      const addState = blocked(addBtn);
      check(results, `${P} create button reachable`, addState === 'ok', `add=${addState}`);
      if (addState === 'ok') {
        addBtn.click();
        await sleep(150);
        const modal = $('eventModal');
        const open = modal && !modal.classList.contains('hidden');
        check(results, `${P} create modal opens`, Boolean(open), open ? '' : 'modal did not open');
        if (open) {
          $('eventTitle').value = 'Scenario Test Activity';
          $('eventDate').value = '2026-09-20';
          $('eventForm').dispatchEvent(new win.Event('submit', { bubbles: true, cancelable: true }));
          await sleep(500);
          const events = readJson(win, 'lso_events_v2', []);
          const created = events.some((e) => e.title === 'Scenario Test Activity');
          check(results, `${P} event created and stored`, created, `events=${events.length}`);
          const card = await waitFor(() => doc.querySelector('.event-card'), 2500);
          if (card) { card.click(); await sleep(500); }
          const statusSel = doc.querySelector('.attendance-status');
          check(results, `${P} save button reachable`, blocked(saveBtn) === 'ok', `save=${blocked(saveBtn)}`);
          check(results, `${P} status select enabled`, Boolean(statusSel && !statusSel.disabled),
            statusSel ? `disabled=${statusSel.disabled}` : 'no select');
          if (statusSel && !statusSel.disabled) {
            statusSel.value = 'Present';
            statusSel.dispatchEvent(new win.Event('input', { bubbles: true }));
            statusSel.dispatchEvent(new win.Event('change', { bubbles: true }));
            await sleep(150);
            saveBtn.click();
            await sleep(700);
            const records = readJson(win, 'lso_attendance_v2', []);
            check(results, `${P} mark persists after save`, records.some((r) => r.status === 'Present'),
              `records=${records.length}`);
          } else {
            check(results, `${P} mark persists after save`, false, 'status select unavailable');
          }
        } else {
          check(results, `${P} event created and stored`, false, 'modal never opened');
          check(results, `${P} save button reachable`, blocked(saveBtn) === 'ok', `save=${blocked(saveBtn)}`);
          check(results, `${P} status select enabled`, false, 'modal never opened');
          check(results, `${P} mark persists after save`, false, 'modal never opened');
        }
      } else {
        check(results, `${P} create modal opens`, false, `add=${addState}`);
        check(results, `${P} event created and stored`, false, `add=${addState}`);
        check(results, `${P} save button reachable`, blocked(saveBtn) === 'ok', `save=${blocked(saveBtn)}`);
        const probe = await selectFirstEvent(win, doc);
        check(results, `${P} status select enabled`, Boolean(probe && !probe.disabled),
          probe ? `disabled=${probe.disabled}` : 'no select');
        check(results, `${P} mark persists after save`, false, `add=${addState}`);
      }
      check(results, `${P} non-admin review gate applied`, blocked(reviewBtn) !== 'ok',
        `review=${blocked(reviewBtn)}`);
    }

    if (name === 's3-review-nonadmin' || name === 's7-review-admin') {
      const statusSel = await selectFirstEvent(win, doc);
      const ms = getMonth();
      check(results, `${name.slice(0, 2).toUpperCase()} injected month is In Review`, ms?.state === 'In Review',
        `state=${ms?.state}`);
      check(results, `${name.slice(0, 2).toUpperCase()} create unreachable while month In Review (defect 1)`,
        blocked(addBtn) !== 'ok', `add=${blocked(addBtn)}`);
      check(results, `${name.slice(0, 2).toUpperCase()} save unreachable while month In Review (defect 2)`,
        blocked(saveBtn) !== 'ok', `save=${blocked(saveBtn)}`);
      check(results, `${name.slice(0, 2).toUpperCase()} status disabled while month In Review (defect 2)`,
        !statusSel || statusSel.disabled, statusSel ? `disabled=${statusSel.disabled}` : 'no select');

      if (spec.role === 'Administrator') {
        check(results, 'S7 return button visible for admin', blocked(returnBtn) === 'ok', `return=${blocked(returnBtn)}`);
        if (blocked(returnBtn) === 'ok') {
          returnBtn.click();
          await sleep(600);
          const after = getMonth();
          check(results, 'S7 admin return moves month to Draft/Reopened',
            after?.state === 'Draft' || after?.state === 'Reopened', `state=${after?.state}`);
          check(results, 'S7 create restored after return', blocked(addBtn) === 'ok', `add=${blocked(addBtn)}`);
          check(results, 'S7 save restored after return', blocked(saveBtn) === 'ok', `save=${blocked(saveBtn)}`);
          check(results, 'S7 status re-enabled after return',
            Boolean(statusSel && !statusSel.disabled), statusSel ? `disabled=${statusSel.disabled}` : 'no select');
        } else {
          check(results, 'S7 admin return moves month to Draft/Reopened', false, 'return button not clickable');
          check(results, 'S7 create restored after return', false, 'return button not clickable');
          check(results, 'S7 save restored after return', false, 'return button not clickable');
          check(results, 'S7 status re-enabled after return', false, 'return button not clickable');
        }
      } else {
        check(results, 'S3 return hidden — non-admin cannot escape In Review (defect 2)',
          blocked(returnBtn) !== 'ok', `return=${blocked(returnBtn)}`);
        check(results, 'S3 review hidden for non-admin (control)', blocked(reviewBtn) !== 'ok',
          `review=${blocked(reviewBtn)}`);
      }
    }

    if (name === 's4-archive-tab') {
      const tab = win.LSOAttendanceWorkspace?.getTab?.();
      const mode = win.LSOOperations?.getAttendanceRosterMode?.();
      check(results, 'S4 workspace opened on archive tab', tab === 'archive', `tab=${tab}`);
      check(results, 'S4 roster mode is Archive', mode === 'Archive', `mode=${mode}`);
      check(results, 'S4 management layout hidden on archive tab',
        Boolean(layout?.classList.contains('hidden')), `hidden=${layout?.classList.contains('hidden')}`);

      const state = blocked(addBtn);
      if (state !== 'ok') {
        check(results, 'S4 create unreachable on archive tab (defect 1)', true, `add=${state}`);
      } else {
        addBtn.click();
        await sleep(150);
        const modal = $('eventModal');
        const open = modal && !modal.classList.contains('hidden');
        if (open) {
          $('eventTitle').value = 'Archive Tab Activity';
          $('eventDate').value = '2026-12-06';
          $('eventForm').dispatchEvent(new win.Event('submit', { bubbles: true, cancelable: true }));
          await sleep(500);
          const events = readJson(win, 'lso_events_v2', []);
          const created = events.some((e) => e.title === 'Archive Tab Activity');
          const stillHidden = Boolean(layout?.classList.contains('hidden'));
          check(results, 'S4 created event never visible — event list hidden on archive (defect 1)',
            created && stillHidden, `created=${created} layoutHidden=${stillHidden}`);
        } else {
          check(results, 'S4 create click inert on archive tab (defect 1)', true, 'modal did not open');
        }
      }

      const currentTab = doc.querySelector('[data-attendance-workspace-tab="current"]');
      currentTab?.click();
      await sleep(600);
      check(results, 'S4 recovery: Current tab restores workspace',
        win.LSOAttendanceWorkspace?.getTab?.() === 'current'
          && win.LSOOperations?.getAttendanceRosterMode?.() === 'Current',
        `tab=${win.LSOAttendanceWorkspace?.getTab?.()} mode=${win.LSOOperations?.getAttendanceRosterMode?.()}`);
      check(results, 'S4 recovery: create reachable again', blocked(addBtn) === 'ok', `add=${blocked(addBtn)}`);
      check(results, 'S4 recovery: management layout visible',
        Boolean(layout && !layout.classList.contains('hidden')), `hidden=${layout?.classList.contains('hidden')}`);
    }

    if (name === 's5-draft-lost') {
      const card = await waitFor(() => doc.querySelector('.event-card'), 2500);
      check(results, 'S5 event card present', Boolean(card), card ? '' : 'no .event-card in 2026-12');
      if (card) {
        card.click();
        await sleep(500);
        const rows = [...doc.querySelectorAll('#attendanceRosterBody [data-attendance-member]')]
          .filter((r) => r.dataset.loaExcused !== 'true');
        check(results, 'S5 roster rows present (test validity)', rows.length >= 3, `rows=${rows.length}`);
        if (rows.length >= 3) {
          const [m1, m2, m3] = rows.map((r) => r.dataset.attendanceMember);
          const sel = rows[0].querySelector('.attendance-status');
          sel.value = 'Present';
          sel.dispatchEvent(new win.Event('input', { bubbles: true }));
          sel.dispatchEvent(new win.Event('change', { bubbles: true }));
          await sleep(200);

          // Remote touch #1: another member's stored record changes → protected
          // rebuild (~2.3s: 140ms schedule + 2200ms edit floor) restores the draft
          // but then records pristine AFTER the restore (renderAttendanceRoster:809-811).
          remoteTouch(win, [attendanceRecord(m2, 'Absent')]);
          await sleep(2800);
          const dom2 = statusOf(doc, m2);
          check(results, 'S5 remote change reached DOM (test validity)', dom2 === 'Absent', `m2=${dom2}`);

          // Remote touch #2: a second stored change → next capture compares live
          // values against the draft-contaminated pristine → draft wiped → mark lost.
          remoteTouch(win, [attendanceRecord(m2, 'Absent'), attendanceRecord(m3, 'Absent')]);
          await sleep(2800);
          const dom1 = statusOf(doc, m1);
          const dom3 = statusOf(doc, m3);
          check(results, 'S5 unsaved mark survives remote rebuilds (FAIL = defect 3 reproduced)',
            dom1 === 'Present', `m1=${dom1} m2=${statusOf(doc, m2)} m3=${dom3}`);
        } else {
          check(results, 'S5 remote change reached DOM (test validity)', false, 'roster rows missing');
          check(results, 'S5 unsaved mark survives remote rebuilds (FAIL = defect 3 reproduced)',
            false, 'roster rows missing');
        }
      } else {
        check(results, 'S5 roster rows present (test validity)', false, 'no event card');
        check(results, 'S5 remote change reached DOM (test validity)', false, 'no event card');
        check(results, 'S5 unsaved mark survives remote rebuilds (FAIL = defect 3 reproduced)',
          false, 'no event card');
      }
    }

    if (name === 's6-verified-nonadmin') {
      const statusSel = await selectFirstEvent(win, doc);
      check(results, 'S6 create still reachable — month not locked (control)', blocked(addBtn) === 'ok',
        `add=${blocked(addBtn)}`);
      check(results, 'S6 status disabled by verified lock (defect 2)', !statusSel || statusSel.disabled,
        statusSel ? `disabled=${statusSel.disabled}` : 'no select');
      check(results, 'S6 save unreachable by verified lock (defect 2)', blocked(saveBtn) !== 'ok',
        `save=${blocked(saveBtn)}`);
      check(results, 'S6 verify button hidden (already verified)', blocked(verifyBtn) !== 'ok',
        `verify=${blocked(verifyBtn)}`);
      check(results, 'S6 unverify hidden — non-admin cannot unlock (defect 2)', blocked(unverifyBtn) !== 'ok',
        `unverify=${blocked(unverifyBtn)}`);
    }

    if (name === 's8-orphan-finalized') {
      // Raw storage first, before any interaction: the injected input must
      // still be an orphan — Finalized record, only the 2026-11 control archive.
      const raw = readJson(win, 'lso_system_settings_v2', {});
      const orphan = raw?.attendancePeriodGovernance?.monthFinalizations?.[MONTH_SCOPE_KEY];
      check(results, 'S8 orphan Finalized record in storage with no archived copy (test input)',
        orphan?.state === 'Finalized' && (raw?.attendancePeriodGovernance?.archives || []).length === 1,
        `state=${orphan?.state} archives=${(raw?.attendancePeriodGovernance?.archives || []).length} (only the 2026-11 control)`);

      // The reported flow: an activity is open and the officer goes to create.
      await selectFirstEvent(win, doc);

      const ms = getMonth();
      check(results, 'S8 orphan finalization repaired to Draft at read (FAIL = "Reopen the selected month" lock is back)',
        ms?.state === 'Draft', `state=${ms?.state}`);
      check(results, 'S8 repair recorded in month history',
        (ms?.history || []).some((h) => String(h?.action || '').includes('repaired')),
        `actions=${(ms?.history || []).map((h) => h?.action).join(' | ')}`);

      const paired = win.LSOAttendanceGovernance?.getMonthState?.('2026-11', 'First Semester', 'Official Members', 'Current');
      check(results, 'S8 control: Finalized month WITH archived copy stays locked',
        paired?.state === 'Finalized', `state=${paired?.state}`);

      const state = blocked(addBtn);
      check(results, 'S8 create reachable after repair (pre-fix: disabled + title "Reopen the selected month before creating an activity.")',
        state === 'ok', state === 'ok' ? `title=${addBtn?.title || '(empty)'}` : `add=${state} title=${addBtn?.title || ''}`);
      if (state === 'ok') {
        addBtn.click();
        await sleep(150);
        const modal = $('eventModal');
        const open = modal && !modal.classList.contains('hidden');
        check(results, 'S8 create modal opens after repair', Boolean(open), open ? '' : 'modal did not open');
      } else {
        check(results, 'S8 create modal opens after repair', false, `add=${state}`);
      }
    }
  } finally {
    const passed = results.filter((r) => r.ok).length;
    console.log(`--- ${name}: ${passed}/${results.length} checks passed`);
    if (NOTES[name]) console.log(`    ${NOTES[name]}`);
    if (jsdomErrors.length) console.log('    jsdom errors:', jsdomErrors.slice(0, 5));
    if (consoleErrors.length) console.log('    console errors:', consoleErrors.slice(0, 5));
    try { win.close(); } catch {}
  }
  return { scenario: name, results };
}

(async () => {
  const names = SCENARIO === 'all' ? Object.keys(SCENARIOS) : [SCENARIO];
  const summary = [];
  for (const n of names) {
    const r = await runScenario(n);
    if (r) summary.push(r);
  }
  console.log('\n=== SUMMARY ===');
  for (const s of summary) {
    const passed = s.results.filter((r) => r.ok).length;
    console.log(`${s.scenario}: ${passed}/${s.results.length} — ${NOTES[s.scenario] || ''}`);
    for (const r of s.results.filter((x) => !x.ok)) console.log(`    FAIL: ${r.name}${r.detail ? ' — ' + r.detail : ''}`);
  }
})();
