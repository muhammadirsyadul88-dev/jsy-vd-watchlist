create extension if not exists pgcrypto;

create table if not exists public.watchlist_entries (
  id text primary key,
  tanggal_wib text not null default '',
  jam_wib text not null default '',
  verified boolean not null default false,
  pengisi_list text not null default '',
  usn_sc text not null default '',
  role text not null default 'Survi' check (role in ('Killer', 'Survi')),
  sc_apa text not null default '',
  link_bukti text not null default '',
  status text not null default 'sus' check (status in ('sus', 'legit')),
  author_type text not null check (author_type in ('seed', 'guest', 'user', 'owner')),
  author_label text not null default '',
  user_id uuid,
  guest_session_id uuid,
  created_at timestamptz not null default now()
);

create table if not exists public.activity_logs (
  id uuid primary key default gen_random_uuid(),
  action text not null,
  usn text not null default '—',
  actor text not null,
  detail text not null default '',
  at timestamptz not null default now(),
  actor_type text not null check (actor_type in ('seed', 'guest', 'user', 'owner')),
  actor_user_id uuid,
  guest_session_id uuid
);

alter table public.watchlist_entries enable row level security;
alter table public.activity_logs enable row level security;

drop policy if exists "Public can read watchlist" on public.watchlist_entries;
create policy "Public can read watchlist"
  on public.watchlist_entries for select
  to anon, authenticated
  using (true);

drop policy if exists "Public can read activity logs" on public.activity_logs;
create policy "Public can read activity logs"
  on public.activity_logs for select
  to anon, authenticated
  using (true);

revoke all on public.watchlist_entries, public.activity_logs from public, anon, authenticated;
grant select on public.watchlist_entries, public.activity_logs to anon, authenticated;
grant all on public.watchlist_entries, public.activity_logs to service_role;

create or replace function public.seed_watchlist_once(p_rows jsonb)
returns integer
language plpgsql
security invoker
set search_path = ''
as $$
declare
  inserted_count integer;
begin
  perform pg_advisory_xact_lock(hashtext('jsy-watchlist-seed-v1'));
  if exists (select 1 from public.watchlist_entries limit 1) then
    return 0;
  end if;

  insert into public.watchlist_entries (
    id, tanggal_wib, jam_wib, verified, pengisi_list, usn_sc, role,
    sc_apa, link_bukti, status, author_type, author_label
  )
  select
    row_data.id, row_data.tanggal_wib, row_data.jam_wib, row_data.verified,
    row_data.pengisi_list, row_data.usn_sc, row_data.role, row_data.sc_apa,
    row_data.link_bukti, row_data.status, 'seed', 'CSV Awal'
  from jsonb_to_recordset(p_rows) as row_data(
    id text, tanggal_wib text, jam_wib text, verified boolean,
    pengisi_list text, usn_sc text, role text, sc_apa text,
    link_bukti text, status text
  );

  get diagnostics inserted_count = row_count;
  return inserted_count;
end;
$$;

