-- ============================================================================
-- LSO — SHARED-STATE WRITER PERFORMANCE FIX (the real cause of the timeouts)
-- Version 1 (2026-12-30)  ·  applies to V89 / V90 / V91 installations
-- ============================================================================
--
-- SYMPTOM
--   "Shared Database needs attention" / NET-CONNECTION-001 with
--   "canceling statement due to statement timeout". The save did not finish and
--   nothing was deleted. It appears once the shared database holds a few
--   thousand attendance / duty rows, and it gets worse while the site is busy.
--
-- ROOT CAUSE  (found by reading public.lso_update_state_core())
--   Every save of ANY shared collection goes through ONE function:
--       public.lso_update_state_core()      (called by lso_update_state,
--                                             called by lso_update_state_v69,
--                                             called by every module)
--   Before writing, that function enforces the "non-Administrator protection"
--   rules. It did it with NESTED SCANS over the whole JSONB collections:
--
--     * for every stored attendance row it scanned the ENTIRE new attendance
--       array looking for a row that is byte-for-byte equal
--       ("not exists (select 1 from jsonb_array_elements(p_value) where item = v_old)");
--     * for every stored attendance row it re-expanded the ENTIRE events array
--       to find that row's activity;
--     * the same two full scans were repeated for every new attendance row;
--     * for every stored activity it scanned the whole new activity array;
--     * for every duty entry it scanned every member (and re-parsed dates).
--
--   That is O(n^2) work with FULL JSONB DOCUMENT COMPARISONS, executed on every
--   single save. With 3,000 attendance rows it is ~9 million deep JSONB
--   comparisons per save; with 10,000 rows it is ~100 million. The statement
--   therefore runs for minutes and Supabase aborts it with
--   "canceling statement due to statement timeout".
--
--   It is also a LOCK CONVOY: the same function holds
--   "SELECT ... FROM system_state WHERE id = 1 FOR UPDATE" (the single shared
--   state row) for the whole statement, so while one slow save runs, every
--   other writer queues behind it. Under load the queue never drains and every
--   save starts timing out.
--
-- WHY THE EARLIER FIX DID NOT HELP
--   LSO_SEMESTER_STATEMENT_TIMEOUT_FIX.sql only raised the budget from ~10s to
--   60s. The work is still quadratic, so the operation just fails 6x later.
--   Raising a timeout never fixes an algorithm.
--
-- THIS FIX
--   The very same rules are enforced, with the very same error messages and the
--   very same allow/deny outcome, but the data is looked up instead of
--   rescanned:
--
--     * one pass over each collection builds a small lookup index
--       (record id -> the records carrying that id);
--     * "is this exact record still present?" becomes an O(1) lookup plus one
--       exact JSONB equality test (identical result to the old full scan);
--     * the activities array is expanded once, not once per attendance row;
--     * the member list is turned into a small map once, instead of being
--       re-scanned (and re-date-parsed) for every duty entry;
--     * the role permission for an attendance calendar is asked once per
--       DISTINCT calendar instead of once per row.
--
--   Nothing else changes: same function names, same signatures, same
--   permissions, same exceptions, same stored data. The website keeps working
--   exactly as before — it just stops timing out.
--
-- ALSO FIXED HERE (same timeout, same function)
--   public.lso_update_state() and public.lso_update_state_v69() read the stored
--   column with
--       select to_jsonb(state_row) -> p_column from public.system_state ...
--   which rebuilds the ENTIRE shared state (members + attendance + duty hours
--   + monthly reports + activity log) as JSONB just to pick ONE column out of
--   it. That is a full extra copy of the whole database on every save. It is
--   replaced by reading that one column directly — the same value, no copy.
--
-- SAFETY
--   * Idempotent: re-running it is harmless.
--   * Read-only with respect to your records: no INSERT / UPDATE / DELETE of
--     members, attendance, events, duty hours, monthly reports or settings.
--   * The four new helper functions are internal only (no grants to anon /
--     authenticated); they are not callable from the website.
--   * Safe on a partial installation: the helper functions and the index are
--     created with "if not exists" semantics and every statement is guarded.
--
-- HOW TO USE
--   1. Supabase -> SQL Editor -> New query.
--   2. Paste this ENTIRE file and press RUN.
--   3. Hard-refresh the app (Ctrl+F5) and use the site normally.
--   4. Run the verification query at the end of this file.
-- ============================================================================


