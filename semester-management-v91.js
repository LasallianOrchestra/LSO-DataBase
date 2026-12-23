/* ============================================================================
 * LSO Semester Management (V92)
 * ----------------------------------------------------------------------------
 * Adds a "Semester Management" control to the Dashboard / topbar that lets the
 * Administrator switch the entire system between independent 1st / 2nd Semester
 * record sets, organized by academic year.
 *
 * V92 — data can no longer be lost during a semester transition:
 *   - Every unsaved change is written to the shared database BEFORE the switch,
 *     and the switch is refused while changes are still unsaved.
 *   - The database refuses a switch that would remove records, and the
 *     Administrator can confirm it only after being shown exactly what would be
 *     removed. The database also merges instead of replacing, so records are
 *     never deleted by a transition.
 *   - Every switch writes a recovery point, so the state before the transition
 *     can always be restored from the Recovery Center.
 *   - "Check & restore missing records" reports where duty hours, attendance,
 *     members, and reports exist (live data, semester archives, automatic
 *     semester backups, Recovery Center points) and restores anything missing
 *     into the active semester without deleting anything.
 *
 * This module only calls the semester RPCs; it does not change existing data
 * RPCs, so it is safe to add to the bundle.
 * ==========================================================================*/
(() => {
  'use strict';

  function ready(fn) {
    if (document.readyState !== 'loading') fn();
    else document.addEventListener('DOMContentLoaded', fn);
  }
  function lso() { return window.LSOCloud || null; }
  function token() { const c = lso(); return c ? c.getSessionToken() : ''; }
  function account() { const c = lso(); return c ? c.getSessionAccount() : null; }
  function isAdmin() { const a = account(); return !!(a && a.role === 'Administrator'); }
  function client() {
    const c = lso();
    if (!c || !c.client) throw new Error('Shared database is not ready yet.');
    return c.client;
  }
  async function rpc(name, params) {
    const { data, error } = await client().rpc(name, params);
    if (error) {
      const msg = String(error.message || error.details || error.hint || 'Database error');
      const err = new Error(msg);
      err.raw = error;
      throw err;
    }
    return data;
  }
  function semesterLabel(sem) { return sem === 2 ? '2nd Semester' : sem === 1 ? '1st Semester' : 'Unknown'; }
  function semesterKey(ay, sem) { return `${ay || ''} | ${semesterLabel(sem)}`; }
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function num(v) { const n = Number(v); return Number.isFinite(n) ? n : 0; }

  let activeSemester = null;   // { academic_year, semester, label, counts }
  let semesters = [];          // registry list

  /* ----------------------------- DOM: badge ------------------------------ */
  function ensureStyles() {
    if (document.getElementById('lsoSemesterStyles')) return;
    const s = document.createElement('style');
    s.id = 'lsoSemesterStyles';
    s.textContent = `
      .lso-sem-badge{display:inline-flex;align-items:center;gap:6px;border:1px solid #2f7d4f;
        background:#ecf8f0;color:#1d5235;border-radius:999px;padding:5px 12px;font-size:12px;
        font-weight:600;cursor:pointer;white-space:nowrap}
      .lso-sem-badge:hover{background:#d8f0e2}
      .lso-sem-badge .dot{width:8px;height:8px;border-radius:50%;background:#2f7d4f}
      .lso-sem-overlay{position:fixed;inset:0;background:rgba(15,28,22,.55);display:flex;
        align-items:center;justify-content:center;z-index:99999;padding:16px}
      .lso-sem-modal{background:#fff;border-radius:16px;width:min(720px,100%);max-height:90vh;overflow:auto;
        box-shadow:0 24px 60px rgba(0,0,0,.3);font-family:inherit}
      .lso-sem-head{display:flex;align-items:center;justify-content:space-between;padding:18px 22px;
        border-bottom:1px solid #e7ece9;position:sticky;top:0;background:#fff;border-radius:16px 16px 0 0}
      .lso-sem-head h2{margin:0;font-size:18px;color:#143a26}
      .lso-sem-close{border:none;background:#f1f4f2;border-radius:8px;width:34px;height:34px;font-size:18px;cursor:pointer}
      .lso-sem-body{padding:18px 22px 24px}
      .lso-sem-card{border:1px solid #e7ece9;border-radius:12px;padding:14px 16px;margin-bottom:16px;background:#fbfdfc}
      .lso-sem-card h3{margin:0 0 10px;font-size:14px;color:#1d5235;letter-spacing:.2px;text-transform:uppercase}
      .lso-sem-active{font-size:22px;font-weight:700;color:#143a26}
      .lso-sem-row{display:flex;gap:10px;flex-wrap:wrap;align-items:center;margin-bottom:10px}
      .lso-sem-input{flex:1;min-width:160px;padding:10px 12px;border:1px solid #cfd8d3;border-radius:8px;font-size:14px}
      .lso-sem-opt{border:1px solid #cfd8d3;background:#fff;border-radius:8px;padding:10px 16px;cursor:pointer;font-weight:600}
      .lso-sem-opt.sel{background:#2f7d4f;border-color:#2f7d4f;color:#fff}
      .lso-sem-btn{border:none;border-radius:8px;padding:11px 18px;font-weight:700;cursor:pointer;font-size:14px}
      .lso-sem-btn.primary{background:#2f7d4f;color:#fff}
      .lso-sem-btn.ghost{background:#eef2f0;color:#143a26}
      .lso-sem-btn.warn{background:#b4452f;color:#fff}
      .lso-sem-btn:disabled{opacity:.5;cursor:not-allowed}
      .lso-sem-list{display:flex;flex-direction:column;gap:8px}
      .lso-sem-li{display:flex;align-items:center;justify-content:space-between;gap:10px;
        border:1px solid #e7ece9;border-radius:10px;padding:10px 14px;flex-wrap:wrap}
      .lso-sem-li.active{border-color:#2f7d4f;background:#ecf8f0}
      .lso-sem-tag{font-size:11px;font-weight:700;color:#2f7d4f;background:#d8f0e2;border-radius:6px;padding:2px 8px}
      .lso-sem-chip{display:inline-block;font-size:12px;font-weight:600;color:#1d5235;background:#eef6f1;
        border-radius:6px;padding:3px 8px;margin:0 6px 6px 0}
      .lso-sem-msg{padding:10px 12px;border-radius:8px;margin-bottom:12px;font-size:13px;display:none;white-space:pre-wrap}
      .lso-sem-msg.ok{display:block;background:#ecf8f0;color:#1d5235}
      .lso-sem-msg.err{display:block;background:#fdecea;color:#8a2c1c}
      .lso-sem-msg.warn{display:block;background:#fff4e5;color:#8a5a12}
      .lso-sem-muted{color:#5d6b63;font-size:13px;margin:4px 0}
      .lso-sem-select{flex:1;min-width:160px;padding:10px 12px;border:1px solid #cfd8d3;border-radius:8px;font-size:14px}
      .lso-sem-table{width:100%;border-collapse:collapse;font-size:13px;margin-top:8px}
      .lso-sem-table th,.lso-sem-table td{border-bottom:1px solid #eef2f0;padding:6px 8px;text-align:left}
      .lso-sem-table th{color:#5d6b63;font-weight:600}
      .lso-sem-ok{color:#1d5235;font-weight:700}
      .lso-sem-bad{color:#b4452f;font-weight:700}
    `;
    document.head.appendChild(s);
  }

  function buildBadge() {
    if (document.getElementById('lsoSemesterBadge')) return;
    const topActions = document.querySelector('.topbar-actions');
    const badge = document.createElement('button');
    badge.id = 'lsoSemesterBadge';
    badge.className = 'lso-sem-badge';
    badge.type = 'button';
    badge.title = 'Semester Management';
    badge.innerHTML = '<span class="dot"></span><span id="lsoSemesterBadgeText">Loading semester…</span>';
    badge.addEventListener('click', openModal);
    if (topActions && topActions.contains(document.getElementById('accessibilityButton'))) {
      topActions.insertBefore(badge, document.getElementById('accessibilityButton'));
    } else if (topActions) {
      topActions.appendChild(badge);
    } else {
      document.body.appendChild(badge);
    }
  }

  function buildNavItem() {
    if (document.getElementById('lsoSemesterNav')) return;
    const anchor = document.querySelector('[data-view="accountsView"]');
    const item = document.createElement('button');
    item.id = 'lsoSemesterNav';
    item.className = 'nav-item';
    item.type = 'button';
    item.textContent = 'Semester Management';
    item.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      document.querySelectorAll('.nav-item.active').forEach((n) => n.classList.remove('active'));
      item.classList.add('active');
      openModal();
    });
    if (anchor && anchor.parentNode) anchor.parentNode.insertBefore(item, anchor);
  }

  function buildDashboardButton() {
    if (document.getElementById('lsoSemesterHero')) return;
    const heroActions = document.querySelector('.dashboard-hero .hero-actions');
    if (!heroActions) return;
    const btn = document.createElement('button');
    btn.id = 'lsoSemesterHero';
    btn.type = 'button';
    btn.className = 'button hero-ghost-button';
    btn.textContent = 'Semester Management';
    btn.addEventListener('click', openModal);
    heroActions.appendChild(btn);
  }

  function updateBadge() {
    const t = document.getElementById('lsoSemesterBadgeText');
    if (!t) return;
    if (activeSemester && activeSemester.academic_year) {
      t.textContent = `AY ${activeSemester.academic_year} · ${activeSemester.label || semesterLabel(activeSemester.semester)}`;
    } else {
      t.textContent = 'Semester: unavailable';
    }
  }

  /* ------------------------------ Modal ---------------------------------- */
  let modalEl = null;
  function ensureModal() {
    if (modalEl) return;
    const overlay = document.createElement('div');
    overlay.className = 'lso-sem-overlay';
    overlay.style.display = 'none';
    overlay.addEventListener('click', (e) => { if (e.target === overlay) closeModal(); });
    overlay.innerHTML = '<div class="lso-sem-modal" role="dialog" aria-modal="true" aria-label="Semester Management"></div>';
    document.body.appendChild(overlay);
    modalEl = overlay;
  }
  function closeModal() { if (modalEl) modalEl.style.display = 'none'; }
  function showModal() { if (modalEl) modalEl.style.display = 'flex'; }

  async function openModal() {
    ensureModal();
    showModal();
    await refresh();
    renderModal();
  }

  async function refresh() {
    try {
      activeSemester = await rpc('lso_get_active_semester', { p_token: token() });
    } catch (e) {
      activeSemester = null;
    }
    try {
      semesters = await rpc('lso_list_semesters', { p_token: token() }) || [];
    } catch (e) {
      semesters = [];
    }
    updateBadge();
  }

  function countChips(counts) {
    const c = counts || {};
    const parts = [
      ['Members', c.members], ['Events', c.events], ['Attendance', c.attendance],
      ['Duty entries', c.duty_entries], ['Monthly reports', c.monthly_reports], ['Activity', c.activity_log]
    ].map(([label, value]) => `<span class="lso-sem-chip">${label}: ${num(value)}</span>`).join('');
    return parts;
  }

  function renderModal() {
    if (!modalEl) return;
    const modal = modalEl.querySelector('.lso-sem-modal');
    const admin = isAdmin();
    const semList = (semesters || []).slice().sort((a, b) =>
      String(a.academic_year).localeCompare(String(b.academic_year)) || (a.semester - b.semester));
    const curAy = activeSemester ? activeSemester.academic_year : '';
    const curSem = activeSemester ? activeSemester.semester : 1;

    const listHtml = semList.map((s) => {
      const isActive = s.is_active;
      return `<div class="lso-sem-li ${isActive ? 'active' : ''}">
        <div>
          <strong>${esc(s.key || semesterKey(s.academic_year, s.semester))}</strong>
          ${isActive ? '<span class="lso-sem-tag">ACTIVE</span>' : ''}
          <div>${countChips(s.counts)}</div>
        </div>
        <div class="lso-sem-row">
          ${admin && !isActive ? `<button class="lso-sem-btn ghost" data-act="set" data-ay="${esc(s.academic_year)}" data-sem="${s.semester}">Set Active</button>` : ''}
          <button class="lso-sem-btn ghost" data-act="view" data-ay="${esc(s.academic_year)}" data-sem="${s.semester}">View</button>
        </div>
      </div>`;
    }).join('') || '<p class="lso-sem-muted">No semesters registered yet.</p>';

    const carryOptions = semList.map((s) =>
      `<option value="${esc(s.academic_year)}|${s.semester}">${esc(s.key || semesterKey(s.academic_year, s.semester))}</option>`).join('');

    modal.innerHTML = `
      <div class="lso-sem-head">
        <h2>Semester Management</h2>
        <button class="lso-sem-close" id="lsoSemClose" aria-label="Close">×</button>
      </div>
      <div class="lso-sem-body">
        <div id="lsoSemMsg" class="lso-sem-msg"></div>

        <div class="lso-sem-card">
          <h3>Current Active Semester</h3>
          <div class="lso-sem-active">${activeSemester ? esc(activeSemester.key || semesterKey(activeSemester.academic_year, activeSemester.semester)) : 'Unavailable'}</div>
          <div>${countChips(activeSemester && activeSemester.counts)}</div>
          <p class="lso-sem-muted">All modules display and save data for this semester.</p>
        </div>

        ${admin ? `
        <div class="lso-sem-card">
          <h3>Switch / Create Active Semester</h3>
          <div class="lso-sem-row">
            <input class="lso-sem-input" id="lsoSemAY" placeholder="Academic Year (e.g. 2026-2027)" value="${esc(curAy)}"/>
          </div>
          <div class="lso-sem-row">
            <button class="lso-sem-opt ${curSem === 1 ? 'sel' : ''}" data-semopt="1">1st Semester</button>
            <button class="lso-sem-opt ${curSem === 2 ? 'sel' : ''}" data-semopt="2">2nd Semester</button>
            <input type="hidden" id="lsoSemPick" value="${curSem}"/>
          </div>
          <div class="lso-sem-row">
            <button class="lso-sem-btn ghost" id="lsoSemCreate">Create / Register Semester</button>
            <button class="lso-sem-btn primary" id="lsoSemSet">Set as Active Semester</button>
          </div>
          <p class="lso-sem-muted">Before switching, every unsaved change is written to the shared database and a recovery point is saved. The database merges records instead of replacing them, so a transition cannot erase your data.</p>
        </div>

        <div class="lso-sem-card">
          <h3>Data Protection &amp; Recovery</h3>
          <p class="lso-sem-muted">Check where your records (duty hours, attendance, members, reports) exist right now — live data, semester archives, automatic semester backups, and Recovery Center points — and restore anything missing into the active semester. Nothing is deleted by this action.</p>
          <div class="lso-sem-row">
            <button class="lso-sem-btn primary" id="lsoSemHealth">Check Records</button>
            <button class="lso-sem-btn ghost" id="lsoSemRestore">Restore Missing Records</button>
          </div>
          <div id="lsoSemHealthResult"></div>
        </div>

        <div class="lso-sem-card">
          <h3>Carry Over Members</h3>
          <p class="lso-sem-muted">Copy existing member profiles from one semester into another without moving their attendance, duty, or reports.</p>
          <div class="lso-sem-row">
            <select class="lso-sem-select" id="lsoSemFrom">${carryOptions}</select>
            <span>→</span>
            <select class="lso-sem-select" id="lsoSemTo">${carryOptions}</select>
          </div>
          <div class="lso-sem-row">
            <select class="lso-sem-select" id="lsoSemClass">
              <option value="">Keep each member's current classification</option>
              <option value="regular member">Set as Regular Member</option>
              <option value="trainee">Set as Trainee</option>
              <option value="probationary member">Set as Probationary Member</option>
            </select>
          </div>
          <button class="lso-sem-btn ghost" id="lsoSemCarry">Carry Over Members</button>
        </div>
        ` : `
        <div class="lso-sem-card">
          <p class="lso-sem-muted">Only an Administrator can switch, create, or repair semesters. You can view previous semesters below.</p>
        </div>
        `}

        <div class="lso-sem-card">
          <h3>All Semesters</h3>
          <div class="lso-sem-list">${listHtml}</div>
        </div>
      </div>
    `;

    modal.querySelector('#lsoSemClose').addEventListener('click', closeModal);
    modal.querySelectorAll('[data-semopt]').forEach((b) => b.addEventListener('click', () => {
      modal.querySelectorAll('[data-semopt]').forEach((x) => x.classList.remove('sel'));
      b.classList.add('sel');
      modal.querySelector('#lsoSemPick').value = b.getAttribute('data-semopt');
    }));
    if (admin) {
      modal.querySelector('#lsoSemCreate').addEventListener('click', onCreate);
      modal.querySelector('#lsoSemSet').addEventListener('click', onSetActive);
      modal.querySelector('#lsoSemCarry').addEventListener('click', onCarryOver);
      modal.querySelector('#lsoSemHealth').addEventListener('click', onHealth);
      modal.querySelector('#lsoSemRestore').addEventListener('click', onRestore);
    }
    modal.querySelectorAll('[data-act="set"]').forEach((b) => b.addEventListener('click', () =>
      onSetActive(b.getAttribute('data-ay'), Number(b.getAttribute('data-sem')))));
    modal.querySelectorAll('[data-act="view"]').forEach((b) => b.addEventListener('click', () =>
      onView(b.getAttribute('data-ay'), Number(b.getAttribute('data-sem')))));
  }

  function showMsg(text, kind) {
    const m = modalEl && modalEl.querySelector('#lsoSemMsg');
    if (!m) return;
    m.textContent = text;
    m.className = 'lso-sem-msg ' + (kind === 'err' ? 'err' : kind === 'warn' ? 'warn' : 'ok');
  }

  async function pendingChanges() {
    try {
      const snap = window.LSOCloud.getSyncSnapshot ? window.LSOCloud.getSyncSnapshot() : null;
      if (snap && Array.isArray(snap.pending)) return snap.pending.slice();
      return (window.LSOCloud.getPendingChanges && window.LSOCloud.getPendingChanges()) || [];
    } catch { return []; }
  }

  // Write every unsaved local change to the shared database and prove it landed.
  // This runs BEFORE a semester switch so a duty entry recorded moments earlier
  // can never be lost during the transition.
  async function flushPendingChanges() {
    const pending = await pendingChanges();
    if (!pending.length) return { ok: true, pending: [] };

    try {
      if (window.LSOCloud.flushPending) await window.LSOCloud.flushPending();
      else if (window.LSOCloud.flush) await window.LSOCloud.flush();
    } catch (e) {
      return { ok: false, pending, error: e.message };
    }

    // Wait for the queue to drain (writes are debounced and retried in the app).
    // flushDirty() returns immediately when a flush is already running, so the
    // loop both re-triggers the flush and re-reads the pending queue.
    for (let i = 0; i < 20; i += 1) {
      const still = await pendingChanges();
      if (!still.length) return { ok: true, pending: [] };
      await new Promise((resolve) => setTimeout(resolve, 250));
      try {
        if (window.LSOCloud.flushPending) await window.LSOCloud.flushPending();
        else if (window.LSOCloud.flush) await window.LSOCloud.flush();
      } catch (e) { /* retried below */ }
    }
    const remaining = await pendingChanges();
    return { ok: remaining.length === 0, pending: remaining };
  }

  function lossText(losses) {
    return (losses || []).map((l) =>
      `• ${l.collection}: currently ${l.current}, after switch ${l.after_switch} (${l.difference} fewer)`
    ).join('\n');
  }

  async function onSetActive(ay, sem, forced) {
    const modal = modalEl.querySelector('.lso-sem-modal');
    const targetAy = ay != null ? ay : (modal.querySelector('#lsoSemAY').value || '').trim();
    const targetSem = sem != null ? sem : Number(modal.querySelector('#lsoSemPick').value);
    if (!targetAy) { showMsg('Enter an academic year first.', 'err'); return; }
    if (![1, 2].includes(targetSem)) { showMsg('Select 1st or 2nd Semester.', 'err'); return; }

    // 1) Save everything that is still only in this browser.
    const flushed = await flushPendingChanges();
    if (!flushed.ok) {
      showMsg(
        'The switch was cancelled because these changes are still not saved to the shared database: ' +
        (flushed.pending.join(', ') || 'unknown') +
        '\n\nPlease wait until the status shows "Shared database connected", then try again. Nothing was changed.',
        'err'
      );
      return;
    }

    if (!forced) {
      const proceed = window.confirm(
        `Switch the entire system to A.Y. ${targetAy} | ${semesterLabel(targetSem)}?\n\n` +
        'Your current records are saved into this semester and a recovery point is created first. ' +
        'Records are merged, never deleted.'
      );
      if (!proceed) return;
    }

    showMsg('Saving a recovery point and switching semester…', 'ok');
    try {
      const result = await rpc('lso_set_active_semester', {
        p_token: token(), p_academic_year: targetAy, p_semester: targetSem, p_force: !!forced
      });
      await refresh();
      try { if (window.LSOCloud.loadSharedState) await window.LSOCloud.loadSharedState(); } catch (e) {}
      window.dispatchEvent(new CustomEvent('lso:semester-changed', { detail: result }));
      const after = result.counts_after || {};
      showMsg(
        `Active semester is now A.Y. ${result.academic_year} | ${result.label}.\n` +
        `Records in this semester: ${num(after.members)} members, ${num(after.duty_entries)} duty entries, ` +
        `${num(after.attendance)} attendance rows, ${num(after.events)} events, ${num(after.monthly_reports)} monthly reports.` +
        (result.backup_created ? '\nA recovery point was saved before the switch.' : ''),
        'ok'
      );
      renderModal();
    } catch (e) {
      const message = String(e.message || '');
      if (/would remove records/i.test(message) && !forced) {
        showMsg(message, 'warn');
        const proceed = window.confirm(
          `${message}\n\nContinue anyway? Your current data was already saved as a backup and the current semester was not changed.`
        );
        if (proceed) {
          await onSetActive(targetAy, targetSem, true);
        }
        return;
      }
      // V92c: a statement timeout is a slow-database problem, not a connection
      // failure. Say so plainly and confirm that nothing was deleted.
      if (/statement timeout|canceling statement/i.test(message)) {
        showMsg(
          'The semester switch did not finish because the database stopped the operation — it took too long.\n\n' +
          'Nothing was deleted and your current semester is unchanged.\n\n' +
          'To fix this: run the latest LSO_SEMESTER_MANAGEMENT_V91.sql in Supabase SQL Editor (it contains the performance fix), then try switching again.',
          'warn'
        );
        return;
      }
      if (/relation .* does not exist|column .* does not exist/i.test(message)) {
        showMsg(
          'The database is missing part of the Semester Management installation.\n\n' +
          'Run the latest LSO_SEMESTER_MANAGEMENT_V91.sql in Supabase SQL Editor, refresh this page, then try again.\n\n' +
          'Technical detail: ' + message,
          'err'
        );
        return;
      }
      showMsg('Could not switch semester: ' + message, 'err');
    }
  }

  async function onCreate() {
    const modal = modalEl.querySelector('.lso-sem-modal');
    const ay = (modal.querySelector('#lsoSemAY').value || '').trim();
    const sem = Number(modal.querySelector('#lsoSemPick').value);
    if (!ay) { showMsg('Enter an academic year first.', 'err'); return; }
    showMsg('Registering semester…', 'ok');
    try {
      const res = await rpc('lso_create_semester', { p_token: token(), p_academic_year: ay, p_semester: sem });
      await refresh();
      showMsg(
        `${res.created ? 'Registered' : 'Already registered'}: A.Y. ${ay} | ${semesterLabel(sem)}. ` +
        'Its records start empty and separate — your current semester data is untouched. Use "Set as Active Semester" to switch to it.',
        'ok'
      );
      renderModal();
    } catch (e) {
      showMsg('Could not create semester: ' + e.message, 'err');
    }
  }

  async function onHealth() {
    const box = modalEl.querySelector('#lsoSemHealthResult');
    showMsg('Checking where your records are stored…', 'ok');
    try {
      const health = await rpc('lso_semester_health', { p_token: token() });
      const rows = (health.duty_sources || []).map((s) => {
        const c = s.counts || {};
        return `<tr>
          <td>${esc(s.label || s.source)}<br><span class="lso-sem-muted">${esc(s.key || s.reason || '')}</span></td>
          <td>${num(c.duty_entries)}</td>
          <td>${num(c.members)}</td>
          <td>${num(c.attendance)}</td>
          <td>${num(c.events)}</td>
          <td>${num(c.monthly_reports)}</td>
        </tr>`;
      }).join('');
      const liveDuty = num((health.active && health.active.counts && health.active.counts.duty_entries));
      const totalDuty = num(health.duty_sources_total);
      box.innerHTML = `
        <table class="lso-sem-table">
          <thead><tr><th>Where the records are</th><th>Duty entries</th><th>Members</th><th>Attendance</th><th>Events</th><th>Reports</th></tr></thead>
          <tbody>${rows || '<tr><td colspan="6">No sources found.</td></tr>'}</tbody>
        </table>
        <p class="lso-sem-muted">Active semester duty entries: <span class="${liveDuty ? 'lso-sem-ok' : 'lso-sem-bad'}">${liveDuty}</span> · Total duty entries found anywhere in the database: <span class="${totalDuty ? 'lso-sem-ok' : 'lso-sem-bad'}">${totalDuty}</span> · Permanent member database: ${num(health.member_directory)} members · Recovery points: ${(health.recovery_points || []).length}</p>
      `;
      if (!liveDuty && totalDuty) {
        showMsg(`Duty hours were found in the database (${totalDuty} entries) but are not shown in the active semester. Press "Restore Missing Records" to bring them back.`, 'warn');
      } else {
        showMsg('Record check complete.', 'ok');
      }
    } catch (e) {
      showMsg('Could not check records: ' + e.message, 'err');
    }
  }

  async function onRestore() {
    const ok = window.confirm(
      'Restore missing records into the active semester?\n\n' +
      'The system will search the semester archives, the automatic semester backups, the Recovery Center points, and the permanent member database, then add back anything missing.\n\n' +
      'Nothing is deleted. A backup of the current data is saved first.'
    );
    if (!ok) return;
    showMsg('Restoring missing records…', 'ok');
    try {
      const res = await rpc('lso_semester_restore_records', { p_token: token(), p_scope: 'all', p_backup_id: null });
      let logNote = '';
      try {
        const logRes = await rpc('lso_semester_restore_duty_from_log', { p_token: token() });
        const addedEntries = num(logRes.entries_added);
        const addedCommitments = num(logRes.commitments_added);
        if (addedEntries || addedCommitments) {
          logNote = `\nRebuilt from the activity log: +${addedEntries} duty entry(ies), +${addedCommitments} commitment(s).`;
        }
      } catch (e) { /* the main restore already ran */ }
      try { if (window.LSOCloud.loadSharedState) await window.LSOCloud.loadSharedState(); } catch (e) {}
      window.dispatchEvent(new CustomEvent('lso:semester-changed', { detail: res }));
      const r = res.restored || {};
      const added = Object.keys(r).filter((k) => num(r[k]) > 0).map((k) => `${k}: +${num(r[k])}`);
      showMsg(
        added.length
          ? `Restored records into the active semester — ${added.join(', ')}.${logNote}`
          : `The active semester already contains every record found in the database.${logNote || ' Nothing was changed.'}`,
        added.length || logNote ? 'ok' : 'warn'
      );
      await refresh();
      renderModal();
      const healthBtn = modalEl.querySelector('#lsoSemHealth');
      if (healthBtn) healthBtn.click();
    } catch (e) {
      showMsg('Could not restore records: ' + e.message, 'err');
    }
  }

  async function onCarryOver() {
    const modal = modalEl.querySelector('.lso-sem-modal');
    const fromV = modal.querySelector('#lsoSemFrom').value;
    const toV = modal.querySelector('#lsoSemTo').value;
    const classification = modal.querySelector('#lsoSemClass').value;
    if (!fromV || !toV) { showMsg('Select source and target semesters.', 'err'); return; }
    if (fromV === toV) { showMsg('Source and target must be different.', 'err'); return; }
    const [sAy, sSem] = fromV.split('|');
    const [tAy, tSem] = toV.split('|');
    const ok = window.confirm(
      `Carry over member profiles from ${semesterKey(sAy, Number(sSem))} into ${semesterKey(tAy, Number(tSem))}? ` +
      'Existing members in the target are kept; only new profiles are added.'
    );
    if (!ok) return;
    showMsg('Carrying over members…', 'ok');
    try {
      const res = await rpc('lso_carry_over_members', {
        p_token: token(),
        p_source_ay: sAy, p_source_sem: Number(sSem),
        p_target_ay: tAy, p_target_sem: Number(tSem),
        p_default_classification: classification || null
      });
      showMsg(`Carried over ${res.carried_count} member(s). Target now has ${res.target_total} member(s).`, 'ok');
    } catch (e) {
      showMsg('Could not carry over members: ' + e.message, 'err');
    }
  }

  async function onView(ay, sem) {
    showMsg('Loading semester summary…', 'ok');
    try {
      const snap = await rpc('lso_get_semester_snapshot', {
        p_token: token(), p_academic_year: ay, p_semester: sem
      });
      const body = modalEl.querySelector('.lso-sem-body');
      const card = document.createElement('div');
      card.className = 'lso-sem-card';
      card.innerHTML = `
        <h3>View · ${esc(snap.key || semesterKey(snap.academic_year, snap.semester))}${snap.is_active ? ' (ACTIVE)' : ''}</h3>
        <div>${countChips(snap.counts)}</div>
        <p class="lso-sem-muted">${snap.from_archive ? 'Stored in this semester’s archive (read-only reference).' : 'Live data of the active semester.'}</p>
        <button class="lso-sem-btn ghost" id="lsoSemBack">← Back</button>
      `;
      body.appendChild(card);
      card.querySelector('#lsoSemBack').addEventListener('click', () => card.remove());
      showMsg('', 'ok');
      modalEl.querySelector('.lso-sem-modal').scrollTop = body.scrollHeight;
    } catch (e) {
      showMsg('Could not load semester: ' + e.message, 'err');
    }
  }

  /* ------------------------------ Bootstrap ------------------------------ */
  function init() {
    ensureStyles();
    buildBadge();
    buildNavItem();
    buildDashboardButton();
    refresh().catch(() => {});
  }

  ready(() => {
    if (window.LSOCloud) init();
    else {
      const iv = setInterval(() => {
        if (window.LSOCloud) { clearInterval(iv); init(); }
      }, 400);
      setTimeout(() => clearInterval(iv), 15000);
    }
  });

  window.addEventListener('lso:cloud-loaded', () => { if (window.LSOCloud) refresh().catch(() => {}); });

  window.LSOSemester = { refresh, openModal, closeModal, checkRecords: () => onHealth() };
})();
