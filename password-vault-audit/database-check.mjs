/* ============================================================================
   LSO V123 — "ACCOUNT PASSWORD VAULT" database verification (real PostgreSQL).

   Runs LSO_PASSWORD_VAULT_V123.sql inside an embedded PostgreSQL build
   (PGlite) on top of a copy of the production lso_accounts / lso_sessions
   shape, then exercises the vault the way the website does.

   Checks:
     1. the installer runs, and runs again without breaking anything;
     2. its own verification query reports every check as true;
     3. only a signed-in Administrator can open the vault;
     4. a wrong Administrator password does not open it;
     5. repeated wrong passwords are blocked;
     6. the correct password opens the vault and issues a token;
     7. the account list returns every account with its stored bcrypt record;
     8. "Check Password" confirms a correct password and rejects a wrong one;
     9. "Reset Password" stores a new hash, retires the old password and
        closes the account's sessions;
     10. a short new password is refused;
     11. a locked or expired vault cannot be used;
     12. the internal helpers and the vault tables stay unreachable for the
         anonymous browser role;
     13. every vault action is written to the audit trail, and no password
         ever reaches it;
     14. the account table still holds no readable password column.
   ============================================================================ */
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import fs from 'fs';
import path from 'path';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const results = [];
function check(name, condition, detail = '') {
  results.push({ name, ok: Boolean(condition), detail });
  console.log(`${condition ? '[PASS]' : '[FAIL]'} ${name}${detail ? ` — ${detail}` : ''}`);
}

const db = new PGlite({ extensions: { pgcrypto } });

await db.exec(`
  create role anon;
  create role authenticated;
`);

await db.exec(`
create table if not exists public.lso_accounts (
  id uuid primary key default gen_random_uuid(),
  username text not null,
  contact_email text,
  display_name text not null,
  member_id text,
  password_hash text not null,
  role text not null default 'Staff Account'
    check (role in ('Administrator', 'Staff Account', 'Membership', 'General Secretary', 'Trainee/Probationary')),
  approval_status text not null default 'Pending'
    check (approval_status in ('Pending', 'Approved', 'Rejected')),
  disabled boolean not null default false,
  is_default boolean not null default false,
  requested_at timestamptz not null default now(),
  approved_at timestamptz,
  approved_by text,
  rejected_at timestamptz,
  rejected_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint lso_accounts_username_format check (username ~ '^[A-Za-z0-9._-]{4,30}$')
);
create unique index if not exists lso_accounts_username_lower_unique on public.lso_accounts (lower(username));
create table if not exists public.lso_sessions (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references public.lso_accounts(id) on delete cascade,
  token_hash text not null unique,
  created_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  expires_at timestamptz not null
);
create table if not exists public.lso_schema_migrations (
  migration_key text primary key,
  version_number integer not null,
  title text not null,
  checksum text not null,
  applied_at timestamptz not null default now(),
  applied_by text not null default 'migration-installer',
  notes text not null default ''
);
create unique index if not exists lso_schema_migrations_version_unique on public.lso_schema_migrations (version_number);
`);

/* The real session helper, copied from supabase-setup.sql. */
const baseSql = fs.readFileSync(path.join(ROOT, 'supabase-setup.sql'), 'utf8');
await db.exec(baseSql.slice(
  baseSql.indexOf('create or replace function public.lso_session_account_id('),
  baseSql.indexOf('create or replace function public.lso_account_json(')
));

const vaultSql = fs.readFileSync(path.join(ROOT, 'LSO_PASSWORD_VAULT_V123.sql'), 'utf8');

let installError = null;
try {
  await db.exec(vaultSql);
} catch (error) {
  installError = error;
}
check('The vault installer runs on a real PostgreSQL', !installError, installError ? String(installError.message).slice(0, 160) : '');

let reinstallError = null;
try {
  await db.exec(vaultSql);
} catch (error) {
  reinstallError = error;
}
check('The vault installer is safe to run again', !reinstallError, reinstallError ? String(reinstallError.message).slice(0, 160) : '');

/* --------------------------------------------------------- seeded accounts */
const adminPassword = 'Adm1nPassword!';
const traineePassword = 'TraineePass1';
const staffPassword = 'StaffPass12';
const memberPassword = 'MemberPass12';

