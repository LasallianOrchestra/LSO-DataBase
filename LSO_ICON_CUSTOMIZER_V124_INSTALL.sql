-- ===========================================================================
-- LASALLIAN SYMPHONY ORCHESTRA
-- CENTRALIZED CUSTOM ICON PACK  (V124 — Icon Studio)
-- ---------------------------------------------------------------------------
-- WHAT THIS ADDS
--   A single, website-wide icon pack that every account shares. The
--   Administrator uploads an icon once in Dashboard -> "Custom Icons"
--   (Icon Studio) and that icon automatically appears for EVERY account,
--   on EVERY device, with no per-account setup.
--
--   * public.lso_icon_pack_meta — one tiny row (id = 1) holding a monotonically
--     increasing "revision" number. Every browser checks this revision so it
--     knows when the shared pack changed. It is also added to the Supabase
--     realtime publication (when available) so changes push instantly;
--     a lightweight poll is the fallback.
--   * public.lso_icon_pack — one row per customized icon slot:
--       slot_key      stable slot id (dockDashboard, quickAddMember, navBell, ...)
--       data_url      the icon image as an inline, self-contained data URL
--                     (no external file paths, so nothing can 404 or break)
--       content_type  image/png | image/jpeg | image/webp | image/gif
--       size_bytes    approximate decoded size
--       updated_by / updated_by_name / updated_at — who changed it, when
--
--   * Three RPC functions:
--       lso_save_icon(token, slot, data_url)  Administrator only.
--         data_url = NULL/'' resets that slot to its built-in default.
--       lso_fetch_icon_pack(token)            Any approved signed-in account.
--         Returns the current revision + every customized slot.
--       lso_reset_all_icons(token)            Administrator only.
--         Clears the whole pack (every icon returns to its default).
--
-- SECURITY
--   * Only an approved Administrator session token can write (the same
--     lso_session_account_id(token, require_admin => true) gate every other
--     administrator feature uses). The check lives in the database, so calling
--     the functions directly cannot bypass it.
--   * Row Level Security: anyone may READ the pack (it is displayed to every
--     account anyway); nobody can INSERT/UPDATE/DELETE rows directly. All
--     writes go through the Administrator-gated functions above.
--   * Slot keys are validated server-side (lowercase-first, letters/digits/
--     underscore — camelCase keys such as dockDashboard are valid); images must
--     be inline image/png|jpeg|webp|gif data URLs under 300,000 characters.
--
--   V124.4 NOTE: re-run this file after updating it — the slot-key validator
--   originally rejected camelCase keys, which made every save fail with
--   "Unknown icon slot". Re-running is safe (idempotent) and fixes it in place.
--
-- WHAT THIS FILE DOES *NOT* DO
--   It does not touch members, accounts, attendance, duty entries, reports,
--   settings, logs, or any existing feature. It only creates two new tables
--   and three new functions. It is safe to run more than once.
-- ===========================================================================

begin;

-- ---------------------------------------------------------------------------
-- 1. TABLES
-- ---------------------------------------------------------------------------

create table if not exists public.lso_icon_pack_meta (
  id smallint primary key check (id = 1),
  revision bigint not null default 1,
  updated_at timestamptz not null default now()
);

create table if not exists public.lso_icon_pack (
  slot_key text primary key,
  data_url text not null,
  content_type text not null,
  size_bytes integer not null default 0,
  updated_by uuid,
  updated_by_name text not null default '',
  updated_at timestamptz not null default now()
);

-- The meta row always exists.
insert into public.lso_icon_pack_meta (id, revision)
values (1, 1)
on conflict (id) do nothing;

-- ---------------------------------------------------------------------------
-- 2. ROW LEVEL SECURITY — public read, no direct writes
-- ---------------------------------------------------------------------------

alter table public.lso_icon_pack_meta enable row level security;
alter table public.lso_icon_pack enable row level security;

drop policy if exists lso_icon_pack_meta_public_read on public.lso_icon_pack_meta;
create policy lso_icon_pack_meta_public_read
  on public.lso_icon_pack_meta
  for select
  using (true);