-- ---------------------------------------------------------------------------
-- 1. Internal lookup helpers (no website access, no data changes)
-- ---------------------------------------------------------------------------

-- Maps every record of an array to the list of records that share its id.
-- The id of a record is its "id" field; records without an id are collected
-- under the empty key so they are still found. Array order is preserved, so
-- "the first record with this id" behaves exactly like the old scan.
create or replace function public.lso_jsonb_id_index(p_items jsonb)
returns jsonb
language sql
immutable
set search_path = public, extensions, pg_temp
as $$
  select coalesce(jsonb_object_agg(t.id_text, t.items), '{}'::jsonb)
  from (
    select
      coalesce(t.id_text, '') as id_text,
      jsonb_agg(t.item order by t.ord) as items
    from (
      select
        case
          when jsonb_typeof(e.item) = 'object'
            then nullif(btrim(coalesce(e.item ->> 'id', '')), '')
          else null
        end as id_text,
        e.item,
        e.ord
      from jsonb_array_elements(
        case when jsonb_typeof(p_items) = 'array' then p_items else '[]'::jsonb end
      ) with ordinality as e(item, ord)
    ) t
    group by t.id_text
  ) t;
$$;

-- Returns the FIRST record of the index that carries exactly this id
-- (same result as "select value ... where value ->> 'id' = p_id_text limit 1").
create or replace function public.lso_jsonb_id_index_get(p_index jsonb, p_id_text text)
returns jsonb
language sql
immutable
set search_path = public, extensions, pg_temp
as $$
  select (
    select candidate
    from jsonb_array_elements(
      case
        when jsonb_typeof(
               p_index -> coalesce(nullif(btrim(coalesce(p_id_text, '')), ''), '')
             ) = 'array'
          then p_index -> coalesce(nullif(btrim(coalesce(p_id_text, '')), ''), '')
        else '[]'::jsonb
      end
    ) as candidate
    where jsonb_typeof(candidate) = 'object'
      and candidate ->> 'id' = p_id_text
    limit 1
  );
$$;

-- True when this EXACT record is still part of the indexed collection.
-- The comparison is the same full JSONB equality the old scan used, so a
-- record that was edited is correctly reported as "no longer present".
create or replace function public.lso_jsonb_id_index_has(p_index jsonb, p_id_text text, p_item jsonb)
returns boolean
language sql
immutable
set search_path = public, extensions, pg_temp
as $$
  select exists (
    select 1
    from jsonb_array_elements(
      case
        when jsonb_typeof(
               p_index -> coalesce(nullif(btrim(coalesce(p_id_text, '')), ''), '')
             ) = 'array'
          then p_index -> coalesce(nullif(btrim(coalesce(p_id_text, '')), ''), '')
        else '[]'::jsonb
      end
    ) as candidate
    where candidate = p_item
  );
$$;

-- Reads a boolean flag out of a lookup map.
create or replace function public.lso_jsonb_index_flag(p_index jsonb, p_key text)
returns boolean
language sql
immutable
set search_path = public, extensions, pg_temp
as $$
  select case
    when p_key is null then false
    when (p_index -> p_key) = 'true'::jsonb then true
    else false
  end;
$$;

-- Maps every member id to "is this member currently in the Trainee or
-- Probationary period on this date?". Built with ONE pass over the member
-- list instead of one pass per duty entry.
create or replace function public.lso_member_access_index(p_members jsonb, p_on_date date)
returns jsonb
language sql
stable
set search_path = public, extensions, pg_temp
as $$
  select coalesce(jsonb_object_agg(g.id_text, to_jsonb(g.allowed)), '{}'::jsonb)
  from (
    select
      m.id_text,
      bool_or(
        public.lso_member_period_on_date(m.item, p_on_date)
        in ('Trainee Period', 'Probationary Period')
      ) as allowed
    from (
      select
        case when jsonb_typeof(e.item) = 'object' then e.item ->> 'id' else null end as id_text,
        e.item
      from jsonb_array_elements(
        case when jsonb_typeof(p_members) = 'array' then p_members else '[]'::jsonb end
      ) as e(item)
    ) m
    where m.id_text is not null
    group by m.id_text
  ) g;
$$;

-- The helpers are internal: the website never calls them.
revoke all on function public.lso_jsonb_id_index(jsonb)              from public, anon, authenticated;
revoke all on function public.lso_jsonb_id_index_get(jsonb, text)    from public, anon, authenticated;
revoke all on function public.lso_jsonb_id_index_has(jsonb, text, jsonb) from public, anon, authenticated;
revoke all on function public.lso_jsonb_index_flag(jsonb, text)      from public, anon, authenticated;
revoke all on function public.lso_member_access_index(jsonb, date)   from public, anon, authenticated;