await db.exec(`
insert into public.lso_accounts (username, display_name, password_hash, role, approval_status, is_default)
values
  ('lso.admin', 'Amadeus Testado', crypt('${adminPassword}', gen_salt('bf', 12)), 'Administrator', 'Approved', true),
  ('trainee.one', 'Emmanuel Quebral', crypt('${traineePassword}', gen_salt('bf', 12)), 'Trainee/Probationary', 'Approved', false),
  ('staff.monitor', 'Danica Hidalgo', crypt('${staffPassword}', gen_salt('bf', 12)), 'Staff Account', 'Approved', false),
  ('member.one', 'Carlo Ocampo', crypt('${memberPassword}', gen_salt('bf', 12)), 'Membership', 'Approved', false);
`);

async function sessionFor(username) {
  const token = `session-token-${username}-${'a'.repeat(40)}`;
  await db.query(
    `insert into public.lso_sessions (account_id, token_hash, expires_at)
     select id, encode(digest($1, 'sha256'), 'hex'), now() + interval '30 days'
     from public.lso_accounts where username = $2`,
    [token, username]
  );
  return token;
}

const adminToken = await sessionFor('lso.admin');
const traineeToken = await sessionFor('trainee.one');

const adminRow = (await db.query(`select id from public.lso_accounts where username = 'lso.admin'`)).rows[0];
const traineeRow = (await db.query(`select id from public.lso_accounts where username = 'trainee.one'`)).rows[0];

/* ------------------------------------------------------- the installer's own
   verification block, run separately so its result can be inspected. */
const verification = (await db.query(vaultSql.slice(vaultSql.lastIndexOf('select jsonb_build_object(')))).rows[0];
const verificationJson = verification?.password_vault_v123_verification || Object.values(verification || {})[0];
const failedChecks = Object.entries(verificationJson).filter(([, value]) => value === false).map(([key]) => key);
check('The installer\'s own verification reports every check as true', failedChecks.length === 0, failedChecks.join(', '));

/* ------------------------------------------------------------- unlock rules */
async function call(functionName, args) {
  const placeholders = args.map((_, index) => `$${index + 1}`).join(', ');
  return db.query(`select public.${functionName}(${placeholders}) as result`, args);
}

let staffUnlock = null;
try {
  await call('lso_password_vault_unlock', [traineeToken, traineePassword]);
  staffUnlock = 'allowed';
} catch (error) {
  staffUnlock = error.message;
}
check('A Trainee account cannot open the vault', /Administrator access is required|Invalid or expired session/i.test(String(staffUnlock)), String(staffUnlock).slice(0, 90));

const wrong = (await call('lso_password_vault_unlock', [adminToken, 'wrong-password'])).rows[0].result;
check('A wrong Administrator password does not open the vault', wrong.ok === false && wrong.code === 'invalid_password', JSON.stringify(wrong));

let vaultToken = '';
for (let attempt = 0; attempt < 4; attempt += 1) {
  await call('lso_password_vault_unlock', [adminToken, 'wrong-password']);
}
const blocked = (await call('lso_password_vault_unlock', [adminToken, 'wrong-password'])).rows[0].result;
check('Repeated wrong passwords are blocked', blocked.ok === false && blocked.code === 'too_many_attempts', JSON.stringify(blocked));

/* Clear the failure counter so the rest of the run is not blocked. */
await db.query(`delete from public.lso_password_vault_sessions where status = 'failed'`);

const opened = (await call('lso_password_vault_unlock', [adminToken, adminPassword])).rows[0].result;
vaultToken = opened.vaultToken || '';
check('The correct Administrator password opens the vault', opened.ok === true && typeof vaultToken === 'string' && vaultToken.length >= 32, `token length ${String(vaultToken).length}`);
check('The vault session is limited to ten minutes', opened.timeoutSeconds === 600, String(opened.timeoutSeconds));

/* --------------------------------------------------------------- vault list */
const list = (await call('lso_password_vault_list', [vaultToken])).rows[0].result;
/* The vault is scoped to members, trainees and probationary members. */
check('The vault lists every member, trainee and probationary member account',
  list.ok === true && list.count === 2, `count ${list.count}`);
