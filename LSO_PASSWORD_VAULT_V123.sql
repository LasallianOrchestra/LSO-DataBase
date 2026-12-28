-- ===========================================================================
-- LASALLIAN SYMPHONY ORCHESTRA
-- ADMINISTRATOR PASSWORD VAULT  (V123)
-- ---------------------------------------------------------------------------
-- WHAT THIS ADDS
--   A protected "Account Password Vault" for the Administrator, used only to
--   help a member / trainee / probationary member who can no longer get into
--   their own account.
--
--   * The vault starts LOCKED. The Administrator must type their OWN
--     Administrator password again to open it (step-up authentication). The
--     password is checked here in the database against the same bcrypt hash
--     that the sign-in form uses — it is never compared in the browser.
--   * Opening the vault issues a short-lived vault token (10 minutes). Every
--     vault read, password check and password reset requires that token, so
--     the protection cannot be skipped by calling the database directly.
--   * The vault records every action (open, close, view, check, reset) in an
--     audit table with the Administrator's name and the time.
--   * The vault is SCOPED: it only ever covers MEMBER, TRAINEE and
--     PROBATIONARY MEMBER accounts. Officer accounts (Administrator, General
--     Secretary) and Staff Accounts are outside the scope and are never
--     listed, checked or reset through it. The rule lives in the database
--     (lso_password_vault_eligible_role), so it holds even if somebody calls
--     the database functions directly.
--
-- IMPORTANT — HOW PASSWORDS ARE STORED IN LSO
--   Every password in this system is stored as a one-way bcrypt hash
--   (pgcrypto: crypt(password, gen_salt('bf', 12))). A hash can be checked
--   but can NEVER be read back, not by this file, not by the Administrator,
--   and not by anybody who copies the database. That protection is the reason
--   a stolen database does not hand over every member's password.
--
--   Because of that, the vault is built from the only three things that can
--   actually be done safely:
--     1. VIEW    - shows the stored password record (the hash) for reference.
--     2. CHECK   - tests a candidate password against an account, so the
--                  Administrator can confirm what a member's password is when
--                  the member can name what they remember.
--     3. RESET   - sets a new password for the account so the owner can get
--                  back in. The new password is never stored in readable form.
--
-- WHAT THIS FILE DOES *NOT* DO
--   It does not store any password in plain text, anywhere.
--   It does not modify any member, account, attendance, duty entry, report,
--   setting or log line. It only creates two new tables and seven new
--   functions, and adds one bookkeeping column to lso_accounts.
--   It is safe to run more than once.
-- ===========================================================================

begin;

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------------------
-- 1. BOOKKEEPING COLUMN
--    Records when a password was last set. Existing accounts keep their
--    original creation date until an Administrator resets a password.
-- ---------------------------------------------------------------------------
alter table public.lso_accounts
  add column if not exists password_set_at timestamptz;

-- ---------------------------------------------------------------------------
-- 2. VAULT SESSIONS
--    One row per unlock attempt. 'active' rows carry the hashed vault token;
--    'failed' rows only count failed unlocks so the vault can refuse a
--    password-guessing attempt.
-- ---------------------------------------------------------------------------
create table if not exists public.lso_password_vault_sessions (
  id uuid primary key default gen_random_uuid(),
  admin_account_id uuid not null references public.lso_accounts(id) on delete cascade,
  token_hash text,
  status text not null default 'active'
    check (status in ('active', 'failed')),
  failure_reason text not null default '',
  verify_attempts integer not null default 0,
  created_at timestamptz not null default now(),
  last_used_at timestamptz not null default now(),
  expires_at timestamptz not null
);

create unique index if not exists lso_password_vault_token_unique
  on public.lso_password_vault_sessions (token_hash)
  where token_hash is not null;

create index if not exists lso_password_vault_admin_index
  on public.lso_password_vault_sessions (admin_account_id, created_at desc);

create index if not exists lso_password_vault_expiry_index
  on public.lso_password_vault_sessions (expires_at);

