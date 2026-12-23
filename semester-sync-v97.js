/* ============================================================================
 * LSO Semester Sync — V97
 * ----------------------------------------------------------------------------
 * Connects the GLOBAL active semester (Semester Management) to the two modules
 * that have their own 1st / 2nd Semester picker:
 *
 *     * Attendance      (window.LSOAttendanceSemester)
 *     * Duty Hours      (window.LSODutyHours.setSemester)
 *
 * Rules, exactly as requested:
 *   1. AUTOMATIC BY DEFAULT. When the Administrator enters the 1st or 2nd
 *      Semester in Semester Management, Attendance and Duty Hours switch to the
 *      same semester by themselves.
 *   2. MANUAL OVERRIDE IS ALLOWED. Pressing 1st / 2nd Semester inside Attendance
 *      or Duty Hours still works, and is remembered for that module alone.
 *   3. RETURNING TO AUTOMATIC. Each module shows a "Follow global semester"
 *      control that clears the override and re-syncs immediately.
 *   4. NOTHING IS EVER WRITTEN. This file only changes which semester is being
 *      VIEWED and SELECTED. It never creates, edits, copies or deletes a record,
 *      so it cannot overwrite or overlap any data.
 * ==========================================================================*/
(function () {
  'use strict';

  var SEMESTERS = ['First Semester', 'Second Semester'];
  var OVERRIDE_KEY = 'lso_semester_view_mode_v97';
  var MODULES = ['attendance', 'duty'];

  /* ------------------------------- helpers ------------------------------- */
  function el(id) { return document.getElementById(id); }
  function toast(message, isError) {
    try {
      if (window.LSOApp && window.LSOApp.showToast) window.LSOApp.showToast(message, !!isError);
    } catch (e) { /* toast is cosmetic */ }
  }
  function normalizeSemester(value) {
    return SEMESTERS.indexOf(value) >= 0 ? value : 'First Semester';
  }
  function readMode() {
    var base = { attendance: { mode: 'auto', value: '' }, duty: { mode: 'auto', value: '' } };
    try {
      var raw = window.localStorage.getItem(OVERRIDE_KEY);
      if (!raw) return base;
      var parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') return base;
      MODULES.forEach(function (name) {
        var entry = parsed[name];
        if (!entry || typeof entry !== 'object') return;
        base[name] = {
          mode: entry.mode === 'manual' ? 'manual' : 'auto',
          value: SEMESTERS.indexOf(entry.value) >= 0 ? entry.value : ''
        };
      });
      return base;
    } catch (e) {
      return base;
    }
  }
  function writeMode(mode) {
    try { window.localStorage.setItem(OVERRIDE_KEY, JSON.stringify(mode)); }
    catch (e) { /* private mode: the setting simply will not persist */ }
  }

  var viewMode = readMode();
  var lastAppliedKey = '';

  /* --------------------- the global active semester --------------------- */
  function globalActive() {
    try {
      var active = window.LSOSemester && window.LSOSemester.getActive ? window.LSOSemester.getActive() : null;
      if (!active) return null;
      return {
        academicYear: active.academic_year || active.academicYear || '',
        semester: Number(active.semester) || 1,
        label: normalizeSemester(active.label || (Number(active.semester) === 2 ? 'Second Semester' : 'First Semester')),
        key: active.key || ''
      };
    } catch (e) {
      return null;
    }
  }

  /* ------------------------- apply to each module ------------------------ */
  function applyAttendance(label) {
    try {
      if (window.LSOOperations && window.LSOOperations.setAttendanceSemester) {
        window.LSOOperations.setAttendanceSemester(label);
      } else {
        window.LSOAttendanceSemester = label;
        window.dispatchEvent(new CustomEvent('lso:attendance-semester-changed', { detail: { semester: label } }));
      }
      // Keep the on-screen toggle and label honest.
      var labelNode = el('attendanceSemesterLabel');
      if (labelNode) labelNode.textContent = label;
      var buttons = document.querySelectorAll('[data-attendance-semester]');
      Array.prototype.forEach.call(buttons, function (button) {
        var isActive = button.getAttribute('data-attendance-semester') === label;
        if (button.classList) button.classList.toggle('active', isActive);
      });
      return true;
    } catch (e) {
      return false;
    }
  }

  function applyDuty(label) {
    try {
      if (window.LSODutyHours && window.LSODutyHours.setSemester) {
        // V99: fromGlobal marks this as the account FOLLOWING the Administrator's
        // global semester. That is always permitted, even for accounts that may
        // not change the semester by hand.
        window.LSODutyHours.setSemester(label, { fromGlobal: true });
        return true;
      }
      return false;
    } catch (e) {
      return false;
    }
  }

  function currentModuleSemester(name) {
    try {
      if (name === 'attendance') {
        return normalizeSemester(
          (window.LSOOperations && window.LSOOperations.getAttendanceSemester && window.LSOOperations.getAttendanceSemester()) ||
          window.LSOAttendanceSemester
        );
      }
      if (name === 'duty') {
        return normalizeSemester(window.LSODutyHours && window.LSODutyHours.getActiveSemester && window.LSODutyHours.getActiveSemester());
      }
    } catch (e) { /* fall through */ }
    return 'First Semester';
  }

  /* ------------------------------ rendering ------------------------------ */
  var STYLE_ID = 'lso-semester-sync-style';
  function ensureStyle() {
    if (el(STYLE_ID)) return;
    var style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = [
      '.lso-sem-sync{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:8px;font-size:12.5px;color:#4a5a53}',
      '.lso-sem-sync .lso-sem-sync-dot{width:8px;height:8px;border-radius:50%;background:#126443;flex:0 0 auto}',
      '.lso-sem-sync.manual .lso-sem-sync-dot{background:#b45309}',
      '.lso-sem-sync strong{color:#17211d}',
      '.lso-sem-sync button{border:1px solid #cdd8d2;background:#fff;color:#17211d;border-radius:8px;padding:3px 9px;font-size:12px;cursor:pointer;font-family:inherit}',
      '.lso-sem-sync button:hover{background:#eef3f0}',
      /* V99: a semester switch this account may not change */
      '.semester-toggle.lso-semester-locked{opacity:.55;pointer-events:none}',
      '.semester-toggle.lso-semester-locked .segment-button{cursor:not-allowed}',
      '.lso-semester-locked-note{margin-top:6px;font-size:12px;color:#8a5a12;font-weight:600}',
      /* V100: Cancel action in Duty Request Status */
      '.duty-session-cancel-actions{display:flex;align-items:center;gap:12px;flex-wrap:wrap;margin-top:12px;padding-top:12px;border-top:1px solid #e3e9e6}',
      '.duty-session-cancel-actions small{color:#66766f;font-size:12px;flex:1 1 220px}',
      '.duty-cancel-button{flex:0 0 auto}',
      '.duty-cancel-note{margin-top:12px;padding-top:10px;border-top:1px solid #e3e9e6;color:#8a5a12;font-size:12.5px;font-weight:600}'
    ].join('');
    document.head.appendChild(style);
  }

  function renderStatus(name) {
    ensureStyle();
    var host = name === 'attendance' ? el('attendanceSemesterToggle') : el('dutySemesterToggle');
    if (!host || !host.parentNode) return;
    var id = 'lsoSemSyncStatus-' + name;
    var node = el(id);
    if (!node) {
      node = document.createElement('div');
      node.id = id;
      node.className = 'lso-sem-sync';
      host.parentNode.insertBefore(node, host.nextSibling);
    }
    var active = globalActive();
    var mode = viewMode[name];
    var shown = currentModuleSemester(name);
    var globalLabel = active ? active.label : '';

    if (!active) {
      node.className = 'lso-sem-sync';
      node.innerHTML = '<span class="lso-sem-sync-dot"></span><span>Global semester not loaded yet — showing <strong>' + shown + '</strong>.</span>';
      return;
    }

    if (mode.mode === 'manual' && mode.value) {
      node.className = 'lso-sem-sync manual';
      node.innerHTML = '<span class="lso-sem-sync-dot"></span>' +
        '<span>Manual view: <strong>' + shown + '</strong> — the organisation is in <strong>' + globalLabel + '</strong>.</span>' +
        '<button type="button" data-sem-follow="' + name + '">Follow global semester</button>';
    } else if (!canOverrideSemester()) {
      // V99: an account that may not override the semester is told plainly, and
      // is not offered a control it is not allowed to use.
      node.className = 'lso-sem-sync';
      node.innerHTML = '<span class="lso-sem-sync-dot"></span>' +
        '<span>Set by the Administrator for all accounts: <strong>' + globalLabel + '</strong>. Ask the Administrator for permission to view a different semester.</span>';
    } else {
      node.className = 'lso-sem-sync';
      node.innerHTML = '<span class="lso-sem-sync-dot"></span>' +
        '<span>Automatic — following the global semester: <strong>' + globalLabel + '</strong>.</span>' +
        '<button type="button" data-sem-follow="' + name + '" data-sem-now="1">Change manually</button>';
    }

    var button = node.querySelector('[data-sem-follow]');
    if (button) {
      button.addEventListener('click', function () {
        if (button.getAttribute('data-sem-now') === '1') {
          // Switch this module to manual mode, starting from what is on screen.
          setManual(name, currentModuleSemester(name));
          toast('Manual semester view is on for ' + (name === 'duty' ? 'Duty Hours' : 'Attendance') + '. It will no longer follow Semester Management.');
        } else {
          followGlobal(name);
        }
      });
    }
  }

  function renderAllStatuses() {
    MODULES.forEach(renderStatus);
    // V99: keep the Attendance switch's locked state in step as well. (Duty
    // Hours maintains its own through LSODutyHours.syncSemesterTogglePermission.)
    try {
      if (window.LSODutyHours && window.LSODutyHours.syncSemesterTogglePermission) window.LSODutyHours.syncSemesterTogglePermission();
    } catch (e) { /* cosmetic */ }
    try {
      if (typeof window.__lsoSyncAttendanceSemesterPermission === 'function') window.__lsoSyncAttendanceSemesterPermission();
    } catch (e) { /* cosmetic */ }
  }

  /* --------------------------- public behaviour -------------------------- */
  // V99: only an account holding 'overrideSemesterView' may hold a manual view.
  function canOverrideSemester() {
    try {
      var account = (window.LSOAuth && window.LSOAuth.getActiveAccount && window.LSOAuth.getActiveAccount()) || window.LSOCurrentAccount || null;
      if (!account) return false;
      if (account.role === 'Administrator') return true;
      if (window.LSORoleAccess && window.LSORoleAccess.can) return window.LSORoleAccess.can('overrideSemesterView', account);
      return false;
    } catch (e) {
      return false;
    }
  }

  function setManual(name, value) {
    if (MODULES.indexOf(name) < 0) return false;
    // V99: without the Administrator's permission the account cannot hold its own
    // semester. It stays on automatic and follows Semester Management.
    if (!canOverrideSemester()) {
      viewMode[name] = { mode: 'auto', value: '' };
      writeMode(viewMode);
      renderStatus(name);
      return false;
    }
    viewMode[name] = { mode: 'manual', value: normalizeSemester(value) };
    writeMode(viewMode);
    renderStatus(name);
    return true;
  }

  function followGlobal(name) {
    if (MODULES.indexOf(name) < 0) return false;
    viewMode[name] = { mode: 'auto', value: '' };
    writeMode(viewMode);
    var active = globalActive();
    if (active) {
      if (name === 'attendance') applyAttendance(active.label);
      else applyDuty(active.label);
      lastAppliedKey = active.key;
    }
    renderStatus(name);
    toast((name === 'duty' ? 'Duty Hours' : 'Attendance') + ' now follows the global semester again.');
    return true;
  }

  // Push the global semester into every module that is still on automatic.
  function applyGlobal(options) {
    var opts = options || {};
    var active = globalActive();
    if (!active) return false;
    var changed = false;
    MODULES.forEach(function (name) {
      if (viewMode[name].mode === 'manual' && viewMode[name].value) return;
      if (currentModuleSemester(name) === active.label && !opts.force) return;
      var ok = name === 'attendance' ? applyAttendance(active.label) : applyDuty(active.label);
      changed = changed || ok;
    });
    lastAppliedKey = active.key;
    renderAllStatuses();
    return changed;
  }

  /* ------------------- detect a manual click by the user ------------------- */
  function wireManualDetection() {
    // Attendance: its own 1st / 2nd Semester buttons.
    var attendanceToggle = el('attendanceSemesterToggle');
    if (attendanceToggle && !attendanceToggle.__lsoSemSyncWired) {
      attendanceToggle.__lsoSemSyncWired = true;
      attendanceToggle.addEventListener('click', function (event) {
        var button = event.target && event.target.closest ? event.target.closest('[data-attendance-semester]') : null;
        if (!button) return;
        // Let the module apply its own change first, then record the override.
        setTimeout(function () {
          var chosen = normalizeSemester(button.getAttribute('data-attendance-semester'));
          var active = globalActive();
          if (active && chosen === active.label && viewMode.attendance.mode !== 'manual') { renderStatus('attendance'); return; }
          setManual('attendance', chosen);
        }, 0);
      }, true);
    }

    // Duty Hours: its own 1st / 2nd Semester buttons.
    var dutyToggle = el('dutySemesterToggle');
    if (dutyToggle && !dutyToggle.__lsoSemSyncWired) {
      dutyToggle.__lsoSemSyncWired = true;
      dutyToggle.addEventListener('click', function (event) {
        var button = event.target && event.target.closest ? event.target.closest('[data-duty-semester]') : null;
        if (!button) return;
        setTimeout(function () {
          var chosen = normalizeSemester(button.getAttribute('data-duty-semester'));
          var active = globalActive();
          if (active && chosen === active.label && viewMode.duty.mode !== 'manual') { renderStatus('duty'); return; }
          setManual('duty', chosen);
        }, 0);
      }, true);
    }
  }

  /* -------------------------------- events -------------------------------- */
  // V97: after a semester switch, every module must re-draw from the semester the
  // database is now in. Without this the panels kept painting the previous
  // semester's attendance, duty hours and monthly report from what they had
  // already drawn on screen.
  function redrawModules() {
    try {
      if (window.LSODutyHours) {
        if (window.LSODutyHours.refreshFromServer) window.LSODutyHours.refreshFromServer();
        else if (window.LSODutyHours.refresh) window.LSODutyHours.refresh();
      }
    } catch (e) { /* a redraw failure must never break the switch */ }
    try {
      if (window.LSOOperations && window.LSOOperations.refreshAll) window.LSOOperations.refreshAll({ force: true });
    } catch (e) { /* optional */ }
    try {
      window.LSORenderCompatibility && window.LSORenderCompatibility.refreshAttendance && window.LSORenderCompatibility.refreshAttendance();
    } catch (e) { /* optional */ }
    try {
      if (window.LSOMonthlyReport && window.LSOMonthlyReport.refresh) window.LSOMonthlyReport.refresh();
    } catch (e) { /* optional */ }
    try {
      if (window.LSOEnterprise && window.LSOEnterprise.renderDutyEnhancements) window.LSOEnterprise.renderDutyEnhancements();
    } catch (e) { /* optional */ }
    // Nudge the generic compatibility layer as a last resort.
    try { if (typeof window.renderAll === 'function') window.renderAll(); } catch (e) { /* optional */ }
  }

  function onSemesterChanged() {
    // The global semester changed. Automatic modules must follow immediately.
    viewMode = readMode();
    var active = globalActive();
    if (!active) { renderAllStatuses(); return; }
    var changed = applyGlobal({ force: true });
    redrawModules();
    renderAllStatuses();
    if (changed) {
      toast('Attendance and Duty Hours now show ' + active.label + ' (A.Y. ' + active.academicYear + ').');
    }
  }

  window.addEventListener('lso:semester-changed', function () { setTimeout(onSemesterChanged, 60); });
  window.addEventListener('lso:active-semester-loaded', function () { setTimeout(function () { applyGlobal({}); renderAllStatuses(); }, 60); });
  window.addEventListener('lso:attendance-semester-changed', function () { setTimeout(function () { renderStatus('attendance'); }, 0); });
  window.addEventListener('lso:cloud-loaded', function () {
    setTimeout(function () { wireManualDetection(); applyGlobal({}); renderAllStatuses(); }, 250);
  });

  // The module panels are rendered lazily, so keep the controls present.
  var wireTimer = window.setInterval(function () {
    wireManualDetection();
    renderAllStatuses();
  }, 2000);
  window.setTimeout(function () { window.clearInterval(wireTimer); wireManualDetection(); renderAllStatuses(); }, 120000);

  function boot() {
    wireManualDetection();
    renderAllStatuses();
    // The active semester may already be known by now.
    setTimeout(function () { applyGlobal({}); renderAllStatuses(); }, 400);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true });
  else boot();

  window.LSOSemesterSync = {
    applyGlobal: applyGlobal,
    followGlobal: followGlobal,
    setManual: setManual,
    getState: function () {
      var active = globalActive();
      return {
        global: active,
        attendance: { mode: viewMode.attendance.mode, viewing: currentModuleSemester('attendance') },
        duty: { mode: viewMode.duty.mode, viewing: currentModuleSemester('duty') }
      };
    },
    refresh: function () { wireManualDetection(); renderAllStatuses(); }
  };
})();