drop policy if exists lso_icon_pack_public_read on public.lso_icon_pack;
create policy lso_icon_pack_public_read
  on public.lso_icon_pack
  for select
  using (true);

-- Explicitly allow read-only table access; writes are only possible through
-- the security-definer functions below.
grant select on public.lso_icon_pack_meta to anon, authenticated;
grant select on public.lso_icon_pack to anon, authenticated;
revoke insert, update, delete, truncate on public.lso_icon_pack_meta from anon, authenticated;
revoke insert, update, delete, truncate on public.lso_icon_pack from anon, authenticated;

-- ---------------------------------------------------------------------------
-- 3. FUNCTIONS
-- ---------------------------------------------------------------------------

-- Administrator only: save (or reset) one icon slot and bump the shared
-- revision so every browser notices within seconds.
create or replace function public.lso_save_icon(
  p_token text,
  p_slot text,
  p_data_url text
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_admin_id uuid;
  v_admin_name text;
  v_revision bigint;
  v_removed boolean := false;
  v_type text;
  v_prefix_len integer;
  v_bytes integer;
begin
  v_admin_id := public.lso_session_account_id(p_token, true);
  select coalesce(display_name, username, 'Administrator')
    into v_admin_name
    from public.lso_accounts
    where id = v_admin_id;

  if p_slot is null or p_slot !~ '^[a-z][a-zA-Z0-9_]{2,60}$' then
    raise exception 'Unknown icon slot.' using errcode = '22023';
  end if;

  if p_data_url is null or char_length(btrim(p_data_url)) = 0 then
    -- Empty value = reset the slot to its built-in default icon.
    delete from public.lso_icon_pack where slot_key = p_slot;
    v_removed := true;
  else
    if char_length(p_data_url) > 300000 then
      raise exception 'The icon image is too large. Choose a smaller or simpler picture.'
        using errcode = '22023';
    end if;
    if p_data_url !~ '^data:image/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$' then
      raise exception 'The icon must be an inline PNG, JPEG, WebP, or GIF image.'
        using errcode = '22023';
    end if;
    v_type := substring(p_data_url from '^data:image/([a-z]+);base64,');
    v_prefix_len := char_length('data:image/' || v_type || ';base64,');
    v_bytes := floor((char_length(p_data_url) - v_prefix_len) * 3 / 4)::integer;

    insert into public.lso_icon_pack
      (slot_key, data_url, content_type, size_bytes, updated_by, updated_by_name, updated_at)
    values
      (p_slot, p_data_url, 'image/' || v_type, v_bytes, v_admin_id, v_admin_name, now())
    on conflict (slot_key) do update
      set data_url = excluded.data_url,
          content_type = excluded.content_type,
          size_bytes = excluded.size_bytes,
          updated_by = excluded.updated_by,
          updated_by_name = excluded.updated_by_name,
          updated_at = now();
  end if;

  update public.lso_icon_pack_meta
    set revision = revision + 1, updated_at = now()
    where id = 1
    returning revision into v_revision;

  return jsonb_build_object(
    'ok', true,
    'slot', p_slot,
    'removed', v_removed,
    'revision', v_revision
  );
end;
$$;

-- Any approved signed-in account: read the current pack (revision + slots).
create or replace function public.lso_fetch_icon_pack(p_token text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_account_id uuid;
  v_revision bigint;
begin
  v_account_id := public.lso_session_account_id(p_token, false);

  select revision into v_revision from public.lso_icon_pack_meta where id = 1;

  return jsonb_build_object(
    'ok', true,
    'revision', coalesce(v_revision, 1),
    'slots', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'slot', p.slot_key,
          'data', p.data_url,
          'contentType', p.content_type,
          'updatedAt', p.updated_at
        ) order by p.slot_key
      )
      from public.lso_icon_pack p
    ), '[]'::jsonb)
  );
end;
$$;