-- ---------------------------------------------------------------------------
-- 3. VAULT AUDIT TRAIL
--    Records who opened the vault and what was done inside it. No password,
--    candidate password or hash is ever written here.
-- ---------------------------------------------------------------------------
create table if not exists public.lso_password_vault_audit (
  id uuid primary key default gen_random_uuid(),
  admin_account_id uuid references public.lso_accounts(id) on delete set null,
  admin_username text not null default '',
  action text not null,
  target_account_id uuid references public.lso_accounts(id) on delete set null,
  target_username text not null default '',
  detail text not null default '',
  created_at timestamptz not null default now()
);

create index if not exists lso_password_vault_audit_created_index
  on public.lso_password_vault_audit (created_at desc);

-- ---------------------------------------------------------------------------
-- 4. INTERNAL HELPERS
--    These are never callable from the browser. They only run inside the
--    vault functions below.
-- ---------------------------------------------------------------------------

-- The accounts this vault is allowed to help.
--    The recovery function is for MEMBERS, TRAINEES and PROBATIONARY MEMBERS
--    only. An LSO account carries exactly one role, and only two of the five
--    roles belong to that group:
--      'Membership'          - an official member of the orchestra
--      'Trainee/Probationary' - a trainee or a probationary member
--    The other three roles ('Administrator', 'General Secretary',
--    'Staff Account') are officer or staff accounts, NOT member accounts, so
--    they are outside the scope of this vault and can never be listed,
--    checked or reset through it. This single rule is the only definition of
--    the scope, and every vault function uses it, so the scope cannot drift
--    between the screen and the database.
create or replace function public.lso_password_vault_eligible_role(p_role text)
returns boolean
language sql
immutable
as $$
  select coalesce(p_role in ('Membership', 'Trainee/Probationary'), false);
$$;

-- Validates a vault token and returns the Administrator who owns it.
-- Raises 42501 when the vault is locked, expired, or the Administrator account
-- is no longer an active Administrator.
create or replace function public.lso_password_vault_admin(p_vault_token text)
returns public.lso_accounts
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_session public.lso_password_vault_sessions%rowtype;
  v_admin public.lso_accounts%rowtype;
begin
  if p_vault_token is null or char_length(p_vault_token) < 32 then
    raise exception 'The Password Vault is locked. Unlock it again to continue.' using errcode = '42501';
  end if;

  select * into v_session
  from public.lso_password_vault_sessions
  where token_hash = encode(digest(p_vault_token, 'sha256'), 'hex')
    and status = 'active'
    and expires_at > now()
  limit 1;

  if v_session.id is null then
    raise exception 'The Password Vault is locked. Unlock it again to continue.' using errcode = '42501';
  end if;

  select * into v_admin
  from public.lso_accounts
  where id = v_session.admin_account_id;

  -- The Administrator must still be an approved, enabled Administrator.
  if v_admin.id is null
     or v_admin.role <> 'Administrator'
     or v_admin.approval_status <> 'Approved'
     or v_admin.disabled then
    delete from public.lso_password_vault_sessions where id = v_session.id;
    raise exception 'The Password Vault is locked. Unlock it again to continue.' using errcode = '42501';
  end if;

  update public.lso_password_vault_sessions
  set last_used_at = now()
  where id = v_session.id;

  return v_admin;
end;
$$;

-- Writes one audit line. Never stores a password of any kind.
create or replace function public.lso_password_vault_write_audit(
  p_admin_account_id uuid,
  p_admin_username text,
  p_action text,
  p_target_account_id uuid default null,
  p_target_username text default '',
  p_detail text default ''
)
returns void
language sql
security definer
set search_path = public, extensions, pg_temp
as $$
  insert into public.lso_password_vault_audit (
    admin_account_id,
    admin_username,
    action,
    target_account_id,
    target_username,
    detail
  ) values (
    p_admin_account_id,
    coalesce(p_admin_username, ''),
    coalesce(p_action, ''),
    p_target_account_id,
    coalesce(p_target_username, ''),
    coalesce(p_detail, '')
  );
$$;

