-- ============================================================================
-- LSO Semester Management — DATA DIAGNOSTIC (READ-ONLY, VERSION 3)
-- ----------------------------------------------------------------------------
-- Paste this into Supabase SQL Editor and click Run.
--
-- * It does NOT change, delete, or move anything.
-- * It is safe to run on ANY LSO project — old, half-installed, or new.
--   It never assumes that a table or a column exists: it inspects the real
--   schema first and then reports what is there and what is missing.
--   (Version 2 failed with 42703 "column duty_hours does not exist" on projects
--    where that column was never created. Version 3 cannot fail that way.)
--
-- HOW TO READ THE RESULT
--   The report is printed as notices (Supabase shows them in the "Notices" /
--   "Messages" area, or in the results depending on the editor version).
--   The important lines are at the end:
--     total_duty_entries_in_database above 0 -> your duty hours are in the
--                                                database and can be restored.
--     total_duty_entries_in_database = 0     -> your duty hours are NOT in the
--                                                database (tell me the output).
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. Report (dynamic: checks every table AND every column before using it)
-- ---------------------------------------------------------------------------
do $lso_diag$
declare
  v_out text := '';
  v_table text;
  v_col text;
  v_tables text[] := array['system_state', 'lso_semesters', 'lso_semester_archives',
                           'lso_semester_backups', 'lso_member_directory',
                           'lso_recovery_points', 'lso_accounts', 'lso_sessions'];
  v_state_cols text[] := array['id', 'members', 'events', 'attendance', 'duty_hours',
                               'monthly_reports', 'instruments', 'settings', 'activity_log',
                               'updated_at', 'column_versions', 'active_academic_year', 'active_semester'];
  v_exists boolean;
  v_type text;
  v_live_duty integer := 0;
  v_live_log integer := 0;
  v_arch_duty integer := 0;
  v_arch_log integer := 0;
  v_line text;
  v_value text;
