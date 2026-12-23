-- ===========================================================================
-- LSO — WHY AM I STUCK IN THE 2ND SEMESTER?  (READ-ONLY diagnostic)
-- Version 1 (2026-12-24)
-- ---------------------------------------------------------------------------
-- HOW TO USE
--   1. Open Supabase -> SQL Editor -> New query.
--   2. Paste THIS ENTIRE FILE and press RUN.
--   3. Nothing is changed, deleted or modified. It only READS.
--   4. Open the "Notices" / "Messages" panel and read the lines it prints.
--
-- It prints exactly WHY "Go back to the 1st Semester" is refused, and what the
-- database thinks the active semester is. Copy those lines and send them to
-- me if you want me to confirm the cause with you.
-- ===========================================================================

do $lso_stuck_diag$
declare
  v_ay text;
  v_sem text;
  v_row record;
  v_n int;
  v_msg text;
begin
  raise notice '=============================================================';
  raise notice ' LSO SEMESTER "STUCK IN 2ND" DIAGNOSTIC  (read-only)';
  raise notice '=============================================================';

  ---------------------------------------------------------------------------
  -- A. Where does the database say you are right now?
  ---------------------------------------------------------------------------
  begin
    execute 'select active_academic_year::text, active_semester::text
               from public.system_state where id = 1'
      into v_ay, v_sem;
    raise notice 'A. ACTIVE SEMESTER POINTER (system_state):  ay=%  sem=%', coalesce(v_ay,'<NULL>'), coalesce(v_sem,'<NULL>');
    if v_ay is null or v_sem is null then
      raise notice '   >>> PROBLEM: the active semester pointer is EMPTY.';
      raise notice '   >>> This alone can block every switch. Fix: run the installer,';
      raise notice '   >>> then press "Repair semester list" in Semester Management.';
    end if;
  exception when others then
    raise notice 'A. Could not read system_state: %', sqlerrm;
  end;

  ---------------------------------------------------------------------------
  -- B. Which semesters are REGISTERED? (the switch only accepts these)
  ---------------------------------------------------------------------------
  begin
    execute 'select count(*) from public.lso_semesters' into v_n;
    raise notice 'B. REGISTERED SEMESTERS in lso_semesters: % row(s)', v_n;
    for v_row in execute
      'select academic_year::text as ay, semester::text as sem,
              coalesce(label,'''') as label, coalesce(is_active,false) as act,
              created_at::text as created
         from public.lso_semesters order by academic_year, semester'
    loop
      raise notice '   registry row: ay=[%] sem=[%] label=[%] is_active=% created=%',
        v_row.ay, v_row.sem, v_row.label, v_row.act, v_row.created;
      if v_row.ay <> btrim(v_row.ay) then
        raise notice '   >>> PROBLEM: this academic year has SPACES around it. The switch will refuse it.';
      end if;
      if v_row.ay ~ '\s' then
        raise notice '   >>> PROBLEM: this academic year contains a SPACE inside it. The switch will refuse it.';
      end if;
    end loop;
    if v_n < 2 then
      raise notice '   >>> PROBLEM: fewer than 2 semesters are registered, so there is NOTHING to go back to.';
      raise notice '   >>> Register the 1st Semester in step 1 of Semester Management.';
    end if;
  exception when others then
    raise notice 'B. Could not read lso_semesters: %', sqlerrm;
    raise notice '   >>> PROBLEM: the semester tables are not installed. Run LSO_SEMESTER_MANAGEMENT_V91.sql.';
  end;

  ---------------------------------------------------------------------------
  -- C. Which semesters actually HAVE SAVED RECORDS? (archives)
  ---------------------------------------------------------------------------
  begin
    execute 'select count(*) from public.lso_semester_archives' into v_n;
    raise notice 'C. SEMESTER ARCHIVES (saved records): % row(s)', v_n;
    for v_row in execute
      'select a.academic_year::text as ay, a.semester::text as sem,
              jsonb_typeof(a.snapshot) as typ
         from public.lso_semester_archives as a order by a.academic_year, a.semester'
    loop
      raise notice '   archive row: ay=[%] sem=[%] snapshot_type=%', v_row.ay, v_row.sem, v_row.typ;
    end loop;
  exception when others then
    raise notice 'C. Could not read lso_semester_archives: %', sqlerrm;
  end;

  ---------------------------------------------------------------------------
  -- D. THE MOST LIKELY CAUSE: an archive exists but the semester is NOT
  --    registered, so "Go back" says "That semester has not been created yet".
  ---------------------------------------------------------------------------
  begin
    for v_row in execute
      'select a.academic_year::text as ay, a.semester::text as sem
         from public.lso_semester_archives as a
        where not exists (
          select 1 from public.lso_semesters as l
           where l.academic_year = a.academic_year and l.semester = a.semester)'
    loop
      raise notice 'D. >>> PROBLEM FOUND: % / % has saved records but is NOT registered.', v_row.ay, v_row.sem;
      raise notice 'D. >>> "Go back to this semester" will fail with "That semester has not been created yet".';
      raise notice 'D. >>> FIX: run the installer, then press "Repair semester list".';
    end loop;
  exception when others then
    raise notice 'D. Could not compare archives with the registry: %', sqlerrm;
  end;

  ---------------------------------------------------------------------------
  -- E. Does the "active" marker disagree with the active pointer?
  ---------------------------------------------------------------------------
  begin
    for v_row in execute
      'select l.academic_year::text as ay, l.semester::text as sem
         from public.lso_semesters as l
        where coalesce(l.is_active,false)
          and not (l.academic_year = (select active_academic_year from public.system_state where id = 1)
               and l.semester = (select active_semester from public.system_state where id = 1))'
    loop
      raise notice 'E. >>> PROBLEM FOUND: % / % is marked ACTIVE but is not the active semester.', v_row.ay, v_row.sem;
      raise notice 'E. >>> This makes a switch look like it did nothing. FIX: press "Repair semester list".';
    end loop;
  exception when others then
    raise notice 'E. Could not check the active marker: %', sqlerrm;
  end;

  ---------------------------------------------------------------------------
  -- F. Are there records in the live row right now?
  ---------------------------------------------------------------------------
  begin
    execute 'select jsonb_typeof(members)::text, jsonb_typeof(attendance)::text,
                     jsonb_typeof(duty_hours)::text, jsonb_typeof(events)::text
                from public.system_state where id = 1'
      into v_msg, v_msg, v_msg, v_msg;
    raise notice 'F. Live row columns are readable.';
  exception when others then
    raise notice 'F. Could not read the live record columns: %', sqlerrm;
  end;

  ---------------------------------------------------------------------------
  -- G. Does the switch function exist and is it the fixed version?
  ---------------------------------------------------------------------------
  begin
    if to_regprocedure('public.lso_set_active_semester(text,text,smallint)') is null then
      raise notice 'G. >>> PROBLEM: lso_set_active_semester is MISSING. Run LSO_SEMESTER_MANAGEMENT_V91.sql.';
    else
      raise notice 'G. lso_set_active_semester exists.';
    end if;
    if to_regprocedure('public.lso_semester_switch_health(text)') is null then
      raise notice 'G. >>> The V95 fix is NOT installed yet (lso_semester_switch_health is missing).';
      raise notice 'G. >>> This is expected if you have not run the newest installer. It does not by itself block you.';
    else
      raise notice 'G. The V95 fix IS installed (lso_semester_switch_health exists).';
    end if;
  exception when others then
    raise notice 'G. Could not check the functions: %', sqlerrm;
  end;

  raise notice '=============================================================';
  raise notice ' END OF DIAGNOSTIC — copy these lines and send them to me.';
  raise notice '=============================================================';
end
$lso_stuck_diag$;
