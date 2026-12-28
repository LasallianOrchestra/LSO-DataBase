/* ---------------------------------------------------------- shared mock check
   The browser Supabase shim in ../responsive-audit/mock-supabase.js is what
   the responsive audit drives the real page against. A generic "{ ok: true }"
   would hide the Password Vault's lifecycle (unlock -> use -> lock) and its
   scope (members, trainees and probationary members only), so this suite
   exercises the shim's vault behaviour directly.

   Run with: node mock-check.mjs                                            */

import { JSDOM } from 'jsdom';
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const { buildShim } = require('../responsive-audit/mock-supabase.js');

const seed = {
  state: {},
  accounts: [
    { id: 'a1', username: 'lso.admin', role: 'Administrator', passwordHash: '$2a$12$admin' },
    { id: 'a2', username: 'member.one', role: 'Membership', passwordHash: '$2a$12$mem' },
    { id: 'a3', username: 'trainee.one', role: 'Trainee/Probationary', passwordHash: '$2a$12$tr' },
    { id: 'a4', username: 'staff.monitor', role: 'Staff Account', passwordHash: '$2a$12$st' },
    { id: 'a5', username: 'gen.secretaire', role: 'General Secretary', passwordHash: '$2a$12$gs' }
  ]
};

const dom = new JSDOM('<!doctype html><html><body></body></html>', { runScripts: 'outside-only' });
const { window } = dom;
window.eval(buildShim(seed));
const client = window.supabase.createClient('http://x', 'key');

const call = async (name, params) => (await client.rpc(name, params)).data;

const results = [];
const check = (label, cond, extra = '') => {
  results.push({ label, ok: Boolean(cond), extra });
  console.log(`[${cond ? 'PASS' : 'FAIL'}] ${label}${cond ? '' : ' — ' + extra}`);
};

// list before unlock must be locked
const before = await call('lso_password_vault_list', { p_vault_token: 'x'.repeat(64) });
check('The vault is locked before it is unlocked', before.ok === false && before.code === 'locked', JSON.stringify(before));

const unlocked = await call('lso_password_vault_unlock', { p_token: 'mock-token-administrator', p_password: 'pw' });
check('The vault unlocks', unlocked.ok === true && String(unlocked.vaultToken).length >= 32, JSON.stringify(unlocked).slice(0, 90));
const token = unlocked.vaultToken;

const list = await call('lso_password_vault_list', { p_vault_token: token });
check('The list only holds member and trainee accounts', list.count === 2, JSON.stringify(list.accounts?.map(a => a.username)));
check('The list names its scope', /members/i.test(list.scope || ''), list.scope);
check('The list explains the one-way hash', /one-way/i.test(list.notice || ''), list.notice);

const verifyIn = await call('lso_password_vault_verify', { p_vault_token: token, p_account_id: 'a2', p_password: 'pw' });
check('An in-scope account can be checked', verifyIn.ok === true, JSON.stringify(verifyIn));

const verifyOut = await call('lso_password_vault_verify', { p_vault_token: token, p_account_id: 'a4', p_password: 'pw' });
check('A Staff Account cannot be checked', verifyOut.ok === false && verifyOut.code === 'out_of_scope', JSON.stringify(verifyOut));

const resetOut = await call('lso_password_vault_reset', { p_vault_token: token, p_account_id: 'a5', p_new_password: 'ShouldNotWork' });
check('A General Secretary cannot be reset', resetOut.ok === false && resetOut.code === 'out_of_scope', JSON.stringify(resetOut));

const resetIn = await call('lso_password_vault_reset', { p_vault_token: token, p_account_id: 'a3', p_new_password: 'BrandNewPass1' });
check('An in-scope account can be reset', resetIn.ok === true, JSON.stringify(resetIn));

const weak = await call('lso_password_vault_reset', { p_vault_token: token, p_account_id: 'a3', p_new_password: 'abc' });
check('A too-short password is refused', weak.ok === false && weak.code === 'weak_password', JSON.stringify(weak));

const audit = await call('lso_password_vault_audit', { p_vault_token: token, p_limit: 20 });
check('The audit trail records the vault activity', audit.ok === true && audit.entries.length >= 4, JSON.stringify(audit.entries?.length));
check('The audit trail never holds a password', !JSON.stringify(audit.entries || []).includes('BrandNewPass1'));

const locked = await call('lso_password_vault_lock', { p_vault_token: token });
check('The vault locks', locked === true, JSON.stringify(locked));
const afterLock = await call('lso_password_vault_list', { p_vault_token: token });
check('The vault is locked after locking', afterLock.ok === false && afterLock.code === 'locked', JSON.stringify(afterLock));

const passed = results.filter((item) => item.ok).length;
console.log(`\n${passed}/${results.length} shared mock checks passed.`);
process.exit(passed === results.length ? 0 : 1);
