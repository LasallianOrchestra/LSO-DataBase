-- ============================================================================
-- LSO V127 — SHARED WRITE CONCURRENCY + SERVER-SIDE WRITE AUDIT
-- ============================================================================
--
-- PURPOSE
--   1. Stop silent lost updates between accounts. Every shared collection
--      (members, events, attendance, duty_hours, monthly_reports, instruments,
--      settings) is stored as ONE whole JSON array/object. The browser sends
--      the whole value on save. Before this migration the writer ignored the
--      version the browser had seen (p_expected_version), so a save made from a
--      stale copy silently replaced newer records written by another account.
--      Reproduced on a test copy: an Administrator record added after a
--      Membership account loaded the list was erased by that account's later
--      save, with no error shown to anyone.
--      After this migration a stale save is rejected with LSO_CONFLICT (the
--      browser already shows its existing "review conflict" prompt and keeps
--      the other account's record). Nothing is overwritten silently.
--
--      The version is advanced by a trigger on system_state for EVERY writer
--      (lso_update_state_v69, duty punches, semester switches, restores, ...),
--      so no writer can change shared data without advancing its version.
--      The writer also takes a row lock before the check, so two saves that
--      arrive at the same moment cannot both pass it.
--
--   2. Record every successful shared write on the SERVER, in the same
--      transaction as the write, in table public.lso_write_audit:
--      account id, username, role, column, expected/new column version,
--      item counts before/after, time. The browser-written activity log is
--      unchanged; this server record cannot be edited or dropped by a client.
--      Only the Administrator can read it (lso_list_write_audit).
--
-- WHAT THIS DOES NOT CHANGE
--   * No table is dropped, recreated or truncated. No account, member, attendance,
--     duty-hour, report, settings or activity-log data is modified by this file.
--   * Role permissions are not reset and not granted. Authorization is still
--     enforced by lso_update_state_core / lso_role_can, which this file calls
--     unchanged (authorization is checked first, then the version check).
--   * The activity_log column is excluded from the version check: it is written
--     often by every account and the previous developer disabled the check for
--     it for that reason. It is still audited on the server.
--
-- ORDER
--   Run AFTER LSO_V126_ROLE_PERMISSION_CONTROL_MIGRATION.sql (and after the
--   V125 writer). Do NOT re-run older installers (LSO_UPDATE_STATE_PERFORMANCE_
--   FIX_V125.sql, LSO_V69_CONFLICT_REALTIME_FIX.sql, LSO_SUPABASE_REPAIR_V90.sql,
--   LSO_SUPABASE_REWRITE_V90.sql, ...) after this file. They redefine
--   lso_update_state_v69 without the version check. If one is re-run, run this
--   file again. The verification at the end fails if the check is missing.
--
-- IDEMPOTENT: safe to run more than once.
-- TRANSACTIONAL: one BEGIN / COMMIT. Any failure rolls everything back.
--
-- BACKUP BEFORE RUNNING (required):
--   pg_dump --format=custom --file=lso_before_v127.dump "<connection string>"
--   This file also keeps an in-database snapshot of the single system_state row
--   in lso_backup.v127_system_state_snapshot (created only if missing).
--
-- ROLLBACK (if needed after COMMIT):
--   Restore the previous writer by re-running LSO_UPDATE_STATE_PERFORMANCE_FIX_V125.sql
--   followed by LSO_V126_ROLE_PERMISSION_CONTROL_MIGRATION.sql (the V126 file
--   re-applies the read gates, and it is idempotent).
--   The audit table can stay; it is harmless. To remove it deliberately:
--     drop function public.lso_list_write_audit(text, integer);
--     drop table public.lso_write_audit;
--   Do not drop lso_backup.v127_system_state_snapshot without a verified copy.
-- ============================================================================

begin;

-- ---------------------------------------------------------------------------
-- 0. Pre-flight: stop before changing anything if the database is not ready.
-- ---------------------------------------------------------------------------
do $pre$
begin
  if to_regprocedure('public.lso_update_state_v69(text,text,jsonb,bigint)') is null then
    raise exception 'LSO V127 stopped: lso_update_state_v69(text,text,jsonb,bigint) is missing. Run LSO_UPDATE_STATE_PERFORMANCE_FIX_V125.sql first. Nothing was changed.' using errcode = 'P0001';
  end if;
  if to_regprocedure('public.lso_update_state(text,text,jsonb)') is null
     or to_regprocedure('public.lso_session_account_id(text,boolean)') is null
     or to_regprocedure('public.lso_role_can(text,text,text)') is null
     or to_regprocedure('public.lso_get_state(text)') is null then
    raise exception 'LSO V127 stopped: a required base function is missing. Nothing was changed.' using errcode = 'P0001';
  end if;
  if not exists (select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'system_state' and column_name = 'column_versions') then
    raise exception 'LSO V127 stopped: system_state.column_versions is missing. Nothing was changed.' using errcode = 'P0001';
  end if;
end
$pre$;

-- ---------------------------------------------------------------------------
-- 1. Backup snapshot of the single shared-state row (created once, never replaced).
-- ---------------------------------------------------------------------------
create schema if not exists lso_backup;

create table if not exists lso_backup.v127_system_state_snapshot as
  select now() as captured_at, s.* from public.system_state as s where s.id = 1;

-- ---------------------------------------------------------------------------
-- 2. Server-side write audit table (new; additive).
-- ---------------------------------------------------------------------------
create table if not exists public.lso_write_audit (
  id                bigint generated always as identity primary key,
  occurred_at       timestamptz not null default now(),
  account_id        uuid,
  username          text,
  role              text,
  column_name       text not null,
  expected_version  bigint,
  column_version    bigint,
  changed           boolean not null default true,
  item_count_before integer,
  item_count_after  integer
);

create index if not exists lso_write_audit_occurred_index
  on public.lso_write_audit (occurred_at desc);

-- Clients must never read or write the audit table directly.
revoke all on table public.lso_write_audit from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2b. Version bump for EVERY writer of the shared-state row.
--     Advances column_versions[col] whenever that column's value changes.
--     Fires for lso_update_state_core and for the 14 other server functions
--     that update system_state directly, so no write escapes the version check.
-- ---------------------------------------------------------------------------
create or replace function public.lso_v127_bump_column_versions()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $v127t$
declare
  v_versions jsonb := coalesce(new.column_versions, '{}'::jsonb);
begin
  if new.members is distinct from old.members then
    v_versions := jsonb_set(v_versions, array['members'], to_jsonb(coalesce((v_versions ->> 'members')::bigint, 0) + 1), true);
  end if;
  if new.events is distinct from old.events then
    v_versions := jsonb_set(v_versions, array['events'], to_jsonb(coalesce((v_versions ->> 'events')::bigint, 0) + 1), true);
  end if;
  if new.attendance is distinct from old.attendance then
    v_versions := jsonb_set(v_versions, array['attendance'], to_jsonb(coalesce((v_versions ->> 'attendance')::bigint, 0) + 1), true);
  end if;
  if new.duty_hours is distinct from old.duty_hours then
    v_versions := jsonb_set(v_versions, array['duty_hours'], to_jsonb(coalesce((v_versions ->> 'duty_hours')::bigint, 0) + 1), true);
  end if;
  if new.monthly_reports is distinct from old.monthly_reports then
    v_versions := jsonb_set(v_versions, array['monthly_reports'], to_jsonb(coalesce((v_versions ->> 'monthly_reports')::bigint, 0) + 1), true);
  end if;
  if new.instruments is distinct from old.instruments then
    v_versions := jsonb_set(v_versions, array['instruments'], to_jsonb(coalesce((v_versions ->> 'instruments')::bigint, 0) + 1), true);
  end if;
  if new.settings is distinct from old.settings then
    v_versions := jsonb_set(v_versions, array['settings'], to_jsonb(coalesce((v_versions ->> 'settings')::bigint, 0) + 1), true);
  end if;
  if new.activity_log is distinct from old.activity_log then
    v_versions := jsonb_set(v_versions, array['activity_log'], to_jsonb(coalesce((v_versions ->> 'activity_log')::bigint, 0) + 1), true);
  end if;
  new.column_versions := v_versions;
  return new;
end;
$v127t$;

drop trigger if exists lso_v127_system_state_versions on public.system_state;
create trigger lso_v127_system_state_versions
  before update on public.system_state
  for each row execute function public.lso_v127_bump_column_versions();

-- ---------------------------------------------------------------------------
-- 3. Version-checked shared writer (same signature as V125, so existing calls work).
-- ---------------------------------------------------------------------------
create or replace function public.lso_update_state_v69(
  p_token text,
  p_column text,
  p_value jsonb,
  p_expected_version bigint default 0
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $v127$
declare
  v_account_id uuid;
  v_username text;
  v_role text;
  v_existing jsonb;
  v_current bigint;
  v_next bigint;
  v_versions jsonb;
  v_result jsonb;
begin
  v_account_id := public.lso_session_account_id(p_token, false);

  if p_column not in ('members','events','attendance','duty_hours','monthly_reports',
                      'instruments','settings','activity_log') then
    raise exception 'Unknown shared-state column.' using errcode = '22023';
  end if;

  select case p_column
    when 'members' then members
    when 'events' then events
    when 'attendance' then attendance
    when 'duty_hours' then duty_hours
    when 'monthly_reports' then monthly_reports
    when 'instruments' then instruments
    when 'settings' then settings
    when 'activity_log' then activity_log
  end
  into v_existing
  from public.system_state as state_row
  where id = 1;

  -- Identical payload: nothing to write, nothing to version, nothing to audit.
  if v_existing is not null and v_existing = p_value then
    select coalesce(column_versions, '{}'::jsonb) into v_versions from public.system_state where id = 1;
    return public.lso_get_state(p_token) || jsonb_build_object('column_versions', v_versions, 'noop', true);
  end if;

  -- Authorization first, so a role without permission gets 42501 (not a conflict).
  select role, username into v_role, v_username from public.lso_accounts where id = v_account_id;
  if not public.lso_role_can(v_role, 'write_column', p_column) then
    raise exception 'This account role cannot update the selected system area.' using errcode = '42501';
  end if;

  -- Lock the shared-state row before the check, so concurrent saves are serialized.
  select coalesce((coalesce(column_versions, '{}'::jsonb) ->> p_column)::bigint, 0)
    into v_current
  from public.system_state where id = 1
  for update;

  -- Optimistic concurrency. The browser sends the version it last saw. A lower
  -- number means another account wrote this section after it was loaded.
  -- activity_log is append-style and excluded (see header).
  if p_column <> 'activity_log' and coalesce(p_expected_version, 0) < v_current then
    raise exception 'LSO_CONFLICT: This section was changed in the shared database by another account after you loaded it. Review the conflict before saving.'
      using errcode = '40001';
  end if;

  -- Full authorization and business-rule checks run inside the existing writer.
  v_result := public.lso_update_state(p_token, p_column, p_value);

  -- The version was advanced by the system_state trigger during the write above.
  select coalesce(column_versions, '{}'::jsonb) into v_versions
  from public.system_state where id = 1;
  v_next := coalesce((v_versions ->> p_column)::bigint, v_current + 1);

  insert into public.lso_write_audit (
    account_id, username, role, column_name, expected_version, column_version,
    changed, item_count_before, item_count_after
  ) values (
    v_account_id, v_username, v_role, p_column, p_expected_version, v_next,
    true,
    case jsonb_typeof(v_existing) when 'array' then jsonb_array_length(v_existing)
                                  when 'object' then (select count(*)::integer from jsonb_object_keys(v_existing)) end,
    case jsonb_typeof(p_value) when 'array' then jsonb_array_length(p_value)
                               when 'object' then (select count(*)::integer from jsonb_object_keys(p_value)) end
  );

  return v_result || jsonb_build_object('column_versions', coalesce(v_versions, '{}'::jsonb));
end;
$v127$;

revoke all on function public.lso_update_state_v69(text, text, jsonb, bigint) from public;
grant execute on function public.lso_update_state_v69(text, text, jsonb, bigint) to anon, authenticated;

-- ---------------------------------------------------------------------------
-- 4. Administrator-only reader for the server write audit.
-- ---------------------------------------------------------------------------
create or replace function public.lso_list_write_audit(p_token text, p_limit integer default 100)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $v127r$
begin
  perform public.lso_session_account_id(p_token, true);
  return coalesce((
    select jsonb_agg(to_jsonb(t) order by t.id desc)
    from (
      select id, occurred_at, account_id, username, role,
             column_name as "column", expected_version, column_version,
             item_count_before, item_count_after
      from public.lso_write_audit
      order by id desc
      limit least(greatest(coalesce(p_limit, 100), 1), 500)
    ) as t
  ), '[]'::jsonb);
end;
$v127r$;

revoke all on function public.lso_list_write_audit(text, integer) from public;
grant execute on function public.lso_list_write_audit(text, integer) to anon, authenticated;

-- ---------------------------------------------------------------------------
-- 5. Verification. Any failure rolls back the whole migration.
-- ---------------------------------------------------------------------------
do $verify$
declare
  v_body text;
begin
  select prosrc into v_body from pg_proc
   where oid = 'public.lso_update_state_v69(text,text,jsonb,bigint)'::regprocedure;
  if v_body is null or position('LSO_CONFLICT' in v_body) = 0 then
    raise exception 'LSO V127 verification failed: version check is not installed. Rolled back.';
  end if;
  if to_regclass('public.lso_write_audit') is null
     or to_regprocedure('public.lso_list_write_audit(text,integer)') is null then
    raise exception 'LSO V127 verification failed: audit table or reader is missing. Rolled back.';
  end if;
  if has_table_privilege('anon', 'public.lso_write_audit', 'select')
     or has_table_privilege('authenticated', 'public.lso_write_audit', 'select') then
    raise exception 'LSO V127 verification failed: audit table is readable by clients. Rolled back.';
  end if;
  if not exists (select 1 from pg_trigger
                  where tgrelid = 'public.system_state'::regclass
                    and tgname = 'lso_v127_system_state_versions' and not tgisinternal) then
    raise exception 'LSO V127 verification failed: version trigger is missing. Rolled back.';
  end if;
  if to_regclass('lso_backup.v127_system_state_snapshot') is null then
    raise exception 'LSO V127 verification failed: backup snapshot missing. Rolled back.';
  end if;
  raise notice 'LSO V127 verification passed.';
end
$verify$;

commit;
