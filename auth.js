(() => {
  'use strict';

  const SESSION_KEY = 'lso_shared_session_v1';
  const SESSION_BUILD_KEY = 'lso_shared_session_build_v1';
  const SESSION_BUILD = 'v72-auth-input-stability';
  // V74 responsive fix (F0), consolidated by V75 (F9): the shell layout
  // contract is owned by lso-shell-layout-v75.js (window.LSOShellLayout).
  // It MUST mirror the CSS `@media (max-width: 920px), (pointer: coarse)`
  // block that turns the sidebar into an off-canvas drawer. The local
  // fallback only applies if that script somehow fails to load.
  const SHELL_LAYOUT_QUERY = window.LSOShellLayout?.QUERY || '(max-width: 920px), (pointer: coarse)';
  const isMobileShellLayout = () => window.LSOShellLayout
    ? window.LSOShellLayout.isMobileShell()
    : !!window.matchMedia?.(SHELL_LAYOUT_QUERY)?.matches;
  const LOGIN_SECURITY_KEY = 'lso_login_security_v1';
  const ACTIVITY_KEY = 'lso_last_activity_v1';
  const MAX_FAILED_ATTEMPTS = 5;
  const FAILED_ATTEMPT_WINDOW_MS = 15 * 60 * 1000;
  const LOGIN_COOLDOWN_MS = 5 * 60 * 1000;
  const INACTIVITY_TIMEOUT_MS = 15 * 60 * 1000;
  const INACTIVITY_WARNING_MS = 60 * 1000;
  const el = (id) => document.getElementById(id);
  const normalizeUsername = (value) => String(value || '').trim().toLowerCase();

  if ('scrollRestoration' in history) history.scrollRestoration = 'manual';

  let authenticationGateObserver = null;

  function hasAuthenticatedApplicationState() {
    return Boolean(window.LSOCurrentAccount && document.body?.dataset.authenticated === 'true');
  }

  function lockApplicationShell() {
    document.documentElement.classList.add('lso-auth-locked');
    if (document.body) delete document.body.dataset.authenticated;

    const shell = el('appShell');
    if (shell) {
      shell.classList.add('hidden', 'auth-locked');
      shell.hidden = true;
      shell.setAttribute('hidden', '');
      shell.setAttribute('inert', '');
      shell.setAttribute('aria-hidden', 'true');
      shell.style.setProperty('display', 'none', 'important');
    }

    const auth = el('authScreen');
    if (auth) {
      auth.classList.remove('hidden');
      auth.hidden = false;
      auth.removeAttribute('hidden');
      auth.removeAttribute('inert');
      auth.setAttribute('aria-hidden', 'false');
      ['display','visibility','pointer-events','position','inset','min-height','height','overflow','opacity'].forEach((property) => auth.style.removeProperty(property));
    }
  }

  function unlockApplicationShell() {
    if (!window.LSOCurrentAccount) {
      lockApplicationShell();
      return false;
    }

    document.body.dataset.authenticated = 'true';
    const auth = el('authScreen');
    if (auth) {
      auth.classList.add('hidden');
      auth.hidden = true;
      auth.setAttribute('hidden', '');
      auth.setAttribute('inert', '');
      auth.setAttribute('aria-hidden', 'true');
      // Use an inline important rule because older mobile layout CSS used
      // `.auth-screen { display:grid !important; }`, which could otherwise
      // keep the login screen in the page flow after a valid login.
      auth.style.setProperty('display', 'none', 'important');
      auth.style.setProperty('visibility', 'hidden', 'important');
      auth.style.setProperty('pointer-events', 'none', 'important');
      auth.style.setProperty('position', 'fixed', 'important');
      auth.style.setProperty('inset', '0', 'important');
      auth.style.setProperty('min-height', '0', 'important');
      auth.style.setProperty('height', '0', 'important');
      auth.style.setProperty('overflow', 'hidden', 'important');
    }

    const shell = el('appShell');
    if (shell) {
      shell.classList.remove('hidden', 'auth-locked');
      shell.hidden = false;
      shell.removeAttribute('hidden');
      shell.removeAttribute('inert');
      shell.setAttribute('aria-hidden', 'false');
      // V74 responsive fix (F0): the phone shell CSS is keyed to
      // "(max-width: 920px), (pointer: coarse)". The JS must use the SAME contract,
      // otherwise coarse-pointer tablets/touch laptops wider than 920px get the
      // desktop grid while the sidebar is an off-canvas (position:fixed) drawer,
      // which collapses <main> into the vacated sidebar grid track (~268px column).
      const mobileLayout = isMobileShellLayout();
      shell.style.setProperty('display', mobileLayout ? 'block' : 'grid', 'important');
      shell.style.setProperty('visibility', 'visible', 'important');
      shell.style.setProperty('pointer-events', 'auto', 'important');
      shell.style.setProperty('position', 'relative', 'important');
      shell.style.setProperty('inset', 'auto', 'important');
      shell.style.setProperty('width', '100%', 'important');
      shell.style.setProperty('height', 'auto', 'important');
      shell.style.setProperty('min-height', '100dvh', 'important');
      shell.style.setProperty('max-width', 'none', 'important');
      shell.style.setProperty('max-height', 'none', 'important');
      shell.style.setProperty('overflow', 'visible', 'important');
      shell.style.setProperty('opacity', '1', 'important');
      shell.style.setProperty('content-visibility', 'visible', 'important');
    }
    document.documentElement.classList.remove('lso-auth-locked');
    return true;
  }

  // V74 responsive fix (F0): keep the inline shell display in sync when the device
  // crosses the layout boundary later (rotation, window resize, detachable keyboard).
  function syncShellLayoutMode() {
    const shell = el('appShell');
    if (!shell || document.body?.dataset.authenticated !== 'true') return;
    const mobileLayout = isMobileShellLayout();
    shell.style.setProperty('display', mobileLayout ? 'block' : 'grid', 'important');
  }

  let viewportResetTimer = null;

  function defaultLandingView(account) {
    const normalized = normalizeAccount(account);
    const roleAccess = window.LSORoleAccess;
    return roleAccess?.defaultView?.(normalized) || (normalized?.role === 'Trainee/Probationary' ? 'dutyHoursView' : 'dashboardView');
  }

  function resetAuthenticatedViewport(viewId) {
    const html = document.documentElement;
    const body = document.body;
    if (!html || !body) return;

    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    body.classList.remove('sidebar-open');
    body.style.overflow = '';
    el('sidebar')?.classList.remove('open');

    const previousHtmlScrollBehavior = html.style.scrollBehavior;
    const previousBodyScrollBehavior = body.style.scrollBehavior;
    html.style.scrollBehavior = 'auto';
    body.style.scrollBehavior = 'auto';

    const reset = () => {
      window.scrollTo(0, 0);
      html.scrollTop = 0;
      body.scrollTop = 0;
      const shell = el('appShell');
      const main = document.querySelector('.main-content');
      const activeView = viewId ? el(viewId) : document.querySelector('.view.active');
      if (shell) {
        shell.scrollTop = 0;
        try { shell.scrollIntoView({ block: 'start', inline: 'nearest', behavior: 'auto' }); } catch { /* Older mobile browsers */ }
      }
      if (main) main.scrollTop = 0;
      if (activeView) activeView.scrollTop = 0;
    };

    reset();
    requestAnimationFrame(() => {
      reset();
      requestAnimationFrame(reset);
    });
    [80, 220, 520].forEach((delay) => window.setTimeout(reset, delay));

    clearTimeout(viewportResetTimer);
    viewportResetTimer = window.setTimeout(() => {
      html.style.scrollBehavior = previousHtmlScrollBehavior;
      body.style.scrollBehavior = previousBodyScrollBehavior;
      const title = el('pageTitle');
      if (title) {
        title.setAttribute('tabindex', '-1');
        try { title.focus({ preventScroll: true }); } catch { /* Older mobile browsers */ }
      }
    }, 620);
  }

  function openAuthenticatedLanding(account) {
    const landingView = defaultLandingView(account);
    window.LSOApp?.setView?.(landingView);
    resetAuthenticatedViewport(landingView);
    return landingView;
  }

  function enforceAuthenticationGate() {
    if (!hasAuthenticatedApplicationState()) lockApplicationShell();
  }

  function installAuthenticationGateObserver() {
    if (authenticationGateObserver || !document.body) return;
    const shell = el('appShell');
    if (!shell) return;
    authenticationGateObserver = new MutationObserver(() => {
      if (!hasAuthenticatedApplicationState() && (!shell.hidden || !shell.classList.contains('hidden') || shell.style.display !== 'none')) {
        lockApplicationShell();
      }
    });
    authenticationGateObserver.observe(shell, { attributes: true, attributeFilter: ['class', 'hidden', 'style', 'inert', 'aria-hidden'] });
    window.addEventListener('pageshow', enforceAuthenticationGate);
    window.addEventListener('popstate', enforceAuthenticationGate);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') enforceAuthenticationGate();
    });
  }

  let accountsCache = [];
  let accountRefreshTimer = null;
  let loginCooldownTimer = null;
  let inactivityTimer = null;
  let inactivityWarningTimer = null;
  let activityListenersBound = false;
  let lastActivityRecordedAt = 0;
  let automaticLogoutInProgress = false;

  function emit(name, detail = {}) {
    window.dispatchEvent(new CustomEvent(name, { detail }));
  }

  function readJsonStorage(storage, key, fallback = null) {
    try {
      const parsed = JSON.parse(storage.getItem(key) || 'null');
      return parsed ?? fallback;
    } catch {
      return fallback;
    }
  }

  function writeJsonStorage(storage, key, value) {
    try {
      storage.setItem(key, JSON.stringify(value));
      return true;
    } catch {
      return false;
    }
  }

  function formatCountdown(milliseconds) {
    const totalSeconds = Math.max(0, Math.ceil(milliseconds / 1000));
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  }

  function getLoginSecurityState() {
    const now = Date.now();
    const stored = readJsonStorage(localStorage, LOGIN_SECURITY_KEY, {}) || {};
    let failedAttempts = Number(stored.failedAttempts) || 0;
    let lastFailureAt = Number(stored.lastFailureAt) || 0;
    let lockedUntil = Number(stored.lockedUntil) || 0;

    if (lockedUntil && lockedUntil <= now) {
      failedAttempts = 0;
      lastFailureAt = 0;
      lockedUntil = 0;
    } else if (!lockedUntil && lastFailureAt && now - lastFailureAt > FAILED_ATTEMPT_WINDOW_MS) {
      failedAttempts = 0;
      lastFailureAt = 0;
    }

    const normalized = { failedAttempts, lastFailureAt, lockedUntil };
    writeJsonStorage(localStorage, LOGIN_SECURITY_KEY, normalized);
    return normalized;
  }

  function resetLoginSecurity() {
    try { localStorage.removeItem(LOGIN_SECURITY_KEY); } catch { /* Storage can be blocked. */ }
    stopLoginCooldownTicker();
    renderLoginCooldown();
  }

  function recordInvalidCredentials() {
    const now = Date.now();
    const state = getLoginSecurityState();
    const nextAttempts = state.failedAttempts + 1;
    const locked = nextAttempts >= MAX_FAILED_ATTEMPTS;
    const nextState = {
      failedAttempts: locked ? 0 : nextAttempts,
      lastFailureAt: now,
      lockedUntil: locked ? now + LOGIN_COOLDOWN_MS : 0
    };
    writeJsonStorage(localStorage, LOGIN_SECURITY_KEY, nextState);
    if (locked) startLoginCooldownTicker();
    return { ...nextState, locked, remainingAttempts: locked ? 0 : MAX_FAILED_ATTEMPTS - nextAttempts };
  }

  function loginCooldownRemaining() {
    const state = getLoginSecurityState();
    return Math.max(0, state.lockedUntil - Date.now());
  }

  function renderLoginCooldown() {
    const form = el('loginForm');
    const button = form?.querySelector('button[type="submit"]');
    if (!button) return;
    const remaining = loginCooldownRemaining();
    const formBusy = form.classList.contains('is-busy');
    if (remaining > 0) {
      button.disabled = true;
      button.setAttribute('aria-disabled', 'true');
      button.textContent = `Try again in ${formatCountdown(remaining)}`;
      setMessage('loginMessage', `Too many incorrect password attempts. Login is temporarily paused for ${formatCountdown(remaining)}.`);
    } else {
      button.disabled = formBusy;
      button.setAttribute('aria-disabled', String(formBusy));
      button.textContent = 'Login to Database';
    }
  }

  function startLoginCooldownTicker() {
    clearInterval(loginCooldownTimer);
    renderLoginCooldown();
    if (!loginCooldownRemaining()) return;
    loginCooldownTimer = setInterval(() => {
      renderLoginCooldown();
      if (!loginCooldownRemaining()) {
        stopLoginCooldownTicker();
        setMessage('loginMessage', 'You may try logging in again.', true);
        el('loginPassword')?.focus();
      }
    }, 1000);
  }

  function stopLoginCooldownTicker() {
    clearInterval(loginCooldownTimer);
    loginCooldownTimer = null;
  }

  function readLastActivity() {
    try { return Number(sessionStorage.getItem(ACTIVITY_KEY)) || 0; } catch { return 0; }
  }

  function writeLastActivity(timestamp) {
    try { sessionStorage.setItem(ACTIVITY_KEY, String(timestamp)); } catch { /* Storage can be blocked. */ }
  }

  function clearLastActivity() {
    try { sessionStorage.removeItem(ACTIVITY_KEY); } catch { /* Storage can be blocked. */ }
  }

  function clearInactivityTimers() {
    clearTimeout(inactivityTimer);
    clearTimeout(inactivityWarningTimer);
    inactivityTimer = null;
    inactivityWarningTimer = null;
  }

  async function handleInactivityLogout() {
    if (!window.LSOCurrentAccount || automaticLogoutInProgress) return;
    automaticLogoutInProgress = true;
    clearInactivityTimers();
    clearLastActivity();
    clearSession();
    try { await window.LSOCloud.logout(); } catch { /* Local logout still continues. */ }
    showLoginScreen({ resetValues: true });
    setMessage('loginMessage', 'For your security, you were logged out after 15 minutes of inactivity.');
    automaticLogoutInProgress = false;
  }

  function showInactivityWarning() {
    if (!window.LSOCurrentAccount) return;
    window.LSOApp?.showToast?.('Your session will log out in 1 minute unless activity resumes.');
    emit('lso:inactivity-warning', { remainingMs: INACTIVITY_WARNING_MS });
  }

  function scheduleInactivityTimers() {
    clearInactivityTimers();
    if (!window.LSOCurrentAccount) return;
    const now = Date.now();
    const lastActivity = readLastActivity() || now;
    const elapsed = now - lastActivity;
    const remaining = INACTIVITY_TIMEOUT_MS - elapsed;

    if (remaining <= 0) {
      handleInactivityLogout();
      return;
    }

    const warningDelay = remaining - INACTIVITY_WARNING_MS;
    if (warningDelay <= 0) showInactivityWarning();
    else inactivityWarningTimer = setTimeout(showInactivityWarning, warningDelay);
    inactivityTimer = setTimeout(handleInactivityLogout, remaining);
  }

  function recordUserActivity({ force = false } = {}) {
    if (!window.LSOCurrentAccount) return;
    const now = Date.now();
    if (!force && now - lastActivityRecordedAt < 15000) return;
    lastActivityRecordedAt = now;
    writeLastActivity(now);
    scheduleInactivityTimers();
  }

  function handleVisibilityChange() {
    if (!window.LSOCurrentAccount) return;
    if (document.visibilityState === 'visible') scheduleInactivityTimers();
  }

  function bindActivityListeners() {
    if (activityListenersBound) return;
    activityListenersBound = true;
    ['pointerdown', 'keydown', 'touchstart', 'scroll'].forEach((eventName) => {
      window.addEventListener(eventName, recordUserActivity, { passive: true, capture: true });
    });
    window.addEventListener('mousemove', recordUserActivity, { passive: true });
    window.addEventListener('focus', () => recordUserActivity({ force: true }));
    document.addEventListener('visibilitychange', handleVisibilityChange);
  }

  function startInactivityTracking() {
    bindActivityListeners();
    automaticLogoutInProgress = false;
    recordUserActivity({ force: true });
  }

  function stopInactivityTracking() {
    clearInactivityTimers();
    clearLastActivity();
    lastActivityRecordedAt = 0;
  }

  function readSession() {
    try {
      // A session created by an older application build is deliberately not resumed.
      // Major platform/database releases can invalidate the assumptions of a previous
      // browser token; starting clean is safer than surfacing an expired-session loop.
      const storedBuild = sessionStorage.getItem(SESSION_BUILD_KEY) || '';
      if (storedBuild && storedBuild !== SESSION_BUILD) {
        sessionStorage.removeItem(SESSION_KEY);
        sessionStorage.setItem(SESSION_BUILD_KEY, SESSION_BUILD);
        return null;
      }
      const parsed = JSON.parse(sessionStorage.getItem(SESSION_KEY) || 'null');
      return parsed && typeof parsed.token === 'string' && parsed.token.length >= 32 ? parsed : null;
    } catch {
      return null;
    }
  }

  function saveSession(token, account) {
    try {
      sessionStorage.setItem(SESSION_KEY, JSON.stringify({ token, account }));
      sessionStorage.setItem(SESSION_BUILD_KEY, SESSION_BUILD);
      return true;
    } catch {
      return false;
    }
  }

  function clearSession({ keepBuild = true } = {}) {
    try {
      sessionStorage.removeItem(SESSION_KEY);
      if (keepBuild) sessionStorage.setItem(SESSION_BUILD_KEY, SESSION_BUILD);
      else sessionStorage.removeItem(SESSION_BUILD_KEY);
    } catch { /* Session may be blocked. */ }
  }

  function normalizeApprovalStatus(account) {
    if (account?.isDefault) return 'Approved';
    return ['Pending', 'Approved', 'Rejected'].includes(account?.approvalStatus)
      ? account.approvalStatus
      : 'Pending';
  }

  function normalizeAccount(account) {
    if (!account) return null;
    return {
      id: account.id,
      email: account.email || '',
      username: account.username || '',
      displayName: account.displayName || account.username || 'LSO Account',
      role: ['Administrator', 'Staff Account', 'Membership', 'General Secretary', 'Trainee/Probationary'].includes(account.role) ? account.role : 'Staff Account',
      memberId: String(account.memberId || account.member_id || ''),
      approvalStatus: normalizeApprovalStatus(account),
      disabled: Boolean(account.disabled),
      isDefault: Boolean(account.isDefault),
      requestedAt: account.requestedAt || account.createdAt || '',
      approvedAt: account.approvedAt || '',
      approvedBy: account.approvedBy || '',
      rejectedAt: account.rejectedAt || '',
      rejectedBy: account.rejectedBy || '',
      createdAt: account.createdAt || ''
    };
  }

  function setMessage(id, message = '', success = false) {
    const node = el(id);
    if (!node) return;
    node.textContent = message;
    node.classList.toggle('hidden', !message);
    node.classList.toggle('success', Boolean(message && success));
  }

  function setFormBusy(formId, busy) {
    const form = el(formId);
    if (!form) return;
    [...form.elements].forEach((control) => { control.disabled = Boolean(busy); });
    form.classList.toggle('is-busy', Boolean(busy));
  }

  function switchAuthMode(mode) {
    const isLogin = mode === 'login';
    el('loginForm')?.classList.toggle('hidden', !isLogin);
    el('registerForm')?.classList.toggle('hidden', isLogin);
    el('loginTab')?.classList.toggle('active', isLogin);
    el('registerTab')?.classList.toggle('active', !isLogin);
    el('loginTab')?.setAttribute('aria-selected', String(isLogin));
    el('registerTab')?.setAttribute('aria-selected', String(!isLogin));
    setMessage('loginMessage');
    setMessage('registerMessage');
    setTimeout(() => (isLogin ? el('loginUsername') : el('registerDisplayName'))?.focus(), 30);
  }

  function accountInitial(account) {
    const source = String(account?.displayName || account?.username || 'A').trim();
    return source.charAt(0).toUpperCase() || 'A';
  }

  // V119: map the role's access mode (set as body.dataset.accessMode in
  // showApplication) to a human-readable Access level label for the Account
  // panel. Kept in one place so the panel always reflects the real role.
  function accessLevelLabel(mode) {
    switch (String(mode || '')) {
      case 'full': return 'Full Access';
      case 'membership-operations': return 'Membership Operations';
      case 'attendance-operations': return 'Attendance Operations';
      case 'duty-entry': return 'Duty Entry';
      case 'read-only': return 'Read Only';
      default: return 'Standard Access';
    }
  }

  function startAccountRefresh() {
    // Accounts are refreshed when the Accounts workspace opens or when the
    // Administrator requests it. Continuous polling rebuilt the full table
    // every 10 seconds and interrupted role/member selections.
    stopAccountRefresh();
  }

  function stopAccountRefresh() {
    clearInterval(accountRefreshTimer);
    accountRefreshTimer = null;
  }

  function showApplication(account) {
    const normalized = normalizeAccount(account);
    window.LSOCurrentAccount = normalized;
    document.body.dataset.accountRole = normalized.role;
    const traineeAccess = normalized.role === 'Trainee/Probationary';
    // Modules a Trainee/Probationary account may keep in its navigation. Duty
    // Hours is the self-service punch workspace; My Attendance is the
    // read-only self view. Everything else stays hidden.
    const traineeNavViews = new Set(['dutyHoursView', 'ownAttendanceView']);
    const roleAccess = window.LSORoleAccess;
    document.body.dataset.accessMode = normalized.role === 'Administrator'
      ? 'full'
      : normalized.role === 'Membership'
        ? 'membership-operations'
        : normalized.role === 'General Secretary'
          ? 'attendance-operations'
          : traineeAccess
            ? 'duty-entry'
            : 'read-only';
    document.body.dataset.storageMode = 'cloud';
    // The application stays fail-closed until role setup is complete.
    if (el('currentAccountName')) el('currentAccountName').textContent = normalized.displayName || normalized.username;
    if (el('currentAccountUsername')) el('currentAccountUsername').textContent = `@${normalized.username}`;
    if (el('accountAvatar')) el('accountAvatar').textContent = accountInitial(normalized);
    if (el('currentAccountRole')) {
      el('currentAccountRole').textContent = roleAccess?.roleDescription?.(normalized) || normalized.role;
    }
    // V119: Access level shown in the Account panel. Derived from the role's
    // access mode (never hardcoded), so it stays correct for every account.
    if (el('currentAccountAccess')) {
      el('currentAccountAccess').textContent = accessLevelLabel(document.body.dataset.accessMode);
    }
    document.querySelectorAll('.admin-only').forEach((node) => node.classList.toggle('hidden', normalized.role !== 'Administrator'));
    document.querySelectorAll('.trainee-only').forEach((node) => node.classList.toggle('hidden', !traineeAccess));
    document.querySelectorAll('.nav-item').forEach((node) => {
      const allowed = roleAccess?.canAccessView?.(node.dataset.view, normalized) ?? (!traineeAccess || traineeNavViews.has(node.dataset.view));
      node.classList.toggle('role-hidden', !allowed);
      node.setAttribute('aria-hidden', String(!allowed));
      if (!allowed) node.tabIndex = -1;
      else node.removeAttribute('tabindex');
    });
    const landingView = defaultLandingView(normalized);
    const maintenanceBlocked = window.LSOMaintenanceV62?.shouldBlockAccount?.(normalized) || false;
    if (!maintenanceBlocked) window.LSOApp?.setView?.(landingView);
    if (!unlockApplicationShell()) return;
    const maintenanceState = window.LSOMaintenanceV62?.apply?.({ account: normalized });
    if (!maintenanceState?.blocked) openAuthenticatedLanding(normalized);
    emit('lso:auth-changed', normalized);
    window.LSOPermissions?.apply?.();
    document.title = traineeAccess ? 'Duty Hours & My Attendance | LSO Orchestra Management System' : 'LSO Orchestra Management System';
    startAccountRefresh();
    stopLoginCooldownTicker();
    startInactivityTracking();
  }

  function restoreLoginInteractivity({ resetValues = false } = {}) {
    const auth = el('authScreen');
    if (auth) {
      auth.classList.remove('hidden');
      auth.hidden = false;
      auth.removeAttribute('hidden');
      auth.removeAttribute('inert');
      auth.setAttribute('aria-hidden', 'false');
      auth.style.removeProperty('pointer-events');
      auth.style.removeProperty('user-select');
      auth.style.removeProperty('opacity');
    }

    ['loginForm', 'registerForm'].forEach((formId) => {
      const form = el(formId);
      if (!form) return;
      form.classList.remove('is-busy');
      form.removeAttribute('inert');
      form.style.removeProperty('pointer-events');
      form.style.removeProperty('opacity');
    });

    ['loginUsername', 'loginPassword', 'registerDisplayName', 'registerEmail', 'registerUsername', 'registerPassword', 'registerConfirmPassword'].forEach((id) => {
      const input = el(id);
      if (input) input.disabled = false;
    });
    ['loginTab', 'registerTab'].forEach((id) => { const button = el(id); if (button) button.disabled = false; });
    document.querySelectorAll('[data-password-target]').forEach((button) => { button.disabled = false; });

    // Authentication recovery must never leave an application overlay above the login form.
    const maintenanceOverlay = el('maintenanceModeOverlay');
    if (maintenanceOverlay) {
      maintenanceOverlay.hidden = true;
      maintenanceOverlay.classList.add('hidden');
      maintenanceOverlay.setAttribute('aria-hidden', 'true');
    }
    document.body?.classList.remove('lso-maintenance-locked', 'lso-maintenance-preview');
    if (document.body) {
      document.body.dataset.maintenanceBlocked = 'false';
      document.body.style.removeProperty('overflow');
    }

    if (resetValues) {
      el('loginForm')?.reset();
      el('registerForm')?.reset();
    }
  }

  function showLoginScreen({ preserveMessage = false, resetValues = false } = {}) {
    window.LSOCurrentAccount = null;
    delete document.body.dataset.accountRole;
    delete document.body.dataset.accessMode;
    document.body.dataset.storageMode = 'cloud';
    lockApplicationShell();
    el('sidebar')?.classList.remove('open');
    el('memberModal')?.classList.add('hidden');
    document.body.style.overflow = '';
    document.title = 'Login | LSO Orchestra Management System';
    document.documentElement.style.scrollBehavior = 'auto';
    window.scrollTo(0, 0);
    document.documentElement.scrollTop = 0;
    document.body.scrollTop = 0;
    requestAnimationFrame(() => window.scrollTo(0, 0));
    restoreLoginInteractivity({ resetValues });
    if (resetValues) {
      if (el('loginUsername')) el('loginUsername').value = '';
      if (el('loginPassword')) el('loginPassword').value = '';
    }
    if (!preserveMessage) switchAuthMode('login');
    emit('lso:auth-changed', null);
    stopAccountRefresh();
    stopInactivityTracking();
    startLoginCooldownTicker();
  }

  function loginMessageForCode(code) {
    const messages = {
      invalid_credentials: 'The username or password is incorrect.',
      pending: 'Your registration is pending administrator approval.',
      rejected: 'Your registration was rejected. Please contact the administrator.',
      disabled: 'This account has been disabled by an administrator.',
      session_expired: 'Your session expired. Please log in again.'
    };
    return messages[code] || 'Login could not be completed.';
  }

  function registrationMessageForCode(code) {
    const messages = {
      invalid_username: 'Username must be 4–30 characters and may contain letters, numbers, periods, underscores, or hyphens.',
      invalid_display_name: 'Enter a valid display name.',
      weak_password: 'Password must contain at least 6 characters.',
      invalid_email: 'Enter a valid email address or leave it blank.',
      username_taken: 'That username is already registered.'
    };
    return messages[code] || 'The registration could not be submitted.';
  }

  function accountCacheSignature(accounts = []) {
    return JSON.stringify(accounts.map((account) => ({
      id: account?.id || '', username: account?.username || '', role: account?.role || '',
      approvalStatus: account?.approvalStatus || '', disabled: Boolean(account?.disabled),
      memberId: account?.memberId || '', updatedAt: account?.updatedAt || account?.approvedAt || account?.requestedAt || ''
    })).sort((a, b) => String(a.id).localeCompare(String(b.id))));
  }

  async function refreshAccounts({ forceNotify = false, throwOnError = false } = {}) {
    const active = window.LSOCurrentAccount;
    if (!active) {
      const changed = accountsCache.length > 0;
      accountsCache = [];
      if (changed || forceNotify) emit('lso:accounts-changed', { count: 0, source: 'cloud' });
      return accountsCache;
    }

    try {
      const previousSignature = accountCacheSignature(accountsCache);
      const nextAccounts = active.role === 'Administrator'
        ? ((await window.LSOCloud.listProfiles()) || []).map(normalizeAccount).filter(Boolean)
        : [normalizeAccount(active)].filter(Boolean);
      accountsCache = Array.isArray(nextAccounts) ? nextAccounts : [];
      const changed = previousSignature !== accountCacheSignature(accountsCache);
      if (changed || forceNotify) emit('lso:accounts-changed', { count: accountsCache.length, source: 'cloud' });
      return accountsCache;
    } catch (error) {
      console.error('Unable to refresh accounts:', error);
      if (throwOnError) throw error;
      return accountsCache;
    }
  }

  async function authorize(account, token, { resumed = false } = {}) {
    const normalized = normalizeAccount(account);
    if (!normalized || normalizeApprovalStatus(normalized) !== 'Approved' || normalized.disabled) {
      clearSession();
      await window.LSOCloud.disconnect();
      showLoginScreen({ preserveMessage: true });
      setMessage('loginMessage', loginMessageForCode(normalized?.disabled ? 'disabled' : normalizeApprovalStatus(normalized)));
      return false;
    }

    try {
      await window.LSOCloud.loadSharedState();
      await window.LSORoleAccess?.refreshFromServer?.({ quiet: true, force: true });
      const migrated = await window.LSOCloud.migrateLegacyIfNeeded(normalized.role === 'Administrator');
      if (!saveSession(token, normalized)) {
        throw new Error('This browser blocked session storage. Allow browser storage and try again.');
      }
      showApplication(normalized);
      await refreshAccounts();
      const maintenanceBlocked = window.LSOMaintenanceV62?.isBlocking?.(normalized) || false;
      window.LSOMaintenanceV62?.apply?.({ account: normalized });
      if (!maintenanceBlocked) {
        window.LSOApp?.refresh?.();
        window.LSOOperations?.refreshAll?.();
        openAuthenticatedLanding(normalized);
        if (normalized.role === 'Trainee/Probationary') window.LSODutyHours?.refresh?.();
      }
      if (migrated) {
        setTimeout(() => window.LSOApp?.showToast?.('Existing records from this browser were moved to the shared online database.'), 60);
      } else if (!resumed) {
        setTimeout(() => window.LSOApp?.showToast?.('Connected to the shared online database.'), 60);
      }
      return true;
    } catch (error) {
      console.error('Shared database initialization failed:', error);
      clearSession();
      await window.LSOCloud.disconnect();
      if (error?.code === 'AUTH_SESSION_INVALID') {
        showLoginScreen();
        setMessage('loginMessage');
      } else {
        showLoginScreen({ preserveMessage: true });
        setMessage('loginMessage', error.message || 'The shared database could not be opened.');
      }
      return false;
    }
  }

  async function handleLogin(event) {
    event.preventDefault();
    setMessage('loginMessage');
    const username = el('loginUsername')?.value.trim() || '';
    const password = el('loginPassword')?.value || '';

    if (!window.LSOCloud?.isConfigured?.()) {
      setMessage('loginMessage', 'Supabase is not configured correctly. Check supabase-config.js.');
      return;
    }

    const cooldownRemaining = loginCooldownRemaining();
    if (cooldownRemaining > 0) {
      startLoginCooldownTicker();
      return;
    }

    setFormBusy('loginForm', true);
    try {
      const result = await window.LSOCloud.login(username, password);
      if (!result?.ok) {
        if (result?.code === 'invalid_credentials') {
          const security = recordInvalidCredentials();
          if (security.locked) {
            startLoginCooldownTicker();
          } else {
            const attemptWord = security.remainingAttempts === 1 ? 'attempt' : 'attempts';
            setMessage('loginMessage', `The username or password is incorrect. ${security.remainingAttempts} ${attemptWord} remaining before a 5-minute cooldown.`);
          }
        } else {
          setMessage('loginMessage', loginMessageForCode(result?.code));
        }
        return;
      }
      resetLoginSecurity();
      await authorize(result.account, result.token);
    } catch (error) {
      setMessage('loginMessage', error.message || 'The shared database could not be reached.');
    } finally {
      setFormBusy('loginForm', false);
      renderLoginCooldown();
    }
  }

  async function handleRegistration(event) {
    event.preventDefault();
    setMessage('registerMessage');

    const displayName = el('registerDisplayName')?.value.trim() || '';
    const email = el('registerEmail')?.value.trim().toLowerCase() || '';
    const username = el('registerUsername')?.value.trim() || '';
    const password = el('registerPassword')?.value || '';
    const confirmPassword = el('registerConfirmPassword')?.value || '';

    if (displayName.length < 2) {
      setMessage('registerMessage', 'Enter a valid display name.');
      return;
    }
    if (email && !/^\S+@\S+\.\S+$/.test(email)) {
      setMessage('registerMessage', 'Enter a valid email address or leave it blank.');
      return;
    }
    if (!/^[A-Za-z0-9._-]{4,30}$/.test(username)) {
      setMessage('registerMessage', registrationMessageForCode('invalid_username'));
      return;
    }
    if (password.length < 6) {
      setMessage('registerMessage', registrationMessageForCode('weak_password'));
      return;
    }
    if (password !== confirmPassword) {
      setMessage('registerMessage', 'The passwords do not match.');
      return;
    }

    setFormBusy('registerForm', true);
    try {
      const result = await window.LSOCloud.registerAccount({ username, password, displayName, email });
      if (!result?.ok) {
        setMessage('registerMessage', registrationMessageForCode(result?.code));
        return;
      }

      el('registerForm')?.reset();
      switchAuthMode('login');
      if (el('loginUsername')) el('loginUsername').value = username;
      if (el('loginPassword')) el('loginPassword').value = '';
      setMessage('loginMessage', 'Registration submitted. The Administrator will choose the final role and access before approval.', true);
    } catch (error) {
      setMessage('registerMessage', error.message || 'The registration could not reach the shared database.');
    } finally {
      setFormBusy('registerForm', false);
    }
  }

  async function handleLogout() {
    stopInactivityTracking();
    clearSession();
    try { await window.LSOCloud.logout(); } catch { /* The local session is still cleared. */ }
    showLoginScreen({ resetValues: true });
  }

  async function saveAccounts(accounts) {
    if (window.LSOCurrentAccount?.role !== 'Administrator') return false;
    try {
      const result = await window.LSOCloud.saveAccounts(accounts);
      accountsCache = Array.isArray(result) ? result.map(normalizeAccount).filter(Boolean) : accountsCache;
      emit('lso:accounts-changed', { count: accountsCache.length, source: 'cloud' });
      return true;
    } catch (error) {
      window.LSOApp?.showToast?.(error.message || 'Account changes could not be saved.', true);
      return false;
    }
  }

  async function deleteAccount(accountId) {
    if (window.LSOCurrentAccount?.role !== 'Administrator') return false;
    try {
      const deleted = await window.LSOCloud.deleteAccount(accountId);
      if (deleted) await refreshAccounts();
      return Boolean(deleted);
    } catch (error) {
      window.LSOApp?.showToast?.(error.message || 'The account could not be deleted.', true);
      return false;
    }
  }

  async function refreshActiveAccount() {
    const stored = readSession();
    if (!stored?.token) {
      showLoginScreen();
      return false;
    }

    try {
      const result = await window.LSOCloud.resumeSession(stored.token);
      if (!result?.ok) {
        clearSession();
        await window.LSOCloud.disconnect();
        // An old/expired browser token is normal lifecycle cleanup. Do not show a
        // persistent red warning on the fresh login screen. Account-state failures
        // (disabled/rejected/pending) remain visible because the user can act on them.
        const code = String(result?.code || '');
        const silentExpiry = code === 'session_expired';
        showLoginScreen();
        if (!silentExpiry) setMessage('loginMessage', loginMessageForCode(code));
        return false;
      }
      return authorize(result.account, stored.token, { resumed: true });
    } catch (error) {
      if (error?.code === 'AUTH_SESSION_INVALID') {
        clearSession();
        await window.LSOCloud.disconnect();
        showLoginScreen();
        return false;
      }
      showLoginScreen({ preserveMessage: true });
      setMessage('loginMessage', error.message || 'The shared database could not be reached.');
      return false;
    }
  }

  let invalidSessionRecovery = null;
  async function handleInvalidSession(event) {
    const failedToken = String(event?.detail?.token || '');
    const activeToken = String(window.LSOCloud?.getSessionToken?.() || '');
    const stored = readSession();
    const storedToken = String(stored?.token || '');
    const authenticated = hasAuthenticatedApplicationState();

    // Once the browser is already on a clean Login screen there is no session left to
    // invalidate. Late failures from an old batch of RPCs must be ignored; otherwise
    // every delayed event resets the form while the user is trying to type.
    if (!authenticated && !activeToken && !storedToken) return;

    // Token-bearing RPCs always report the token that failed. If the failure belongs
    // to an older request, ignore it. This prevents a delayed response from an old
    // browser session from tearing down a login that has just succeeded.
    if (failedToken && activeToken && failedToken !== activeToken) return;
    if (failedToken && storedToken && failedToken !== storedToken && activeToken === storedToken) return;

    // Do not let several RPC failures perform several logout/login-screen transitions.
    if (invalidSessionRecovery) return invalidSessionRecovery;
    invalidSessionRecovery = (async () => {
      clearSession();
      await window.LSOCloud.disconnect();
      showLoginScreen({ resetValues: authenticated });
      setMessage('loginMessage');
      window.dispatchEvent(new CustomEvent('lso:auth-session-recovered', { detail: { reason: 'expired-session', silent: true } }));
      setTimeout(() => el('loginUsername')?.focus(), 30);
    })().finally(() => { invalidSessionRecovery = null; });
    return invalidSessionRecovery;
  }

  function wireAuthEvents() {
    el('loginTab')?.addEventListener('click', () => switchAuthMode('login'));
    el('registerTab')?.addEventListener('click', () => switchAuthMode('register'));
    el('loginForm')?.addEventListener('submit', handleLogin);
    el('registerForm')?.addEventListener('submit', handleRegistration);
    el('logoutButton')?.addEventListener('click', handleLogout);
    // V119: the Logout button inside the Account panel must run the SAME logout
    // process as the dock Log Out icon. It is a dedicated button inside the
    // popover; the Account icon itself only toggles the panel and never logs out.
    // Close the panel first so it does not linger over the login screen, then
    // tear down the session. stopPropagation keeps the panel's outside-click
    // closer from interfering before the session is cleared.
    el('popoverLogout')?.addEventListener('click', (event) => {
      event.stopPropagation();
      const popover = el('profilePopover');
      if (popover) popover.classList.add('hidden');
      handleLogout();
    });
    window.addEventListener('lso:session-invalid', handleInvalidSession);
    // BFCache/tab restoration can revive DOM attributes from an interrupted login
    // request. Reassert a usable Login form whenever an unauthenticated page returns.
    window.addEventListener('pageshow', () => {
      if (!hasAuthenticatedApplicationState()) restoreLoginInteractivity({ resetValues: false });
    });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && !hasAuthenticatedApplicationState()) {
        restoreLoginInteractivity({ resetValues: false });
      }
    });

    document.querySelectorAll('[data-password-target]').forEach((button) => {
      button.addEventListener('click', () => {
        const input = el(button.dataset.passwordTarget);
        if (!input) return;
        const isHidden = input.type === 'password';
        input.type = isHidden ? 'text' : 'password';
        button.textContent = isHidden ? 'Hide' : 'Show';
        button.setAttribute('aria-label', isHidden ? 'Hide password' : 'Show password');
      });
    });
  }

  window.LSOAuth = {
    restoreLoginInteractivity: () => restoreLoginInteractivity({ resetValues: false }),
    loadAccounts: () => accountsCache.map((account) => ({ ...account })),
    saveAccounts,
    deleteAccount,
    refreshAccounts,
    getActiveAccount: () => window.LSOCurrentAccount ? { ...window.LSOCurrentAccount } : null,
    signOut: handleLogout,
    refreshActiveAccount,
    securitySettings: {
      maxFailedAttempts: MAX_FAILED_ATTEMPTS,
      cooldownMinutes: LOGIN_COOLDOWN_MS / 60000,
      inactivityMinutes: INACTIVITY_TIMEOUT_MS / 60000
    }
  };

  async function initializeAuth() {
    lockApplicationShell();
    installAuthenticationGateObserver();
    wireAuthEvents();
    bindActivityListeners();
    try {
      const storedBuild = sessionStorage.getItem(SESSION_BUILD_KEY) || '';
      if (storedBuild !== SESSION_BUILD) {
        sessionStorage.removeItem(SESSION_KEY);
        sessionStorage.setItem(SESSION_BUILD_KEY, SESSION_BUILD);
      }
    } catch { /* Browser storage can be blocked. */ }
    showLoginScreen({ resetValues: true });

    if (!window.LSOCloud?.isConfigured?.()) {
      setMessage('loginMessage', 'Supabase is not configured correctly. Add the exact Project URL and publishable key to supabase-config.js.');
      return;
    }

    try {
      await window.LSOCloud.checkConnection();
      const stored = readSession();
      if (stored?.token) {
        await refreshActiveAccount();
      }
    } catch (error) {
      showLoginScreen({ preserveMessage: true });
      setMessage('loginMessage', error.message || 'The Supabase project could not be reached.');
    }
  }

  // V74 responsive fix (F0): re-apply the shell layout when the media contract flips.
  const shellLayoutMedia = window.LSOShellLayout?.media || window.matchMedia?.(SHELL_LAYOUT_QUERY);
  if (shellLayoutMedia?.addEventListener) {
    shellLayoutMedia.addEventListener('change', () => window.setTimeout(syncShellLayoutMode, 60));
  } else if (shellLayoutMedia?.addListener) {
    shellLayoutMedia.addListener(() => window.setTimeout(syncShellLayoutMode, 60));
  }

  initializeAuth().catch((error) => {
    showLoginScreen({ preserveMessage: true });
    setMessage('loginMessage', error.message || 'The online account system could not be initialized.');
  });
})();
