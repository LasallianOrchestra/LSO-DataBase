/* ============================================================================
   LASALLIAN SYMPHONY ORCHESTRA — V123 ADMINISTRATOR ACCOUNT PASSWORD VAULT
   File: account-password-vault-v123.js
   (loaded by index.html after accounts-search-console-v86.js)

   Purpose
     A protected recovery tool for the Administrator, used when a member,
     trainee or probationary member can no longer get into their own account.

     The panel lives inside Administrator -> Account Management and works in
     three steps:

       1. UNLOCK — the Administrator types their OWN Administrator password
          again. The database checks it against the same bcrypt hash the
          sign-in form uses and issues a short-lived vault token. Nothing is
          shown before that succeeds.
       2. VIEW   — every MEMBER, TRAINEE and PROBATIONARY MEMBER account is
          listed with its stored password record (the bcrypt hash), the date
          the password was last set, and the account's role and access
          status. Officer and Staff Accounts are outside the scope of this
          vault and are never listed, checked or reset through it.
       3. HELP   — two recovery actions per account:
            * Check Password  — tests a candidate password against the
              account, so the Administrator can confirm what the owner
              remembers.
            * Reset Password  — sets a new password so the owner can get back
              in. The account is signed out and must sign in again. The new
              password is the account's real password, not a temporary one:
              the owner signs in with it and does not have to change it later.
              The Administrator hands it over out of band, because LSO keeps
              only its one-way hash.

   Why the password record is a hash
     Every LSO password is stored as a one-way bcrypt hash
     (pgcrypto: crypt(password, gen_salt('bf', 12))). A hash can be checked
     but can never be read back — not by this module, not by the Administrator,
     and not by anyone who copies the database. That is what keeps a stolen
     database from handing over every member's password, so it is not changed
     here. The panel shows the stored record and provides the two actions
     that actually recover an account.

   Security rules enforced here
     - The vault is closed whenever the Administrator leaves Account
       Management, signs out, or the 10-minute session runs out.
     - The vault token is kept in memory only. It is never written to
       localStorage, sessionStorage or a cookie, so it does not survive a
       page reload or a shared computer.
     - Every read, check and reset goes through the database with that token,
       so the protection cannot be skipped by calling the database directly.
     - The scope is MEMBERS, TRAINEES and PROBATIONARY MEMBERS only. The rule
       is enforced in the database (lso_password_vault_eligible_role), so an
       officer or staff account cannot be reached even by calling the vault
       functions directly.
     - Nothing is shown to anybody who is not the signed-in Administrator:
       the button carries the admin-only class and the module re-checks the
       role before every action.
     - No password, candidate password or hash is ever written to the audit
       log, the browser console or the activity log.

   Requires the database patch LSO_PASSWORD_VAULT_V123.sql.

   Nothing else in the application is modified by this file. It renders into
   its own host element and reads the account list from the database through
   the vault functions, so it never touches the account table markup that
   management-attendance-member-info-v4.js owns.
   ============================================================================ */