begin
  v_out := E'\n================ LSO SEMESTER DIAGNOSTIC (read-only) ================';

  -- ---------- A. Which tables exist? ----------
  v_out := v_out || E'\n\n--- A. TABLES ---';
  foreach v_table in array v_tables loop
    select exists (
      select 1 from information_schema.tables t
      where t.table_schema = 'public' and t.table_name = v_table
    ) into v_exists;
    v_out := v_out || E'\n' || v_table || ': ' || case when v_exists then 'present' else 'MISSING (not installed yet)' end;
  end loop;

  -- ---------- B. Which columns does system_state have? ----------
  v_out := v_out || E'\n\n--- B. system_state COLUMNS ---';
  if to_regclass('public.system_state') is null then
    v_out := v_out || E'\n(the table system_state does not exist at all!)';
  else
    foreach v_col in array v_state_cols loop
      select exists (
        select 1 from information_schema.columns c
        where c.table_schema = 'public' and c.table_name = 'system_state' and c.column_name = v_col
      ) into v_exists;
      if v_exists then
        select c.data_type into v_type
        from information_schema.columns c
        where c.table_schema = 'public' and c.table_name = 'system_state' and c.column_name = v_col;
        v_out := v_out || E'\n' || v_col || ': present (' || v_type || ')';
      else
        v_out := v_out || E'\n' || v_col || ': MISSING';
      end if;
    end loop;
  end if;

  -- ---------- C. Live data (only for columns that exist) ----------
  v_out := v_out || E'\n\n--- C. LIVE ROW (what the app shows right now) ---';
  if to_regclass('public.system_state') is null then
    v_out := v_out || E'\n(no system_state row to read)';
  else
    for v_col in select unnest(v_state_cols) loop
      select exists (
        select 1 from information_schema.columns c
        where c.table_schema = 'public' and c.table_name = 'system_state' and c.column_name = v_col
      ) into v_exists;
      if not v_exists or v_col = 'id' then
        continue;
      end if;
      v_value := null;
      begin
        execute format('select (%s)::text from public.system_state where id = 1', quote_ident(v_col)) into v_value;
      exception when others then
        v_value := '(could not read)';
      end;
      if v_col in ('members', 'events', 'attendance', 'instruments', 'activity_log') then
        begin
          execute format('select case when jsonb_typeof(%s) = ''array'' then jsonb_array_length(%s) else -1 end from public.system_state where id = 1',
                         quote_ident(v_col), quote_ident(v_col)) into v_live_duty;
          v_out := v_out || E'\n' || v_col || ': array length ' || coalesce(v_live_duty::text, 'null');
        exception when others then
          v_out := v_out || E'\n' || v_col || ': (not readable as jsonb array)';
        end;
      elsif v_col = 'duty_hours' then
        begin
          execute $q$select case when jsonb_typeof(duty_hours -> 'entries') = 'array' then jsonb_array_length(duty_hours -> 'entries') else -1 end from public.system_state where id = 1$q$ into v_live_duty;
          v_out := v_out || E'\nduty_hours: ' || coalesce(v_value, 'null');
          v_out := v_out || E'\nduty_hours.entries: ' || coalesce(v_live_duty::text, 'null');
        exception when others then
          v_out := v_out || E'\nduty_hours: (not readable as jsonb)';
        end;
      else
        v_out := v_out || E'\n' || v_col || ': ' || coalesce(left(v_value, 300), 'null');
      end if;
    end loop;

    -- Duty + activity counts for the totals below.
    if exists (select 1 from information_schema.columns c
               where c.table_schema = 'public' and c.table_name = 'system_state' and c.column_name = 'duty_hours') then
      begin
        execute $q$select case when jsonb_typeof(duty_hours -> 'entries') = 'array' then jsonb_array_length(duty_hours -> 'entries') else 0 end from public.system_state where id = 1$q$ into v_live_duty;
      exception when others then v_live_duty := 0;
      end;
    else
      v_live_duty := -1;
    end if;

    if exists (select 1 from information_schema.columns c
               where c.table_schema = 'public' and c.table_name = 'system_state' and c.column_name = 'activity_log') then
      begin
        execute $q$select case when jsonb_typeof(activity_log) = 'array' then jsonb_array_length(activity_log) else 0 end from public.system_state where id = 1$q$ into v_live_log;
      exception when others then v_live_log := 0;
      end;
    else
      v_live_log := -1;
    end if;
  end if;

  -- ---------- D. Semester archives ----------
  v_out := v_out || E'\n\n--- D. SEMESTER ARCHIVES ---';
  if to_regclass('public.lso_semester_archives') is null then
    v_out := v_out || E'\n(lso_semester_archives: not installed yet)';
  else
    for v_line in
      select format('%s %s | duty entries=%s | attendance=%s | events=%s | members=%s | updated %s',
                    a.academic_year, a.semester,
                    case when jsonb_typeof(a.snapshot -> 'duty_hours' -> 'entries') = 'array' then jsonb_array_length(a.snapshot -> 'duty_hours' -> 'entries') else 0 end,
                    case when jsonb_typeof(a.snapshot -> 'attendance') = 'array' then jsonb_array_length(a.snapshot -> 'attendance') else 0 end,
                    case when jsonb_typeof(a.snapshot -> 'events') = 'array' then jsonb_array_length(a.snapshot -> 'events') else 0 end,
                    case when jsonb_typeof(a.snapshot -> 'members') = 'array' then jsonb_array_length(a.snapshot -> 'members') else 0 end,
                    a.updated_at)
      from public.lso_semester_archives as a
      order by a.academic_year, a.semester
    loop
      v_out := v_out || E'\n' || v_line;
    end loop;
    if (select count(*) from public.lso_semester_archives) = 0 then
      v_out := v_out || E'\n(no archived semester yet)';
    end if;
    select coalesce(sum(case when jsonb_typeof(a.snapshot -> 'duty_hours' -> 'entries') = 'array' then jsonb_array_length(a.snapshot -> 'duty_hours' -> 'entries') else 0 end), 0),
           coalesce(sum(case when jsonb_typeof(a.snapshot -> 'activity_log') = 'array' then jsonb_array_length(a.snapshot -> 'activity_log') else 0 end), 0)
      into v_arch_duty, v_arch_log
    from public.lso_semester_archives as a;
  end if;

  -- ---------- E. Semester registry ----------
  v_out := v_out || E'\n\n--- E. SEMESTER REGISTRY ---';
  if to_regclass('public.lso_semesters') is null then
    v_out := v_out || E'\n(lso_semesters: not installed yet)';
  else
    for v_line in
      select format('%s %s | label=%s | active=%s | created %s', s.academic_year, s.semester, s.label, s.is_active, s.created_at)
      from public.lso_semesters as s
      order by s.academic_year, s.semester
    loop
      v_out := v_out || E'\n' || v_line;
    end loop;
    if (select count(*) from public.lso_semesters) = 0 then
      v_out := v_out || E'\n(no semester registered yet)';
    end if;
  end if;

  -- ---------- F. Automatic semester backups ----------
  v_out := v_out || E'\n\n--- F. SEMESTER BACKUPS (automatic, V92) ---';
  if to_regclass('public.lso_semester_backups') is null then
    v_out := v_out || E'\n(lso_semester_backups: not installed yet)';
  else
    for v_line in
      select format('%s %s | reason=%s | duty entries=%s | attendance=%s | members=%s | created %s',
                    b.academic_year, b.semester, left(coalesce(b.reason, ''), 90),
                    case when jsonb_typeof(b.snapshot -> 'duty_hours' -> 'entries') = 'array' then jsonb_array_length(b.snapshot -> 'duty_hours' -> 'entries') else 0 end,
                    case when jsonb_typeof(b.snapshot -> 'attendance') = 'array' then jsonb_array_length(b.snapshot -> 'attendance') else 0 end,
                    case when jsonb_typeof(b.snapshot -> 'members') = 'array' then jsonb_array_length(b.snapshot -> 'members') else 0 end,
                    b.created_at)
      from public.lso_semester_backups as b
      order by b.created_at desc
      limit 20
    loop
      v_out := v_out || E'\n' || v_line;
    end loop;
    if (select count(*) from public.lso_semester_backups) = 0 then
      v_out := v_out || E'\n(no automatic backup yet)';
    end if;
  end if;

  -- ---------- G. Recovery Center points ----------
  v_out := v_out || E'\n\n--- G. RECOVERY CENTER POINTS ---';
  if to_regclass('public.lso_recovery_points') is null then
    v_out := v_out || E'\n(lso_recovery_points: not installed yet)';
  else
    for v_line in
      select format('%s | reason=%s | duty entries=%s | attendance=%s | members=%s | created %s',
                    r.label, left(coalesce(r.reason, ''), 70),
                    case when jsonb_typeof(r.snapshot -> 'duty_hours' -> 'entries') = 'array' then jsonb_array_length(r.snapshot -> 'duty_hours' -> 'entries') else 0 end,
                    case when jsonb_typeof(r.snapshot -> 'attendance') = 'array' then jsonb_array_length(r.snapshot -> 'attendance') else 0 end,
                    case when jsonb_typeof(r.snapshot -> 'members') = 'array' then jsonb_array_length(r.snapshot -> 'members') else 0 end,
                    r.created_at)
      from public.lso_recovery_points as r
      order by r.created_at desc
      limit 20
    loop
      v_out := v_out || E'\n' || v_line;
    end loop;
    if (select count(*) from public.lso_recovery_points) = 0 then
      v_out := v_out || E'\n(no recovery point stored)';
    end if;
  end if;

  -- ---------- H. Permanent member directory ----------
  v_out := v_out || E'\n\n--- H. PERMANENT MEMBER DIRECTORY ---';
  if to_regclass('public.lso_member_directory') is null then
    v_out := v_out || E'\n(lso_member_directory: not installed yet)';
  else
    v_out := v_out || E'\nmembers kept permanently: ' || (select count(*) from public.lso_member_directory)::text;
  end if;

  -- ---------- I. TOTALS (the important part) ----------
  v_out := v_out || E'\n\n--- I. TOTALS (important) ---';
  if v_live_duty = -1 then
    v_out := v_out || E'\n!! The live table has NO duty_hours column, so the app cannot store duty hours in the shared database.';
    v_out := v_out || E'\n!! This means the Duty Hours installer has not been run on this project (see J).';
  end if;
  v_out := v_out || E'\ntotal_duty_entries_in_database     = ' || (greatest(coalesce(v_live_duty, 0), 0) + coalesce(v_arch_duty, 0))::text;
  v_out := v_out || E'\n   (live row: ' || coalesce(v_live_duty::text, 'n/a') || ', semester archives: ' || coalesce(v_arch_duty::text, 'n/a') || ')';
  v_out := v_out || E'\ntotal_activity_log_rows_in_database = ' || (greatest(coalesce(v_live_log, 0), 0) + coalesce(v_arch_log, 0))::text;
  v_out := v_out || E'\n   (live row: ' || coalesce(v_live_log::text, 'n/a') || ', semester archives: ' || coalesce(v_arch_log::text, 'n/a') || ')';

  -- ---------- J. What is missing? ----------
  v_out := v_out || E'\n\n--- J. WHAT IS MISSING ---';
  if not exists (select 1 from information_schema.columns c
                 where c.table_schema = 'public' and c.table_name = 'system_state' and c.column_name = 'duty_hours') then
    v_out := v_out || E'\n- system_state.duty_hours column is MISSING  -> run the Duty Hours installer (LSO_DUTY_HOURS_COMPLETE_INSTALL.sql) or the main installer (LSO_SUPABASE_REWRITE_V90.sql)';
  end if;
  if not exists (select 1 from information_schema.columns c
                 where c.table_schema = 'public' and c.table_name = 'system_state' and c.column_name = 'activity_log') then
    v_out := v_out || E'\n- system_state.activity_log column is MISSING -> run the main installer (LSO_SUPABASE_REWRITE_V90.sql)';
  end if;
  if not exists (select 1 from information_schema.columns c
                 where c.table_schema = 'public' and c.table_name = 'system_state' and c.column_name = 'monthly_reports') then
    v_out := v_out || E'\n- system_state.monthly_reports column is MISSING -> run the main installer (LSO_SUPABASE_REWRITE_V90.sql)';
  end if;
  if to_regclass('public.lso_semesters') is null then
    v_out := v_out || E'\n- Semester Management tables are MISSING -> run LSO_SEMESTER_MANAGEMENT_V91.sql (V92)';
  end if;
  if not exists (select 1 from information_schema.columns c
                 where c.table_schema = 'public' and c.table_name = 'system_state' and c.column_name = 'duty_hours')
     and to_regclass('public.lso_semesters') is not null then
    v_out := v_out || E'\n!! IMPORTANT: the semester installer was run BEFORE the Duty Hours database install. Duty hours can only be stored after the Duty Hours installer is applied.';
  end if;

  -- ---------- K. lso_get_state ----------
  v_out := v_out || E'\n\n--- K. lso_get_state ---';
  if exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
             where n.nspname = 'public' and p.proname = 'lso_get_state') then
    v_out := v_out || E'\nrole_scoping_present  = ' || (select case when pg_get_functiondef(p.oid) like '%lso_trainee_scoped_state_v85%' then 'true' else 'false' end
                                                           from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                                                           where n.nspname = 'public' and p.proname = 'lso_get_state' limit 1);
    v_out := v_out || E'\nactive_semester_exposed = ' || (select case when pg_get_functiondef(p.oid) like '%active_academic_year%' then 'true' else 'false' end
                                                              from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                                                              where n.nspname = 'public' and p.proname = 'lso_get_state' limit 1);
  else
    v_out := v_out || E'\n(the function lso_get_state does not exist — the main installer has not been run!)';
  end if;

  raise notice '%', v_out;