-- ---------------------------------------------------------------------------
-- 5. OPEN THE VAULT  (step-up authentication)
--    p_token   = the Administrator's current sign-in session token
--    p_password = the Administrator's own password, typed again
--    Only an approved, enabled Administrator can open the vault, and only with
--    their own correct password.
-- ---------------------------------------------------------------------------
create or replace function public.lso_password_vault_unlock(
  p_token text,
  p_password text
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_admin_id uuid;
  v_admin public.lso_accounts%rowtype;
  v_failed integer;
  v_vault_token text;
  v_expires_at timestamptz;
begin
  -- Raises 42501 for anybody who is not a signed-in Administrator.
  v_admin_id := public.lso_session_account_id(p_token, true);

  select * into v_admin
  from public.lso_accounts
  where id = v_admin_id;

  if v_admin.id is null then
    raise exception 'Administrator access is required.' using errcode = '42501';
  end if;

  -- Brute-force guard: 5 failed unlocks in 15 minutes blocks further tries.
  select count(*) into v_failed
  from public.lso_password_vault_sessions
  where admin_account_id = v_admin_id
    and status = 'failed'
    and created_at > now() - interval '15 minutes';

  if v_failed >= 5 then
    return jsonb_build_object(
      'ok', false,
      'code', 'too_many_attempts',
      'message', 'Too many failed unlock attempts. Wait 15 minutes before trying again.'
    );
  end if;

  -- Step-up check: the Administrator's own password, verified against bcrypt.
  if v_admin.password_hash is null
     or v_admin.password_hash <> crypt(coalesce(p_password, ''), v_admin.password_hash) then
    insert into public.lso_password_vault_sessions (
      admin_account_id, token_hash, status, failure_reason, expires_at
    ) values (
      v_admin_id, null, 'failed', 'invalid_password', now() + interval '15 minutes'
    );

    perform public.lso_password_vault_write_audit(
      v_admin_id, v_admin.username, 'unlock_failed', null, '',
      'Incorrect Administrator password'
    );

    return jsonb_build_object(
      'ok', false,
      'code', 'invalid_password',
      'message', 'That password is not correct. Type your Administrator password again.'
    );
  end if;

  -- One open vault at a time per Administrator.
  delete from public.lso_password_vault_sessions
  where admin_account_id = v_admin_id
    and status = 'active';

  v_vault_token := encode(gen_random_bytes(32), 'hex');
  v_expires_at := now() + interval '10 minutes';

  insert into public.lso_password_vault_sessions (
    admin_account_id, token_hash, status, expires_at
  ) values (
    v_admin_id,
    encode(digest(v_vault_token, 'sha256'), 'hex'),
    'active',
    v_expires_at
  );

  perform public.lso_password_vault_write_audit(
    v_admin_id, v_admin.username, 'unlock', null, '',
    'Password Vault opened'
  );

  return jsonb_build_object(
    'ok', true,
    'vaultToken', v_vault_token,
    'expiresAt', v_expires_at,
    'timeoutSeconds', 600,
    'adminUsername', v_admin.username
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. CLOSE THE VAULT
-- ---------------------------------------------------------------------------
create or replace function public.lso_password_vault_lock(p_vault_token text)
returns boolean
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_admin public.lso_accounts;
begin
  begin
    v_admin := public.lso_password_vault_admin(p_vault_token);
  exception when others then
    v_admin := null;
  end;

  delete from public.lso_password_vault_sessions
  where token_hash = encode(digest(coalesce(p_vault_token, ''), 'sha256'), 'hex');

  if v_admin.id is not null then
    perform public.lso_password_vault_write_audit(
      v_admin.id, v_admin.username, 'lock', null, '', 'Password Vault locked'
    );
  end if;

  return true;
end;
$$;

-- ---------------------------------------------------------------------------
-- 7. VAULT STATUS (remaining unlock time)
-- ---------------------------------------------------------------------------
create or replace function public.lso_password_vault_status(p_vault_token text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_admin public.lso_accounts;
  v_session public.lso_password_vault_sessions%rowtype;
begin
  begin
    v_admin := public.lso_password_vault_admin(p_vault_token);
  exception when others then
    return jsonb_build_object('ok', true, 'locked', true, 'reason', 'locked');
  end;

  select * into v_session
  from public.lso_password_vault_sessions
  where token_hash = encode(digest(p_vault_token, 'sha256'), 'hex')
    and status = 'active'
  limit 1;

  return jsonb_build_object(
    'ok', true,
    'locked', false,
    'expiresAt', v_session.expires_at,
    'remainingSeconds', greatest(0, floor(extract(epoch from (v_session.expires_at - now())))::integer),
    'adminUsername', v_admin.username
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 8. VIEW THE ACCOUNT PASSWORD RECORDS
--    Returns the stored password record (the bcrypt hash) for every account
--    that belongs to a member, a trainee or a probationary member.
--    The hash is the stored value; it cannot be turned back into the original
--    password by this system or by anyone else.
-- ---------------------------------------------------------------------------
create or replace function public.lso_password_vault_list(p_vault_token text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_admin public.lso_accounts;
  v_rows jsonb;
begin
  v_admin := public.lso_password_vault_admin(p_vault_token);

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'id', account.id,
        'username', account.username,
        'displayName', account.display_name,
        'email', coalesce(account.contact_email, ''),
        'role', account.role,
        'approvalStatus', account.approval_status,
        'disabled', account.disabled,
        'isDefault', account.is_default,
        'memberId', coalesce(account.member_id, ''),
        'passwordHash', account.password_hash,
        'passwordAlgorithm', 'bcrypt (pgcrypto, cost 12)',
        'passwordSetAt', coalesce(account.password_set_at, account.created_at)
      )
      order by account.created_at asc
    ),
    '[]'::jsonb
  ) into v_rows
  from public.lso_accounts as account
  where public.lso_password_vault_eligible_role(account.role);

  perform public.lso_password_vault_write_audit(
    v_admin.id, v_admin.username, 'view', null, '',
    'Viewed the account password records'
  );

  return jsonb_build_object(
    'ok', true,
    'count', jsonb_array_length(v_rows),
    'accounts', v_rows,
    'scope', 'Members, trainees and probationary members only',
    'notice', 'Passwords are stored as one-way bcrypt hashes. The original text cannot be read back by anyone. Use Check Password to confirm what an owner remembers, or Reset Password to give them a new one.'
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 9. CHECK A PASSWORD
--    Tests one candidate password against one account. This is how the
--    Administrator confirms a member's password without the system ever
--    storing the readable password.
-- ---------------------------------------------------------------------------
create or replace function public.lso_password_vault_verify(
  p_vault_token text,
  p_account_id uuid,
  p_password text
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_admin public.lso_accounts;
  v_target public.lso_accounts%rowtype;
  v_session public.lso_password_vault_sessions%rowtype;
  v_matches boolean;
begin
  v_admin := public.lso_password_vault_admin(p_vault_token);

  select * into v_session
  from public.lso_password_vault_sessions
  where token_hash = encode(digest(p_vault_token, 'sha256'), 'hex')
    and status = 'active'
  limit 1;

  -- Keep one open vault session from turning into a password-guessing tool.
  if v_session.verify_attempts >= 100 then
    raise exception 'This vault session reached its check limit. Lock the vault and unlock it again.' using errcode = '22023';
  end if;

  select * into v_target
  from public.lso_accounts
  where id = p_account_id;

  if v_target.id is null then
    return jsonb_build_object(
      'ok', false,
      'code', 'not_found',
      'message', 'That account could not be found.'
    );
  end if;

  -- The vault only covers members, trainees and probationary members. The
  -- same rule as the list, so a caller cannot reach an officer or staff
  -- account by asking for it directly.
  if not public.lso_password_vault_eligible_role(v_target.role) then
    return jsonb_build_object(
      'ok', false,
      'code', 'out_of_scope',
      'message', 'The Password Vault only covers member, trainee and probationary member accounts.'
    );
  end if;

  v_matches := coalesce(
    v_target.password_hash = crypt(coalesce(p_password, ''), v_target.password_hash),
    false
  );

  update public.lso_password_vault_sessions
  set verify_attempts = verify_attempts + 1,
      last_used_at = now()
  where id = v_session.id;

  perform public.lso_password_vault_write_audit(
    v_admin.id, v_admin.username, 'verify', v_target.id, v_target.username,
    case
      when v_matches then 'Password confirmed for this account'
      else 'Password did not match for this account'
    end
  );

  return jsonb_build_object(
    'ok', true,
    'matches', v_matches,
    'accountId', v_target.id,
    'username', v_target.username,
    'message', case
      when v_matches then 'That password is correct for this account.'
      else 'That password is not correct for this account.'
    end
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 10. RESET AN ACCOUNT PASSWORD
--     Sets a new password for one account. The account's other sessions are
--     closed so only the owner, with the new password, can continue. The new
--     password is stored as a hash like every other password.
-- ---------------------------------------------------------------------------
create or replace function public.lso_password_vault_reset(
  p_vault_token text,
  p_account_id uuid,
  p_new_password text
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_admin public.lso_accounts;
  v_target public.lso_accounts%rowtype;
begin
  v_admin := public.lso_password_vault_admin(p_vault_token);

  if char_length(coalesce(p_new_password, '')) < 6 then
    return jsonb_build_object(
      'ok', false,
      'code', 'weak_password',
      'message', 'The new password must be at least 6 characters long.'
    );
  end if;

  select * into v_target
  from public.lso_accounts
  where id = p_account_id;

  if v_target.id is null then
    return jsonb_build_object(
      'ok', false,
      'code', 'not_found',
      'message', 'That account could not be found.'
    );
  end if;

  -- The vault only covers members, trainees and probationary members. The
  -- same rule as the list, so a caller cannot reset an officer or staff
  -- account by asking for it directly.
  if not public.lso_password_vault_eligible_role(v_target.role) then
    return jsonb_build_object(
      'ok', false,
      'code', 'out_of_scope',
      'message', 'The Password Vault only covers member, trainee and probationary member accounts.'
    );
  end if;

  update public.lso_accounts
  set password_hash = crypt(p_new_password, gen_salt('bf', 12)),
      password_set_at = now()
  where id = v_target.id;

  -- The owner has to sign in again with the new password. The Administrator
  -- who opened the vault stays signed in.
  if v_target.id <> v_admin.id then
    delete from public.lso_sessions where account_id = v_target.id;
  end if;

  perform public.lso_password_vault_write_audit(
    v_admin.id, v_admin.username, 'reset', v_target.id, v_target.username,
    'Password reset by the Administrator; the account must sign in again'
  );

  return jsonb_build_object(
    'ok', true,
    'accountId', v_target.id,
    'username', v_target.username,
    'displayName', v_target.display_name,
    'passwordSetAt', now(),
    'sessionsCleared', (v_target.id <> v_admin.id),
    'message', 'The new password is saved. Give it to the account owner directly — it is never kept in readable form.'
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 11. VAULT ACTIVITY LOG
-- ---------------------------------------------------------------------------
create or replace function public.lso_password_vault_audit(
  p_vault_token text,
  p_limit integer default 25
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_admin public.lso_accounts;
  v_rows jsonb;
begin
  v_admin := public.lso_password_vault_admin(p_vault_token);

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'id', entry.id,
        'action', entry.action,
        'adminUsername', entry.admin_username,
        'targetUsername', entry.target_username,
        'detail', entry.detail,
        'createdAt', entry.created_at
      )
      order by entry.created_at desc
    ),
    '[]'::jsonb
  ) into v_rows
  from (
    select *
    from public.lso_password_vault_audit
    order by created_at desc
    limit greatest(1, least(coalesce(p_limit, 25), 100))
  ) as entry;

  return jsonb_build_object(
    'ok', true,
    'entries', v_rows,
    'count', jsonb_array_length(v_rows)
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 12. SECURITY — internal helpers stay private, browser functions are granted.
-- ---------------------------------------------------------------------------
revoke all on function public.lso_password_vault_admin(text) from public, anon, authenticated;
revoke all on function public.lso_password_vault_write_audit(uuid, text, text, uuid, text, text) from public, anon, authenticated;
revoke all on function public.lso_password_vault_eligible_role(text) from public, anon, authenticated;

revoke all on function public.lso_password_vault_unlock(text, text) from public;
revoke all on function public.lso_password_vault_lock(text) from public;
revoke all on function public.lso_password_vault_status(text) from public;
revoke all on function public.lso_password_vault_list(text) from public;
revoke all on function public.lso_password_vault_verify(text, uuid, text) from public;
revoke all on function public.lso_password_vault_reset(text, uuid, text) from public;
revoke all on function public.lso_password_vault_audit(text, integer) from public;

grant execute on function public.lso_password_vault_unlock(text, text) to anon, authenticated;
grant execute on function public.lso_password_vault_lock(text) to anon, authenticated;
grant execute on function public.lso_password_vault_status(text) to anon, authenticated;
grant execute on function public.lso_password_vault_list(text) to anon, authenticated;
grant execute on function public.lso_password_vault_verify(text, uuid, text) to anon, authenticated;
grant execute on function public.lso_password_vault_reset(text, uuid, text) to anon, authenticated;
grant execute on function public.lso_password_vault_audit(text, integer) to anon, authenticated;

alter table public.lso_password_vault_sessions enable row level security;
alter table public.lso_password_vault_audit enable row level security;

revoke all on table public.lso_password_vault_sessions from anon, authenticated;
revoke all on table public.lso_password_vault_audit from anon, authenticated;

-- ---------------------------------------------------------------------------
-- 13. MIGRATION MARKER (only when the project keeps the migration table).
-- ---------------------------------------------------------------------------
do $$
begin
  if to_regclass('public.lso_schema_migrations') is not null then
    insert into public.lso_schema_migrations (migration_key, version_number, title, checksum, notes)
    select '910_password_vault_v123',
           greatest(coalesce((select max(version_number) from public.lso_schema_migrations), 0) + 1, 123),
           'Administrator Password Vault V123',
           'password-vault-v123',
           'Adds the Administrator-only Account Password Vault: step-up unlock, password record view, password check, password reset, and a vault audit trail.'
    where not exists (
      select 1 from public.lso_schema_migrations where migration_key = '910_password_vault_v123'
    );
  end if;
end;
$$;

notify pgrst, 'reload schema';

commit;

-- ---------------------------------------------------------------------------
-- 14. VERIFICATION — every check must be true.
-- ---------------------------------------------------------------------------
select jsonb_build_object(
  'vault_sessions_table_present', to_regclass('public.lso_password_vault_sessions') is not null,
  'vault_audit_table_present', to_regclass('public.lso_password_vault_audit') is not null,
  'password_set_at_present', exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'lso_accounts' and column_name = 'password_set_at'
  ),
  'unlock_function_present', to_regprocedure('public.lso_password_vault_unlock(text,text)') is not null,
  'lock_function_present', to_regprocedure('public.lso_password_vault_lock(text)') is not null,
  'status_function_present', to_regprocedure('public.lso_password_vault_status(text)') is not null,
  'list_function_present', to_regprocedure('public.lso_password_vault_list(text)') is not null,
  'verify_function_present', to_regprocedure('public.lso_password_vault_verify(text,uuid,text)') is not null,
  'reset_function_present', to_regprocedure('public.lso_password_vault_reset(text,uuid,text)') is not null,
  'audit_function_present', to_regprocedure('public.lso_password_vault_audit(text,integer)') is not null,
  'internal_helper_is_private', not has_function_privilege(
    'anon', 'public.lso_password_vault_admin(text)', 'EXECUTE'
  ),
  'scope_helper_is_private', not has_function_privilege(
    'anon', 'public.lso_password_vault_eligible_role(text)', 'EXECUTE'
  ),
  'scope_helper_present', to_regprocedure('public.lso_password_vault_eligible_role(text)') is not null,
  'scope_covers_members', public.lso_password_vault_eligible_role('Membership'),
  'scope_covers_trainees_and_probationary_members', public.lso_password_vault_eligible_role('Trainee/Probationary'),
  'scope_excludes_officer_and_staff_accounts',
    not public.lso_password_vault_eligible_role('Administrator')
    and not public.lso_password_vault_eligible_role('General Secretary')
    and not public.lso_password_vault_eligible_role('Staff Account'),
  'audit_helper_is_private', not has_function_privilege(
    'anon', 'public.lso_password_vault_write_audit(uuid,text,text,uuid,text,text)', 'EXECUTE'
  ),
  'vault_tables_locked_down', not has_table_privilege(
    'anon', 'public.lso_password_vault_sessions', 'SELECT'
  ) and not has_table_privilege(
    'anon', 'public.lso_password_vault_audit', 'SELECT'
  ),
  'account_count', (select count(*) from public.lso_accounts),
  'plaintext_password_columns', (
    select count(*)
    from information_schema.columns
    where table_schema = 'public'
      and table_name = 'lso_accounts'
      and column_name in ('password', 'plain_password', 'password_plain', 'password_plaintext')
  )
) as password_vault_v123_verification;