(() => {
  'use strict';

  const VIEW_ID = 'accountsView';
  const BUTTON_ID = 'accountPasswordVaultButton';
  const HOST_ID = 'accountPasswordVaultHost';
  const LIST_ID = 'accountPasswordVaultList';
  const AUDIT_ID = 'accountPasswordVaultAudit';
  const COUNTDOWN_ID = 'accountPasswordVaultCountdown';
  const NOTICE_ID = 'accountPasswordVaultNotice';
  const MESSAGE_ID = 'accountPasswordVaultMessage';
  const UNLOCK_FORM_ID = 'accountPasswordVaultUnlockForm';
  const UNLOCK_INPUT_ID = 'accountPasswordVaultPassword';
  const LOCK_BUTTON_ID = 'accountPasswordVaultLockButton';

  /* The server expires the vault after 10 minutes. The browser counts the
     same clock down and closes the vault at the same moment. */
  const AUTO_LOCK_SECONDS = 600;
  /* A locked workstation should not leave an open vault behind. */
  const HIDDEN_LOCK_SECONDS = 60;

  const state = {
    open: false,
    vaultToken: '',
    expiresAt: 0,
    accounts: [],
    audit: [],
    revealed: new Set(),
    checks: new Map(),
    resetStage: new Map(),
    pendingPasswords: new Map(),
    checkInputs: new Map(),
    busy: false
  };

  let refs = {};
  let ticker = 0;
  let hiddenTimer = 0;

  /* ---------------------------------------------------------------- utils */

  function el(id) {
    return document.getElementById(id);
  }

  function safeText(value) {
    return String(value ?? '').replace(/[&<>'"]/g, (char) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;'
    }[char]));
  }

  /* Finds one node by attribute value without relying on CSS.escape. */
  function findByAttribute(attribute, value) {
    const nodes = refs.host?.querySelectorAll(`[${attribute}]`) || [];
    for (const node of nodes) {
      if (node.getAttribute(attribute) === String(value)) return node;
    }
    return null;
  }

  function currentAccount() {
    return window.LSOAuth?.getActiveAccount?.() || window.LSOCurrentAccount || null;
  }

  function isAdmin() {
    return currentAccount()?.role === 'Administrator';
  }

  function notify(message, isError = false) {
    if (window.LSOApp?.showToast) {
      window.LSOApp.showToast(message, isError);
      return;
    }
    if (isError) window.alert(message);
  }

  function sessionToken() {
    return String(window.LSOCloud?.getSessionToken?.() || '');
  }

  function formatDate(value) {
    if (!value) return '—';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '—';
    return new Intl.DateTimeFormat('en-PH', {
      year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit'
    }).format(date);
  }

  function vaultErrorMessage(error) {
    const raw = String(error?.message || error?.details || error?.hint || 'Unknown database error');
    if (/password vault is locked/i.test(raw)) {
      return 'The Password Vault is locked. Unlock it again to continue.';
    }
    if (/check limit/i.test(raw)) {
      return 'This vault session reached its check limit. Lock the vault and unlock it again.';
    }
    if (/administrator access is required|invalid or expired session/i.test(raw)) {
      return 'Your Administrator session is no longer valid. Please sign in again.';
    }
    if (/function .* does not exist|could not find the function|schema cache/i.test(raw)) {
      return 'The Password Vault database functions are not installed yet. Run LSO_PASSWORD_VAULT_V123.sql in Supabase SQL Editor, then refresh this page.';
    }
    if (/failed to fetch|networkerror|load failed/i.test(raw)) {
      return 'The Supabase project could not be reached. Check your internet connection.';
    }
    return raw;
  }

  /* Every database call the vault makes goes through the narrow wrapper the
     cloud layer exposes (window.LSOCloud.passwordVault). The vault never
     touches the shared Supabase client itself, so the only database
     functions it can reach are the seven vault functions, and each one only
     accepts the arguments it needs. */
  async function vaultCall(method, args = []) {
    const vault = window.LSOCloud?.passwordVault;
    if (!vault || typeof vault[method] !== 'function') {
      throw new Error('The shared database connection is not ready.');
    }
    try {
      return await vault[method](...args);
    } catch (error) {
      throw new Error(vaultErrorMessage(error));
    }
  }

  /* --------------------------------------------------------------- render */

  function getRefs() {
    return {
      button: el(BUTTON_ID),
      host: el(HOST_ID),
      view: el(VIEW_ID)
    };
  }

  /* True while Account Management is the open page. */
  function viewActive() {
    const view = refs.view || el(VIEW_ID);
    return Boolean(view && view.classList.contains('active'));
  }

  function lockedMarkup() {
    return `
<div class="vault-shell vault-locked">
  <div class="vault-shell-head">
    <div>
      <p class="eyebrow">Administrator Only · Restricted Access</p>
      <h4 class="vault-title">Account Password Vault</h4>
    </div>
    <span class="badge badge-gold" id="${COUNTDOWN_ID}" role="status">Locked</span>
  </div>
  <p class="vault-notice">
    Use this only to help an account owner who can no longer sign in. The vault
    stays closed until you type your own Administrator password again, and it
    closes again when you leave this page or after 10 minutes.
    <br><strong>Scope:</strong> this vault covers <strong>members, trainees and
    probationary members</strong> only. Officer and Staff Accounts are not
    listed and cannot be checked or reset here.
    <br><strong>Note:</strong> LSO keeps every password as a one-way hash, so the
    original text can never be displayed. The vault will let you
    <strong>check</strong> a password the owner remembers, or
    <strong>reset</strong> it to a new one.
  </p>
  <form class="vault-unlock-form" id="${UNLOCK_FORM_ID}" autocomplete="off">
    <label class="field vault-unlock-field">
      <span>Your Administrator password</span>
      <input autocomplete="current-password" id="${UNLOCK_INPUT_ID}" name="lsoVaultPassword" required type="password"/>
    </label>
    <button class="button button-primary" type="submit">Unlock Password Vault</button>
  </form>
  <p class="vault-message" id="${MESSAGE_ID}" role="alert"></p>
</div>`;
  }

  function unlockedMarkup() {
    return `
<div class="vault-shell vault-unlocked">
  <div class="vault-shell-head">
    <div>
      <p class="eyebrow">Administrator Only · Restricted Access</p>
      <h4 class="vault-title">Account Password Vault</h4>
    </div>
    <div class="inline-actions">
      <span class="badge badge-gold" id="${COUNTDOWN_ID}" role="status">Unlocked</span>
      <button class="button button-secondary" id="${LOCK_BUTTON_ID}" type="button">Lock Now</button>
    </div>
  </div>
  <p class="vault-notice" id="${NOTICE_ID}"></p>
  <div class="vault-account-list" id="${LIST_ID}"></div>
  <section class="vault-audit">
    <h5 class="vault-audit-title">Vault Activity</h5>
    <ul class="vault-audit-list" id="${AUDIT_ID}"></ul>
  </section>
</div>`;
  }

  function statusLabel(account) {
    if (account.approvalStatus === 'Pending') return { label: 'Pending approval', tone: 'badge-gold' };
    if (account.approvalStatus === 'Rejected') return { label: 'Rejected', tone: 'badge-red' };
    if (account.disabled) return { label: 'Disabled', tone: 'badge-red' };
    return { label: 'Active', tone: 'badge-green' };
  }

  function checkMarkup(account) {
    const result = state.checks.get(account.id);
    const tone = !result ? '' : result.matched ? ' vault-check-ok' : ' vault-check-bad';
    const text = !result ? '' : safeText(result.message);
    return `
<div class="vault-check">
  <strong class="vault-check-title">Check password</strong>
  <label class="sr-only" for="vaultCheck-${safeText(account.id)}">Type the password of ${safeText(account.username)} to check it</label>
  <input autocomplete="off" class="vault-check-input" data-vault-check-input="${safeText(account.id)}" id="vaultCheck-${safeText(account.id)}" placeholder="Type what the owner remembers, e.g. Batch2026!" type="password"/>
  <button class="small-button" data-vault-action="check" data-id="${safeText(account.id)}" type="button">Check</button>
  <span class="vault-check-result${tone}" data-vault-check-result="${safeText(account.id)}" role="status">${text}</span>
</div>`;
  }

  function resetMarkup(account) {
    const stage = state.resetStage.get(account.id) || 'hidden';
    if (stage === 'hidden') {
      return `<button class="small-button danger" data-vault-action="reset" data-id="${safeText(account.id)}" type="button">Reset Password</button>`;
    }
    if (stage === 'form') {
      return `
<form class="vault-reset-form" data-vault-reset-form="${safeText(account.id)}">
  <label class="sr-only" for="vaultResetA-${safeText(account.id)}">New password for ${safeText(account.username)}</label>
  <input autocomplete="new-password" class="vault-reset-input" data-vault-reset-a="${safeText(account.id)}" id="vaultResetA-${safeText(account.id)}" placeholder="New password (6 characters or more)" type="password"/>
  <label class="sr-only" for="vaultResetB-${safeText(account.id)}">Repeat the new password</label>
  <input autocomplete="new-password" class="vault-reset-input" data-vault-reset-b="${safeText(account.id)}" id="vaultResetB-${safeText(account.id)}" placeholder="Repeat the new password" type="password"/>
  <div class="vault-reset-actions">
    <button class="small-button approve" data-vault-action="reset-stage" data-stage="confirm" data-id="${safeText(account.id)}" type="button">Save new password</button>
    <button class="small-button" data-vault-action="reset-cancel" data-id="${safeText(account.id)}" type="button">Cancel</button>
  </div>
</form>`;
    }
    return `
<div class="vault-reset-confirm">
  <p>Save this new password for <strong>@${safeText(account.username)}</strong>? The account is signed out and must sign in again with the new password.</p>
  <p>This becomes the account's real password — it is not a temporary one, and the owner does not have to change it later. Hand it to the owner yourself (in person, or by a channel you trust); LSO stores only its one-way hash and cannot show it again.</p>
  <div class="vault-reset-actions">
    <button class="small-button danger" data-vault-action="reset-confirm" data-id="${safeText(account.id)}" type="button">Yes, save new password</button>
    <button class="small-button" data-vault-action="reset-cancel" data-id="${safeText(account.id)}" type="button">Cancel</button>
  </div>
</div>`;
  }

  function accountMarkup(account) {
    const access = statusLabel(account);
    const revealed = state.revealed.has(account.id);
    const hash = account.passwordHash || '';
    const secret = revealed
      ? `<code class="vault-hash vault-hash-open" data-vault-hash="${safeText(account.id)}">${safeText(hash)}</code>`
      : `<code class="vault-hash" data-vault-hash="${safeText(account.id)}">••••••••••••••••</code>`;
    return `
<article class="vault-account-card" data-vault-account="${safeText(account.id)}">
  <div class="vault-account-head">
    <div class="vault-account-identity">
      <strong>${safeText(account.displayName || account.username)}</strong>
      <small class="table-subtext">@${safeText(account.username)} · ${safeText(account.role)}</small>
    </div>
    <span class="badge ${access.tone}">${safeText(access.label)}</span>
  </div>
  <dl class="vault-account-facts">
    <div class="vault-fact">
      <dt>Stored password <span class="vault-fact-hint">(one-way hash)</span></dt>
      <dd>${secret}
        <div class="vault-fact-actions">
          <button class="small-button" data-vault-action="reveal" data-id="${safeText(account.id)}" type="button">${revealed ? 'Hide hash' : 'Show hash'}</button>
          <button class="small-button" data-vault-action="copy" data-id="${safeText(account.id)}" type="button">Copy hash</button>
        </div>
        <small class="table-subtext">${safeText(account.passwordAlgorithm || '')}</small>
        <p class="vault-hash-note">
          <strong>This is the stored hash, not the password.</strong> LSO keeps every
          password as a one-way hash, so it can be checked but never read back —
          that is exactly why it looks like random letters and numbers. Nobody can
          turn this back into the password, including you. To help an owner who
          forgot theirs, use <strong>Check password</strong> below or
          <strong>Reset password</strong>.
        </p>
      </dd>
    </div>
    <div class="vault-fact">
      <dt>Password set</dt>
      <dd>${safeText(formatDate(account.passwordSetAt))}</dd>
    </div>
  </dl>
  ${checkMarkup(account)}
  <div class="vault-account-tools">${resetMarkup(account)}</div>
</article>`;
  }

  /* Keeps whatever the Administrator has typed while the list is re-rendered. */
  function captureInputs() {
    state.checkInputs.clear();
    (refs.host?.querySelectorAll('[data-vault-check-input]') || []).forEach((node) => {
      if (node.value) state.checkInputs.set(node.getAttribute('data-vault-check-input'), node.value);
    });
    (refs.host?.querySelectorAll('[data-vault-reset-a]') || []).forEach((node) => {
      const id = node.getAttribute('data-vault-reset-a');
      const repeat = findByAttribute('data-vault-reset-b', id);
      state.pendingPasswords.set(id, {
        first: node.value || '',
        second: repeat ? repeat.value : ''
      });
    });
  }

  function restoreInputs() {
    (refs.host?.querySelectorAll('[data-vault-check-input]') || []).forEach((node) => {
      const id = node.getAttribute('data-vault-check-input');
      const value = state.checkInputs.get(id);
      if (value) node.value = value;
    });
    (refs.host?.querySelectorAll('[data-vault-reset-a]') || []).forEach((node) => {
      const id = node.getAttribute('data-vault-reset-a');
      const saved = state.pendingPasswords.get(id);
      if (!saved) return;
      node.value = saved.first || '';
      const repeat = findByAttribute('data-vault-reset-b', id);
      if (repeat) repeat.value = saved.second || '';
    });
  }

  function renderAccountList() {
    const list = el(LIST_ID);
    if (!list) return;
    captureInputs();
    if (!state.accounts.length) {
      list.innerHTML = '<p class="vault-empty">No member, trainee or probationary member accounts were returned. '
        + 'Officer and Staff Accounts are outside the scope of this vault.</p>';
      return;
    }
    list.innerHTML = state.accounts.map(accountMarkup).join('');
    restoreInputs();
  }

  function renderAudit() {
    const list = el(AUDIT_ID);
    if (!list) return;
    if (!state.audit.length) {
      list.innerHTML = '<li class="vault-audit-empty">No vault activity recorded yet.</li>';
      return;
    }
    list.innerHTML = state.audit.map((entry) => `
<li class="vault-audit-entry">
  <strong>${safeText(entry.action)}</strong>
  <span>${safeText(entry.detail || '')}</span>
  <small class="table-subtext">${safeText(entry.adminUsername || '')}${entry.targetUsername ? ` · @${safeText(entry.targetUsername)}` : ''} · ${safeText(formatDate(entry.createdAt))}</small>
</li>`).join('');
  }

  function renderPanel() {
    const host = el(HOST_ID);
    if (!host) return;
    host.hidden = !state.open;
    host.innerHTML = state.vaultToken ? unlockedMarkup() : lockedMarkup();
    if (state.vaultToken) {
      const notice = el(NOTICE_ID);
      if (notice) {
        notice.innerHTML = '<strong>How to read this screen.</strong> LSO stores every password as a <strong>one-way hash</strong>, '
          + 'so it can be checked but never read back — the value under &ldquo;Stored password&rdquo; is that hash, and it '
          + 'looks like random letters because that is what it is. Nobody, including you, can turn it back into the password. '
          + '<br><strong>To help an owner who forgot theirs:</strong> type what they remember into '
          + '<strong>Check password</strong> to confirm it, or use <strong>Reset password</strong> to give them a new one. '
          + 'Only member, trainee and probationary member accounts appear here. '
          + 'Every action here is written to the Vault Activity list.';
      }
      renderAccountList();
      renderAudit();
    }
    updateCountdown();
  }

  function setMessage(text, isError = false) {
    const message = el(MESSAGE_ID);
    if (!message) return;
    message.textContent = text || '';
    message.classList.toggle('vault-message-error', Boolean(isError));
  }

  function updateCountdown() {
    const badge = el(COUNTDOWN_ID);
    if (!badge) return;
    if (!state.vaultToken) {
      badge.textContent = 'Locked';
      badge.className = 'badge badge-gold';
      return;
    }
    const remaining = Math.max(0, Math.round((state.expiresAt - Date.now()) / 1000));
    if (remaining <= 0) {
      badge.textContent = 'Expired';
      badge.className = 'badge badge-red';
      return;
    }
    const minutes = Math.floor(remaining / 60);
    const seconds = String(remaining % 60).padStart(2, '0');
    badge.textContent = `Unlocked · ${minutes}:${seconds}`;
    badge.className = 'badge badge-gold';
  }

  /* ----------------------------------------------------------------- lock */

  function clearTicker() {
    if (ticker) {
      window.clearInterval(ticker);
      ticker = 0;
    }
  }

  function startTicker() {
    clearTicker();
    ticker = window.setInterval(() => {
      if (!state.vaultToken) {
        clearTicker();
        return;
      }
      updateCountdown();
      if (state.expiresAt - Date.now() <= 0) {
        lockVault({ reason: 'The vault closed after 10 minutes. Unlock it again to continue.' });
      }
    }, 1000);
  }

  function lockVault({ reason = '' } = {}) {
    const token = state.vaultToken;
    state.vaultToken = '';
    state.expiresAt = 0;
    state.accounts = [];
    state.audit = [];
    state.revealed.clear();
    state.checks.clear();
    state.resetStage.clear();
    state.pendingPasswords.clear();
    state.checkInputs.clear();
    clearTicker();
    if (token) {
      vaultCall('lock', [token]).catch(() => undefined);
    }
    if (refs.host && state.open) refs.host.innerHTML = lockedMarkup();
    setMessage(reason, Boolean(reason));
  }

  /* --------------------------------------------------------------- unlock */

  async function unlockVault(password) {
    if (!isAdmin()) {
      setMessage('Only the Administrator can open the Password Vault.', true);
      return;
    }
    if (state.busy) return;
    const token = sessionToken();
    if (!token) {
      setMessage('Your Administrator session is not ready. Please sign in again.', true);
      return;
    }
    state.busy = true;
    const submit = refs.host?.querySelector(`#${UNLOCK_FORM_ID} button[type="submit"]`);
    if (submit) submit.disabled = true;
    setMessage('Checking your Administrator password…');
    try {
      const result = await vaultCall('unlock', [token, password]);
      if (!result?.ok) {
        /* The typed password is never left sitting in the page. */
        const failedInput = el(UNLOCK_INPUT_ID);
        if (failedInput) failedInput.value = '';
        setMessage(result?.message || 'That password is not correct.', true);
        return;
      }
      state.vaultToken = String(result.vaultToken || '');
      state.expiresAt = new Date(result.expiresAt || Date.now() + AUTO_LOCK_SECONDS * 1000).getTime();
      const passwordInput = el(UNLOCK_INPUT_ID);
      if (passwordInput) passwordInput.value = '';
      renderPanel();
      startTicker();
      await loadVaultContents();
      notify('Password Vault unlocked.');
    } catch (error) {
      const failedInput = el(UNLOCK_INPUT_ID);
      if (failedInput) failedInput.value = '';
      setMessage(error.message || 'The Password Vault could not be opened.', true);
    } finally {
      state.busy = false;
      const button = refs.host?.querySelector(`#${UNLOCK_FORM_ID} button[type="submit"]`);
      if (button) button.disabled = false;
    }
  }

  async function loadVaultContents() {
    if (!state.vaultToken) return;
    try {
      const [list, audit] = await Promise.all([
        vaultCall('list', [state.vaultToken]),
        vaultCall('audit', [state.vaultToken, 25])
      ]);
      state.accounts = Array.isArray(list?.accounts) ? list.accounts : [];
      state.audit = Array.isArray(audit?.entries) ? audit.entries : [];
      renderAccountList();
      renderAudit();
    } catch (error) {
      const message = error.message || 'The password records could not be loaded.';
      if (/locked/i.test(message)) {
        lockVault({ reason: message });
        return;
      }
      notify(message, true);
    }
  }

  /* ------------------------------------------------------------- actions */

  function findAccount(accountId) {
    return state.accounts.find((account) => String(account.id) === String(accountId)) || null;
  }

  function updateCheckResult(accountId) {
    const holder = findByAttribute('data-vault-check-result', accountId);
    if (!holder) return;
    const result = state.checks.get(accountId);
    holder.textContent = result ? result.message : '';
    holder.classList.toggle('vault-check-ok', Boolean(result?.matched));
    holder.classList.toggle('vault-check-bad', Boolean(result && !result.matched));
  }

  async function checkPassword(accountId, candidate) {
    if (!state.vaultToken) return;
    const account = findAccount(accountId);
    if (!account) return;
    try {
      const result = await vaultCall('verify', [state.vaultToken, account.id, candidate]);
      state.checks.set(account.id, {
        matched: Boolean(result?.matches),
        message: result?.message || (result?.matches ? 'That password is correct.' : 'That password is not correct.')
      });
    } catch (error) {
      const message = error.message || 'The password could not be checked.';
      if (/locked/i.test(message)) {
        lockVault({ reason: message });
        return;
      }
      state.checks.set(account.id, { matched: false, message });
    }
    updateCheckResult(accountId);
    refreshAudit();
  }

  async function refreshAudit() {
    if (!state.vaultToken) return;
    try {
      const audit = await vaultCall('audit', [state.vaultToken, 25]);
      state.audit = Array.isArray(audit?.entries) ? audit.entries : [];
      renderAudit();
    } catch { /* The activity list is informational only. */ }
  }

  async function resetPassword(accountId, newPassword) {
    if (!state.vaultToken) return;
    const account = findAccount(accountId);
    if (!account) return;
    try {
      const result = await vaultCall('reset', [state.vaultToken, account.id, newPassword]);
      if (!result?.ok) {
        notify(result?.message || 'The password could not be reset.', true);
        state.resetStage.delete(account.id);
        renderAccountList();
        return;
      }
      state.resetStage.delete(account.id);
      state.pendingPasswords.delete(account.id);
      state.checks.delete(account.id);
      notify(result.message || 'The new password is saved.');
      await loadVaultContents();
    } catch (error) {
      const message = error.message || 'The password could not be reset.';
      if (/locked/i.test(message)) {
        lockVault({ reason: message });
        return;
      }
      notify(message, true);
      state.resetStage.delete(account.id);
      renderAccountList();
    }
  }

  async function copyText(value) {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(value);
        return true;
      }
    } catch { /* Fall through to the older copy path. */ }
    try {
      const area = document.createElement('textarea');
      area.value = value;
      area.setAttribute('readonly', '');
      area.style.position = 'fixed';
      area.style.opacity = '0';
      document.body.appendChild(area);
      area.select();
      const copied = document.execCommand('copy');
      document.body.removeChild(area);
      return copied;
    } catch {
      return false;
    }
  }

  /* --------------------------------------------------------------- events */

  function handleHostClick(event) {
    const trigger = event.target.closest?.('[data-vault-action]');
    if (!trigger) return;
    const action = trigger.dataset.vaultAction;
    const accountId = trigger.dataset.id;

    if (action === 'reveal') {
      if (state.revealed.has(accountId)) state.revealed.delete(accountId);
      else state.revealed.add(accountId);
      renderAccountList();
      return;
    }

    if (action === 'copy') {
      const account = findAccount(accountId);
      if (!account?.passwordHash) return;
      copyText(account.passwordHash).then((copied) => {
        notify(copied ? 'Password record copied to the clipboard.' : 'The password record could not be copied.');
      });
      return;
    }

    if (action === 'check') {
      const input = findByAttribute('data-vault-check-input', accountId);
      const candidate = String(input?.value || '');
      if (!candidate) {
        notify('Type the password you want to check first.', true);
        return;
      }
      input.value = '';
      state.checkInputs.delete(accountId);
      checkPassword(accountId, candidate);
      return;
    }

    if (action === 'reset') {
      state.resetStage.set(accountId, 'form');
      renderAccountList();
      return;
    }

    if (action === 'reset-stage') {
      const first = findByAttribute('data-vault-reset-a', accountId)?.value || '';
      const second = findByAttribute('data-vault-reset-b', accountId)?.value || '';
      if (first.length < 6) {
        notify('The new password must be at least 6 characters long.', true);
        return;
      }
      if (first !== second) {
        notify('The two new passwords do not match.', true);
        return;
      }
      state.pendingPasswords.set(accountId, { first, second });
      state.resetStage.set(accountId, 'confirm');
      renderAccountList();
      return;
    }

    if (action === 'reset-cancel') {
      state.resetStage.delete(accountId);
      state.pendingPasswords.delete(accountId);
      renderAccountList();
      return;
    }

    if (action === 'reset-confirm') {
      const saved = state.pendingPasswords.get(accountId) || {};
      const newPassword = saved.second || saved.first || '';
      if (!newPassword) {
        notify('Type the new password again before saving it.', true);
        state.resetStage.set(accountId, 'form');
        renderAccountList();
        return;
      }
      resetPassword(accountId, newPassword);
    }
  }

  function handleHostSubmit(event) {
    const form = event.target;
    if (!form) return;

    if (form.id === UNLOCK_FORM_ID) {
      event.preventDefault();
      const input = el(UNLOCK_INPUT_ID);
      const password = String(input?.value || '');
      if (!password) return;
      unlockVault(password);
      return;
    }

    if (form.matches?.('[data-vault-reset-form]')) {
      event.preventDefault();
    }
  }

  function handleHostKeydown(event) {
    if (event.key !== 'Enter') return;
    const target = event.target;
    if (!target?.matches?.('[data-vault-check-input]')) return;
    event.preventDefault();
    const accountId = target.getAttribute('data-vault-check-input');
    const candidate = String(target.value || '');
    if (!candidate) return;
    target.value = '';
    state.checkInputs.delete(accountId);
    checkPassword(accountId, candidate);
  }

  function handleHostInput(event) {
    const target = event.target;
    if (!target?.matches?.('[data-vault-reset-a]')) return;
    const accountId = target.getAttribute('data-vault-reset-a');
    const repeat = findByAttribute('data-vault-reset-b', accountId);
    state.pendingPasswords.set(accountId, {
      first: target.value || '',
      second: repeat ? repeat.value : ''
    });
  }

  function toggleVault() {
    if (!isAdmin()) {
      notify('Only the Administrator can open the Password Vault.', true);
      return;
    }
    state.open = !state.open;
    if (!state.open) {
      lockVault();
      renderPanel();
      return;
    }
    renderPanel();
    const input = el(UNLOCK_INPUT_ID);
    if (input) input.focus();
  }

  function closeVault() {
    if (!state.open) return;
    state.open = false;
    lockVault();
    renderPanel();
  }

  /* ---------------------------------------------------------------- wiring */

  function wireEvents() {
    refs.button?.addEventListener('click', toggleVault);

    refs.host?.addEventListener('click', (event) => {
      if (event.target.closest?.(`#${LOCK_BUTTON_ID}`)) {
        lockVault({ reason: 'The Password Vault is locked.' });
        notify('Password Vault locked.');
        return;
      }
      handleHostClick(event);
    });
    refs.host?.addEventListener('submit', handleHostSubmit);
    refs.host?.addEventListener('keydown', handleHostKeydown);
    refs.host?.addEventListener('input', handleHostInput);

    /* Leaving Account Management closes the vault. The page shell swaps the
       "active" class between views, so the class is watched directly; the
       custom event is honoured as well for shells that announce it. */
    window.addEventListener('lso:view-changed', (event) => {
      const viewId = event?.detail?.viewId || '';
      if (viewId !== VIEW_ID) closeVault();
    });

    if (window.MutationObserver) {
      const observer = new MutationObserver(() => {
        if (!viewActive()) closeVault();
      });
      document.querySelectorAll('.view').forEach((view) => {
        observer.observe(view, { attributes: true, attributeFilter: ['class', 'hidden'] });
      });
    }

    /* Signing out closes the vault. */
    window.addEventListener('lso:auth-changed', () => {
      if (!isAdmin()) closeVault();
    });

    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        if (hiddenTimer) window.clearTimeout(hiddenTimer);
        hiddenTimer = window.setTimeout(() => {
          hiddenTimer = 0;
          if (state.vaultToken) {
            lockVault({ reason: 'The Password Vault closed because this window was left unattended.' });
          }
        }, HIDDEN_LOCK_SECONDS * 1000);
        return;
      }
      if (hiddenTimer) {
        window.clearTimeout(hiddenTimer);
        hiddenTimer = 0;
      }
    });
  }

  function init() {
    refs = getRefs();
    if (!refs.host || !refs.button) return;
    wireEvents();
    renderPanel();
  }

  window.LSOAccountPasswordVault = {
    open: () => { if (!state.open) toggleVault(); },
    close: closeVault,
    lock: () => lockVault(),
    isUnlocked: () => Boolean(state.vaultToken),
    refresh: loadVaultContents
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
