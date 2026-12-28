'use strict';

function lsoLegacyAttendanceRefreshV25() {
  if (window.LSOAttendanceMonthWorkspace?.refresh) return window.LSOAttendanceMonthWorkspace.refresh();
  window.dispatchEvent(new CustomEvent('lso:attendance-refresh-request'));
  return undefined;
}
var renderAll = typeof window.renderAll === 'function' ? window.renderAll : lsoLegacyAttendanceRefreshV25;
window.renderAll = renderAll;

(() => {
  'use strict';

  const ROLES = Object.freeze({
    ADMIN: 'Administrator',
    STAFF: 'Staff Account',
    MEMBERSHIP: 'Membership',
    SECRETARY: 'General Secretary',
    TRAINEE: 'Trainee/Probationary'
  });

  const PERMISSIONS = Object.freeze({
    views: Object.freeze({
      [ROLES.ADMIN]: ['dashboardView', 'membersView', 'contractView', 'interviewView', 'monthlyReportView', 'attendanceView', 'dutyHoursView', 'accountsView', 'systemHealthView', 'dataView'],
      [ROLES.STAFF]: ['dashboardView', 'membersView', 'attendanceView', 'dutyHoursView'],
      [ROLES.MEMBERSHIP]: ['dashboardView', 'membersView', 'contractView', 'monthlyReportView', 'attendanceView', 'dutyHoursView'],
      [ROLES.SECRETARY]: ['dashboardView', 'membersView', 'attendanceView', 'dutyHoursView'],
      // Trainee/Probationary accounts receive two modules only: Duty Hours
      // (self-service Time In/Time Out) and My Attendance (read-only viewing of
      // their own attendance record). Neither module grants an edit permission.
      [ROLES.TRAINEE]: ['dutyHoursView', 'ownAttendanceView']
    }),
    actions: Object.freeze({
      manageAccounts: [ROLES.ADMIN],
      manageMembers: [ROLES.ADMIN, ROLES.MEMBERSHIP],
      generateContract: [ROLES.ADMIN, ROLES.MEMBERSHIP],
      editMonthlyReport: [ROLES.ADMIN, ROLES.MEMBERSHIP],
      finalizeMonthlyReport: [ROLES.ADMIN],
      reopenMonthlyReport: [ROLES.ADMIN],
      manageEvents: [ROLES.ADMIN, ROLES.MEMBERSHIP, ROLES.SECRETARY],
      deleteEvents: [ROLES.ADMIN],
      saveDraftAttendance: [ROLES.ADMIN, ROLES.MEMBERSHIP, ROLES.SECRETARY],
      finalizeAttendance: [ROLES.ADMIN],
      unlockAttendance: [ROLES.ADMIN],
      reviewDutyPunches: [ROLES.ADMIN, ROLES.MEMBERSHIP, ROLES.SECRETARY, ROLES.STAFF],
      // V99: manually switching the 1st/2nd Semester inside Attendance or Duty
      // Hours is a PRIVILEGE, not a right. By default only the Administrator has
      // it. Everyone else — Trainee/Probationary above all — simply follows the
      // global semester set in Semester Management. The Administrator can grant
      // this to another role in the Role Permission Center.
      overrideSemesterView: [ROLES.ADMIN],
      manageDutyHours: [ROLES.ADMIN, ROLES.MEMBERSHIP],
      manageDutyRequirements: [ROLES.ADMIN, ROLES.MEMBERSHIP],
      certifyDutyHours: [ROLES.ADMIN, ROLES.MEMBERSHIP],
      manageSettings: [ROLES.ADMIN],
      manageInventory: [ROLES.ADMIN],
      manageData: [ROLES.ADMIN],
      manageRecovery: [ROLES.ADMIN],
      viewSystemHealth: [ROLES.ADMIN],
      writeActivityLog: [ROLES.ADMIN, ROLES.MEMBERSHIP, ROLES.SECRETARY],
      selfDutyPunch: [ROLES.TRAINEE],
      manageAccessibility: [ROLES.ADMIN, ROLES.STAFF, ROLES.MEMBERSHIP, ROLES.SECRETARY, ROLES.TRAINEE]
    }),
    columns: Object.freeze({
      [ROLES.ADMIN]: ['members', 'events', 'attendance', 'duty_hours', 'monthly_reports', 'monthly_reports_compat', 'instruments', 'settings', 'activity_log'],
      [ROLES.MEMBERSHIP]: ['members', 'events', 'attendance', 'duty_hours', 'monthly_reports', 'monthly_reports_compat', 'settings', 'activity_log'],
      [ROLES.SECRETARY]: ['events', 'attendance', 'activity_log'],
      [ROLES.STAFF]: [],
      [ROLES.TRAINEE]: []
    }),
    attendanceGroups: Object.freeze({
      [ROLES.ADMIN]: ['Official Members', 'Trainee Members', 'Probationary Members'],
      [ROLES.STAFF]: ['Official Members', 'Trainee Members', 'Probationary Members'],
      [ROLES.MEMBERSHIP]: ['Official Members', 'Trainee Members', 'Probationary Members'],
      [ROLES.SECRETARY]: ['Official Members', 'Trainee Members', 'Probationary Members'],
      [ROLES.TRAINEE]: []
    })
  });

  const VERSION = Object.freeze({
    app: '8.3.5',
    build: '2026.12.28-password-vault-v123.2',
    // The server reports the highest LSO migration marker it installed
    // (lso_system_health().databaseVersion). Keep the website target aligned so
    // the System Health panel does not show a false "run the installer" warning.
    // V123 adds the Administrator Account Password Vault on top of that schema
    // (LSO_PASSWORD_VAULT_V123.sql); the base target itself is unchanged.
    schemaTarget: '009_dynamic_role_permissions',
    cache: 'lso-enterprise-v123.2-password-vault',
    permissions: 'permissions-manifest-v11-realtime-sync',
    databaseInstaller: 'LSO_ACCESS_CONTROL_REALTIME_SYNC_V89.sql'
  });


  const ERROR_CODES = Object.freeze({
    NETWORK: 'NET-CONNECTION-001',
    SESSION: 'AUTH-SESSION-002',
    SCHEMA: 'DB-SCHEMA-003',
    MIGRATION: 'DB-MIGRATION-004',
    PERMISSION: 'AUTH-PERMISSION-005',
    BACKUP: 'DATA-BACKUP-006',
    RESTORE: 'DATA-RESTORE-007',
    DUTY: 'DUTY-WORKFLOW-008',
    MONTHLY: 'REPORT-MONTHLY-009',
    UNKNOWN: 'SYS-UNEXPECTED-999'
  });

  function role(account) {
    const value = account?.role;
    return Object.values(ROLES).includes(value) ? value : ROLES.STAFF;
  }

  function can(action, account) {
    return (PERMISSIONS.actions[action] || []).includes(role(account));
  }

  function canAccessView(viewId, account) {
    return (PERMISSIONS.views[role(account)] || []).includes(String(viewId || ''));
  }

  function canWriteColumn(column, account) {
    return (PERMISSIONS.columns[role(account)] || []).includes(String(column || ''));
  }

  function canUseAttendanceGroup(group, account) {
    return (PERMISSIONS.attendanceGroups[role(account)] || []).includes(String(group || ''));
  }

  window.LSOSystemCore = Object.freeze({
    VERSION,
    ROLES,
    PERMISSIONS,
    ERROR_CODES,
    role,
    can,
    canAccessView,
    canWriteColumn,
    canUseAttendanceGroup
  });
})();