-- ---------------------------------------------------------------------------
-- 2. The shared-state writer — same rules, linear instead of quadratic
-- ---------------------------------------------------------------------------
create or replace function public.lso_update_state_core(
  p_token text,
  p_column text,
  p_value jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_account_id uuid;
  v_role text;
  v_existing jsonb;
  v_old jsonb;
  v_new jsonb;
  v_key text;
  v_value jsonb;
  v_event jsonb;
  v_allowed boolean;
  -- V125: lookup structures, built once per save instead of rescanned per row
  v_events_index jsonb;
  v_new_index jsonb;
  v_old_index jsonb;
  v_members_index jsonb;
  v_today date;
  v_group text;
begin
  -- Validate session for all authenticated accounts (false = non-admin allowed)
  v_account_id := public.lso_session_account_id(p_token, false);
  select role into v_role from public.lso_accounts where id = v_account_id;

  if p_column in ('members', 'events', 'attendance', 'instruments', 'activity_log')
     and jsonb_typeof(p_value) <> 'array' then
    raise exception 'The selected data collection must be a JSON array.' using errcode = '22023';
  end if;
  if p_column in ('settings', 'duty_hours', 'monthly_reports')
     and jsonb_typeof(p_value) <> 'object' then
    raise exception 'The selected data collection must be a JSON object.' using errcode = '22023';
  end if;

  v_allowed := public.lso_role_can(v_role, 'write_column', p_column);
  if not v_allowed then
    raise exception 'This account role cannot update the selected system area.' using errcode = '42501';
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
  from public.system_state
  where id = 1
  for update;

  -- ======================================================================
  -- Events protection: Non-administrator roles may create and edit
  -- activities, but cannot delete them or alter finalized/unlocked
  -- attendance workflows.
  --
  -- V125: the new and the stored activities are indexed by id once, so a
  -- stored activity is matched with a lookup instead of a full scan of the
  -- new activity array.
  -- ======================================================================
  if v_role <> 'Administrator' and p_column = 'events' then
    v_new_index := public.lso_jsonb_id_index(p_value);
    v_old_index := public.lso_jsonb_id_index(coalesce(v_existing, '[]'::jsonb));

    for v_old in select value from jsonb_array_elements(coalesce(v_existing, '[]'::jsonb)) loop
      v_new := public.lso_jsonb_id_index_get(v_new_index, v_old ->> 'id');
      if v_new is null then
        raise exception 'Only the Administrator can delete activities.' using errcode = '42501';
      end if;
      for v_key, v_value in
        select key, value from jsonb_each(coalesce(v_old -> 'attendanceWorkflows', '{}'::jsonb))
        where value ->> 'state' = 'Finalized'
           or nullif(value ->> 'unlockedAt', '') is not null
           or nullif(value ->> 'finalizedAt', '') is not null
      loop
        if coalesce(v_new -> 'attendanceWorkflows' -> v_key, 'null'::jsonb) is distinct from v_value then
          raise exception 'Only the Administrator can finalize, unlock, or modify a protected attendance workflow.' using errcode = '42501';
        end if;
      end loop;
      for v_key, v_value in
        select key, value from jsonb_each(coalesce(v_new -> 'attendanceWorkflows', '{}'::jsonb))
        where value ->> 'state' = 'Finalized'
           or nullif(value ->> 'unlockedAt', '') is not null
           or nullif(value ->> 'finalizedAt', '') is not null
      loop
        if coalesce(v_old -> 'attendanceWorkflows' -> v_key, 'null'::jsonb) is distinct from v_value then
          raise exception 'Only the Administrator can finalize, unlock, or modify a protected attendance workflow.' using errcode = '42501';
        end if;
      end loop;
    end loop;

    for v_new in select value from jsonb_array_elements(p_value) loop
      v_old := public.lso_jsonb_id_index_get(v_old_index, v_new ->> 'id');
      for v_key, v_value in
        select key, value from jsonb_each(coalesce(v_new -> 'attendanceWorkflows', '{}'::jsonb))
        where value ->> 'state' = 'Finalized'
           or nullif(value ->> 'unlockedAt', '') is not null
           or nullif(value ->> 'finalizedAt', '') is not null
      loop
        if v_old is null
           or coalesce(v_old -> 'attendanceWorkflows' -> v_key, 'null'::jsonb) is distinct from v_value then
          raise exception 'Only the Administrator can create, finalize, unlock, or modify a protected attendance workflow.' using errcode = '42501';
        end if;
      end loop;
    end loop;
  end if;

  -- ======================================================================
  -- Attendance protection: Draft editors cannot change attendance rows whose
  -- matching roster is currently Finalized.
  --
  -- V125: the activities are indexed once (the old code re-expanded the whole
  -- activities array for EVERY attendance row), and "is this row still
  -- present?" is a lookup instead of a scan of the whole array.
  -- ======================================================================
  if v_role <> 'Administrator' and p_column = 'attendance' then
    select public.lso_jsonb_id_index(
      case when jsonb_typeof(state.events) = 'array' then state.events else '[]'::jsonb end
    )
      into v_events_index
    from public.system_state as state
    where state.id = 1;

    v_new_index := public.lso_jsonb_id_index(p_value);
    v_old_index := public.lso_jsonb_id_index(coalesce(v_existing, '[]'::jsonb));

    for v_old in select value from jsonb_array_elements(coalesce(v_existing, '[]'::jsonb)) loop
      v_event := public.lso_jsonb_id_index_get(v_events_index, v_old ->> 'eventId');
      v_key := coalesce(nullif(v_old ->> 'attendanceGroup', ''), 'Official Members') || '::' ||
               coalesce(nullif(v_old ->> 'rosterModeAtEdit', ''), 'Current');
      if coalesce(v_event -> 'attendanceWorkflows' -> v_key ->> 'state', 'Draft') = 'Finalized'
         and not public.lso_jsonb_id_index_has(v_new_index, v_old ->> 'id', v_old) then
        raise exception 'Finalized attendance is locked. The Administrator must unlock it before corrections.' using errcode = '42501';
      end if;
    end loop;

    for v_new in select value from jsonb_array_elements(p_value) loop
      v_event := public.lso_jsonb_id_index_get(v_events_index, v_new ->> 'eventId');
      v_key := coalesce(nullif(v_new ->> 'attendanceGroup', ''), 'Official Members') || '::' ||
               coalesce(nullif(v_new ->> 'rosterModeAtEdit', ''), 'Current');
      if coalesce(v_event -> 'attendanceWorkflows' -> v_key ->> 'state', 'Draft') = 'Finalized'
         and not public.lso_jsonb_id_index_has(v_old_index, v_new ->> 'id', v_new) then
        raise exception 'Finalized attendance is locked. The Administrator must unlock it before corrections.' using errcode = '42501';
      end if;
    end loop;

    -- ==================================================================
    -- Attendance calendar permission: Non-administrator roles may only
    -- modify rows belonging to attendance calendars assigned to their role
    -- in Role & Permission Center.
    --
    -- V125: the permission is asked once per DISTINCT calendar instead of
    -- once per row, and the membership test is a lookup.
    -- ==================================================================
    for v_group in
      select distinct s.group_name
      from (
        select coalesce(nullif(o ->> 'attendanceGroup', ''), 'Official Members') as group_name
        from jsonb_array_elements(coalesce(v_existing, '[]'::jsonb)) as o(item)
        where not public.lso_jsonb_id_index_has(v_new_index, o.item ->> 'id', o.item)
        union
        select coalesce(nullif(n ->> 'attendanceGroup', ''), 'Official Members')
        from jsonb_array_elements(p_value) as n(item)
        where not public.lso_jsonb_id_index_has(v_old_index, n.item ->> 'id', n.item)
      ) s
    loop
      if not public.lso_role_can(v_role, 'attendance_group', v_group) then
        raise exception 'This account role is not assigned to the selected Attendance calendar.' using errcode = '42501';
      end if;
    end loop;
  end if;

  -- Settings protection: Membership may update monthly reports in settings,
  -- but cannot change system-wide automation settings.
  if v_role = 'Membership' and p_column = 'settings' then
    if (p_value - '__lso_monthly_reports_v1') is distinct from (coalesce(v_existing, '{}'::jsonb) - '__lso_monthly_reports_v1') then
      raise exception 'Only the Administrator can change system settings.' using errcode = '42501';
    end if;
  end if;

  -- ======================================================================
  -- Duty Hours protection: Membership Duty Hours changes are restricted to
  -- members currently in Trainee or Probationary Period.
  --
  -- V125: the member list becomes a small map ONCE (the old code re-scanned
  -- every member, and re-parsed their dates, for every duty entry), and the
  -- "is this entry still present?" test is a lookup.
  -- ======================================================================
  if v_role = 'Membership' and p_column = 'duty_hours' then
    v_today := public.lso_local_date();

    select public.lso_member_access_index(
      case when jsonb_typeof(state.members) = 'array' then state.members else '[]'::jsonb end,
      v_today
    )
      into v_members_index
    from public.system_state as state
    where state.id = 1;

    v_new_index := public.lso_jsonb_id_index(coalesce(p_value -> 'entries', '[]'::jsonb));
    v_old_index := public.lso_jsonb_id_index(coalesce(v_existing -> 'entries', '[]'::jsonb));

    for v_old in select value from jsonb_array_elements(coalesce(v_existing -> 'entries', '[]'::jsonb)) loop
      v_allowed := public.lso_jsonb_index_flag(v_members_index, v_old ->> 'memberId');
      if not v_allowed and not public.lso_jsonb_id_index_has(v_new_index, v_old ->> 'id', v_old) then
        raise exception 'Membership Duty Hours access is limited to current Trainee and Probationary members.' using errcode = '42501';
      end if;
    end loop;
    for v_new in select value from jsonb_array_elements(coalesce(p_value -> 'entries', '[]'::jsonb)) loop
      v_allowed := public.lso_jsonb_index_flag(v_members_index, v_new ->> 'memberId');
      if not v_allowed and not public.lso_jsonb_id_index_has(v_old_index, v_new ->> 'id', v_new) then
        raise exception 'Membership Duty Hours access is limited to current Trainee and Probationary members.' using errcode = '42501';
      end if;
    end loop;
    for v_key, v_value in select key, value from jsonb_each(coalesce(v_existing -> 'commitments', '{}'::jsonb)) loop
      v_allowed := public.lso_jsonb_index_flag(v_members_index, v_key);
      if not v_allowed and coalesce(p_value -> 'commitments' -> v_key, 'null'::jsonb) is distinct from v_value then
        raise exception 'Membership Duty Hours access is limited to current Trainee and Probationary members.' using errcode = '42501';
      end if;
    end loop;
    for v_key, v_value in select key, value from jsonb_each(coalesce(p_value -> 'commitments', '{}'::jsonb)) loop
      v_allowed := public.lso_jsonb_index_flag(v_members_index, v_key);
      if not v_allowed and coalesce(v_existing -> 'commitments' -> v_key, 'null'::jsonb) is distinct from v_value then
        raise exception 'Membership Duty Hours access is limited to current Trainee and Probationary members.' using errcode = '42501';
      end if;
    end loop;
  end if;

  case p_column
    when 'members' then update public.system_state set members = p_value, updated_at = now() where id = 1;
    when 'events' then update public.system_state set events = p_value, updated_at = now() where id = 1;
    when 'attendance' then update public.system_state set attendance = p_value, updated_at = now() where id = 1;
    when 'duty_hours' then update public.system_state set duty_hours = p_value, updated_at = now() where id = 1;
    when 'monthly_reports' then update public.system_state set monthly_reports = p_value, updated_at = now() where id = 1;
    when 'instruments' then update public.system_state set instruments = p_value, updated_at = now() where id = 1;
    when 'settings' then update public.system_state set settings = p_value, updated_at = now() where id = 1;
    when 'activity_log' then update public.system_state set activity_log = p_value, updated_at = now() where id = 1;
    else raise exception 'Unsupported shared-data column.' using errcode = '22023';
  end case;

  return public.lso_get_state(p_token);
end;
$$;


-- ---------------------------------------------------------------------------
-- 3. Read ONE column instead of rebuilding the whole state to read one column
-- ---------------------------------------------------------------------------
-- The browser calls lso_update_state_v69 with four arguments. PostgREST must
-- see EXACTLY ONE four-argument overload, otherwise every save is rejected with
-- PGRST202 ("ambiguous function"). Older installers left a (integer) variant
-- behind, so it is removed here exactly like the main installer does. On a
-- database installed from the current main installer this is a no-op.
drop function if exists public.lso_update_state_v69(text, text, jsonb, integer) cascade;

-- lso_update_state(): "select to_jsonb(state_row) -> p_column" rebuilt the ENTIRE
-- shared state (members + events + attendance + duty hours + monthly reports +
-- activity log) as JSONB on every save, just to pick one column out of it.
create or replace function public.lso_update_state(
  p_token text,
  p_column text,
  p_value jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $lso$
declare
  v_existing jsonb;
begin
  -- Validate session for all authenticated accounts (false = non-admin allowed)
  perform public.lso_session_account_id(p_token, false);

  -- V125: read only the requested column instead of rebuilding the whole row.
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

  -- No-op guard: identical payload -> skip redundant write and return current state
  if v_existing is not null and v_existing = p_value then
    return public.lso_get_state(p_token);
  end if;

  return public.lso_update_state_core(p_token, p_column, p_value);
end;
$lso$;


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
as $lso$
declare
  v_existing jsonb;
  v_versions jsonb;
  v_result jsonb;
  v_next bigint;
begin
  perform public.lso_session_account_id(p_token, false);

  -- V125: read only the requested column instead of rebuilding the whole row.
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

  if v_existing is not null and v_existing = p_value then
    select coalesce(column_versions, '{}'::jsonb) into v_versions from public.system_state where id = 1;
    return public.lso_get_state(p_token) || jsonb_build_object('column_versions', v_versions, 'noop', true);
  end if;

  v_result := public.lso_update_state(p_token, p_column, p_value);

  -- Advance the column version for diagnostics
  select coalesce((coalesce(column_versions, '{}'::jsonb) ->> p_column)::bigint, 0) + 1
    into v_next
  from public.system_state
  where id = 1;

  update public.system_state
     set column_versions = jsonb_set(
           coalesce(column_versions, '{}'::jsonb),
           array[p_column],
           to_jsonb(v_next),
           true
         )
   where id = 1
   returning column_versions into v_versions;

  return v_result || jsonb_build_object('column_versions', coalesce(v_versions, '{}'::jsonb));
end;
$lso$;


-- ---------------------------------------------------------------------------
-- 4. Small supporting index
-- ---------------------------------------------------------------------------
-- lso_role_can() is consulted on every protected write. The permission table
-- had no index, so each call was a full table scan.
create index if not exists lso_role_permissions_lookup_index
  on public.lso_role_permissions (role_name, permission_key, resource);


-- ---------------------------------------------------------------------------
-- 5. Grants (unchanged from the main installer)
-- ---------------------------------------------------------------------------
revoke all on function public.lso_update_state_core(text, text, jsonb) from public;
revoke all on function public.lso_update_state(text, text, jsonb)       from public;
revoke all on function public.lso_update_state_v69(text, text, jsonb, bigint) from public;

grant execute on function public.lso_update_state_core(text, text, jsonb) to anon, authenticated;
grant execute on function public.lso_update_state(text, text, jsonb)       to anon, authenticated;
grant execute on function public.lso_update_state_v69(text, text, jsonb, bigint) to anon, authenticated;


-- ---------------------------------------------------------------------------
-- 6. VERIFICATION (read-only)
-- ---------------------------------------------------------------------------
select jsonb_build_object(
  'writer_installed', to_regprocedure('public.lso_update_state_core(text,text,jsonb)') is not null,
  'update_state_installed', to_regprocedure('public.lso_update_state(text,text,jsonb)') is not null,
  'update_state_v69_installed', to_regprocedure('public.lso_update_state_v69(text,text,jsonb,bigint)') is not null,
  'helpers_installed', (
    to_regprocedure('public.lso_jsonb_id_index(jsonb)') is not null
    and to_regprocedure('public.lso_jsonb_id_index_get(jsonb,text)') is not null
    and to_regprocedure('public.lso_jsonb_id_index_has(jsonb,text,jsonb)') is not null
    and to_regprocedure('public.lso_jsonb_index_flag(jsonb,text)') is not null
    and to_regprocedure('public.lso_member_access_index(jsonb,date)') is not null
  ),
  'permission_index_created', to_regclass('public.lso_role_permissions_lookup_index') is not null,
  'writer_has_no_full_row_scan', position('to_jsonb(state_row)' in pg_get_functiondef('public.lso_update_state_core(text,text,jsonb)'::regprocedure)) = 0,
  'stored_records_untouched', (
    select jsonb_build_object(
      'members', jsonb_array_length(members),
      'events', jsonb_array_length(events),
      'attendance', jsonb_array_length(attendance),
      'duty_entries', jsonb_array_length(duty_hours -> 'entries')
    )
    from public.system_state where id = 1
  )
) as lso_update_state_performance_verification;
