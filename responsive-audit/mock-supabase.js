/* Browser-side mock of the Supabase JS SDK (the CDN is unreachable in this sandbox).
   It implements only what LSO's cloud-staff layer calls, so the REAL app code paths
   (login, authorize, state load, render) execute against synthetic data. */
function buildShim(seed) {
  const SEED = seed;
  return `
(function () {
  var SEED = ${JSON.stringify(seed)};
  window.__mockRpcLog = [];
  /* Password Vault mock state — the vault has a real unlock/lock lifecycle. */
  var VAULT_TOKEN = '';
  var VAULT_AUDIT = [];
  /* A test harness may install a richer vault double. When it does, the vault
     calls are delegated to it instead of the built-in behaviour, so there is
     exactly one place that decides what the vault does. */
  function vaultOverride(action, params) {
    var override = window.__lsoVaultMock;
    if (!override || typeof override[action] !== 'function') return null;
    var result = override[action](params);
    return result === undefined ? null : result;
  }
  function state() { return JSON.parse(JSON.stringify(SEED.state)); }
  function accounts() { return JSON.parse(JSON.stringify(SEED.accounts)); }
  function rpcData(name, params) {
    window.__mockRpcLog.push(name);
    switch (name) {
      case 'lso_ping': return true;
      case 'lso_login': return { ok: true, token: 'mock-token-administrator', account: accounts()[0] };
      case 'lso_resume_session': return { ok: true, token: params && params.p_token, account: accounts()[0] };
      case 'lso_logout': return { ok: true };
      case 'lso_get_state': return state();
      case 'lso_get_state_meta_v69': return { columnVersions: { members: 3, events: 3, instruments: 3, activity_log: 3, settings: 3, duty_hours: 3, monthly_reports_compat: 3 }, updatedAt: new Date().toISOString(), sizeBytes: 120000 };
      case 'lso_v69_capabilities': return { ok: true, collections: true, notifications: true, permissions: true, recovery: true, audit: true, dataQuality: true, maintenance: true, version: 82 };
      case 'lso_list_accounts': return accounts();
      case 'lso_save_accounts': return { ok: true, accounts: accounts() };
      case 'lso_delete_account': return { ok: true };
      case 'lso_register_account': return { ok: true, account: accounts()[4] };
      case 'lso_get_permission_center': return { ok: true, roles: [], templates: [], permissions: {}, matrix: [], version: 39 };
      case 'lso_save_role_permissions': return { ok: true };
      case 'lso_reset_role_permissions': return { ok: true };
      case 'lso_system_health': return { ok: true, healthy: true, checks: [], version: 'V74', issues: [], lastVerifiedAt: new Date().toISOString() };
      case 'lso_list_system_errors': return [];
      case 'lso_log_system_error': return { ok: true };
      case 'lso_resolve_system_error': return { ok: true };
      case 'lso_list_recovery_points': return [];
      case 'lso_create_recovery_point': return { ok: true, id: 'rp-mock' };
      case 'lso_delete_recovery_point': return { ok: true };
      case 'lso_restore_recovery_point': return { ok: true };
      case 'lso_get_collection_page_v69': return { items: [], total: 0, page: 1, pageSize: 50 };
      case 'lso_get_notification_preferences_v69': return {};
      case 'lso_save_notification_preferences_v69': return { ok: true };
      case 'lso_save_role_notification_preferences_v69': return { ok: true };
      case 'lso_update_state': case 'lso_update_state_v69': case 'lso_replace_state': return { ok: true, state: state() };
      case 'lso_submit_duty_entry': return { ok: true };
      case 'lso_review_duty_entry': case 'lso_review_duty_punch': return { ok: true };
      case 'lso_duty_time_in': case 'lso_duty_time_out': return { ok: true };
      case 'lso_sync_health_v82': return { ok: true, synchronized: true };

      /* ---------------------------------------------------- Password Vault
         The vault has its own lifecycle (unlock -> use -> lock) and its own
         scope (members, trainees and probationary members only). A generic
         "{ ok: true }" would hide both, so the mock models them properly. */
      case 'lso_password_vault_unlock': {
        var unlockOverride = vaultOverride('unlock', params);
        if (unlockOverride !== null) return unlockOverride;
        var admin = accounts().find(function (a) { return a.role === 'Administrator'; });
        if (!admin) return { ok: false, code: 'invalid_password', message: 'That password is not correct. Type your Administrator password again.' };
        if (!params || !params.p_password) return { ok: false, code: 'invalid_password', message: 'That password is not correct. Type your Administrator password again.' };
        var vaultToken = 'mock-vault-' + 'a'.repeat(56);
        VAULT_TOKEN = vaultToken;
        VAULT_AUDIT.push({ action: 'unlock', adminUsername: admin.username, targetUsername: '', detail: 'Password Vault opened', createdAt: new Date().toISOString() });
        return {
          ok: true,
          vaultToken: vaultToken,
          expiresAt: new Date(Date.now() + 600000).toISOString(),
          timeoutSeconds: 600,
          adminUsername: admin.username
        };
      }
      case 'lso_password_vault_lock': {
        var lockOverride = vaultOverride('lock', params);
        if (lockOverride !== null) return lockOverride;
        if (!VAULT_TOKEN || (params && params.p_vault_token) !== VAULT_TOKEN) return false;
        VAULT_TOKEN = '';
        return true;
      }
      case 'lso_password_vault_status': {
        var statusOverride = vaultOverride('status', params);
        if (statusOverride !== null) return statusOverride;
        if (!VAULT_TOKEN || (params && params.p_vault_token) !== VAULT_TOKEN) {
          return { ok: false, code: 'locked', message: 'The Password Vault is locked. Unlock it again to continue.' };
        }
        return {
          ok: true,
          adminUsername: 'lso.admin',
          expiresAt: new Date(Date.now() + 600000).toISOString(),
          timeoutSeconds: 600
        };
      }
      case 'lso_password_vault_list': {
        var listOverride = vaultOverride('list', params);
        if (listOverride !== null) return listOverride;
        if (!VAULT_TOKEN || (params && params.p_vault_token) !== VAULT_TOKEN) {
          return { ok: false, code: 'locked', message: 'The Password Vault is locked. Unlock it again to continue.' };
        }
        /* Scope: members, trainees and probationary members only. */
        var scoped = accounts().filter(function (a) { return a.role === 'Membership' || a.role === 'Trainee/Probationary'; });
        VAULT_AUDIT.push({ action: 'view', adminUsername: 'lso.admin', targetUsername: '', detail: 'Viewed the account password records', createdAt: new Date().toISOString() });
        return {
          ok: true,
          count: scoped.length,
          accounts: scoped.map(function (a) {
            return {
              id: a.id,
              username: a.username,
              displayName: a.displayName || a.name || a.username,
              email: a.email || '',
              role: a.role,
              approvalStatus: a.approvalStatus || 'Approved',
              disabled: false,
              isDefault: false,
              memberId: a.memberId || '',
              passwordHash: a.passwordHash || ('$2a$12$mockhash' + String(a.id || '').slice(0, 10)),
              passwordAlgorithm: 'bcrypt (pgcrypto, cost 12)',
              passwordSetAt: new Date().toISOString()
            };
          }),
          scope: 'Members, trainees and probationary members only',
          notice: 'Passwords are stored as one-way bcrypt hashes. The original text cannot be read back by anyone.'
        };
      }
      case 'lso_password_vault_verify': {
        var verifyOverride = vaultOverride('verify', params);
        if (verifyOverride !== null) return verifyOverride;
        if (!VAULT_TOKEN || (params && params.p_vault_token) !== VAULT_TOKEN) {
          return { ok: false, code: 'locked', message: 'The Password Vault is locked. Unlock it again to continue.' };
        }
        var target = accounts().find(function (a) { return a.id === params.p_account_id; });
        if (!target) return { ok: false, code: 'not_found', message: 'That account is no longer available.' };
        /* The database refuses out-of-scope accounts before anything else. */
        if (target.role !== 'Membership' && target.role !== 'Trainee/Probationary') {
          return { ok: false, code: 'out_of_scope', message: 'The Password Vault only covers member, trainee and probationary member accounts.' };
        }
        VAULT_AUDIT.push({ action: 'verify', adminUsername: 'lso.admin', targetUsername: target.username, detail: 'Checked a password', createdAt: new Date().toISOString() });
        return { ok: true, matches: true, accountId: target.id, username: target.username };
      }
      case 'lso_password_vault_reset': {
        var resetOverride = vaultOverride('reset', params);
        if (resetOverride !== null) return resetOverride;
        if (!VAULT_TOKEN || (params && params.p_vault_token) !== VAULT_TOKEN) {
          return { ok: false, code: 'locked', message: 'The Password Vault is locked. Unlock it again to continue.' };
        }
        var resetTarget = accounts().find(function (a) { return a.id === params.p_account_id; });
        if (!resetTarget) return { ok: false, code: 'not_found', message: 'That account is no longer available.' };
        if (resetTarget.role !== 'Membership' && resetTarget.role !== 'Trainee/Probationary') {
          return { ok: false, code: 'out_of_scope', message: 'The Password Vault only covers member, trainee and probationary member accounts.' };
        }
        if (!params.p_new_password || String(params.p_new_password).length < 6) {
          return { ok: false, code: 'weak_password', message: 'The new password must be at least 6 characters long.' };
        }
        VAULT_AUDIT.push({ action: 'reset', adminUsername: 'lso.admin', targetUsername: resetTarget.username, detail: 'Reset a password', createdAt: new Date().toISOString() });
        return { ok: true, accountId: resetTarget.id, username: resetTarget.username, sessionsRevoked: 1 };
      }
      case 'lso_password_vault_audit': {
        var auditOverride = vaultOverride('audit', params);
        if (auditOverride !== null) return auditOverride;
        if (!VAULT_TOKEN || (params && params.p_vault_token) !== VAULT_TOKEN) {
          return { ok: false, code: 'locked', message: 'The Password Vault is locked. Unlock it again to continue.' };
        }
        return { ok: true, entries: VAULT_AUDIT.slice(-20).reverse() };
      }
      default: return { ok: true };
    }
  }
  function builder() {
    var self = {
      select: function () { return self; }, insert: function () { return self; }, update: function () { return self; },
      upsert: function () { return self; }, delete: function () { return self; }, eq: function () { return self; },
      neq: function () { return self; }, gt: function () { return self; }, gte: function () { return self; },
      lt: function () { return self; }, lte: function () { return self; }, order: function () { return self; },
      limit: function () { return self; }, range: function () { return self; }, single: function () { return self; },
      maybeSingle: function () { return self; }, filter: function () { return self; }, ilike: function () { return self; },
      in: function () { return self; }, is: function () { return self; }, then: function (res, rej) { return Promise.resolve({ data: [], error: null, count: 0 }).then(res, rej); },
      catch: function (rej) { return Promise.resolve({ data: [], error: null }).catch(rej); }
    };
    return self;
  }
  function makeClient() {
    return {
      rpc: function (name, params) {
        try { return Promise.resolve({ data: rpcData(name, params), error: null }); }
        catch (e) { return Promise.resolve({ data: null, error: { message: String(e && e.message || e) } }); }
      },
      from: function () { return builder(); },
      auth: {
        getSession: function () { return Promise.resolve({ data: { session: null }, error: null }); },
        onAuthStateChange: function () { return { data: { subscription: { unsubscribe: function () {} } } }; },
        signOut: function () { return Promise.resolve({ error: null }); }
      },
      channel: function () {
        var ch = {
          on: function () { return ch; }, subscribe: function (cb) { if (typeof cb === 'function') setTimeout(function () { cb('SUBSCRIBED'); }, 0); return ch; },
          unsubscribe: function () { return ch; }, send: function () { return ch; }, track: function () { return ch; },
          untrack: function () { return ch; }
        };
        return ch;
      },
      removeChannel: function () { return Promise.resolve('ok'); },
      removeAllChannels: function () { return Promise.resolve('ok'); }
    };
  }
  window.supabase = { createClient: makeClient, createSupabaseClient: makeClient };
})();
`;
}
module.exports = { buildShim };
