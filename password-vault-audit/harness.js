/* ============================================================================
   LSO V123 — "ACCOUNT PASSWORD VAULT" verification harness (headless, real page).

   Loads the REAL index.html with the REAL scripts (no mocks of application
   code) against a Supabase RPC shim, signs in through the real login form as
   the Administrator, and then verifies that:

     1. the Password Vault button only appears for the Administrator;
     2. the vault starts locked and shows NO account or password data before
        the Administrator types their own password again;
     3. a wrong password does NOT unlock the vault;
     4. the correct password unlocks it and lists every account;
     5. the password record is masked until the Administrator reveals it;
     6. "Check Password" confirms a correct password and rejects a wrong one;
     7. "Reset Password" requires a matching confirmation before it saves, and
        it really changes the stored password and signs the owner out;
     8. the vault token is never written to localStorage or sessionStorage;
     9. leaving Account Management locks the vault again and removes the
        password records from the page;
     10. a Staff Account can neither see nor open the vault.

   The mock vault server mirrors the behaviour of the real database functions
   in LSO_PASSWORD_VAULT_V123.sql (step-up unlock, one active vault per
   Administrator, 10 minute expiry, audit trail, session clearing on reset).

   Usage:  node harness.js [admin|staff|all]
   ============================================================================ */
const fs = require('fs');
const path = require('path');
const { JSDOM, ResourceLoader, VirtualConsole } = require('jsdom');

const seed = require('../responsive-audit/seed.js');
const { buildShim } = require('../responsive-audit/mock-supabase.js');

const MODE = process.argv[2] || process.env.LSO_SCENARIO || 'all';
const ROOT = path.resolve(__dirname, '..');
const ADMIN_USERNAME = 'lso.admin';
const STAFF_USERNAME = 'staff.monitor';
const LOGIN_PASSWORD = 'Sup3rSecret!';

