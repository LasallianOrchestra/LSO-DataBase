/* ============================================================================
   LSO V123 — "ACCOUNT PASSWORD VAULT" client contract check.

   The vault must reach the database through ONE narrow, typed wrapper
   (window.LSOCloud.passwordVault) instead of calling the shared Supabase
   client itself. The shared client's rpc() helper rewrites a routine
   "the vault is locked" answer into a shared-data error, so the vault needs
   its own door.

   These are source-level checks: they read the shipped files and confirm the
   contract cannot quietly regress.

   Checks:
     1. the cloud layer publishes a Password Vault wrapper;
     2. the wrapper covers exactly the seven vault functions;
     3. the wrapper sends each function under its own real RPC name;
     4. the wrapper keeps the database's own message;
     5. the wrapper refuses a short or missing token before it reaches the
        database;
     6. the wrapper never falls back to the shared rpc() helper;
     7. the vault UI calls only the wrapper;
     8. the vault UI never touches the raw Supabase client;
     9. the vault UI never spells out a database function name;
    10. the vault UI names the approved account scope.
   ============================================================================ */
import fs from 'fs';
import path from 'path';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const results = [];
function check(name, condition, detail = '') {
  results.push({ name, ok: Boolean(condition), detail });
  console.log(`${condition ? '[PASS]' : '[FAIL]'} ${name}${detail ? ` — ${detail}` : ''}`);
}

const cloud = fs.readFileSync(path.join(ROOT, 'cloud-staff-v8.js'), 'utf8');
const vault = fs.readFileSync(path.join(ROOT, 'account-password-vault-v123.js'), 'utf8');

/* ---------------------------------------------------------- 1. the wrapper */
check('The cloud layer publishes a Password Vault wrapper',
  /passwordVault\s*[:=]/.test(cloud) && /window\.LSOCloud/.test(cloud));

/* --------------------------------------------------- 2. exactly seven calls */
const wrapperBlock = cloud.match(/const passwordVault\s*=\s*\{([\s\S]*?)\n  \};/);
check('The wrapper exists as a single named object', Boolean(wrapperBlock));

const wrapperActions = wrapperBlock
  ? [...wrapperBlock[1].matchAll(/^\s*(\w+)\s*:/gm)].map((match) => match[1])
  : [];
const expectedActions = ['unlock', 'lock', 'status', 'list', 'verify', 'reset', 'audit'];
check('The wrapper covers exactly the seven vault actions',
  wrapperActions.length === expectedActions.length
  && expectedActions.every((action) => wrapperActions.includes(action)),
  wrapperActions.join(', '));

/* ------------------------------------------- 3. the real RPC names are used */
const expectedRpcNames = {
  unlock: 'lso_password_vault_unlock',
  lock: 'lso_password_vault_lock',
  status: 'lso_password_vault_status',
  list: 'lso_password_vault_list',
  verify: 'lso_password_vault_verify',
  reset: 'lso_password_vault_reset',
  audit: 'lso_password_vault_audit'
};
const nameMapBlock = cloud.match(/VAULT_RPC_NAMES\s*=\s*Object\.freeze\(\{([\s\S]*?)\n\s*\}\)/);
const nameMap = nameMapBlock
  ? Object.fromEntries([...nameMapBlock[1].matchAll(/(\w+)\s*:\s*'([^']+)'/g)].map((m) => [m[1], m[2]]))
  : {};
const wrongNames = Object.entries(expectedRpcNames).filter(([action, rpc]) => nameMap[action] !== rpc);
check('Every wrapper action sends its own real RPC name',
  wrongNames.length === 0, wrongNames.map(([a, r]) => `${a} -> ${nameMap[a]} (expected ${r})`).join('; '));

/* --------------------------------------- 4. the database message is kept */
const rpcHelper = cloud.match(/async function vaultRpc[\s\S]*?\n  \}/);
check('The wrapper has its own request helper', Boolean(rpcHelper));
check('The wrapper passes the database message through unchanged',
  Boolean(rpcHelper) && /error\?\.message/.test(rpcHelper[0]) && !/shared/i.test(rpcHelper[0].split('\n').filter((line) => /error\?\.message/.test(line)).join('')));

/* ------------------------------------------ 5. a token is always required */
check('The wrapper refuses a missing or short token before it reaches the database',
  Boolean(rpcHelper)
  && /token\.length\s*<\s*32/.test(rpcHelper[0])
  && /p_vault_token/.test(rpcHelper[0])
  && /p_token/.test(rpcHelper[0]));

/* ------------------------------- 6. the wrapper does not use shared rpc() */
const sharedRpcCall = rpcHelper ? /[^.\w]rpc\s*\(/.test(rpcHelper[0]) : true;
check('The wrapper does not fall back to the shared rpc() helper', !sharedRpcCall);
check('The wrapper talks to the Supabase client directly',
  Boolean(rpcHelper) && /client\.rpc\s*\(/.test(rpcHelper[0]));

/* ----------------------------------------- 7. the UI calls only the wrapper */
const vaultCalls = [...vault.matchAll(/vaultCall\(\s*'(\w+)'/g)].map((m) => m[1]);
const usedActions = [...new Set(vaultCalls)];
check('The vault UI calls the wrapper for every vault action',
  usedActions.length > 0
  && usedActions.every((action) => expectedActions.includes(action)),
  usedActions.join(', '));
check('The vault UI reaches the database through the wrapper only',
  /window\.LSOCloud\??\.passwordVault/.test(vault)
  && !/client\.rpc\s*\(/.test(vault));

/* ------------------------------- 8. the UI never touches the raw client */
const rawClient = /LSOCloud\??\.client|LSOCloud\??\.\w*[cC]lient\b/.test(vault);
check('The vault UI never touches the raw Supabase client', !rawClient);

/* ---------------------------------- 9. the UI never invents RPC names */
/* Comments may name a function (to explain it), but no executable code in the
   vault UI may refer to a database function directly. */
const vaultCode = vault
  .replace(/\/\*[\s\S]*?\*\//g, ' ')
  .replace(/(^|[^:])\/\/.*$/gm, '$1');
const inventedRpc = /lso_password_vault_\w+/.test(vaultCode);
check('The vault UI never spells out a database function name', !inventedRpc);

/* --------------------------------------------- 10. the scope is announced */
check('The vault UI states the approved account scope',
  /member/i.test(vault) && /trainee/i.test(vault) && /probationary/i.test(vault));
check('The vault UI says officer and Staff Accounts are out of scope',
  /Staff Account/i.test(vault) && /out of scope|outside the scope/i.test(vault));

const passed = results.filter((item) => item.ok).length;
console.log(`\n${passed}/${results.length} client contract checks passed.`);
process.exit(passed === results.length ? 0 : 1);
