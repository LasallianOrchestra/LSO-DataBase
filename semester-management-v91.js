/* ============================================================================
 * LSO Semester Management (V93) — simple, guided, and clear
 * ----------------------------------------------------------------------------
 * WHAT A SEMESTER IS IN THIS SYSTEM
 *   RECORDS belong to ONE semester. Attendance, duty hours, events, monthly
 *   reports, and the activity log entered in the 1st Semester STAY in the 1st
 *   Semester. When you move to the 2nd Semester, those records are NOT copied —
 *   the 2nd Semester is filled out again with new information.
 *
 *   MEMBERS belong to EVERY semester. Regular members, trainees, and
 *   probationary members appear in both the 1st and the 2nd Semester, with their
 *   current classification. They are never removed by a semester switch.
 *
 * HOW THE BUTTON WORKS (3 steps, nothing hidden)
 *   Step 1  Choose the academic year and the semester you want to open.
 *   Step 2  The panel shows, in plain numbers, exactly what will happen:
 *             - records that STAY in the current semester,
 *             - records the new semester starts with (zero when it is new),
 *             - members that CONTINUE into the new semester.
 *   Step 3  Press "Switch semester" and confirm once. The previous semester is
 *           stored safely and can be opened again at any time.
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
  function plural(n, one, many) { return `${n} ${n === 1 ? one : many}`; }

  let activeSemester = null;
  let semesters = [];
  let lastPreview = null;

  /* ----------------------------- Styles ---------------------------------- */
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
      .lso-sem-modal{background:#fff;border-radius:16px;width:min(720px,100%);max-height:92vh;overflow:auto;
        box-shadow:0 24px 60px rgba(0,0,0,.3);font-family:inherit}
      .lso-sem-head{display:flex;align-items:center;justify-content:space-between;padding:18px 22px;
        border-bottom:1px solid #e7ece9;position:sticky;top:0;background:#fff;border-radius:16px 16px 0 0;z-index:2}
      .lso-sem-head h2{margin:0;font-size:19px;color:#143a26}
      .lso-sem-close{border:none;background:#f1f4f2;border-radius:8px;width:34px;height:34px;font-size:18px;cursor:pointer}
      .lso-sem-body{padding:18px 22px 26px}
      .lso-sem-card{border:1px solid #e7ece9;border-radius:12px;padding:16px 18px;margin-bottom:16px;background:#fbfdfc}
      .lso-sem-card h3{margin:0 0 8px;font-size:15px;color:#1d5235}
      .lso-sem-step{display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;border-radius:50%;
        background:#2f7d4f;color:#fff;font-size:13px;font-weight:700;margin-right:8px}
      .lso-sem-lead{color:#3f5149;font-size:14px;line-height:1.55;margin:6px 0 0}
      .lso-sem-rule{display:flex;gap:12px;align-items:flex-start;padding:12px 14px;border-radius:10px;margin-top:10px}
      .lso-sem-rule.records{background:#fff4e5;border:1px solid #f2ddb5}
      .lso-sem-rule.members{background:#ecf8f0;border:1px solid #cbe9d8}
      .lso-sem-rule b{display:block;font-size:14px;color:#143a26;margin-bottom:2px}
      .lso-sem-rule span{font-size:13px;color:#41524a;line-height:1.5}
      .lso-sem-active{font-size:22px;font-weight:700;color:#143a26}
      .lso-sem-list-plain{margin:6px 0 10px 18px;padding:0;font-size:13.5px;line-height:1.6}
      .lso-sem-row{display:flex;gap:10px;flex-wrap:wrap;align-items:center;margin-bottom:10px}
      .lso-sem-input{flex:1;min-width:170px;padding:11px 13px;border:1px solid #cfd8d3;border-radius:8px;font-size:14px}
      .lso-sem-opt{border:1px solid #cfd8d3;background:#fff;border-radius:8px;padding:11px 18px;cursor:pointer;font-weight:600;font-size:14px}
      .lso-sem-opt.sel{background:#2f7d4f;border-color:#2f7d4f;color:#fff}
      .lso-sem-btn{border:none;border-radius:8px;padding:12px 20px;font-weight:700;cursor:pointer;font-size:14px}
      .lso-sem-btn.primary{background:#2f7d4f;color:#fff}
      .lso-sem-btn.ghost{background:#eef2f0;color:#143a26}
      .lso-sem-btn.warn{background:#b4452f;color:#fff}
      .lso-sem-btn:disabled{opacity:.45;cursor:not-allowed}
      .lso-sem-preview{border:2px solid #2f7d4f;border-radius:12px;padding:16px 18px;background:#f6fbf8;margin-bottom:16px}
      .lso-sem-preview h3{margin:0 0 12px;font-size:16px;color:#143a26}
      .lso-sem-line{display:flex;gap:10px;align-items:flex-start;padding:10px 0;border-top:1px solid #e3efe8;font-size:14px}
      .lso-sem-line:first-of-type{border-top:none}
      .lso-sem-line .ic{font-size:18px;line-height:1.2}
      .lso-sem-line b{display:block;color:#143a26}
      .lso-sem-line span{color:#41524a;font-size:13px;line-height:1.5}
      .lso-sem-zero{color:#1d5235;font-weight:700}
      .lso-sem-stay{color:#8a5a12;font-weight:700}
      .lso-sem-list{display:flex;flex-direction:column;gap:8px}
      .lso-sem-li{display:flex;align-items:center;justify-content:space-between;gap:10px;
        border:1px solid #e7ece9;border-radius:10px;padding:10px 14px;flex-wrap:wrap}
      .lso-sem-li.active{border-color:#2f7d4f;background:#ecf8f0}
      .lso-sem-tag{font-size:11px;font-weight:700;color:#2f7d4f;background:#d8f0e2;border-radius:6px;padding:2px 8px}
      .lso-sem-chip{display:inline-block;font-size:12px;font-weight:600;color:#1d5235;background:#eef6f1;
        border-radius:6px;padding:3px 8px;margin:0 6px 6px 0}
      .lso-sem-msg{padding:12px 14px;border-radius:8px;margin-bottom:14px;font-size:14px;display:none;white-space:pre-wrap;line-height:1.55}
      .lso-sem-msg.ok{display:block;background:#ecf8f0;color:#1d5235}
      .lso-sem-msg.err{display:block;background:#fdecea;color:#8a2c1c}
      .lso-sem-msg.warn{display:block;background:#fff4e5;color:#8a5a12}
      .lso-sem-muted{color:#5d6b63;font-size:13px;margin:4px 0;line-height:1.5}
      .lso-sem-select{flex:1;min-width:170px;padding:11px 13px;border:1px solid #cfd8d3;border-radius:8px;font-size:14px}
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
    badge.title = 'Semester Management — open another semester';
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
    // V118c — Semester Management is an icon-only dock button, sized/aligned
    // exactly like the other floating-island icons. `dock-item` provides the
    // 48x48 grid container. It intentionally does NOT carry `nav-item`: this
    // button opens a modal rather than switching a view, and the role-gating
    // loop hides any `.nav-item` without an accessible `data-view`. Using
    // `dock-item` alone (like the logout button) keeps it visible for every role.
    item.className = 'dock-item dock-semester';
    item.type = 'button';
    item.setAttribute('aria-label', 'Semester Management');
    item.setAttribute('title', 'Semester Management');
    // V124.5 — expose this button to the centralized Custom Icon Studio as its
    // own "Semester Management" slot (it previously had none, so a Semester
    // Management upload could only land on the Attendance dock icon).
    item.setAttribute('data-icon-slot', 'dockSemester');
    item.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="17" rx="2" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/><path d="M3 9h18M8 2v4M16 2v4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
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

  // V102 — FIX FOR THE PERMANENT "Semester: unavailable" LABEL.
  //
  // ROOT CAUSE: init() called refresh() the instant the page loaded, which is
  // BEFORE the user has signed in. token() was '', so the database call failed,
  // activeSemester was set to null, and the badge was painted
  // "Semester: unavailable" — and then never corrected, even after login.
  //
  // "unavailable" is now shown only when there IS a session and the database
  // genuinely could not answer. Before sign-in it says so plainly, and the
  // badge fills in by itself as soon as the session is ready.
  let semesterLoadState = 'loading';   // loading | ready | signed-out | failed
  function updateBadge() {
    const t = document.getElementById('lsoSemesterBadgeText');
    if (!t) return;
    if (activeSemester && activeSemester.academic_year) {
      t.textContent = `AY ${activeSemester.academic_year} · ${activeSemester.label || semesterLabel(activeSemester.semester)}`;
      return;
    }
    if (!token()) { t.textContent = 'Semester: sign in to load'; return; }
    t.textContent = semesterLoadState === 'failed' ? 'Semester: unavailable' : 'Loading semester…';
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
    lastPreview = null;
    await refresh();
    renderModal();
  }

  async function refresh() {
    let previousKey = activeSemester ? activeSemester.key : null;
    // V102: never call the database without a session. That guaranteed failure is
    // what painted "Semester: unavailable" on every page load.
    if (!token()) {
      semesterLoadState = 'signed-out';
      updateBadge();
      return;
    }
    let failed = false;
    try { activeSemester = await rpc('lso_get_active_semester', { p_token: token() }); }
    catch (e) { activeSemester = null; failed = true; }
    try { semesters = await rpc('lso_list_semesters', { p_token: token() }) || []; }
    catch (e) { semesters = []; failed = true; }
    semesterLoadState = failed ? 'failed' : 'ready';
    updateBadge();

    // V97: announce the active semester so Attendance and Duty Hours can follow
    // it automatically. Previously the global semester was known only inside
    // this file, so the Attendance and Duty Hours modules never learned about a
    // switch and kept showing the previous semester.
    const key = activeSemester ? activeSemester.key : null;
    if (key && key !== previousKey) {
      try {
        window.dispatchEvent(new CustomEvent('lso:active-semester-loaded', {
          detail: getActive()
        }));
      } catch (e) { /* an event failure must never break the panel */ }
    }
  }

  // V97: the active semester in a shape the other modules can use directly.
  // `semester` is 1 or 2; `label` is 'First Semester' / 'Second Semester', which
  // is exactly the wording Attendance and Duty Hours already use.
  function getActive() {
    if (!activeSemester) return null;
    const number = Number(activeSemester.semester) || 1;
    return {
      academic_year: activeSemester.academic_year || '',
      semester: number,
      label: number === 2 ? 'Second Semester' : 'First Semester',
      key: activeSemester.key || '',
      raw: activeSemester
    };
  }

  /* --------------------- Step 1: pick a semester ------------------------ */
  function renderModal() {
    if (!modalEl) return;
    const modal = modalEl.querySelector('.lso-sem-modal');
    if (!modal) return;
    const admin = isAdmin();
    const semList = (semesters || []).slice().sort((a, b) =>
      String(a.academic_year).localeCompare(String(b.academic_year)) || (a.semester - b.semester));
    const curAy = activeSemester ? activeSemester.academic_year : '';
    const curSem = activeSemester ? activeSemester.semester : 1;

    const listHtml = semList.map((s) => {
      const isActive = s.is_active;
      const key = s.key || semesterKey(s.academic_year, s.semester);
      const count = semList.length;
      return `<div class="lso-sem-li ${isActive ? 'active' : ''}">
        <div>
          <strong>${esc(key)}</strong>
          ${isActive ? '<span class="lso-sem-tag">YOU ARE HERE</span>' : ''}
          <div>${countChips(s.counts)}</div>
        </div>
        <div class="lso-sem-row">
          ${admin && !isActive ? `<button class="lso-sem-btn primary" data-act="goback" data-ay="${esc(s.academic_year)}" data-sem="${s.semester}">⬅ Go back to this semester</button>` : ''}
          ${admin && !isActive && count > 1 ? `<button class="lso-sem-btn warn" data-act="delete" data-ay="${esc(s.academic_year)}" data-sem="${s.semester}" data-key="${esc(key)}">🗑 Delete semester</button>` : ''}
          ${admin && !isActive && count <= 1 ? `<span class="lso-sem-muted">Cannot delete — this is the only semester.</span>` : ''}
          ${admin && isActive ? `<span class="lso-sem-muted">This is the semester you are working in.</span>` : ''}
        </div>
      </div>`;
    }).join('') || '<p class="lso-sem-muted">No semesters registered yet.</p>';

    modal.innerHTML = `
      <div class="lso-sem-head">
        <h2>Semester Management</h2>
        <button class="lso-sem-close" id="lsoSemClose" aria-label="Close">×</button>
      </div>
      <div class="lso-sem-body">
        <div id="lsoSemMsg" class="lso-sem-msg"></div>

        <!-- Always-visible plain-language explanation -->
        <div class="lso-sem-card">
          <h3>How semesters work here</h3>
          <p class="lso-sem-lead">The system keeps the 1st and 2nd Semester separate, so old records are never mixed with new ones.</p>
          <div class="lso-sem-rule records">
            <div class="ic">📁</div>
            <div><b>Records belong to ONE semester</b>
            <span>Attendance, duty hours, events, and monthly reports you enter in the <b>1st Semester stay in the 1st Semester</b>. They are never copied into the 2nd Semester — the 2nd Semester is filled out again with new information.</span></div>
          </div>
          <div class="lso-sem-rule members">
            <div class="ic">👥</div>
            <div><b>Members belong to EVERY semester</b>
            <span>Regular members, trainees, and probationary members appear in both the 1st and the 2nd Semester, keeping their current classification. They are never removed by a semester switch.</span></div>
          </div>
        </div>

        <div class="lso-sem-card">
          <h3>You are working in</h3>
          <div class="lso-sem-active">${activeSemester ? esc(activeSemester.key || semesterKey(activeSemester.academic_year, activeSemester.semester)) : 'Unavailable'}</div>
          <div>${countChips(activeSemester && activeSemester.counts)}</div>
        </div>

        ${admin ? `
        <!-- STEP 1 -->
        <div class="lso-sem-card">
          <h3><span class="lso-sem-step">1</span>Which semester do you want to open?</h3>
          <div class="lso-sem-row">
            <input class="lso-sem-input" id="lsoSemAY" placeholder="Academic Year (e.g. 2026-2027)" value="${esc(curAy)}"/>
          </div>
          <div class="lso-sem-row">
            <button class="lso-sem-opt ${curSem === 1 ? 'sel' : ''}" data-semopt="1">1st Semester</button>
            <button class="lso-sem-opt ${curSem === 2 ? 'sel' : ''}" data-semopt="2">2nd Semester</button>
            <input type="hidden" id="lsoSemPick" value="${curSem}"/>
          </div>
          <div class="lso-sem-row">
            <button class="lso-sem-btn ghost" id="lsoSemCreate">Register this semester if it does not exist yet</button>
            <button class="lso-sem-btn primary" id="lsoSemPreview">Show me what will happen</button>
          </div>
        </div>

        <!-- STEP 2 + 3 (filled after preview) -->
        <div id="lsoSemPreviewBox"></div>

        <!-- V95: self-check + repair, so a stuck Administrator can see and fix
             the reason they cannot go back without leaving this panel. -->
        <div class="lso-sem-card">
          <h3>Cannot go back to a previous semester?</h3>
          <p class="lso-sem-muted">Press <b>Check what is blocking me</b>. It looks at the database and tells you in plain words why the switch is refused, without changing anything. If something needs fixing, press <b>Repair semester list</b>.</p>
          <div class="lso-sem-row">
            <button class="lso-sem-btn" id="lsoSemHealth">Check what is blocking me</button>
            <button class="lso-sem-btn" id="lsoSemRepair">Repair semester list</button>
          </div>
          <div id="lsoSemHealthBox"></div>
        </div>

        <!-- Existing semesters -->
        <div class="lso-sem-card">
          <h3>All semesters</h3>
          <p class="lso-sem-muted"><b>⬅ Go back to this semester</b> returns to a previous semester — its own records come back exactly as you left them.<br><b>🗑 Delete semester</b> removes a semester you created by mistake. Your members are never deleted, and the semester you are working in cannot be deleted.</p>
          <div class="lso-sem-list">${listHtml}</div>
        </div>
        ` : `
        <div class="lso-sem-card">
          <p class="lso-sem-muted">Only an Administrator can change the active semester. You can see which semester is open above.</p>
        </div>
        `}
      </div>
    `;

    modal.querySelector('#lsoSemClose').addEventListener('click', closeModal);
    if (admin) {
      modal.querySelectorAll('[data-semopt]').forEach((b) => b.addEventListener('click', () => {
        modal.querySelectorAll('[data-semopt]').forEach((x) => x.classList.remove('sel'));
        b.classList.add('sel');
        const pickEl = modal.querySelector('#lsoSemPick');
        if (pickEl) pickEl.value = b.getAttribute('data-semopt');
        const box = modal.querySelector('#lsoSemPreviewBox');
        if (box) box.innerHTML = '';
        lastPreview = null;
      }));
      modal.querySelector('#lsoSemCreate').addEventListener('click', onCreate);
      modal.querySelector('#lsoSemPreview').addEventListener('click', () => onPreview());
      // V95: self-check + one-click repair.
      modal.querySelector('#lsoSemHealth').addEventListener('click', onHealthCheck);
      modal.querySelector('#lsoSemRepair').addEventListener('click', onRepairRegistration);
      // V94: "Go back to this semester" now performs the switch DIRECTLY (one
      // confirmation), instead of hiding the preview in a box further down the
      // panel. This is the fix for "I can't go back to the previous semester".
      modal.querySelectorAll('[data-act="goback"]').forEach((b) => b.addEventListener('click', () => {
        onGoBack(b.getAttribute('data-ay'), Number(b.getAttribute('data-sem')));
      }));
      // V94: delete a semester the Administrator created.
      modal.querySelectorAll('[data-act="delete"]').forEach((b) => b.addEventListener('click', () => {
        onDeleteSemester(b.getAttribute('data-ay'), Number(b.getAttribute('data-sem')), b.getAttribute('data-key'));
      }));
    }
  }

  /* ------------------- V94: go back to a previous semester --------------- */
  async function onGoBack(ay, sem) {
    // V96: null-safe — a missing element must never throw here, because the
    // catch below would then report a bogus "Could not check the switch".
    const modal = modalEl && modalEl.querySelector('.lso-sem-modal');
    if (!ay || ![1, 2].includes(Number(sem))) { showMsg('Please choose a valid semester.', 'err'); return; }
    if (!modal) { showMsg('Please close and reopen Semester Management, then try again.', 'err'); return; }

    // Show what will happen first, then confirm — no hidden box, no dead button.
    const box = modal.querySelector('#lsoSemPreviewBox');
    if (box) box.innerHTML = '<div class="lso-sem-preview"><h3>Checking what will happen…</h3></div>';
    let p;
    try {
      p = await rpc('lso_semester_switch_preview', {
        p_token: token(), p_academic_year: ay, p_semester: Number(sem)
      });
    } catch (e) {
      // The DATABASE refused. Nothing was changed.
      if (box) box.innerHTML = '';
      showMsg(explainSwitchError(e), 'err');
      return;
    }
    // V96: the database said yes. Drawing the preview is a separate step, so a
    // display problem can no longer be reported as "could not check the switch".
    lastPreview = { ay, sem: Number(sem), data: p };
    try {
      renderPreview(p);
      showMsg('', 'ok');
    } catch (e) {
      showMsg(
        'The database confirmed the switch to ' + (p && p.target ? p.target.key : 'that semester') +
        ', but the panel could not draw the confirmation button.\n\n' +
        'Your data is unchanged and nothing was lost.\n\n' +
        'Display detail: ' + String((e && e.message) || e),
        'err'
      );
    }
  }

  // V95: never hide the real reason a switch was refused. The previous code
  // showed only "Could not check the switch: <message>", which told the
  // Administrator nothing about why they could not go back.
  function explainSwitchError(e) {
    const message = String((e && e.message) || '');
    if (/not been created yet/i.test(message)) {
      return 'This semester is not registered in the database yet, so the system cannot open it.\n\n' +
        'Type the academic year in step 1 (for example 2026-2027), choose the semester, press “Register semester”, then press “Show me what will happen”.\n\n' +
        'Technical detail: ' + message;
    }
    if (/Invalid or expired session/i.test(message)) {
      return 'Your login session has expired, so the database refused the change.\n\n' +
        'Sign out and sign in again as Administrator, then try again.';
    }
    if (/statement timeout|canceling statement/i.test(message)) {
      return 'The database stopped the check because it took too long. Nothing was changed.\n\n' +
        'Run the latest LSO_SEMESTER_MANAGEMENT_V91.sql in Supabase SQL Editor, refresh this page, then try again.';
    }
    if (/does not exist/i.test(message)) {
      return 'The database is missing part of the Semester Management installation.\n\n' +
        'Run the latest LSO_SEMESTER_MANAGEMENT_V91.sql in Supabase SQL Editor, refresh this page, then try again.\n\n' +
        'Technical detail: ' + message;
    }
    return 'Could not check the switch: ' + message;
  }

  /* ------------------------ V94: delete a semester ------------------------ */
  async function onDeleteSemester(ay, sem, key) {
    const label = key || semesterKey(ay, sem);
    showMsg('Checking what would be deleted…', 'ok');
    try {
      const p = await rpc('lso_semester_delete_preview', {
        p_token: token(), p_academic_year: ay, p_semester: Number(sem)
      });
      if (!p.can_delete) {
        showMsg('This semester cannot be deleted.\n\n' + (p.block_reason || ''), 'err');
        return;
      }
      const c = p.counts_will_be_removed || {};
      const removed = [
        num(c.events) ? `${num(c.events)} event(s)` : '',
        num(c.attendance) ? `${num(c.attendance)} attendance record(s)` : '',
        num(c.duty_entries) ? `${num(c.duty_entries)} duty entry(ies)` : '',
        num(c.monthly_reports) ? `${num(c.monthly_reports)} monthly report(s)` : ''
      ].filter(Boolean).join(', ');

      const typed = window.prompt(
        `DELETE ${label}\n\n` +
        'This will permanently remove this semester and its own records:\n' +
        (removed ? `   ${removed}\n\n` : '   (it has no records)\n\n') +
        `MEMBERS ARE NOT DELETED. All ${num(p.members_kept)} member(s), trainee(s), and probationary member(s) stay available.\n\n` +
        'A recovery point of the whole database is saved first, so this can be undone from the Recovery Center.\n\n' +
        `To confirm, type the semester name exactly:\n${label}`,
        ''
      );
      if (typed === null) { showMsg('Cancelled. Nothing was deleted.', 'warn'); return; }
      if (typed.trim() !== label) {
        showMsg(`Cancelled. You typed "${typed}" but the exact name is "${label}". Nothing was deleted.`, 'err');
        return;
      }

      showMsg('Deleting the semester…', 'ok');
      const res = await rpc('lso_delete_semester', {
        p_token: token(), p_academic_year: ay, p_semester: Number(sem), p_confirm: typed.trim()
      });
      await refresh();
      renderModal();
      showMsg(
        `Deleted ${res.deleted}.\n\n` +
        `• Removed records: ${num(res.counts_removed && res.counts_removed.attendance)} attendance, ` +
        `${num(res.counts_removed && res.counts_removed.duty_entries)} duty entries, ` +
        `${num(res.counts_removed && res.counts_removed.events)} events, ` +
        `${num(res.counts_removed && res.counts_removed.monthly_reports)} monthly reports.\n` +
        `• Members kept: ${num(res.members_kept)} — no member, trainee, or probationary member was deleted.\n` +
        `• Semesters remaining: ${num(res.remaining_semesters)}.\n` +
        (res.backup_created ? '• A recovery point was saved before the deletion.' : ''),
        'ok'
      );
    } catch (e) {
      const message = String(e.message || '');
      if (/working in this semester/i.test(message)) {
        showMsg(
          'You cannot delete the semester you are working in right now.\n\n' +
          'First press "⬅ Go back to this semester" on another semester, then delete this one.',
          'err'
        );
        return;
      }
      showMsg('Could not delete the semester: ' + message, 'err');
    }
  }

  function countChips(counts) {
    const c = counts || {};
    return [
      ['Members', c.members], ['Events', c.events], ['Attendance', c.attendance],
      ['Duty entries', c.duty_entries], ['Monthly reports', c.monthly_reports]
    ].map(([label, value]) => `<span class="lso-sem-chip">${label}: ${num(value)}</span>`).join('');
  }

  function showMsg(text, kind) {
    const m = modalEl && modalEl.querySelector('#lsoSemMsg');
    if (!m) return;
    m.textContent = text;
    m.className = 'lso-sem-msg ' + (kind === 'err' ? 'err' : kind === 'warn' ? 'warn' : 'ok');
  }

  /* -------- Step 2: show exactly what will happen (nothing changed) ----- */
  async function onPreview(ay, sem) {
    const modal = modalEl && modalEl.querySelector('.lso-sem-modal');
    if (!modal) return;
    const ayEl = modal.querySelector('#lsoSemAY');
    const pickEl = modal.querySelector('#lsoSemPick');
    const targetAy = ay != null ? ay : ((ayEl && ayEl.value) || '').trim();
    const targetSem = sem != null ? sem : Number((pickEl && pickEl.value) || 1);
    if (!targetAy) { showMsg('Please enter an academic year first, for example 2026-2027.', 'err'); return; }
    if (![1, 2].includes(targetSem)) { showMsg('Please choose 1st Semester or 2nd Semester.', 'err'); return; }

    // Make sure the semester exists before previewing.
    const exists = (semesters || []).some((s) => String(s.academic_year) === targetAy && Number(s.semester) === targetSem);
    if (!exists) {
      const ok = window.confirm(
        `A.Y. ${targetAy} | ${semesterLabel(targetSem)} has not been registered yet.\n\n` +
        'Register it now? It will start empty, with all your current members carried over.'
      );
      if (!ok) return;
      try {
        await rpc('lso_create_semester', { p_token: token(), p_academic_year: targetAy, p_semester: targetSem });
        await refresh();
        renderModal();
        showMsg(`Registered A.Y. ${targetAy} | ${semesterLabel(targetSem)}. Press “Show me what will happen” to continue.`, 'ok');
      } catch (e) {
        showMsg('Could not register the semester: ' + e.message, 'err');
      }
      return;
    }

    const box = modal.querySelector('#lsoSemPreviewBox');
    if (box) box.innerHTML = '<div class="lso-sem-preview"><h3>Checking what will happen…</h3></div>';
    let p;
    try {
      p = await rpc('lso_semester_switch_preview', {
        p_token: token(), p_academic_year: targetAy, p_semester: targetSem
      });
    } catch (e) {
      if (box) box.innerHTML = '';
      showMsg(explainSwitchError(e), 'err');
      return;
    }
    lastPreview = { ay: targetAy, sem: targetSem, data: p };
    try {
      renderPreview(p);
      showMsg('', 'ok');
    } catch (e) {
      showMsg(
        'The database confirmed the switch to ' + (p && p.target ? p.target.key : 'that semester') +
        ', but the panel could not draw the confirmation button.\n\n' +
        'Your data is unchanged and nothing was lost.\n\n' +
        'Display detail: ' + String((e && e.message) || e),
        'err'
      );
    }
  }

  function renderPreview(p) {
    // V96: null-safe. If the panel was closed or re-rendered while the database
    // call was in flight, there is nothing to draw into — return quietly instead
    // of throwing and showing a scary error.
    const modal = modalEl && modalEl.querySelector('.lso-sem-modal');
    if (!modal) return;
    const box = modal.querySelector('#lsoSemPreviewBox');
    if (!box) return;
    const stay = p.records_stay_in_current || {};
    const fresh = p.records_in_new_semester || {};
    const mem = p.members_in_new_semester || {};
    const stayTotal = num(stay.events) + num(stay.attendance) + num(stay.duty_entries) + num(stay.monthly_reports);
    const freshTotal = num(fresh.events) + num(fresh.attendance) + num(fresh.duty_entries) + num(fresh.monthly_reports);
    const same = p.current && p.target && p.current.academic_year === p.target.academic_year && p.current.semester === p.target.semester;

    if (same) {
      box.innerHTML = `<div class="lso-sem-preview">
        <h3>You are already in ${esc(p.target.key)}</h3>
        <p class="lso-sem-muted">Nothing needs to change — you are already working in this semester. Choose a different academic year or semester above.</p>
      </div>`;
      return;
    }

    // V94: describe the action correctly. Going BACK to a semester that already
    // has records is a "return", not a "start empty", and the confirm button says
    // so. This removes the confusion that made the previous semester look broken.
    const goingBack = freshTotal > 0;
    const actionWord = goingBack ? 'Go back to' : 'Open';

    const stayBits = [
      [stay.events, 'event'], [stay.attendance, 'attendance record'],
      [stay.duty_entries, 'duty entry'], [stay.monthly_reports, 'monthly report']
    ].filter(([n]) => num(n) > 0).map(([n, w]) => plural(num(n), w, w + 's')).join(', ');

    box.innerHTML = `
      <div class="lso-sem-preview">
        <h3><span class="lso-sem-step">2</span>Here is exactly what will happen</h3>

        <div class="lso-sem-line">
          <div class="ic">📁</div>
          <div>
            <b>Your records STAY in ${esc(p.current.key)}</b>
            <span>${stayTotal > 0
              ? `<span class="lso-sem-stay">${esc(stayBits)}</span> stay stored in ${esc(p.current.key)}. They are not copied forward and they are not deleted. You can open ${esc(p.current.key)} again any time to see them.`
              : 'There are no records in this semester yet, so nothing needs to be moved.'}</span>
          </div>
        </div>

        <div class="lso-sem-line">
          <div class="ic">${goingBack ? '📂' : '🆕'}</div>
          <div>
            <b>${goingBack
              ? `You are GOING BACK to ${esc(p.target.key)} — its own records come back`
              : `${esc(p.target.key)} starts empty — ready for new information`}</b>
            <span>${freshTotal > 0
              ? `This semester already has <span class="lso-sem-zero">${plural(num(fresh.events), 'event', 'events')}, ${plural(num(fresh.attendance), 'attendance record', 'attendance records')}, ${plural(num(fresh.duty_entries), 'duty entry', 'duty entries')}, ${plural(num(fresh.monthly_reports), 'monthly report', 'monthly reports')}</span> saved in it. Those exact records will be shown again — nothing from ${esc(p.current.key)} is added.`
              : `<span class="lso-sem-zero">0 records</span> at the start. You fill in the attendance, duty hours, events, and reports for ${esc(p.target.key)} as the semester goes. Nothing is copied from ${esc(p.current.key)}.`}</span>
          </div>
        </div>

        <div class="lso-sem-line">
          <div class="ic">👥</div>
          <div>
            <b>All members CONTINUE into ${esc(p.target.key)}</b>
            <span><span class="lso-sem-zero">${plural(num(mem.total), 'person', 'people')}</span> will be present in ${esc(p.target.key)} — ${plural(num(mem.regular_members), 'regular member', 'regular members')}, ${plural(num(mem.trainees), 'trainee', 'trainees')}, and ${plural(num(mem.probationary), 'probationary member', 'probationary members')}. They keep their current classification. No member is ever removed.</span>
          </div>
        </div>

        <div class="lso-sem-line">
          <div class="ic">💾</div>
          <div>
            <b>A safety copy is saved first</b>
            <span>Before anything changes, ${esc(p.current.key)} is stored completely and a recovery point is written. You can always come back to it.</span>
          </div>
        </div>

        <div class="lso-sem-row" style="margin-top:14px">
          <button class="lso-sem-btn primary" id="lsoSemConfirm">${goingBack ? `Yes, go back to ${esc(p.target.key)}` : `Yes, open ${esc(p.target.key)}`}</button>
          <button class="lso-sem-btn ghost" id="lsoSemCancel">Cancel — stay in ${esc(p.current.key)}</button>
        </div>
      </div>
    `;

    box.querySelector('#lsoSemCancel').addEventListener('click', () => {
      box.innerHTML = '';
      lastPreview = null;
      showMsg('Cancelled. Nothing was changed.', 'warn');
    });
    box.querySelector('#lsoSemConfirm').addEventListener('click', () => onSwitch(p.target.academic_year, p.target.semester));
    // V96 — THE BUG THAT MADE "GO BACK" IMPOSSIBLE.
    //
    // `modal` IS the .lso-sem-modal element (see the const at the top of this
    // function). This line asked for a .lso-sem-modal INSIDE it, which does not
    // exist, so it returned null and `null.scrollTop = ...` threw
    // "Cannot set properties of null (setting 'scrollTop')".
    //
    // That exception escaped into onGoBack/onPreview's catch, which cleared the
    // preview box — destroying the "Yes, go back to ..." button it had just
    // rendered — and showed "Could not check the switch: ...". The database call
    // had SUCCEEDED every single time; only this cosmetic scroll line was broken.
    //
    // Scrolling is now (a) pointed at the real element and (b) unable to throw,
    // so a cosmetic nicety can never again destroy the preview.
    try { modal.scrollTop = Math.max(0, box.offsetTop - 20); } catch (_) { /* cosmetic only */ }
  }

  /* --------------------- Step 3: perform the switch --------------------- */
  async function onSwitch(ay, sem) {
    const targetKey = semesterKey(ay, sem);
    const curKey = activeSemester ? (activeSemester.key || semesterKey(activeSemester.academic_year, activeSemester.semester)) : '';
    const goingBack = lastPreview && lastPreview.data && lastPreview.data.target &&
      (num(lastPreview.data.records_in_new_semester.attendance) + num(lastPreview.data.records_in_new_semester.duty_entries) +
       num(lastPreview.data.records_in_new_semester.events) + num(lastPreview.data.records_in_new_semester.monthly_reports)) > 0;

    const proceed = window.confirm(
      `${goingBack ? 'Go back to' : 'Open'} ${targetKey}?\n\n` +
      `• ${curKey} keeps its own records — they are not deleted and not copied.\n` +
      (goingBack
        ? `• ${targetKey} will show its own saved records again.\n`
        : `• ${targetKey} starts with its own records (empty if it is new).\n`) +
      '• All members, trainees, and probationary members continue into this semester.\n' +
      '• A safety copy of the current semester is saved first.'
    );
    if (!proceed) return;

    showMsg('Saving a safety copy and opening the semester…', 'ok');
    try {
      // V97: save any unsaved work into the CURRENT semester first, so it is
      // archived with the semester it belongs to instead of being lost or
      // carried into the new one.
      let flushNote = '';
      try {
        if (window.LSOCloud && window.LSOCloud.prepareForSemesterSwitch) {
          const prep = await window.LSOCloud.prepareForSemesterSwitch();
          if (prep && prep.flushed && prep.pending && prep.pending.length) {
            flushNote = ' Your unsaved changes were saved to the previous semester first.';
          } else if (prep && prep.flushed === false && prep.pending && prep.pending.length) {
            // There IS unsaved work and it could NOT be saved. Switching now
            // could lose it, so stop and say so plainly.
            showMsg(
              'The switch was stopped because you have unsaved changes that could not be saved to the shared database.\n\n' +
              'Nothing was changed and nothing was lost.\n\n' +
              'Check your internet connection, wait for the connection badge to say connected, then press the switch again.\n\n' +
              'Technical detail: ' + (prep.error || 'the pending changes could not be written'),
              'warn'
            );
            return;
          }
        } else if (window.LSOCloud && window.LSOCloud.flush) {
          await window.LSOCloud.flush();
        }
      } catch (e) { /* never block the switch on a flush problem */ }

      const result = await rpc('lso_set_active_semester', {
        p_token: token(), p_academic_year: ay, p_semester: sem, p_force: false
      });
      await refresh();

      // V97: reload the shared records CLEANLY. A plain loadSharedState() skips
      // columns still marked pending in this browser, which left the previous
      // semester's attendance, duty hours and monthly reports on screen.
      try {
        if (window.LSOCloud && window.LSOCloud.reloadForSemesterSwitch) {
          await window.LSOCloud.reloadForSemesterSwitch();
        } else if (window.LSOCloud && window.LSOCloud.loadSharedState) {
          await window.LSOCloud.loadSharedState();
        }
      } catch (e) {
        try { if (window.LSOCloud && window.LSOCloud.loadSharedState) await window.LSOCloud.loadSharedState(); } catch (e2) {}
      }

      result.lsoFlushNote = flushNote;
      window.dispatchEvent(new CustomEvent('lso:semester-changed', { detail: result }));
      lastPreview = null;
      renderModal();
      const after = result.counts_after || {};
      // V95: report clearly whether this was a RETURN and whether records had to
      // be recovered, so the Administrator always knows what actually happened.
      const returned = result.going_back || result.already_active;
      showMsg(
        `${returned ? 'You are back in' : 'You are now working in'} A.Y. ${result.academic_year} | ${result.label}.\n\n` +
        `• ${num(after.members)} member(s), trainee(s), and probationary member(s) are available.\n` +
        `• ${num(after.attendance)} attendance record(s), ${num(after.duty_entries)} duty entry(ies), ${num(after.events)} event(s), ${num(after.monthly_reports)} monthly report(s) are now shown.\n` +
        (result.recovered ? `• This semester's records were recovered from a ${result.recovered_from} and are now shown.\n` : '') +
        (result.previous ? `• ${result.previous.key} was saved with all of its own records — use “⬅ Go back to this semester” to return to it.\n` : '') +
        (result.backup_created ? '• A recovery point was saved before the switch.' : ''),
        'ok'
      );
    } catch (e) {
      const message = String(e.message || '');
      if (/statement timeout|canceling statement/i.test(message)) {
        showMsg(
          'The switch did not finish because the database stopped the operation — it took too long.\n\n' +
          'Nothing was deleted and your current semester is unchanged.\n\n' +
          'Run the latest LSO_SEMESTER_MANAGEMENT_V91.sql in Supabase SQL Editor (it contains the performance fix), refresh this page, then try again.',
          'warn'
        );
        return;
      }
      if (/does not exist/i.test(message)) {
        showMsg(
          'The database is missing part of the Semester Management installation.\n\n' +
          'Run the latest LSO_SEMESTER_MANAGEMENT_V91.sql in Supabase SQL Editor, refresh this page, then try again.\n\n' +
          'Technical detail: ' + message,
          'err'
        );
        return;
      }
      if (/not been created yet/i.test(message)) {
        showMsg(
          'This semester is not registered in the database, so the system cannot open it.\n\n' +
          'Use the box in step 1 to register the academic year and semester, then try again.\n\n' +
          'Technical detail: ' + message,
          'err'
        );
        return;
      }
      if (/Invalid or expired session/i.test(message)) {
        showMsg(
          'Your login session has expired, so the database refused the change.\n\n' +
          'Sign out and sign in again as Administrator, then try the switch again.',
          'err'
        );
        return;
      }
      showMsg('Could not open the semester: ' + message, 'err');
    }
  }

  /* ------------- V95: explain and repair a blocked semester switch ------------- */
  async function onHealthCheck() {
    const modal = modalEl && modalEl.querySelector('.lso-sem-modal');
    const box = modal && modal.querySelector('#lsoSemHealthBox');
    if (!box) return;
    if (box) box.innerHTML = '<p class="lso-sem-muted">Checking the database…</p>';
    try {
      const h = await rpc('lso_semester_switch_health', { p_token: token() });
      const problems = h.problems || [];
      const reg = (h.registry || []).map((r) =>
        `<li>${esc(r.key)}${r.is_active_flag ? ' — marked active' : ''}</li>`).join('') || '<li>None</li>';
      const arc = (h.archives || []).map((a) => {
        const c = a.counts || {};
        const total = num(c.attendance) + num(c.duty_entries) + num(c.events) + num(c.monthly_reports);
        return `<li>${esc(a.key)} — ${num(c.attendance)} attendance, ${num(c.duty_entries)} duty, ${num(c.events)} events, ${num(c.monthly_reports)} monthly reports (${total} record(s))</li>`;
      }).join('') || '<li>None</li>';

      box.innerHTML = `<div class="lso-sem-preview">
        <h3>${h.healthy ? 'Nothing is blocking the switch' : 'This is why you cannot go back'}</h3>
        ${problems.length
          ? '<ul class="lso-sem-list-plain">' + problems.map((x) => `<li>${esc(x)}</li>`).join('') + '</ul>'
          : '<p class="lso-sem-muted">The semester list and the active semester agree. Use “⬅ Go back to this semester” above.</p>'}
        <p class="lso-sem-muted">The database says you are in: <b>${esc(h.active_key || 'none')}</b></p>
        <p class="lso-sem-muted"><b>Registered semesters:</b></p><ul class="lso-sem-list-plain">${reg}</ul>
        <p class="lso-sem-muted"><b>Saved records by semester:</b></p><ul class="lso-sem-list-plain">${arc}</ul>
      </div>`;
      showMsg(problems.length ? 'The check found ' + problems.length + ' problem(s). Details are shown below.' : 'The check found no problems.', problems.length ? 'warn' : 'ok');
    } catch (e) {
      if (box) box.innerHTML = '';
      showMsg(explainSwitchError(e), 'err');
    }
  }

  async function onRepairRegistration() {
    showMsg('Repairing the semester list…', 'ok');
    try {
      const r = await rpc('lso_semester_repair_registration', { p_token: token() });
      await refresh();
      renderModal();
      const added = (r.registered || []);
      const fixed = (r.fixed || []);
      showMsg(
        'The semester list has been repaired.\n\n' +
        (added.length ? '• Registered: ' + added.join(', ') + '\n' : '• No missing semesters had to be registered.\n') +
        (fixed.length ? fixed.map((f) => '• ' + f).join('\n') + '\n' : '') +
        '\nYou are now in ' + ((r.active && r.active.academic_year) ? ('A.Y. ' + r.active.academic_year + ' | ' + r.active.label) : 'the active semester') + '.\n\n' +
        'You can now press “⬅ Go back to this semester”.',
        'ok'
      );
    } catch (e) {
      showMsg(explainSwitchError(e), 'err');
    }
  }

  async function onCreate() {
    const modal = modalEl && modalEl.querySelector('.lso-sem-modal');
    if (!modal) return;
    const ayEl = modal.querySelector('#lsoSemAY');
    const pickEl = modal.querySelector('#lsoSemPick');
    const ay = ((ayEl && ayEl.value) || '').trim();
    const sem = Number((pickEl && pickEl.value) || 1);
    if (!ay) { showMsg('Please enter an academic year first, for example 2026-2027.', 'err'); return; }
    showMsg('Registering the semester…', 'ok');
    try {
      const res = await rpc('lso_create_semester', { p_token: token(), p_academic_year: ay, p_semester: sem });
      await refresh();
      lastPreview = null;
      renderModal();
      showMsg(
        `${res.created ? 'Registered' : 'Already registered'}: A.Y. ${ay} | ${semesterLabel(sem)}.\n` +
        'It starts empty, and all your current members will continue into it. Press “Show me what will happen” to continue.',
        'ok'
      );
    } catch (e) {
      showMsg('Could not register the semester: ' + e.message, 'err');
    }
  }

  /* ------------------------------ Bootstrap ------------------------------ */
  function init() {
    ensureStyles();
    buildBadge();
    buildNavItem();
    buildDashboardButton();
    refresh().catch(() => {});
    scheduleSemesterRetry();
  }

  // V102: keep trying briefly, and refresh the moment a session appears, so the
  // badge always ends up showing the real semester instead of staying stuck.
  let semesterRetryTimer = null;
  let semesterRetryCount = 0;
  function scheduleSemesterRetry() {
    if (semesterRetryTimer) clearTimeout(semesterRetryTimer);
    if (activeSemester && activeSemester.academic_year) return;
    if (semesterRetryCount >= 40) return;
    semesterRetryTimer = setTimeout(() => {
      semesterRetryCount += 1;
      refresh().catch(() => {});
      scheduleSemesterRetry();
    }, semesterRetryCount < 8 ? 700 : 3000);
  }
  function refreshSemesterNow() {
    semesterRetryCount = 0;
    refresh().catch(() => {});
    scheduleSemesterRetry();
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

  window.addEventListener('lso:cloud-loaded', () => { if (window.LSOCloud) refreshSemesterNow(); });
  // V102: also refresh when a login or a recovered session makes one available.
  ['lso:auth-changed', 'lso:auth-session-recovered', 'lso:enterprise-ready'].forEach((eventName) => {
    window.addEventListener(eventName, () => { if (window.LSOCloud) refreshSemesterNow(); });
  });

  window.LSOSemester = { refresh, openModal, closeModal, getActive };
})();