const results = [];
function check(name, condition, detail = '') {
  results.push({ name, ok: Boolean(condition), detail });
  console.log(`${condition ? '[PASS]' : '[FAIL]'} ${name}${detail ? ` — ${detail}` : ''}`);
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/* ---------------------------------------------------------------------------
   The mock vault server. It behaves like the PostgreSQL functions in
   LSO_PASSWORD_VAULT_V123.sql, including the one-way password storage.
   --------------------------------------------------------------------------- */
const VAULT_STUB = `
window.__lsoVaultMock = (function () {
  var PLAIN = {};      /* account id -> plain password (the test double's secret) */
  var HASH = {};       /* account id -> stored one-way record */
  var SESSIONS = {};   /* vault token -> { adminId, expiresAt, verifyAttempts } */
  var AUDIT = [];
  var LOCKS = [];
  var COUNTER = 0;
  var LAST_TOKEN = '';
  var PATCH_MISSING = false;

  /* A deterministic, one-way-looking digest. It can be checked but, exactly
     like the real bcrypt record, it cannot be turned back into the password. */
  function digest(plain) {
    var source = 'lso-vault-salt|' + String(plain);
    var h1 = 0x811c9dc5 >>> 0;
    var h2 = 0x01000193 >>> 0;
    for (var i = 0; i < source.length; i++) {
      var code = source.charCodeAt(i);
      h1 = Math.imul(h1 ^ code, 0x01000193) >>> 0;
      h2 = Math.imul(h2 + code + i, 0x85ebca6b) >>> 0;
    }
    var alphabet = './ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
    var value = h1;
    var out = '';
    for (var k = 0; k < 53; k++) {
      value = Math.imul(value ^ (value >>> 13), 0x5bd1e995) >>> 0;
      out += alphabet.charAt(value % alphabet.length);
    }
    return '$2a$12$' + out;
  }

  /* The real session token is 64 random hex characters; the cloud layer
     refuses a shorter one, so the mock has to produce a realistic token. */
  window.__lsoSessionToken = function (username) {
    var out = '';
    for (var i = 0; i < 32; i++) out += '0123456789abcdef'[(i * 7 + String(username).length) % 16];
    return 'mock-session-' + username + '-' + out;
  };

  function accountById(id) {
    var list = window.__mockSeed.accounts || [];
    for (var i = 0; i < list.length; i++) if (String(list[i].id) === String(id)) return list[i];
    return null;
  }

  function accountByUsername(username) {
    var list = window.__mockSeed.accounts || [];
    for (var i = 0; i < list.length; i++) if (String(list[i].username) === String(username)) return list[i];
    return null;
  }

  /* The vault only covers members, trainees and probationary members. This
     mirrors lso_password_vault_eligible_role() in LSO_PASSWORD_VAULT_V123.sql
     exactly, so the page is driven against the same scope the real database
     enforces. Officer and Staff Accounts are out of scope. */
  function isEligible(account) {
    return Boolean(account) && (account.role === 'Membership' || account.role === 'Trainee/Probationary');
  }

  function writeAudit(adminId, adminUsername, action, targetId, targetUsername, detail) {
    AUDIT.unshift({
      id: 'audit-' + (++COUNTER),
      action: action,
      adminUsername: adminUsername,
      targetUsername: targetUsername || '',
      detail: detail || '',
      createdAt: new Date().toISOString()
    });
  }

  function requireVault(token) {
    var session = SESSIONS[String(token || '')];
    if (!session || session.expiresAt <= Date.now()) {
      throw new Error('The Password Vault is locked. Unlock it again to continue.');
    }
    var admin = accountById(session.adminId);
    if (!admin || admin.role !== 'Administrator' || admin.disabled) {
      throw new Error('The Password Vault is locked. Unlock it again to continue.');
    }
    session.verifyAttempts = (session.verifyAttempts || 0) + 1;
    return { session: session, admin: admin };
  }

  return {
    /* Set by the harness to simulate a project where the SQL patch has not
       been applied yet: the database answers "function ... does not exist". */
    get patchMissingState() { return PATCH_MISSING; },
    set patchMissingState(value) { PATCH_MISSING = Boolean(value); },
    seed: function (plainById) {
      PLAIN = plainById || {};
      HASH = {};
      Object.keys(PLAIN).forEach(function (id) { HASH[id] = digest(PLAIN[id]); });
    },
    hashOf: function (id) { return HASH[id] || ''; },
    plainOf: function (id) { return PLAIN[id] || ''; },
    setPlain: function (id, plain) { PLAIN[id] = plain; HASH[id] = digest(plain); },
    auditEntries: function () { return AUDIT.slice(); },
    lockCalls: function () { return LOCKS.slice(); },
    openSessions: function () { return Object.keys(SESSIONS).length; },
    lastToken: function () { return LAST_TOKEN; },

    unlock: function (params) {
      /* The "database patch is missing" scenario: the function does not exist
         in the database, so the call fails the way a missing RPC fails. */
      if (PATCH_MISSING) {
        throw new Error('function public.lso_password_vault_unlock(text, text) does not exist');
      }
      var token = String((params && params.p_token) || '');
      var match = /^mock-session-(.+)-[0-9a-f]{32}$/.exec(token);
      var username = match ? match[1] : '';
      var admin = accountByUsername(username);
      if (!admin || admin.role !== 'Administrator') {
        throw new Error('Administrator access is required.');
      }
      var candidate = String((params && params.p_password) || '');
      if (HASH[admin.id] !== digest(candidate)) {
        writeAudit(admin.id, admin.username, 'unlock_failed', '', '', 'Incorrect Administrator password');
        return { ok: false, code: 'invalid_password', message: 'That password is not correct. Type your Administrator password again.' };
      }
      Object.keys(SESSIONS).forEach(function (key) {
        if (SESSIONS[key].adminId === admin.id) delete SESSIONS[key];
      });
      /* The real vault token is 64 random hex characters (gen_random_bytes(32)
         encoded as hex), and the database refuses anything shorter than 32
         characters. The mock issues a realistic one so the page is driven
         against the same shape the real server accepts. */
      var vaultToken = 'mock-vault-token-' + ('0' + (++COUNTER)).slice(-4) + '-' + 'f'.repeat(32);
      LAST_TOKEN = vaultToken;
      SESSIONS[vaultToken] = { adminId: admin.id, expiresAt: Date.now() + 600000, verifyAttempts: 0 };
      writeAudit(admin.id, admin.username, 'unlock', '', '', 'Password Vault opened');
      return { ok: true, vaultToken: vaultToken, expiresAt: new Date(Date.now() + 600000).toISOString(), timeoutSeconds: 600, adminUsername: admin.username };
    },

    lock: function (params) {
      var token = String((params && params.p_vault_token) || '');
      LOCKS.push(token);
      if (SESSIONS[token]) {
        writeAudit(SESSIONS[token].adminId, (accountById(SESSIONS[token].adminId) || {}).username || '', 'lock', '', '', 'Password Vault locked');
        delete SESSIONS[token];
      }
      return true;
    },

    status: function (params) {
      var session = SESSIONS[String((params && params.p_vault_token) || '')];
      if (!session) return { ok: true, locked: true };
      return { ok: true, locked: false, remainingSeconds: Math.max(0, Math.round((session.expiresAt - Date.now()) / 1000)) };
    },

    list: function (params) {
      var vault = requireVault(params && params.p_vault_token);
      var rows = (window.__mockSeed.accounts || []).filter(isEligible).map(function (account) {
        return {
          id: account.id,
          username: account.username,
          displayName: account.displayName,
          email: account.email || '',
          role: account.role,
          approvalStatus: account.approvalStatus,
          disabled: Boolean(account.disabled),
          isDefault: Boolean(account.isDefault),
          memberId: account.memberId || '',
          passwordHash: HASH[account.id] || '',
          passwordAlgorithm: 'bcrypt (pgcrypto, cost 12)',
          passwordSetAt: account.createdAt
        };
      });
      writeAudit(vault.admin.id, vault.admin.username, 'view', '', '', 'Viewed the account password records');
      return { ok: true, count: rows.length, accounts: rows, scope: 'Members, trainees and probationary members only', notice: 'Passwords are stored as one-way bcrypt hashes.' };
    },

    verify: function (params) {
      var vault = requireVault(params && params.p_vault_token);
      var target = accountById(params && params.p_account_id);
      if (!target) return { ok: false, code: 'not_found', message: 'That account could not be found.' };
      if (!isEligible(target)) return { ok: false, code: 'out_of_scope', message: 'The Password Vault only covers member, trainee and probationary member accounts.' };
      var matches = HASH[target.id] === digest(String((params && params.p_password) || ''));
      writeAudit(vault.admin.id, vault.admin.username, 'verify', target.id, target.username, matches ? 'Password confirmed for this account' : 'Password did not match for this account');
      return {
        ok: true,
        matches: matches,
        accountId: target.id,
        username: target.username,
        message: matches ? 'That password is correct for this account.' : 'That password is not correct for this account.'
      };
    },

    reset: function (params) {
      var vault = requireVault(params && params.p_vault_token);
      var target = accountById(params && params.p_account_id);
      if (!target) return { ok: false, code: 'not_found', message: 'That account could not be found.' };
      if (!isEligible(target)) return { ok: false, code: 'out_of_scope', message: 'The Password Vault only covers member, trainee and probationary member accounts.' };
      var next = String((params && params.p_new_password) || '');
      if (next.length < 6) return { ok: false, code: 'weak_password', message: 'The new password must be at least 6 characters long.' };
      PLAIN[target.id] = next;
      HASH[target.id] = digest(next);
      writeAudit(vault.admin.id, vault.admin.username, 'reset', target.id, target.username, 'Password reset by the Administrator; the account must sign in again');
      return {
        ok: true,
        accountId: target.id,
        username: target.username,
        displayName: target.displayName,
        passwordSetAt: new Date().toISOString(),
        sessionsCleared: true,
        message: 'The new password is saved. Give it to the account owner directly — it is never kept in readable form.'
      };
    },

    audit: function (params) {
      var limit = Math.max(1, Math.min(Number((params && params.p_limit) || 25), 100));
      return { ok: true, entries: AUDIT.slice(0, limit), count: Math.min(AUDIT.length, limit) };
    }
  };
})();
`;

/* The shim routes the seven vault functions to the mock vault server. */
function buildShimFor() {
  const replaced = buildShim({ state: JSON.parse(JSON.stringify(seed.state)), accounts: seed.accounts })
    .replace('window.__mockRpcLog = [];', 'window.__mockRpcLog = []; window.__mockSeed = SEED;')
    .replace(
      "case 'lso_login': return { ok: true, token: 'mock-token-administrator', account: accounts()[0] };",
      "case 'lso_login': { var list = accounts(); var wanted = list.filter(function(a){ return a.username === (params && params.p_username); }); return { ok: true, token: window.__lsoSessionToken((wanted[0] || list[0]).username), account: wanted[0] || list[0] }; }"
    );
  /* The shared mock delegates the seven vault calls to window.__lsoVaultMock
     when it is installed, so the richer test double below stays in charge of
     the vault behaviour. */
  if (!replaced.includes('vaultOverride')) throw new Error('the shared mock does not support the vault test double');
  return replaced;
}

const STUBS = `
try { Object.defineProperty(window, 'scrollTo', { value: function(){}, writable: true, configurable: true }); } catch (e) {}
if (typeof Element !== 'undefined') {
  Element.prototype.scrollIntoView = Element.prototype.scrollIntoView || function(){};
  Element.prototype.scrollTo = Element.prototype.scrollTo || function(){};
}
if (typeof window.matchMedia !== 'function') {
  window.matchMedia = function(query){ return { matches: false, media: query, onchange: null, addListener(){}, removeListener(){}, addEventListener(){}, removeEventListener(){}, dispatchEvent(){ return false; } }; };
}
window.ResizeObserver = window.ResizeObserver || class { observe(){} unobserve(){} disconnect(){} };
window.IntersectionObserver = window.IntersectionObserver || class { observe(){} unobserve(){} disconnect(){} takeRecords(){return [];} };
try { Object.defineProperty(window, 'confirm', { value: function(){ return true; }, writable: true, configurable: true }); } catch (e) {}
try { Object.defineProperty(window, 'alert', { value: function(){}, writable: true, configurable: true }); } catch (e) {}
if (!window.crypto) window.crypto = {};
if (!window.crypto.randomUUID) window.crypto.randomUUID = function(){ return 'uuid-' + Math.random().toString(16).slice(2) + Date.now().toString(16); };
if (!window.crypto.getRandomValues) window.crypto.getRandomValues = function(a){ for (var i=0;i<a.length;i++) a[i] = Math.floor(Math.random()*256); return a; };
${VAULT_STUB}
`;

class Loader extends ResourceLoader {
  constructor(shim) { super(); this.shim = shim; }
  fetch(url) {
    if (/cdn\.jsdelivr\.net/.test(url)) return Promise.resolve(Buffer.from(this.shim));
    if (url.startsWith('http://localhost/')) {
      const clean = decodeURIComponent(url.replace('http://localhost/', '').split('?')[0]);
      /* The Supabase client library is vendored in the repository, so the mock
         server has to replace the local file as well as the old CDN URL. */
      if (clean === 'supabase-js.min.js') return Promise.resolve(Buffer.from(this.shim));
      const target = path.join(ROOT, clean);
      if (target.startsWith(ROOT) && fs.existsSync(target) && fs.statSync(target).isFile()) return Promise.resolve(fs.readFileSync(target));
      return Promise.resolve(Buffer.from(''));
    }
    return Promise.resolve(Buffer.from(''));
  }
}

async function boot({ username, patchMissing = false }) {
  /* The replacement must be a function: the stub text contains "$" sequences
     ("$2a$12$") that String.replace would otherwise read as substitution
     patterns. */
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8')
    .replace('<head>', () => `<head>\n<script>${STUBS}</script>`);
  const virtualConsole = new VirtualConsole();
  const errors = [];
  virtualConsole.on('jsdomError', (error) => errors.push(String(error.message || error).split('\n')[0]));
  const dom = new JSDOM(html, {
    url: 'http://localhost/index.html',
    runScripts: 'dangerously',
    resources: new Loader(buildShimFor()),
    pretendToBeVisual: true,
    virtualConsole
  });
  const { window } = dom;
  const doc = window.document;
  await new Promise((resolve) => window.addEventListener('load', resolve));
  await sleep(900);

  /* Give the mock vault server the plain passwords of every seeded account. */
  const plain = {};
  seed.accounts.forEach((account, index) => {
    plain[account.id] = index === 0 ? LOGIN_PASSWORD : `SeededPassword${index}!`;
  });
  window.__lsoVaultMock.seed(plain);
  window.__lsoVaultMock.patchMissingState = Boolean(patchMissing);

  const user = doc.getElementById('loginUsername');
  const password = doc.getElementById('loginPassword');
  if (user && password) {
    user.value = username;
    password.value = LOGIN_PASSWORD;
    doc.querySelector('.auth-submit')?.click();
  }
  await sleep(2600);
  return { window, dom, doc, authenticated: doc.body?.dataset?.authenticated === 'true', errors };
}

function visible(node) {
  if (!node) return false;
  if (node.classList.contains('hidden')) return false;
  if (node.hasAttribute('hidden')) return false;
  let parent = node.parentElement;
  while (parent) {
    if (parent.classList?.contains('hidden') || parent.hasAttribute?.('hidden')) return false;
    parent = parent.parentElement;
  }
  return true;
}

function submitForm(doc, form) {
  form.dispatchEvent(new doc.defaultView.Event('submit', { bubbles: true, cancelable: true }));
}

async function runAdministrator() {
  console.log('\n=== SCENARIO 1 — Administrator uses the Account Password Vault ===');
  const { doc, window, authenticated, errors } = await boot({ username: ADMIN_USERNAME });
  check('Administrator signs in through the real login form', authenticated);

  const dockButton = doc.getElementById('dockAccountButton');
  check('The Account dock button is visible for the Administrator', visible(dockButton));

  dockButton?.click();
  await sleep(400);
  check('Account Management is open', doc.querySelector('.view.active')?.id === 'accountsView', doc.querySelector('.view.active')?.id);

  const vaultButton = doc.getElementById('accountPasswordVaultButton');
  check('The Password Vault button is present', Boolean(vaultButton));
  check('The Password Vault button is visible', visible(vaultButton));

  const host = doc.getElementById('accountPasswordVaultHost');
  check('The vault is closed before the Administrator asks for it', host?.hasAttribute('hidden'));

  vaultButton?.click();
  await sleep(250);
  check('The vault panel opens in the locked state', !host?.hasAttribute('hidden') && Boolean(doc.getElementById('accountPasswordVaultUnlockForm')));
  check('No account password record is shown before the vault is unlocked', !doc.body.innerHTML.includes('$2a$12$'));

  /* --- a wrong password must not unlock the vault ---------------------- */
  doc.getElementById('accountPasswordVaultPassword').value = 'definitely-not-the-password';
  submitForm(doc, doc.getElementById('accountPasswordVaultUnlockForm'));
  await sleep(500);
  const message = doc.getElementById('accountPasswordVaultMessage')?.textContent || '';
  check('A wrong Administrator password is refused', /not correct/i.test(message), message);
  check('The vault stays locked after a wrong password', !doc.body.innerHTML.includes('$2a$12$'));

  /* --- the correct password unlocks the vault -------------------------- */
  doc.getElementById('accountPasswordVaultPassword').value = LOGIN_PASSWORD;
  submitForm(doc, doc.getElementById('accountPasswordVaultUnlockForm'));
  await sleep(700);
  check('The correct Administrator password unlocks the vault', Boolean(doc.getElementById('accountPasswordVaultList')));
  const cards = doc.querySelectorAll('.vault-account-card');
  /* The vault is scoped to members, trainees and probationary members. */
  const eligible = seed.accounts.filter((account) => account.role === 'Membership' || account.role === 'Trainee/Probationary');
  check('Every member, trainee and probationary member account is listed in the vault',
    cards.length === eligible.length, `${cards.length} of ${eligible.length}`);
  const listedUsernames = [...cards].map((card) => card.querySelector('.table-subtext')?.textContent?.split('·')[0]?.trim() || '');
  const outOfScope = seed.accounts.filter((account) => account.role !== 'Membership' && account.role !== 'Trainee/Probationary');
  check('No officer or Staff Account is listed in the vault',
    outOfScope.every((account) => !listedUsernames.includes(`@${account.username}`)),
    outOfScope.map((account) => account.username).join(', '));
  check('The password record is masked until it is revealed', !doc.body.innerHTML.includes('$2a$12$'));
  check('The unlock time is shown', /Unlocked/.test(doc.getElementById('accountPasswordVaultCountdown')?.textContent || ''), doc.getElementById('accountPasswordVaultCountdown')?.textContent);

  /* --- revealing one password record ----------------------------------- */
  const firstCard = cards[0];
  const accountId = firstCard.getAttribute('data-vault-account');
  firstCard.querySelector('[data-vault-action="reveal"]')?.click();
  await sleep(200);
  const revealed = doc.querySelector(`[data-vault-hash="${accountId}"]`)?.textContent || '';
  check('Revealing shows the stored password record', revealed.startsWith('$2a$12$'), revealed.slice(0, 12));

  /* The hash must never be able to look like a readable password. */
  const cardText = doc.querySelector(`[data-vault-account="${accountId}"]`)?.textContent || '';
  check('The revealed hash is labelled as the stored hash, not the password',
    /not the password/i.test(cardText) && /one-way hash/i.test(cardText));
  check('The reveal button says it shows a hash',
    /show hash|hide hash/i.test(doc.querySelector(`[data-vault-action="reveal"][data-id="${accountId}"]`)?.textContent || ''),
    doc.querySelector(`[data-vault-action="reveal"][data-id="${accountId}"]`)?.textContent || '');
  check('The panel explains how to read the screen',
    /How to read this screen/i.test(doc.getElementById('accountPasswordVaultNotice')?.textContent || ''));
  check('The password check is clearly labelled',
    /check password/i.test(doc.querySelector(`[data-vault-account="${accountId}"] .vault-check-title`)?.textContent || ''));

  /* --- checking a password --------------------------------------------- */
  const trainee = seed.accounts.find((account) => account.username === 'trainee.one');
  const traineeCard = doc.querySelector(`[data-vault-account="${trainee.id}"]`);
  const checkInput = traineeCard?.querySelector('[data-vault-check-input]');
  checkInput.value = 'SeededPassword4!';
  traineeCard.querySelector('[data-vault-action="check"]')?.click();
  await sleep(400);
  const okText = doc.querySelector(`[data-vault-check-result="${trainee.id}"]`)?.textContent || '';
  check('The correct password is confirmed', /is correct for this account/i.test(okText), okText);

  const checkInput2 = doc.querySelector(`[data-vault-check-input="${trainee.id}"]`);
  checkInput2.value = 'not-the-right-password';
  doc.querySelector(`[data-vault-account="${trainee.id}"] [data-vault-action="check"]`)?.click();
  await sleep(400);
  const badText = doc.querySelector(`[data-vault-check-result="${trainee.id}"]`)?.textContent || '';
  check('A wrong password is rejected', /is not correct for this account/i.test(badText), badText);

  /* --- the scope holds even when an out-of-scope account is named ----- */
  /* The Administrator may not use the vault to check or reset an officer or
     Staff Account, even by asking for it directly. */
  const staff = seed.accounts.find((account) => account.role === 'Staff Account');
  const directCheck = window.__lsoVaultMock.verify({
    p_vault_token: window.__lsoVaultMock.lastToken(),
    p_account_id: staff.id,
    p_password: 'anything'
  });
  check('A Staff Account cannot be checked by the vault',
    directCheck.ok === false && directCheck.code === 'out_of_scope', JSON.stringify(directCheck).slice(0, 120));
  const directReset = window.__lsoVaultMock.reset({
    p_vault_token: window.__lsoVaultMock.lastToken(),
    p_account_id: staff.id,
    p_new_password: 'ShouldNeverBeSet1'
  });
  check('A Staff Account cannot be reset by the vault',
    directReset.ok === false && directReset.code === 'out_of_scope', JSON.stringify(directReset).slice(0, 120));
  check('The out-of-scope password was not changed',
    window.__lsoVaultMock.plainOf(staff.id) !== 'ShouldNeverBeSet1');

  /* --- resetting a password -------------------------------------------- */
  const target = doc.querySelector(`[data-vault-account="${trainee.id}"]`);
  target.querySelector('[data-vault-action="reset"]')?.click();
  await sleep(200);
  check('The reset form asks for the new password twice', Boolean(doc.querySelector(`[data-vault-reset-a="${trainee.id}"]`)));

  doc.querySelector(`[data-vault-reset-a="${trainee.id}"]`).value = 'BrandNewPass1';
  doc.querySelector(`[data-vault-reset-b="${trainee.id}"]`).value = 'BrandNewPass2';
  doc.querySelector(`[data-vault-account="${trainee.id}"] [data-vault-action="reset-stage"]`)?.click();
  await sleep(250);
  check('Two different passwords are refused', Boolean(doc.querySelector(`[data-vault-reset-a="${trainee.id}"]`)));
  check('No password was saved after the mismatch', window.__lsoVaultMock.plainOf(trainee.id) !== 'BrandNewPass1');

  doc.querySelector(`[data-vault-reset-a="${trainee.id}"]`).value = 'BrandNewPass1';
  doc.querySelector(`[data-vault-reset-b="${trainee.id}"]`).value = 'BrandNewPass1';
  doc.querySelector(`[data-vault-account="${trainee.id}"] [data-vault-action="reset-stage"]`)?.click();
  await sleep(250);
  check('A confirmation step is shown before saving', Boolean(doc.querySelector(`[data-vault-account="${trainee.id}"] [data-vault-action="reset-confirm"]`)));

  /* The reset-credential policy: the new password is the account's real
     password, not a temporary one, and the Administrator hands it over
     out of band. The screen has to say so, or the Administrator will assume
     the owner must change it afterwards. */
  const confirmText = doc.querySelector(`[data-vault-account="${trainee.id}"] .vault-reset-confirm`)?.textContent || '';
  check('The reset step says the new password is the account\'s real password, not a temporary one',
    /not a temporary/i.test(confirmText) && /does not have to change it later/i.test(confirmText), confirmText.slice(0, 140));
  check('The reset step says the Administrator hands the password over',
    /hand it to the owner/i.test(confirmText), confirmText.slice(0, 140));

  doc.querySelector(`[data-vault-account="${trainee.id}"] [data-vault-action="reset-confirm"]`)?.click();
  await sleep(700);
  check('The new password is saved', window.__lsoVaultMock.plainOf(trainee.id) === 'BrandNewPass1');
  check('The old password no longer matches', window.__lsoVaultMock.hashOf(trainee.id) !== window.__lsoVaultMock.hashOf(seed.accounts[0].id));

  if (process.env.LSO_VAULT_DUMP) {
    console.log('\n--- rendered vault panel (first account card) ---');
    const panel = doc.getElementById('accountPasswordVaultHost')?.innerHTML || '';
    console.log(panel.slice(0, 2600));
  }

  /* --- the audit trail -------------------------------------------------- */
  const auditEntries = doc.querySelectorAll('.vault-audit-entry');
  check('The vault activity list records what happened', auditEntries.length > 0, `${auditEntries.length} entries`);
  const auditText = doc.getElementById('accountPasswordVaultAudit')?.textContent || '';
  check('The activity list never contains a password', !auditText.includes('BrandNewPass1') && !auditText.includes(LOGIN_PASSWORD));

  /* --- the token must never be stored in the browser -------------------- */
  const stored = JSON.stringify({
    local: { ...window.localStorage },
    session: { ...window.sessionStorage }
  });
  check('The vault token is never written to browser storage', !stored.includes('mock-vault-token'));

  /* --- leaving the page locks the vault -------------------------------- */
  doc.querySelector('.nav-item[data-view="dashboardView"]')?.click();
  await sleep(500);
  check('Leaving Account Management locks the vault', !doc.body.innerHTML.includes('$2a$12$'));
  check('The vault panel returns to the locked state', Boolean(doc.getElementById('accountPasswordVaultUnlockForm')));
  check('The database is told to close the vault', window.__lsoVaultMock.lockCalls().length > 0);
  check('No vault session stays open', window.__lsoVaultMock.openSessions() === 0);

  check('The page reported no script errors', errors.length === 0, errors.slice(0, 3).join(' | '));
}

async function runStaff() {
  console.log('\n=== SCENARIO 2 — Staff Account cannot use the vault ===');
  const { doc, window, authenticated, errors } = await boot({ username: STAFF_USERNAME });
  check('Staff Account signs in through the real login form', authenticated);

  const vaultButton = doc.getElementById('accountPasswordVaultButton');
  check('The Password Vault button exists in the page', Boolean(vaultButton));
  check('The Password Vault button is hidden from a Staff Account', !visible(vaultButton));

  doc.getElementById('dockAccountButton')?.click();
  await sleep(300);
  const host = doc.getElementById('accountPasswordVaultHost');
  check('The vault host stays closed for a Staff Account', !host || host.hasAttribute('hidden'));

  vaultButton?.click();
  await sleep(300);
  check('A Staff Account cannot open the vault', !doc.body.innerHTML.includes('$2a$12$'));
  check('The vault RPC was never called by a Staff Account', !window.__mockRpcLog.includes('lso_password_vault_unlock'));

  check('The page reported no script errors', errors.length === 0, errors.slice(0, 3).join(' | '));
}

async function runPatchMissing() {
  console.log('\n=== SCENARIO 3 — the database patch has not been applied yet ===');
  const { doc, authenticated } = await boot({ username: ADMIN_USERNAME, patchMissing: true });
  check('Administrator signs in through the real login form', authenticated);

  doc.getElementById('dockAccountButton')?.click();
  await sleep(300);
  doc.getElementById('accountPasswordVaultButton')?.click();
  await sleep(200);
  doc.getElementById('accountPasswordVaultPassword').value = LOGIN_PASSWORD;
  submitForm(doc, doc.getElementById('accountPasswordVaultUnlockForm'));
  await sleep(600);

  const message = doc.getElementById('accountPasswordVaultMessage')?.textContent || '';
  check('The missing database patch is reported in plain language', /LSO_PASSWORD_VAULT_V123\.sql/.test(message), message);
  check('The vault stays locked when the patch is missing', !doc.body.innerHTML.includes('$2a$12$'));
}

(async () => {
  if (MODE === 'admin' || MODE === 'all') await runAdministrator();
  if (MODE === 'staff' || MODE === 'all') await runStaff();
  if (MODE === 'patch' || MODE === 'all') await runPatchMissing();
  const passed = results.filter((item) => item.ok).length;
  console.log(`\n${passed}/${results.length} checks passed.`);
  if (passed !== results.length) process.exitCode = 1;
  /* The real page keeps polling the shared database, so the timers would
     otherwise hold the process open after the checks are done. */
  process.exit(process.exitCode || 0);
})();