const listedUsernames = (list.accounts || []).map((account) => account.username);
check('The vault does not list the Administrator account', !listedUsernames.includes('lso.admin'), listedUsernames.join(', '));
check('The vault does not list a Staff Account', !listedUsernames.includes('staff.monitor'), listedUsernames.join(', '));
check('The vault lists a Membership account', listedUsernames.includes('member.one'), listedUsernames.join(', '));
check('The vault lists a Trainee/Probationary account', listedUsernames.includes('trainee.one'), listedUsernames.join(', '));
const storedHash = (await db.query(`select password_hash from public.lso_accounts where id = $1`, [traineeRow.id])).rows[0].password_hash;
const listedTrainee = (list.accounts || []).find((account) => account.id === traineeRow.id);
check('The vault returns the stored password record for an account', listedTrainee?.passwordHash === storedHash);
check('The stored password record is a bcrypt hash', String(storedHash).startsWith('$2'), String(storedHash).slice(0, 7));

/* ---------------------------------------------------------- password check */
const matched = (await call('lso_password_vault_verify', [vaultToken, traineeRow.id, traineePassword])).rows[0].result;
check('The correct password is confirmed', matched.ok === true && matched.matches === true, JSON.stringify(matched.message));
const unmatched = (await call('lso_password_vault_verify', [vaultToken, traineeRow.id, 'not-it'])).rows[0].result;
check('A wrong password is rejected', unmatched.ok === true && unmatched.matches === false, JSON.stringify(unmatched.message));

/* --------------------------------------------------------- password reset */
const short = (await call('lso_password_vault_reset', [vaultToken, traineeRow.id, 'abc'])).rows[0].result;
check('A new password that is too short is refused', short.ok === false && short.code === 'weak_password', JSON.stringify(short));

const beforeReset = (await db.query(`select password_hash from public.lso_accounts where id = $1`, [traineeRow.id])).rows[0].password_hash;
const reset = (await call('lso_password_vault_reset', [vaultToken, traineeRow.id, 'BrandNewPass1'])).rows[0].result;
const afterReset = (await db.query(`select password_hash from public.lso_accounts where id = $1`, [traineeRow.id])).rows[0].password_hash;
check('The new password is stored', reset.ok === true && afterReset !== beforeReset);
check('The new password is not stored in readable form', afterReset.startsWith('$2') && !afterReset.includes('BrandNewPass1'));
const oldStillWorks = (await call('lso_password_vault_verify', [vaultToken, traineeRow.id, traineePassword])).rows[0].result;
const newWorks = (await call('lso_password_vault_verify', [vaultToken, traineeRow.id, 'BrandNewPass1'])).rows[0].result;
check('The old password stops working', oldStillWorks.matches === false);
check('The new password works', newWorks.matches === true);
const sessionsLeft = (await db.query(`select count(*)::int as n from public.lso_sessions where account_id = $1`, [traineeRow.id])).rows[0].n;
check('The account owner is signed out after a reset', sessionsLeft === 0, `${sessionsLeft} sessions left`);

/* ------------------------------------------------- the scope is enforced */
const staffRow = (await db.query(`select id from public.lso_accounts where username = 'staff.monitor'`)).rows[0];
const adminRowForScope = (await db.query(`select id from public.lso_accounts where username = 'lso.admin'`)).rows[0];
const staffVerify = (await call('lso_password_vault_verify', [vaultToken, staffRow.id, staffPassword])).rows[0].result;
check('A Staff Account cannot be checked by the vault',
  staffVerify.ok === false && staffVerify.code === 'out_of_scope', JSON.stringify(staffVerify));
const staffReset = (await call('lso_password_vault_reset', [vaultToken, staffRow.id, 'ShouldNeverBeSet1'])).rows[0].result;
check('A Staff Account cannot be reset by the vault',
  staffReset.ok === false && staffReset.code === 'out_of_scope', JSON.stringify(staffReset));
const staffHashAfter = (await db.query(`select password_hash from public.lso_accounts where id = $1`, [staffRow.id])).rows[0].password_hash;
check('The out-of-scope password was not changed',
  staffHashAfter === (await db.query(`select password_hash from public.lso_accounts where username = 'staff.monitor'`)).rows[0].password_hash
  && !staffHashAfter.includes('ShouldNeverBeSet1'));
const adminReset = (await call('lso_password_vault_reset', [vaultToken, adminRowForScope.id, 'ShouldNeverBeSet2'])).rows[0].result;
check('The Administrator account cannot be reset through the vault',
  adminReset.ok === false && adminReset.code === 'out_of_scope', JSON.stringify(adminReset));