end
$lso_diag$;

-- ---------------------------------------------------------------------------
-- 2. Duty tables that may exist from a separate Duty Hours install
--    (separate statements, each one is guarded by to_regclass in a block, so
--     a missing table is reported instead of raising an error)
-- ---------------------------------------------------------------------------
do $lso_diag2$
declare
  v_out text := E'\n\n--- L. DUTY HOURS TABLES ---';
  v_line text;
  v_tbl text;
begin
  foreach v_tbl in array array['lso_duty_entries', 'lso_duty_punches', 'lso_duty_hours'] loop
    if to_regclass('public.' || v_tbl) is null then
      v_out := v_out || E'\n' || v_tbl || ': not present';
    else
      v_out := v_out || E'\n' || v_tbl || ': present, rows = ' || (select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relname = v_tbl)::text;
    end if;
  end loop;

  -- Are there duty-hours functions installed at all?
  select string_agg(p.proname, ', ' order by p.proname) into v_line
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.proname like 'lso_duty%';
  v_out := v_out || E'\nduty-related functions installed: ' || coalesce(v_line, '(none)');

  select string_agg(p.proname, ', ' order by p.proname) into v_line
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.proname like 'lso_semester%';
  v_out := v_out || E'\nsemester-related functions installed: ' || coalesce(v_line, '(none)');

  raise notice '%', v_out;
end
$lso_diag2$;
