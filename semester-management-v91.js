/* ============================================================================
 * LSO Semester Management (V91)
 * ----------------------------------------------------------------------------
 * Adds a "Semester Management" control to the Dashboard / topbar that lets the
 * Administrator switch the entire system between independent 1st / 2nd Semester
 * record sets, organized by academic year.
 *
 * Behavior:
 *   - A persistent badge shows the active A.Y. + semester everywhere.
 *   - The Administrator can create semesters, switch the active semester
 *     (with confirmation + unsaved-change guard), carry members over, and view
 *     any previous semester read-only.
 *   - Switching loads the target semester's independent record set; the previous
 *     semester is preserved in the archive. Nothing is deleted or mixed.
 *
 * This module only calls the V91 Supabase RPCs; it does NOT touch existing data
 * RPCs, so it is safe to add to the bundle.
 * ==========================================================================*/
(() => {
  'use strict';

  const MODULE = 'semester-management-v91';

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
      throw new Error(msg);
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

  let activeSemester = null;   // { academic_year, semester, label, active }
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
      .lso-sem-modal{background:#fff;border-radius:16px;width:min(680px,100%);max-height:90vh;overflow:auto;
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
      .lso-sem-btn.danger{background:#b4452f;color:#fff}
      .lso-sem-btn:disabled{opacity:.5;cursor:not-allowed}
      .lso-sem-list{display:flex;flex-direction:column;gap:8px}
      .lso-sem-li{display:flex;align-items:center;justify-content:space-between;gap:10px;
        border:1px solid #e7ece9;border-radius:10px;padding:10px 14px}
      .lso-sem-li.active{border-color:#2f7d4f;background:#ecf8f0}
      .lso-sem-tag{font-size:11px;font-weight:700;color:#2f7d4f;background:#d8f0e2;border-radius:6px;padding:2px 8px}
      .lso-sem-msg{padding:10px 12px;border-radius:8px;margin-bottom:12px;font-size:13px;display:none}
      .lso-sem-msg.ok{display:block;background:#ecf8f0;color:#1d5235}
      .lso-sem-msg.err{display:block;background:#fdecea;color:#8a2c1c}
      .lso-sem-muted{color:#5d6b63;font-size:13px}
      .lso-sem-select{flex:1;min-width:160px;padding:10px 12px;border:1px solid #cfd8d3;border-radius:8px;font-size:14px}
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
      // Deactivate other nav items visually.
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
        <div><strong>${esc(semesterKey(s.academic_year, s.semester))}</strong>
          ${isActive ? '<span class="lso-sem-tag">ACTIVE</span>' : ''}</div>
        <div class="lso-sem-row">
          ${admin && !isActive ? `<button class="lso-sem-btn ghost" data-act="set" data-ay="${esc(s.academic_year)}" data-sem="${s.semester}">Set Active</button>` : ''}
          <button class="lso-sem-btn ghost" data-act="view" data-ay="${esc(s.academic_year)}" data-sem="${s.semester}">View</button>
        </div>
      </div>`;
    }).join('') || '<p class="lso-sem-muted">No semesters registered yet.</p>';

    const carryOptions = semList.map((s) =>
      `<option value="${esc(s.academic_year)}|${s.semester}">${esc(semesterKey(s.academic_year, s.semester))}</option>`).join('');

    modal.innerHTML = `
      <div class="lso-sem-head">
        <h2>Semester Management</h2>
        <button class="lso-sem-close" id="lsoSemClose" aria-label="Close">×</button>
      </div>
      <div class="lso-sem-body">
        <div id="lsoSemMsg" class="lso-sem-msg"></div>

        <div class="lso-sem-card">
          <h3>Current Active Semester</h3>
          <div class="lso-sem-active">${activeSemester ? esc(semesterKey(activeSemester.academic_year, activeSemester.semester)) : 'Unavailable'}</div>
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
          <p class="lso-sem-muted">Switching archives the current semester and loads the selected one. Your current records are never deleted or mixed.</p>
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
          <p class="lso-sem-muted">Only an Administrator can switch or create semesters. You can view previous semesters below.</p>
        </div>
        `}

        <div class="lso-sem-card">
          <h3>All Semesters</h3>
          <div class="lso-sem-list">${listHtml}</div>
        </div>
      </div>
    `;

    // Wire controls.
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
    m.className = 'lso-sem-msg ' + (kind === 'err' ? 'err' : 'ok');
  }

  async function pendingChanges() {
    try { return (window.LSOCloud.getPendingChanges && window.LSOCloud.getPendingChanges()) || []; }
    catch { return []; }
  }

  async function onSetActive(ay, sem) {
    const modal = modalEl.querySelector('.lso-sem-modal');
    const targetAy = ay != null ? ay : (modal.querySelector('#lsoSemAY').value || '').trim();
    const targetSem = sem != null ? sem : Number(modal.querySelector('#lsoSemPick').value);
    if (!targetAy) { showMsg('Enter an academic year first.', 'err'); return; }
    if (![1, 2].includes(targetSem)) { showMsg('Select 1st or 2nd Semester.', 'err'); return; }

    // Guard: unsaved local changes.
    const pending = await pendingChanges();
    if (pending.length) {
      const ok = window.confirm(
        `You have ${pending.length} unsaved change(s) in the CURRENT semester (${pending.join(', ')}). ` +
        'They will be saved to the current semester before switching. Continue?'
      );
      if (!ok) return;
      try { if (window.LSOCloud.flush) await window.LSOCloud.flush(); } catch (e) { /* best effort */ }
    }

    const proceed = window.confirm(
      `Switch the entire system to A.Y. ${targetAy} | ${semesterLabel(targetSem)}?\n\n` +
      'Every module will display and save data for that semester. The current semester is archived and preserved.'
    );
    if (!proceed) return;

    showMsg('Switching semester…', 'ok');
    try {
      const result = await rpc('lso_set_active_semester', {
        p_token: token(), p_academic_year: targetAy, p_semester: targetSem
      });
      await refresh();
      // Reload all modules with the new semester's data.
      try { if (window.LSOCloud.loadSharedState) await window.LSOCloud.loadSharedState(); } catch (e) {}
      window.dispatchEvent(new CustomEvent('lso:semester-changed', { detail: result }));
      showMsg(`Active semester is now A.Y. ${result.academic_year} | ${result.label}.`, 'ok');
      renderModal();
    } catch (e) {
      showMsg('Could not switch semester: ' + e.message, 'err');
    }
  }

  async function onCreate() {
    const modal = modalEl.querySelector('.lso-sem-modal');
    const ay = (modal.querySelector('#lsoSemAY').value || '').trim();
    const sem = Number(modal.querySelector('#lsoSemPick').value);
    if (!ay) { showMsg('Enter an academic year first.', 'err'); return; }
    showMsg('Registering semester…', 'ok');
    try {
      await rpc('lso_create_semester', { p_token: token(), p_academic_year: ay, p_semester: sem });
      await refresh();
      showMsg(`Registered A.Y. ${ay} | ${semesterLabel(sem)}. Use "Set as Active Semester" to switch to it.`, 'ok');
      renderModal();
    } catch (e) {
      showMsg('Could not create semester: ' + e.message, 'err');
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
      const c = snap.counts || {};
      const sample = (snap.members_sample || []).slice(0, 12)
        .map((m) => `<li>${esc(m.name || '(unnamed)')}${m.classification ? ' — ' + esc(m.classification) : ''}</li>`).join('');
      const body = modalEl.querySelector('.lso-sem-body');
      const card = document.createElement('div');
      card.className = 'lso-sem-card';
      card.innerHTML = `
        <h3>View · ${esc(semesterKey(snap.academic_year, snap.semester))}${snap.is_active ? ' (ACTIVE)' : ''}</h3>
        <div class="lso-sem-row">
          <span class="lso-sem-tag">Members: ${c.members || 0}</span>
          <span class="lso-sem-tag">Events: ${c.events || 0}</span>
          <span class="lso-sem-tag">Attendance: ${c.attendance || 0}</span>
          <span class="lso-sem-tag">Duty: ${c.duty_entries || 0}</span>
          <span class="lso-sem-tag">Reports: ${c.monthly_reports || 0}</span>
          <span class="lso-sem-tag">Activity: ${c.activity_log || 0}</span>
        </div>
        ${sample ? `<p class="lso-sem-muted">Sample members:</p><ul>${sample}</ul>` : '<p class="lso-sem-muted">No members in this semester.</p>'}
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

  // Re-run injection when the app shell becomes available (dashboard is built late).
  const tryInit = () => { if (window.LSOCloud) init(); };
  ready(() => {
    if (window.LSOCloud) init();
    else {
      const iv = setInterval(() => {
        if (window.LSOCloud) { clearInterval(iv); init(); }
      }, 400);
      setTimeout(() => clearInterval(iv), 15000);
    }
  });

  // Keep the badge in sync after every cloud sync.
  window.addEventListener('lso:cloud-loaded', () => { if (window.LSOCloud) refresh().catch(() => {}); });

  window.LSOSemester = { refresh, openModal, closeModal };
})();