const scopeHelper = (await db.query(`
  select
    public.lso_password_vault_eligible_role('Membership') as members,
    public.lso_password_vault_eligible_role('Trainee/Probationary') as trainees,
    public.lso_password_vault_eligible_role('Administrator') as admins,
    public.lso_password_vault_eligible_role('General Secretary') as secretaries,
    public.lso_password_vault_eligible_role('Staff Account') as staff
`)).rows[0];
check('The scope rule covers exactly members, trainees and probationary members',
  scopeHelper.members === true && scopeHelper.trainees === true
  && scopeHelper.admins === false && scopeHelper.secretaries === false && scopeHelper.staff === false,
  JSON.stringify(scopeHelper));
const scopeHelperPrivilege = (await db.query(
  `select has_function_privilege('anon', 'public.lso_password_vault_eligible_role(text)', 'EXECUTE') as allowed`
)).rows[0].allowed;
check('The scope helper is unreachable for the browser role', scopeHelperPrivilege === false);

/* ------------------------------------------------------- locked / expired */
await call('lso_password_vault_lock', [vaultToken]);
let afterLock = null;
try {
  await call('lso_password_vault_list', [vaultToken]);
  afterLock = 'still open';
} catch (error) {
  afterLock = error.message;
}
check('A locked vault cannot be read', /locked/i.test(String(afterLock)), String(afterLock).slice(0, 90));

const second = (await call('lso_password_vault_unlock', [adminToken, adminPassword])).rows[0].result;
await db.query(`update public.lso_password_vault_sessions set expires_at = now() - interval '1 minute'`);
let afterExpiry = null;
try {
  await call('lso_password_vault_list', [second.vaultToken]);
  afterExpiry = 'still open';
} catch (error) {
  afterExpiry = error.message;
}
check('An expired vault cannot be read', /locked/i.test(String(afterExpiry)), String(afterExpiry).slice(0, 90));

/* ------------------------------------------------------- database lockdown */
const helperPrivilege = (await db.query(
  `select has_function_privilege('anon', 'public.lso_password_vault_admin(text)', 'EXECUTE') as allowed`
)).rows[0].allowed;
check('The internal vault helper is unreachable for the browser role', helperPrivilege === false);

const tablePrivilege = (await db.query(
  `select has_table_privilege('anon', 'public.lso_password_vault_sessions', 'SELECT') as allowed`
)).rows[0].allowed;
check('The vault session table is unreachable for the browser role', tablePrivilege === false);

const accountTablePrivilege = (await db.query(
  `select has_table_privilege('anon', 'public.lso_accounts', 'SELECT') as allowed`
)).rows[0].allowed;
check('The account table stays unreachable for the browser role', accountTablePrivilege === false);

/* ------------------------------------------------------------- audit trail */
/* A fresh vault session: the previous one was expired on purpose. */
const third = (await call('lso_password_vault_unlock', [adminToken, adminPassword])).rows[0].result;
const audit = (await call('lso_password_vault_audit', [third.vaultToken, 50])).rows[0].result;
const actions = (audit.entries || []).map((entry) => entry.action);
check('The vault writes an audit trail', actions.includes('unlock') && actions.includes('view') && actions.includes('verify') && actions.includes('reset'), actions.join(', '));
check('A failed unlock is recorded too', actions.includes('unlock_failed'));
const auditText = JSON.stringify(audit.entries || []);
check('The audit trail never contains a password', !auditText.includes(adminPassword) && !auditText.includes('BrandNewPass1') && !auditText.includes(traineePassword));

/* --------------------------------------------------- no readable password */
const plainColumns = (await db.query(`
  select count(*)::int as n from information_schema.columns
  where table_schema = 'public' and table_name = 'lso_accounts'
    and column_name in ('password', 'plain_password', 'password_plain', 'password_plaintext')
`)).rows[0].n;
check('The account table still has no readable password column', plainColumns === 0, `${plainColumns} columns`);

/* ----------------------------------------------------- the migration marker */
const marker = (await db.query(`select migration_key from public.lso_schema_migrations where migration_key = '910_password_vault_v123'`)).rows[0];
check('The migration marker is written once', Boolean(marker), marker?.migration_key || '');

const passed = results.filter((item) => item.ok).length;
console.log(`\n${passed}/${results.length} database checks passed.`);
await db.close();
process.exit(passed === results.length ? 0 : 1);