create or replace function public.apply_watchlist_change(
  p_action text,
  p_record jsonb,
  p_target_id text,
  p_actor_type text,
  p_actor_label text,
  p_user_id uuid,
  p_guest_session_id uuid,
  p_seed_rows jsonb default null
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  old_entry public.watchlist_entries%rowtype;
  saved_entry public.watchlist_entries%rowtype;
  old_usn text;
  log_action text;
  log_detail text;
begin
  if p_actor_type not in ('guest', 'user', 'owner') then
    raise exception 'Invalid actor' using errcode = '22023';
  end if;

  if p_action = 'create' then
    insert into public.watchlist_entries (
      id, tanggal_wib, jam_wib, verified, pengisi_list, usn_sc, role,
      sc_apa, link_bukti, status, author_type, author_label, user_id, guest_session_id
    ) values (
      p_record->>'id', coalesce(p_record->>'tanggal_wib', ''),
      coalesce(p_record->>'jam_wib', ''),
      case when p_actor_type = 'owner' then coalesce((p_record->>'verified')::boolean, false) else false end,
      coalesce(p_record->>'pengisi_list', ''), coalesce(p_record->>'usn_sc', ''),
      coalesce(p_record->>'role', 'Survi'), coalesce(p_record->>'sc_apa', ''),
      coalesce(p_record->>'link_bukti', ''), coalesce(p_record->>'status', 'sus'),
      p_actor_type, p_actor_label, p_user_id, p_guest_session_id
    ) returning * into saved_entry;
    log_action := 'Tambah laporan';
    log_detail := 'Laporan baru ditambahkan ke daftar.';
  elsif p_action in ('update', 'delete', 'verify') then
    select * into old_entry from public.watchlist_entries
    where id = p_target_id for update;
    if not found then
      raise exception 'Entry not found' using errcode = 'P0002';
    end if;
    if p_actor_type <> 'owner' and old_entry.user_id is distinct from p_user_id then
      raise exception 'Not allowed to change this entry' using errcode = '42501';
    end if;

    if p_action = 'delete' then
      delete from public.watchlist_entries where id = p_target_id;
      saved_entry := old_entry;
      log_action := 'Hapus laporan';
      log_detail := format('Laporan %s dihapus setelah konfirmasi.', old_entry.usn_sc);
    elsif p_action = 'verify' then
      if p_actor_type <> 'owner' then
        raise exception 'Only the owner can verify entries' using errcode = '42501';
      end if;
      update public.watchlist_entries set verified = not old_entry.verified
      where id = p_target_id returning * into saved_entry;
      log_action := case when saved_entry.verified then 'Verifikasi' else 'Batalkan verifikasi' end;
      log_detail := case when saved_entry.verified then 'Status ✅ diaktifkan.' else 'Status ✅ dinonaktifkan.' end;
    else
      old_usn := old_entry.usn_sc;
      update public.watchlist_entries set
        tanggal_wib = coalesce(p_record->>'tanggal_wib', ''),
        jam_wib = coalesce(p_record->>'jam_wib', ''),
        verified = case when p_actor_type = 'owner' then coalesce((p_record->>'verified')::boolean, false) else old_entry.verified end,
        pengisi_list = coalesce(p_record->>'pengisi_list', ''),
        usn_sc = coalesce(p_record->>'usn_sc', ''),
        role = coalesce(p_record->>'role', 'Survi'),
        sc_apa = coalesce(p_record->>'sc_apa', ''),
        link_bukti = coalesce(p_record->>'link_bukti', ''),
        status = coalesce(p_record->>'status', 'sus')
      where id = p_target_id returning * into saved_entry;
      if old_usn is distinct from saved_entry.usn_sc then
        log_action := 'Rename USN';
        log_detail := format('Username lama: %s → %s', old_usn, saved_entry.usn_sc);
      else
        log_action := 'Edit laporan';
        log_detail := format('Detail laporan %s diperbarui.', saved_entry.usn_sc);
      end if;
    end if;
  elsif p_action = 'reset' then
    if p_actor_type <> 'owner' then
      raise exception 'Only the owner can reset entries' using errcode = '42501';
    end if;
    perform pg_advisory_xact_lock(hashtext('jsy-watchlist-seed-v1'));
    delete from public.watchlist_entries;
    insert into public.watchlist_entries (
      id, tanggal_wib, jam_wib, verified, pengisi_list, usn_sc, role,
      sc_apa, link_bukti, status, author_type, author_label
    )
    select
      row_data.id, row_data.tanggal_wib, row_data.jam_wib, row_data.verified,
      row_data.pengisi_list, row_data.usn_sc, row_data.role, row_data.sc_apa,
      row_data.link_bukti, row_data.status, 'seed', 'CSV Awal'
    from jsonb_to_recordset(p_seed_rows) as row_data(
      id text, tanggal_wib text, jam_wib text, verified boolean,
      pengisi_list text, usn_sc text, role text, sc_apa text,
      link_bukti text, status text
    );
    log_action := 'Reset data';
    log_detail := format('Data dipulihkan dari CSV awal (%s baris).', jsonb_array_length(p_seed_rows));
  else
    raise exception 'Unsupported action' using errcode = '22023';
  end if;

  insert into public.activity_logs (
    action, usn, actor, detail, actor_type, actor_user_id, guest_session_id
  ) values (
    log_action,
    coalesce(saved_entry.usn_sc, '—'),
    p_actor_label,
    log_detail,
    p_actor_type,
    p_user_id,
    p_guest_session_id
  );

  return to_jsonb(saved_entry);
end;
$$;

revoke all on function public.seed_watchlist_once(jsonb) from public, anon, authenticated;
grant execute on function public.seed_watchlist_once(jsonb) to service_role;
revoke all on function public.apply_watchlist_change(text, jsonb, text, text, text, uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.apply_watchlist_change(text, jsonb, text, text, text, uuid, uuid, jsonb) to service_role;

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'watchlist_entries') then
      execute 'alter publication supabase_realtime add table public.watchlist_entries';
    end if;
    if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'activity_logs') then
      execute 'alter publication supabase_realtime add table public.activity_logs';
    end if;
  end if;
end;
$$;
