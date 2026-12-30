(() => {
  'use strict';

  const core = window.LSOSystemCore || {};
  const ROLES = core.ROLES || Object.freeze({
    ADMIN: 'Administrator', MEMBERSHIP: 'Membership', SECRETARY: 'General Secretary', TRAINEE: 'Trainee/Probationary'
  });
  // V126: the Staff Account role was removed. Unknown roles resolve to this value,
  // which has no permissions in any table.
  const UNASSIGNED_ROLE = 'Unassigned';
  const clone = (value) => JSON.parse(JSON.stringify(value || {}));
  const defaults = clone(core.PERMISSIONS || { views: {}, actions: {}, columns: {}, attendanceGroups: {} });
  const defaultLandings = Object.fromEntries(Object.values(ROLES).map((roleName) => [roleName, defaults.views?.[roleName]?.[0] || 'dashboardView']));
  const ASSIGNABLE_VIEWS = new Set(['dashboardView','membersView','contractView','interviewView','monthlyReportView','attendanceView','dutyHoursView','ownAttendanceView']);
  // Identity-bound self-service modules may only be granted to the role they
  // belong to. My Attendance shows a member their own attendance record, so it
  // is restricted to Trainee/Probationary exactly like the selfDutyPunch action.
  // This mirrors the server guard in LSO_SELF_ATTENDANCE_MONITORING_V84.sql.
  const ROLE_RESTRICTED_VIEWS = { ownAttendanceView: new Set(['Trainee/Probationary']) };
  const PROTECTED_ACTIONS = new Set(['manageAccounts','manageSettings','manageInventory','manageData','manageRecovery','viewSystemHealth']);
  const ATTENDANCE_GROUPS = new Set(['Official Members','Trainee Members','Probationary Members']);

  let manifest = clone(defaults);
  let landingViews = { ...defaultLandings };
  let serverPayload = null;
  let refreshTimer = null;
  let refreshing = false;

  function currentAccount() {
    return window.LSOAuth?.getActiveAccount?.() || window.LSOCurrentAccount || null;
  }

  function role(account = currentAccount()) {
    const value = account?.role;
    return Object.values(ROLES).includes(value) ? value : UNASSIGNED_ROLE;
  }

  function normalizeList(value) {
    return [...new Set((Array.isArray(value) ? value : []).map((item) => String(item || '').trim()).filter(Boolean))];
  }

  function viewAllowedForRole(viewId, roleName) {
    const restricted = ROLE_RESTRICTED_VIEWS[String(viewId || '')];
    return !restricted || restricted.has(roleName);
  }

  // Shared-state write permission is derived from the operational actions selected by
  // the Administrator. It must NOT depend on hard-coded role defaults: any configurable
  // role can be granted an operational action, so that same role must receive the write
  // column required by that action. This mirrors the V82 Supabase migration exactly.
  function deriveColumnsFromActions(actions = []) {
    const selected = new Set(normalizeList(actions));
    const columns = [];
    const add = (...items) => items.forEach((item) => { if (item && !columns.includes(item)) columns.push(item); });
    if (selected.has('manageMembers') || selected.has('generateContract')) add('members');
    if (selected.has('manageEvents') || selected.has('deleteEvents')) add('events');
    if (selected.has('saveDraftAttendance') || selected.has('finalizeAttendance') || selected.has('unlockAttendance') || selected.has('deleteEvents')) add('attendance');
    if (selected.has('finalizeAttendance') || selected.has('unlockAttendance')) add('settings');
    if (selected.has('manageDutyHours') || selected.has('manageDutyRequirements')) add('duty_hours');
    if (selected.has('editMonthlyReport') || selected.has('finalizeMonthlyReport') || selected.has('reopenMonthlyReport')) add('monthly_reports', 'monthly_reports_compat', 'settings');
    if (selected.has('writeActivityLog')) add('activity_log');
    return columns;
  }

  function resetRuntime({ emit = true } = {}) {
    manifest = clone(defaults);
    landingViews = { ...defaultLandings };
    serverPayload = null;
    if (emit) dispatchChange('defaults');
  }

  function roleRows(payload) {
    return Array.isArray(payload?.roles) ? payload.roles : [];
  }

  // Safety net for rows that a legitimate save can never produce. The base+master
  // installer defect (commit 4809154) deleted non-admin view rows and skipped
  // lso_apply_default_role_configuration() on existing profiles, so the permission
  // center kept returning a row for the role with none of its view/action/group
  // entries. Applying that row wipes the role's packaged defaults and locks every
  // officer out of creating activities, saving attendance, and writing records.
  // Both the permission-center UI and lso_save_role_permissions require non-empty
  // views and attendanceGroups, and a deliberately view-only role still carries
  // its group assignments — so an empty views list, or an empty actions+groups
  // pair, can only mean "never configured". Such rows are skipped and the
  // packaged defaults stay in force for that role until an Administrator
  // re-saves it from Role & Permission Center (which repairs the server row).
  function isUnconfiguredRoleRow(row) {
    // V126: the server marks a deliberately reset or configured role explicitly.
    // Such a row is authoritative even when it has no modules.
    if (row?.configured === true) return false;
    const views = normalizeList(row?.views);
    const actions = normalizeList(row?.actions);
    const groups = normalizeList(row?.attendanceGroups);
    return views.length === 0 || (actions.length === 0 && groups.length === 0);
  }

  function applyServerPayload(payload, { emit = true } = {}) {
    if (!payload || typeof payload !== 'object' || !roleRows(payload).length) {
      resetRuntime({ emit });
      return false;
    }

    const next = clone(defaults);
    const nextLanding = { ...defaultLandings };
    const actionKeys = Object.keys(next.actions || {});

    roleRows(payload).forEach((row) => {
      const roleName = String(row?.roleName || row?.role || '');
      if (!Object.values(ROLES).includes(roleName) || roleName === ROLES.ADMIN) return;
      // Never let an unconfigured (installer-damaged) row wipe packaged defaults.
      if (isUnconfiguredRoleRow(row)) return;

      next.views[roleName] = normalizeList(row.views).filter((viewId) => ASSIGNABLE_VIEWS.has(viewId) && viewAllowedForRole(viewId, roleName) && Boolean(document.getElementById(viewId)));
      next.attendanceGroups[roleName] = normalizeList(row.attendanceGroups).filter((group) => ATTENDANCE_GROUPS.has(group));
      actionKeys.forEach((action) => {
        next.actions[action] = normalizeList(next.actions[action]).filter((item) => item !== roleName);
      });
      const roleActions = normalizeList(row.actions).filter((action) =>
        actionKeys.includes(action) &&
        !PROTECTED_ACTIONS.has(action) &&
        (action !== 'selfDutyPunch' || roleName === ROLES.TRAINEE)
      );
      roleActions.forEach((action) => {
        next.actions[action] = normalizeList([...(next.actions[action] || []), roleName]);
      });

      // IMPORTANT: write columns are an internal consequence of operational permissions,
      // not a role-name entitlement. V81 fell back to each role's packaged column list
      // when older Supabase responses omitted `columns`; this fixed Membership defaults
      // but still broke custom grants to General Secretary or Trainee.
      // Derive the exact required columns from the saved actions for EVERY configurable
      // role. This also rejects stale/over-broad server column rows after a permission is
      // revoked, keeping the browser and Supabase enforcement model aligned.
      next.columns[roleName] = deriveColumnsFromActions(roleActions);

      const preferred = String(row.landingView || '');
      nextLanding[roleName] = next.views[roleName].includes(preferred)
        ? preferred
        : (next.views[roleName][0] || defaultLandings[roleName] || 'dashboardView');
    });

    // Administrator permissions are deliberately immutable to prevent lockout.
    next.views[ROLES.ADMIN] = clone(defaults.views?.[ROLES.ADMIN] || []);
    next.columns[ROLES.ADMIN] = clone(defaults.columns?.[ROLES.ADMIN] || []);
    next.attendanceGroups[ROLES.ADMIN] = clone(defaults.attendanceGroups?.[ROLES.ADMIN] || []);
    Object.keys(next.actions || {}).forEach((action) => {
      const shouldHave = (defaults.actions?.[action] || []).includes(ROLES.ADMIN);
      next.actions[action] = normalizeList(next.actions[action]).filter((item) => item !== ROLES.ADMIN);
      if (shouldHave) next.actions[action].push(ROLES.ADMIN);
    });
    nextLanding[ROLES.ADMIN] = 'dashboardView';

    manifest = next;
    landingViews = nextLanding;
    serverPayload = clone(payload);
    if (emit) dispatchChange('server');
    return true;
  }

  function dispatchChange(source = 'runtime') {
    window.dispatchEvent(new CustomEvent('lso:permissions-changed', {
      detail: {
        source,
        manifest: clone(manifest),
        landingViews: { ...landingViews },
        payload: clone(serverPayload)
      }
    }));
  }

  // Administrator permissions are immutable in this system. Treat the
  // Administrator as always allowed regardless of what a stale, partial, or
  // older permission payload says, so a bad role row can never lock the
  // Administrator out of creating or editing records.
  function isAdminAccount(account = currentAccount()) {
    return role(account) === ROLES.ADMIN;
  }

  function canAccessView(viewId, account = currentAccount()) {
    const roleName = role(account);
    // Identity-bound modules (My Attendance) stay exclusive to their role even
    // for the Administrator. Everything else is immutable Administrator access.
    if (!viewAllowedForRole(viewId, roleName)) return false;
    if (isAdminAccount(account)) return true;
    return (manifest.views?.[roleName] || []).includes(String(viewId || ''));
  }

  function can(action, account = currentAccount()) {
    if (isAdminAccount(account)) return true;
    return (manifest.actions?.[String(action || '')] || []).includes(role(account));
  }

  function canWriteColumn(column, account = currentAccount()) {
    if (isAdminAccount(account)) return true;
    return (manifest.columns?.[role(account)] || []).includes(String(column || ''));
  }

  function canUseAttendanceGroup(group, account = currentAccount()) {
    if (isAdminAccount(account)) return true;
    return (manifest.attendanceGroups?.[role(account)] || []).includes(String(group || ''));
  }

  function defaultAttendanceGroup(account = currentAccount()) {
    return (manifest.attendanceGroups?.[role(account)] || [])[0] || 'Official Members';
  }

  function defaultView(account = currentAccount()) {
    const roleName = role(account);
    const views = manifest.views?.[roleName] || [];
    const preferred = landingViews[roleName];
    return views.includes(preferred) ? preferred : (views[0] || (roleName === ROLES.TRAINEE ? 'dutyHoursView' : 'dashboardView'));
  }

  function roleDescription(account = currentAccount()) {
    const roleName = role(account);
    if (roleName === ROLES.ADMIN) return 'Administrator • Full Access';
    const count = (manifest.views?.[roleName] || []).length;
    return `${roleName} • ${count} assigned module${count === 1 ? '' : 's'}`;
  }

  function deniedMessage(action = '') {
    const roleName = role();
    const label = roleName || 'This account';
    if (action === 'attendanceGroup') return `${label} is not assigned to the selected Attendance calendar.`;
    return `${label} does not currently have permission to perform this action. Ask an Administrator to review the Role & Permission Center.`;
  }

  async function refreshFromServer({ quiet = true, force = false } = {}) {
    if (refreshing && !force) return false;
    const cloud = window.LSOCloud;
    if (!cloud?.getRolePermissionCenter || !cloud?.getSessionToken?.()) return false;
    refreshing = true;
    try {
      const payload = await cloud.getRolePermissionCenter();
      applyServerPayload(payload);
      return true;
    } catch (error) {
      // Compatibility fallback keeps login usable while the V82 Supabase permission patch is not yet available.
      if (!quiet) window.LSOApp?.showToast?.(error.message || 'Role permissions could not be refreshed.', true);
      console.warn('Role permission center unavailable; using packaged defaults.', error);
      return false;
    } finally {
      refreshing = false;
    }
  }

  function startPolling() {
    stopPolling();
    refreshTimer = window.setInterval(() => {
      // V106: never call the shared database without a valid session token.
      // Calling it while signed out made Supabase raise 42501 'Invalid or expired
      // session.' every minute, forever, for a request that could never succeed.
      if (!document.hidden && window.LSOCurrentAccount && window.LSOCloud?.getSessionToken?.()) {
        refreshFromServer({ quiet: true }).catch(() => undefined);
      }
    }, 60000);
  }

  function stopPolling() {
    if (refreshTimer) clearInterval(refreshTimer);
    refreshTimer = null;
  }

  function reconcileCurrentView() {
    const account = currentAccount();
    if (!account) return;
    window.LSOPermissions?.apply?.();
    const roleLabel = document.getElementById('currentAccountRole');
    if (roleLabel) roleLabel.textContent = roleDescription(account);
    const active = document.querySelector('.view:not(.hidden), .view.active');
    if (active?.id && !canAccessView(active.id, account)) {
      window.LSOApp?.setView?.(defaultView(account));
    }
  }

  window.addEventListener('lso:permissions-changed', () => setTimeout(reconcileCurrentView, 0));
  window.addEventListener('lso:auth-changed', (event) => {
    if (event.detail) {
      startPolling();
      window.setTimeout(() => refreshFromServer({ quiet: true }).catch(() => undefined), 200);
    } else {
      stopPolling();
      resetRuntime({ emit: false });
    }
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && window.LSOCurrentAccount) refreshFromServer({ quiet: true }).catch(() => undefined);
  });
  // The Interview grant is stored in synchronized Settings as a compatibility overlay on
  // databases whose permission RPC predates interviewView. Refresh immediately when that
  // shared Settings document changes so active accounts receive grants/revocations without
  // waiting for the 60-second permission poll.
  window.addEventListener('lso:cloud-state-changed', (event) => {
    const keys = Array.isArray(event.detail?.keys) ? event.detail.keys : [event.detail?.key].filter(Boolean);
    if (!keys.includes('lso_system_settings_v2') || !window.LSOCurrentAccount) return;
    window.setTimeout(() => refreshFromServer({ quiet: true, force: true }).catch(() => undefined), 80);
  });

  window.LSORoleAccess = {
    ROLES,
    role,
    currentAccount,
    canAccessView,
    can,
    canWriteColumn,
    canUseAttendanceGroup,
    defaultAttendanceGroup,
    defaultView,
    roleDescription,
    deniedMessage,
    viewAllowedForRole,
    viewsForRole: (account = currentAccount()) => [...(manifest.views?.[role(account)] || [])],
    permissionManifest: () => clone(manifest),
    landingManifest: () => ({ ...landingViews }),
    serverConfiguration: () => clone(serverPayload),
    deriveColumnsFromActions: (actions = []) => [...deriveColumnsFromActions(actions)],
    applyServerPayload,
    refreshFromServer,
    resetRuntime
  };
})();
