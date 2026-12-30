(() => {
  'use strict';

  const el = (id) => document.getElementById(id);
  const qsa = (selector, root = document) => [...root.querySelectorAll(selector)];
  let observer = null;
  let applying = false;
  let applyFrame = 0;

  const PERMISSION_RELEVANT_SELECTOR = [
    '.nav-item', '.admin-only', '[data-account-action]', '.account-role-select', '.account-member-select',
    '#memberForm', '[data-action="edit"]', '[data-action="delete"]', '#addMemberTop', '#addMemberHero', '#addMemberMembers', '#editRecordButton',
    '#addEventButton', '#createEventOnSelectedDate', '#editEventButton', '#deleteEventButton', '#markAllPresent', '#saveAttendanceButton',
    '#reviewAttendanceMonthButton', '#returnAttendanceMonthToDraftButton', '#finalizeAttendanceMonthButton', '#reopenAttendanceMonthButton', '#saveAttendanceSemesterEndDate', '#finalizeAttendanceSemesterButton', '#reopenAttendanceSemesterButton', '#finalizeAttendanceButton', '#unlockAttendanceButton', '#verifyAttendanceButton', '#unverifyAttendanceButton', '.attendance-status', '.attendance-remarks', '[data-attendance-group]',
    '#contractAdminWorkspace', '#contractReadOnlyNotice', '#contractMakerForm', '[data-monthly-edit]', '[data-monthly-write]',
    '#monthlyReportFinalizeButton', '#monthlyReportReopenButton', '.duty-management-only', '.duty-roster-monitor-panel',
    '.duty-roster-report-actions', '#dutyRecordModeToggle', '#dutyApprovalPanel', '#dutyHoursAdminControls', '[data-duty-delete]',
    '[data-duty-punch-review]', '#dutyCommitmentForm', '#dutyRenderedForm', '#dutyIncentiveForm'
  ].join(',');

  function account() {
    return window.LSOAuth?.getActiveAccount?.() || window.LSOCurrentAccount || null;
  }

  function role() {
    return window.LSORoleAccess?.role?.(account()) || account()?.role || 'Unassigned';
  }

  function can(action) {
    if (isAdmin()) return true;
    return window.LSORoleAccess?.can?.(action, account()) ?? role() === 'Administrator';
  }

  function isAdmin() { return role() === 'Administrator'; }
  function isStaff() { return false; } // V126: Staff Account role removed
  function isMembership() { return role() === 'Membership'; }
  function isSecretary() { return role() === 'General Secretary'; }
  function isTrainee() { return role() === 'Trainee/Probationary'; }

  function notify(action = '', fallback = '') {
    const message = fallback || window.LSORoleAccess?.deniedMessage?.(action) || 'You do not have permission to perform this action.';
    window.LSOApp?.showToast?.(message, true);
  }

  function show(node, visible) {
    if (!node) return;
    // Strict ownership split for state-owned controls (data-state-visibility-owner):
    // the `hidden` class belongs to the state renderer (workspace tab, month
    // workflow), while permissions own only `role-hidden`. + New Activity is
    // state-owned by the workspace tab, which hides it outside the Current
    // Attendance tab — if permissions ever wrote or cleared `hidden` itself, the
    // button would be force-revealed on the Monthly Archive tab as disabled/dead
    // (or clickable while its management panel is hidden). Permissions may
    // always restrict such a control via role-hidden; they never touch hidden.
    const stateOwned = Boolean(node.dataset.stateVisibilityOwner);
    if (!visible) {
      if (!stateOwned) {
        if (!node.classList.contains('hidden')) node.dataset.roleForcedHidden = 'true';
        node.classList.add('hidden');
      }
      node.classList.add('role-hidden');
      node.setAttribute('aria-hidden', 'true');
      node.tabIndex = -1;
      return;
    }
    node.classList.remove('role-hidden');
    if (stateOwned) {
      const hidden = node.classList.contains('hidden');
      node.setAttribute('aria-hidden', hidden ? 'true' : 'false');
      if (hidden) node.tabIndex = -1;
      else node.removeAttribute('tabindex');
      delete node.dataset.roleForcedHidden;
      return;
    }
    // Legacy behavior for non-state-owned controls: permissions fully own their
    // visibility, including revealing controls that start hidden in markup
    // (contract read-only notice, duty approval panel, admin duty controls…).
    node.classList.remove('hidden');
    delete node.dataset.roleForcedHidden;
    node.setAttribute('aria-hidden', 'false');
    node.removeAttribute('tabindex');
  }

  function enable(node, enabled, title = '') {
    if (!node) return;
    node.disabled = !enabled;
    node.setAttribute('aria-disabled', String(!enabled));
    node.classList.toggle('role-readonly-field', !enabled);
    if (!enabled && title) node.title = title;
    else if (node.title === title || enabled) node.removeAttribute('title');
  }

  function ensureBanner() {
    let banner = el('roleAccessBanner');
    if (!banner) {
      banner = document.createElement('section');
      banner.id = 'roleAccessBanner';
      banner.className = 'staff-readonly-banner hidden';
      banner.setAttribute('role', 'status');
      document.querySelector('.topbar')?.insertAdjacentElement('afterend', banner);
    }
    if (isAdmin() || isTrainee()) {
      banner.classList.add('hidden');
      return;
    }
    const assignedViews = window.LSORoleAccess?.viewsForRole?.(account()) || [];
    const content = [
      `${role()} Access`,
      `${assignedViews.length} module${assignedViews.length === 1 ? '' : 's'} assigned by the Administrator. Permissions can be changed from System Administration → Role & Permission Center.`
    ];
    banner.innerHTML = `<span class="staff-readonly-icon" aria-hidden="true">◉</span><div><strong>${content[0]}</strong><p>${content[1]}</p></div>`;
    banner.classList.remove('hidden');
  }

  function applyNavigation() {
    qsa('.nav-item').forEach((node) => {
      const allowed = window.LSORoleAccess?.canAccessView?.(node.dataset.view, account()) ?? true;
      node.classList.toggle('role-hidden', !allowed);
      node.setAttribute('aria-hidden', String(!allowed));
      node.tabIndex = allowed ? 0 : -1;
    });
  }

  function applyMemberControls(root) {
    const allowed = can('manageMembers');
    ['addMemberTop', 'addMemberHero', 'addMemberMembers', 'editRecordButton'].forEach((id) => show(el(id), allowed));
    qsa('[data-action="edit"], [data-action="delete"]', root).forEach((node) => show(node, allowed));
    qsa('#memberForm input, #memberForm select, #memberForm textarea, #memberForm button[type="submit"]', root).forEach((node) => enable(node, allowed, 'This role is not assigned to perform this action.'));
  }

  function attendanceGroupAllowed() {
    const group = window.LSOOperations?.getAttendanceGroup?.() || window.LSOAttendanceGroup || 'Official Members';
    return window.LSORoleAccess?.canUseAttendanceGroup?.(group, account()) ?? true;
  }

  function applyWorkflowPermission(node, permitted) {
    if (!node) return;
    const stateOwned = Boolean(node.dataset.stateVisibilityOwner);
    if (!permitted) {
      if (!node.classList.contains('hidden')) node.dataset.roleForcedHidden = 'true';
      node.classList.add('hidden', 'role-hidden');
      node.setAttribute('aria-hidden', 'true');
      node.tabIndex = -1;
      return;
    }
    node.classList.remove('role-hidden');
    // Stateful workflow controls remain owned by Attendance/Monthly Report renderers.
    // Permission refreshes must never reveal Finalize/Reopen at the wrong stage.
    node.setAttribute('aria-hidden', node.classList.contains('hidden') ? 'true' : 'false');
    if (node.dataset.roleForcedHidden === 'true') {
      if (!stateOwned) node.classList.remove('hidden');
      delete node.dataset.roleForcedHidden;
    }
    node.removeAttribute('tabindex');
  }

  function applyAttendanceControls(root) {
    const manageEvents = can('manageEvents');
    const saveDraft = can('saveDraftAttendance') && attendanceGroupAllowed();
    show(el('addEventButton'), manageEvents);
    show(el('createEventOnSelectedDate'), manageEvents);
    show(el('editEventButton'), manageEvents);
    show(el('deleteEventButton'), can('deleteEvents'));
    show(el('markAllPresent'), saveDraft);
    show(el('saveAttendanceButton'), saveDraft);
    applyWorkflowPermission(el('reviewAttendanceMonthButton'), can('finalizeAttendance'));
    applyWorkflowPermission(el('finalizeAttendanceMonthButton'), can('finalizeAttendance'));
    applyWorkflowPermission(el('saveAttendanceSemesterEndDate'), can('finalizeAttendance'));
    applyWorkflowPermission(el('finalizeAttendanceSemesterButton'), can('finalizeAttendance'));
    applyWorkflowPermission(el('returnAttendanceMonthToDraftButton'), can('unlockAttendance'));
    applyWorkflowPermission(el('reopenAttendanceMonthButton'), can('unlockAttendance'));
    applyWorkflowPermission(el('reopenAttendanceSemesterButton'), can('unlockAttendance'));
    applyWorkflowPermission(el('finalizeAttendanceButton'), can('finalizeAttendance'));
    applyWorkflowPermission(el('unlockAttendanceButton'), can('unlockAttendance'));
    applyWorkflowPermission(el('verifyAttendanceButton'), saveDraft);
    applyWorkflowPermission(el('unverifyAttendanceButton'), can('unlockAttendance'));
    qsa('.attendance-status, .attendance-remarks', root).forEach((node) => {
      const finalized = node.classList.contains('attendance-locked-control');
      enable(node, saveDraft && !finalized, finalized ? 'Finalized attendance is locked.' : 'This role cannot edit the selected attendance roster.');
    });
    qsa('[data-attendance-group]', root).forEach((node) => {
      const allowed = window.LSORoleAccess?.canUseAttendanceGroup?.(node.dataset.attendanceGroup, account()) ?? true;
      show(node, allowed);
    });
  }

  function applyContractControls(root) {
    const allowed = can('generateContract');
    show(el('contractAdminWorkspace'), allowed);
    show(el('contractReadOnlyNotice'), !allowed);
    if (el('contractReadOnlyNotice')) {
      el('contractReadOnlyNotice').querySelector('h3').textContent = allowed ? '' : 'Contract access not assigned';
      el('contractReadOnlyNotice').querySelector('p').textContent = 'Your current role profile does not include contract generation. An Administrator can assign this operational permission from Role & Permission Center.';
    }
    qsa('#contractMakerForm input, #contractMakerForm textarea, #contractMakerForm button', root).forEach((node) => enable(node, allowed, 'This role is not assigned to perform this action.'));
  }

  function applyMonthlyControls(root) {
    const allowed = can('editMonthlyReport');
    qsa('[data-monthly-edit], [data-monthly-write]', root).forEach((node) => {
      if (node.matches('button')) show(node, allowed);
      else enable(node, allowed, 'This role is not assigned to perform this action.');
    });
    applyWorkflowPermission(el('monthlyReportFinalizeButton'), can('finalizeMonthlyReport'));
    applyWorkflowPermission(el('monthlyReportReopenButton'), can('reopenMonthlyReport'));
  }

  function applyDutyControls(root) {
    const manage = can('manageDutyHours');
    const review = can('reviewDutyPunches');
    qsa('.duty-management-only', root).forEach((node) => show(node, manage));
    qsa('.duty-roster-monitor-panel', root).forEach((node) => show(node, manage || review));
    qsa('.duty-roster-report-actions', root).forEach((node) => show(node, manage));
    show(el('dutyRecordModeToggle'), manage);
    show(el('dutyApprovalPanel'), review);
    show(el('dutyHoursAdminControls'), manage);
    qsa('[data-duty-delete]', root).forEach((node) => show(node, manage));
    qsa('#dutyCommitmentForm input, #dutyCommitmentForm select, #dutyCommitmentForm button, #dutyRenderedForm input, #dutyRenderedForm select, #dutyRenderedForm button, #dutyIncentiveForm input, #dutyIncentiveForm select, #dutyIncentiveForm button', root)
      .forEach((node) => enable(node, manage, 'This role is not assigned to perform this action.'));
    qsa('[data-duty-punch-review]', root).forEach((node) => enable(node, review, 'This role is not assigned to perform this action.'));
  }

  function applyAdministratorControls(root) {
    const administrator = isAdmin();
    qsa('.admin-only', root).forEach((node) => {
      const stateOwned = Boolean(node.dataset.stateVisibilityOwner);
      if (!administrator) {
        if (!node.classList.contains('hidden')) node.dataset.roleForcedHidden = 'true';
        node.classList.add('hidden', 'role-hidden');
        node.setAttribute('aria-hidden', 'true');
        node.tabIndex = -1;
        return;
      }

      // Role access and workflow state are separate concerns. Stateful controls such as
      // Finalize/Reopen must remain under their module renderer; otherwise permission
      // refreshes temporarily reveal both buttons and cause visible state flicker.
      node.classList.remove('role-hidden');
      node.setAttribute('aria-hidden', node.classList.contains('hidden') ? 'true' : 'false');
      node.removeAttribute('tabindex');
      if (!stateOwned) node.classList.remove('hidden');
      delete node.dataset.roleForcedHidden;
    });
    qsa('.account-role-select, .account-member-select, [data-account-action]', root).forEach((node) => enable(node, administrator, 'Administrator access is required.'));
    ['addInstrumentButton', 'saveSystemSettings', 'clearActivityLog', 'clearDatabase', 'applyTimelineDefaults'].forEach((id) => show(el(id), isAdmin()));
    ['restoreCompleteSystem', 'csvImport', 'jsonRestore'].forEach((id) => {
      const input = el(id);
      if (!input) return;
      const wrapper = input.closest('label, .field, .data-action-card') || input;
      show(wrapper, isAdmin());
    });
  }

  function scheduleApply() {
    if (applyFrame) return;
    applyFrame = window.requestAnimationFrame(() => {
      applyFrame = 0;
      apply(document);
    });
  }

  function mutationNeedsApply(mutation) {
    const nodes = [...mutation.addedNodes].filter((node) => node.nodeType === Node.ELEMENT_NODE);
    if (!nodes.length) return false;
    return nodes.some((node) => {
      const element = /** @type {Element} */ (node);
      if (element.closest?.('#rolePermissionEditor, .permission-matrix-wrap')) return false;
      return element.matches?.(PERMISSION_RELEVANT_SELECTOR) || Boolean(element.querySelector?.(PERMISSION_RELEVANT_SELECTOR));
    });
  }

  function apply(root = document) {
    if (applying) return;
    applying = true;
    try {
      document.body.dataset.accountRole = role();
      document.body.classList.toggle('staff-readonly-mode', isStaff() && !['manageMembers','generateContract','editMonthlyReport','finalizeMonthlyReport','reopenMonthlyReport','manageEvents','deleteEvents','saveDraftAttendance','finalizeAttendance','unlockAttendance','reviewDutyPunches','manageDutyHours','manageDutyRequirements','certifyDutyHours','writeActivityLog'].some((action) => can(action)));
      document.body.classList.toggle('membership-role-mode', isMembership());
      document.body.classList.toggle('secretary-role-mode', isSecretary());
      ensureBanner();
      applyNavigation();
      applyAdministratorControls(root);
      applyMemberControls(root);
      applyAttendanceControls(root);
      applyContractControls(root);
      applyMonthlyControls(root);
      applyDutyControls(root);
    } finally {
      applying = false;
    }
  }

  const actionForTarget = (target) => {
    if (!target?.closest) return '';
    if (target.closest('[data-account-action], .account-role-select, .account-member-select')) return 'manageAccounts';
    if (target.closest('#addMemberTop, #addMemberHero, #addMemberMembers, #editRecordButton, [data-action="edit"], [data-action="delete"], #memberForm')) return 'manageMembers';
    if (target.closest('#addEventButton, #createEventOnSelectedDate, #editEventButton, #eventForm')) return 'manageEvents';
    if (target.closest('#deleteEventButton')) return 'deleteEvents';
    if (target.closest('#markAllPresent, #saveAttendanceButton, .attendance-status, .attendance-remarks, #verifyAttendanceButton')) return 'saveDraftAttendance';
    if (target.closest('#reviewAttendanceMonthButton, #finalizeAttendanceMonthButton, #saveAttendanceSemesterEndDate, #finalizeAttendanceSemesterButton, #finalizeAttendanceButton')) return 'finalizeAttendance';
    if (target.closest('#returnAttendanceMonthToDraftButton, #reopenAttendanceMonthButton, #reopenAttendanceSemesterButton, #unlockAttendanceButton, #unverifyAttendanceButton, [data-attendance-archive-delete]')) return 'unlockAttendance';
    if (target.closest('#contractMakerForm, #previewContractButton, #downloadContractButton, #resetContractButton')) return 'generateContract';
    if (target.closest('#monthlyReportFinalizeButton')) return 'finalizeMonthlyReport';
    if (target.closest('#monthlyReportReopenButton')) return 'reopenMonthlyReport';
    if (target.closest('[data-monthly-edit], [data-monthly-write]')) return 'editMonthlyReport';
    if (target.closest('[data-duty-punch-review]')) return 'reviewDutyPunches';
    if (target.closest('#applyDefaultDutyRequirements')) return 'manageDutyRequirements';
    if (target.closest('#printDutyCertification')) return 'certifyDutyHours';
    if (target.closest('#dutyCommitmentForm, #dutyRenderedForm, #dutyIncentiveForm, [data-duty-delete]')) return 'manageDutyHours';
    return '';
  };

  function blockIfDenied(event) {
    const action = actionForTarget(event.target);
    if (!action) return;
    if (can(action) && (action !== 'saveDraftAttendance' || attendanceGroupAllowed())) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    notify(action === 'saveDraftAttendance' && !attendanceGroupAllowed() ? 'attendanceGroup' : action);
  }

  document.addEventListener('click', blockIfDenied, true);
  document.addEventListener('submit', blockIfDenied, true);
  document.addEventListener('change', blockIfDenied, true);

  ['lso:auth-changed', 'lso:permissions-changed', 'lso:attendance-group-changed', 'lso:attendance-governance-changed']
    .forEach((name) => window.addEventListener(name, () => window.LSORuntimeStability?.schedule?.('permissions-apply', scheduleApply, 70)));
  window.addEventListener('lso:permission-denied', (event) => notify('', event.detail?.message));

  function initialize() {
    apply(document);
    if (window.MutationObserver) {
      observer = new MutationObserver((mutations) => {
        if (applying) return;
        if (mutations.some(mutationNeedsApply)) scheduleApply();
      });
      observer.observe(document.body, { childList: true, subtree: true });
    }
  }

  window.LSOPermissions = {
    isAdmin,
    isStaff,
    isMembership,
    isSecretary,
    isTrainee,
    can,
    canModify: (area = 'manageMembers') => can(area),
    apply: () => apply(document),
    require(action, message = '') {
      if (can(action)) return true;
      notify(action, message);
      return false;
    },
    requireAdmin(message = 'Administrator access is required.') {
      if (isAdmin()) return true;
      notify('', message);
      return false;
    }
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initialize, { once: true });
  else initialize();
})();