-- Administrator only: clear every customized icon at once.
create or replace function public.lso_reset_all_icons(p_token text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_admin_id uuid;
  v_revision bigint;
  v_removed integer;
begin
  v_admin_id := public.lso_session_account_id(p_token, true);

  delete from public.lso_icon_pack;
  get diagnostics v_removed = row_count;

  update public.lso_icon_pack_meta
    set revision = revision + 1, updated_at = now()
    where id = 1
    returning revision into v_revision;

  return jsonb_build_object('ok', true, 'removed', v_removed, 'revision', v_revision);
end;
$$;

revoke all on function public.lso_save_icon(text, text, text) from public;
revoke all on function public.lso_fetch_icon_pack(text) from public;
revoke all on function public.lso_reset_all_icons(text) from public;
grant execute on function public.lso_save_icon(text, text, text) to anon, authenticated;
grant execute on function public.lso_fetch_icon_pack(text) to anon, authenticated;
grant execute on function public.lso_reset_all_icons(text) to anon, authenticated;

-- ---------------------------------------------------------------------------
-- 4. REALTIME (optional, best-effort)
--    If the project has Supabase Realtime enabled, the revision row is added
--    to the realtime publication so icon changes push to every open browser
--    immediately. When Realtime is unavailable the client's 20-second
--    revision poll handles the same job, so failure here is harmless.
-- ---------------------------------------------------------------------------

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    begin
      alter publication supabase_realtime add table public.lso_icon_pack_meta;
    exception when duplicate_object then
      null; -- already a member; nothing to do
    end;
  end if;
exception when others then
  null; -- Realtime publication unavailable; polling covers synchronization.
end $$;

-- ---------------------------------------------------------------------------
-- 5. MIGRATION BOOKKEEPING
-- ---------------------------------------------------------------------------

do $$
begin
  if to_regclass('public.lso_schema_migrations') is not null then
    insert into public.lso_schema_migrations (migration_key, version_number, title, checksum, notes)
    select '911_icon_customizer_v124',
           greatest(coalesce((select max(version_number) from public.lso_schema_migrations), 0) + 1, 124),
           'Centralized Custom Icon Pack V124',
           'icon-studio-v124',
           'Adds the website-wide icon pack: lso_icon_pack_meta revision row, lso_icon_pack slots, and the Administrator-gated save / fetch / reset-all functions. Every account sees the same icons; nothing else is modified.'
    where not exists (
      select 1 from public.lso_schema_migrations where migration_key = '911_icon_customizer_v124'
    );
  end if;
end $$;

notify pgrst, 'reload schema';

commit;

-- ---------------------------------------------------------------------------
-- 6. VERIFICATION — every check must be true.
-- ---------------------------------------------------------------------------

select jsonb_build_object(
  'meta_table_present', to_regclass('public.lso_icon_pack_meta') is not null,
  'pack_table_present', to_regclass('public.lso_icon_pack') is not null,
  'meta_row_present', exists (select 1 from public.lso_icon_pack_meta where id = 1),
  'save_function_present', to_regprocedure('public.lso_save_icon(text,text,text)') is not null,
  'fetch_function_present', to_regprocedure('public.lso_fetch_icon_pack(text)') is not null,
  'reset_all_function_present', to_regprocedure('public.lso_reset_all_icons(text)') is not null,
  'anon_can_read_meta', has_table_privilege('anon', 'public.lso_icon_pack_meta', 'SELECT'),
  'anon_can_read_pack', has_table_privilege('anon', 'public.lso_icon_pack', 'SELECT'),
  'anon_cannot_write_pack', not has_table_privilege('anon', 'public.lso_icon_pack', 'INSERT')
    and not has_table_privilege('anon', 'public.lso_icon_pack', 'UPDATE'),
  'anon_can_execute_save', has_function_privilege('anon', 'public.lso_save_icon(text,text,text)', 'EXECUTE'),
  'anon_can_execute_fetch', has_function_privilege('anon', 'public.lso_fetch_icon_pack(text)', 'EXECUTE'),
  'anon_can_execute_reset_all', has_function_privilege('anon', 'public.lso_reset_all_icons(text)', 'EXECUTE'),
  'existing_state_tables_untouched', to_regclass('public.system_state') is not null
) as icon_customizer_v124_verification;
