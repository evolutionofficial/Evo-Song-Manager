-- Folder sementara (Staging) di Google Drive.
--
-- Begitu audio + WAV sebuah lagu selesai terdaftar, WAV langsung diunggah ke "First Club / Staging"
-- TANPA menunggu vokalis. Lagunya sendiri masih BELUM di-Accept (songs.accepted_at kosong).
-- Saat vokalis menekan Accept, file itu cukup DIPINDAH di Drive ke "First Club / <Vokalis>"
-- (tidak diunggah ulang, kapasitas Drive sama). Karena file sudah ada di Drive, vokalis langsung
-- bisa Download / Send to FC walau komputer studio sedang mati; pemindahan folder menyusul
-- begitu komputer menyala.
-- Render ulang sebelum Accept: file di Staging dari revisi lama dicabut (ke Trash), yang baru naik.

alter table public.wav_uploads add column if not exists in_staging boolean not null default false;

-- 1. Menyiapkan satu lagu untuk Staging. Hanya dipanggil dari fungsi lain.
create or replace function public.stage_song(p_song uuid)
 returns void language plpgsql security definer set search_path to ''
as $function$
declare s public.songs; r record;
begin
  select * into s from public.songs where id = p_song and not deleted for update;
  if s.id is null then return; end if;
  if s.revision_requested_at is not null then return; end if;   -- sedang direvisi: tunggu versi baru
  if s.accepted_at is not null then return; end if;              -- sudah di-Accept: jalur Accept yang mengurus
  if s.active_version_id is null
     and not exists (select 1 from public.audio_files a where a.song_id = s.id and a.revision = s.revision) then
    return;
  end if;
  -- File Staging dari revisi lama (render ulang sebelum Accept) dicabut; yang baru menggantikannya.
  for r in select distinct revision from public.wav_uploads
            where song_id = s.id and revision <> s.revision and status <> 'cancelled'
              and (in_staging or drive_file_id is null) loop
    perform public._cancel_wav_upload(s.id, r.revision);
  end loop;

  insert into public.wav_uploads (song_id, vocalist_id, song_title, revision, rel_path, accepted_at, upload_date,
                                  version_id, expected_sha256, device_id)
  select s.id, s.vocalist_id, s.title, s.revision, s.rel_path, now(),
         (now() at time zone 'Asia/Jakarta')::date, av.id, av.sha256, av.device_id
    from (select 1) x left join public.song_versions av on av.id = s.active_version_id
  on conflict (song_id, revision) do update set
    status = 'waiting', in_staging = false, drive_file_id = null, size_bytes = null, md5 = null, uploaded_at = null,
    drive_deleted_at = null, cleanup_eligible_at = null,
    sent_at = null, downloaded_at = null, download_count = 0,
    attempts = 0, last_error = null, next_attempt_at = null, updated_at = now(),
    accepted_at = excluded.accepted_at, upload_date = excluded.upload_date,
    rel_path = excluded.rel_path, song_title = excluded.song_title,
    version_id = excluded.version_id, expected_sha256 = excluded.expected_sha256, device_id = excluded.device_id
  where public.wav_uploads.status = 'cancelled';
  insert into public.job_events (kind, song_id, detail)
  values ('stage', s.id, jsonb_build_object('revision', s.revision, 'title', s.title));
end $function$;
revoke all on function public.stage_song(uuid) from public, anon, authenticated;

-- 2. Accept vokalis kembali. Kalau WAV sudah di Staging, tidak ada yang diunggah ulang: status tetap
--    'complete' (langsung siap), dan program di komputer studio memindahkannya ke folder vokalis.
create or replace function public.accept_song(p_token text, p_song uuid)
 returns timestamptz language plpgsql security definer set search_path to ''
as $function$
declare v_id uuid; s public.songs; w public.wav_uploads;
begin
  select id into v_id from public.vocalists where share_token = p_token and length(p_token) > 0;
  if v_id is null then raise exception 'link not found'; end if;
  select * into s from public.songs where id = p_song and vocalist_id = v_id and not deleted for update;
  if s.id is null then raise exception 'song not found'; end if;
  if s.accepted_at is not null then return s.accepted_at; end if;
  if s.revision_requested_at is not null then raise exception 'this song is on revision'; end if;
  if s.active_version_id is null
     and not exists (select 1 from public.audio_files a where a.song_id = s.id and a.revision = s.revision) then
    raise exception 'this song is not ready yet';
  end if;

  update public.songs set accepted_at = now() where id = p_song returning * into s;
  select * into w from public.wav_uploads where song_id = s.id and revision = s.revision for update;
  if w.id is not null and w.status <> 'cancelled' then
    -- Sudah ada di Staging (atau sedang antre): cukup tandai tanggal Accept.
    update public.wav_uploads set accepted_at = s.accepted_at,
           upload_date = (s.accepted_at at time zone 'Asia/Jakarta')::date, updated_at = now()
     where id = w.id;
  else
    insert into public.wav_uploads (song_id, vocalist_id, song_title, revision, rel_path, accepted_at, upload_date,
                                    version_id, expected_sha256, device_id)
    select s.id, s.vocalist_id, s.title, s.revision, s.rel_path, s.accepted_at,
           (s.accepted_at at time zone 'Asia/Jakarta')::date, av.id, av.sha256, av.device_id
      from (select 1) x left join public.song_versions av on av.id = s.active_version_id
    on conflict (song_id, revision) do update set
      status = 'waiting', in_staging = false, drive_file_id = null, size_bytes = null, md5 = null, uploaded_at = null,
      drive_deleted_at = null, cleanup_eligible_at = null,
      sent_at = null, downloaded_at = null, download_count = 0,
      attempts = 0, last_error = null, next_attempt_at = null, updated_at = now(),
      accepted_at = excluded.accepted_at, upload_date = excluded.upload_date,
      rel_path = excluded.rel_path, song_title = excluded.song_title,
      version_id = excluded.version_id, expected_sha256 = excluded.expected_sha256, device_id = excluded.device_id
    where public.wav_uploads.status = 'cancelled';
  end if;
  insert into public.job_events (kind, song_id, detail)
  values ('accept', s.id, jsonb_build_object('revision', s.revision, 'title', s.title));
  return s.accepted_at;
end $function$;
revoke all on function public.accept_song(text, uuid) from public;
grant execute on function public.accept_song(text, uuid) to anon, authenticated;

-- 3. Pekerjaan untuk program di komputer studio: unggah (ke Staging atau folder vokalis), pindah, hapus.
--    p_staging = program sudah bisa Staging. Program lama (tanpa parameter ini) hanya diberi lagu yang
--    sudah di-Accept, seperti dulu, supaya tidak ada file yang salah folder sebelum programnya diperbarui.
drop function if exists public.wav_jobs(text, text[]);
create or replace function public.wav_jobs(p_secret text, p_sources text[], p_staging boolean default false)
 returns jsonb language plpgsql security definer set search_path to ''
as $function$
begin
  if not public.agent_ok(p_secret) then raise exception 'invalid agent secret'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', w.id,
      'action', case when w.status = 'cancelled' or w.cleanup_eligible_at is not null then 'delete'
                     when w.status = 'complete' then 'move' else 'upload' end,
      'dest', case when s.accepted_at is not null then 'final' else 'staging' end,
      'rel_path', w.rel_path, 'source', public._src_of(w.rel_path),
      'vocalist', v.display_name, 'upload_date', w.upload_date, 'title', w.song_title,
      'revision', w.revision, 'attempts', w.attempts, 'drive_file_id', w.drive_file_id,
      'version_id', w.version_id, 'expected_sha256', w.expected_sha256,
      'alt_paths', coalesce((
        select jsonb_agg(distinct c.rel_path) from public.file_candidates c
         where c.sha256 = w.expected_sha256 and c.present
           and public._src_of(c.rel_path) = public._src_of(w.rel_path)
           and c.rel_path <> w.rel_path), '[]'::jsonb))
      order by w.accepted_at)
    from public.wav_uploads w
    join public.vocalists v on v.id = w.vocalist_id
    join public.songs s on s.id = w.song_id
    where (
        public._src_of(w.rel_path) = any (p_sources) and (p_staging or s.accepted_at is not null) and (
          (w.status = 'waiting')
          or (w.status = 'failed' and w.attempts < 8 and coalesce(w.next_attempt_at, now()) <= now())
          or (w.status = 'uploading' and w.updated_at < now() - interval '30 minutes')
          or (w.status = 'cancelled' and w.drive_file_id is not null and w.drive_deleted_at is null)))
      or (w.cleanup_eligible_at is not null and w.drive_file_id is not null and w.drive_deleted_at is null)
      or (p_staging and w.status = 'complete' and w.in_staging and s.accepted_at is not null and w.drive_file_id is not null
          and w.drive_deleted_at is null and w.cleanup_eligible_at is null and not s.deleted)
    ), '[]'::jsonb);
end $function$;
revoke all on function public.wav_jobs(text, text[], boolean) from public;
grant execute on function public.wav_jobs(text, text[], boolean) to anon, authenticated;

-- 4. Laporan program: sekarang bisa memberi tahu file ada di Staging, dan bahwa file sudah dipindah.
drop function if exists public.wav_report(text, uuid, text, text, bigint, text, text);
create or replace function public.wav_report(
  p_secret text, p_id uuid, p_status text, p_drive_file_id text, p_size bigint, p_md5 text, p_error text,
  p_in_staging boolean default null)
 returns text language plpgsql security definer set search_path to ''
as $function$
declare w public.wav_uploads; backoff int[] := array[1, 2, 5, 15, 30, 60, 120, 240];
begin
  if not public.agent_ok(p_secret) then raise exception 'invalid agent secret'; end if;
  select * into w from public.wav_uploads where id = p_id for update;
  if w.id is null then raise exception 'upload not found'; end if;
  if p_status = 'uploading' then
    if w.status = 'cancelled' then return 'cancelled'; end if;
    update public.wav_uploads set status = 'uploading', attempts = attempts + 1, last_error = null, updated_at = now() where id = p_id;
  elsif p_status = 'complete' then
    update public.wav_uploads set
      status = case when w.status = 'cancelled' then 'cancelled' else 'complete' end,
      in_staging = coalesce(p_in_staging, false),
      drive_file_id = p_drive_file_id, size_bytes = p_size, md5 = p_md5,
      uploaded_at = now(), last_error = null, drive_deleted_at = null, updated_at = now()
    where id = p_id;
    insert into public.job_events (kind, upload_id, song_id, detail)
    values ('wav_upload', p_id, w.song_id, jsonb_build_object('size', p_size, 'drive_file_id', p_drive_file_id,
            'staging', coalesce(p_in_staging, false)));
    perform public._enforce_wav_limit(w.vocalist_id);
  elsif p_status = 'moved' then
    update public.wav_uploads set in_staging = false, updated_at = now() where id = p_id and status = 'complete';
    insert into public.job_events (kind, upload_id, song_id, detail) values ('wav_moved', p_id, w.song_id, null);
  elsif p_status = 'needs_admin' then
    if w.status = 'cancelled' then return 'cancelled'; end if;
    update public.wav_uploads set status = 'needs_admin', last_error = left(p_error, 500),
           next_attempt_at = null, updated_at = now() where id = p_id;
    insert into public.job_events (kind, upload_id, song_id, detail)
    values ('wav_needs_admin', p_id, w.song_id, jsonb_build_object('error', left(p_error, 500)));
  elsif p_status = 'failed' then
    if w.status = 'cancelled' then return 'cancelled'; end if;
    update public.wav_uploads set status = 'failed', last_error = left(p_error, 500), updated_at = now(),
      next_attempt_at = now() + make_interval(mins => backoff[least(greatest(attempts, 1), 8)])
    where id = p_id;
    insert into public.job_events (kind, upload_id, song_id, detail)
    values ('wav_upload_failed', p_id, w.song_id, jsonb_build_object('error', left(p_error, 500)));
  elsif p_status = 'deleted' then
    if w.status = 'cancelled' or w.cleanup_eligible_at is not null then
      update public.wav_uploads set drive_deleted_at = now(), updated_at = now() where id = p_id;
      insert into public.job_events (kind, upload_id, song_id, detail) values ('wav_drive_deleted', p_id, w.song_id, null);
    end if;
  else
    raise exception 'unknown status';
  end if;
  return (select status from public.wav_uploads where id = p_id);
end $function$;
revoke all on function public.wav_report(text, uuid, text, text, bigint, text, text, boolean) from public;
grant execute on function public.wav_report(text, uuid, text, text, bigint, text, text, boolean) to anon, authenticated;

-- 5. Batas 40 file per vokalis tidak menghitung file yang masih di Staging.
create or replace function public._enforce_wav_limit(p_vocalist uuid)
 returns integer language plpgsql security definer set search_path to ''
as $function$
declare n int;
begin
  with ranked as (
    select w.id, row_number() over (
             order by s.sort_date desc nulls last, s.file_mtime desc nulls last, s.title) as rn
    from public.wav_uploads w
    join public.songs s on s.id = w.song_id
    where w.vocalist_id = p_vocalist and w.status = 'complete' and w.drive_file_id is not null
      and not w.in_staging
      and w.drive_deleted_at is null and w.cleanup_eligible_at is null
      and not s.deleted)
  update public.wav_uploads w set cleanup_eligible_at = now(), updated_at = now()
    from ranked r
   where w.id = r.id and r.rn > 40
     and w.sent_at is not null;   -- belum dikirim = jangan disentuh
  get diagnostics n = row_count;
  if n > 0 then
    insert into public.job_events (kind, detail) values ('wav_limit_cleanup', jsonb_build_object('vocalist', p_vocalist, 'count', n));
  end if;
  return n;
end $function$;

-- 6. Pemicu: audio terdaftar (mode otomatis) atau versi aktif (mode manual) → naik ke Staging.
create or replace function public.register_audio(p_secret text, p_rel_path text, p_key text, p_file_name text, p_size bigint, p_md5 text)
 returns jsonb language plpgsql security definer set search_path to ''
as $function$
declare s public.songs; a public.audio_files;
begin
  if not public.agent_ok(p_secret) then raise exception 'invalid agent secret'; end if;
  select * into s from public.songs where lower(rel_path) = lower(p_rel_path) limit 1;
  if s.id is null then raise exception 'song not found'; end if;
  delete from public.audio_files where r2_key = p_key and not (song_id = s.id and revision = s.revision);
  insert into public.audio_files (song_id, revision, r2_key, file_name, size_bytes, md5)
  values (s.id, s.revision, p_key, p_file_name, p_size, p_md5)
  on conflict (song_id, revision) do update set
    r2_key = excluded.r2_key, file_name = excluded.file_name, size_bytes = excluded.size_bytes,
    md5 = excluded.md5, uploaded_at = now()
  returning * into a;
  insert into public.job_events (kind, song_id, detail)
  values ('audio_upload', s.id, jsonb_build_object('revision', s.revision, 'key', p_key, 'size', p_size));
  perform public.stage_song(s.id);
  return jsonb_build_object('song_id', s.id, 'revision', s.revision, 'title', s.title);
end $function$;

create or replace function public.activate_version(
  p_secret text, p_device uuid, p_job uuid, p_key text, p_md5 text, p_size bigint)
 returns text language plpgsql security definer set search_path to ''
as $function$
declare j public.jobs; v public.song_versions; old public.song_versions;
begin
  if not public.agent_ok(p_secret) then raise exception 'invalid agent secret'; end if;
  select * into j from public.jobs where id = p_job for update;
  if j.id is null then raise exception 'job not found'; end if;
  if j.lease_owner is distinct from p_device then return 'lost'; end if;
  select * into v from public.song_versions where id = j.version_id for update;
  if v.id is null then raise exception 'version not found'; end if;
  if v.status <> 'finalizing' then return 'stale'; end if;

  select * into old from public.song_versions where song_id = v.song_id and status = 'active' for update;
  if old.id is not null then
    update public.song_versions set status = 'superseded', ended_at = now() where id = old.id;
    if old.m4a_key is not null and old.m4a_key <> p_key then
      insert into public.jobs (kind, song_id, version_id, idempotency_key, not_before)
      values ('r2_remove', v.song_id, old.id, 'r2_remove:' || old.id::text, now() + interval '24 hours')
      on conflict (idempotency_key) do nothing;
    end if;
  end if;

  update public.song_versions set status = 'active', m4a_key = p_key, m4a_md5 = p_md5, m4a_size = p_size,
         activated_at = now() where id = v.id;
  update public.songs
     set active_version_id = v.id, revision = revision + 1, replaced_at = now(),
         revision_requested_at = null, revision_note = null
   where id = v.song_id;
  update public.jobs set status = 'done', stage = 'activated', last_error = null,
         lease_owner = null, lease_until = null, updated_at = now() where id = p_job;
  insert into public.job_events (kind, song_id, detail)
  values ('finalize_done', v.song_id, jsonb_build_object('version', v.id, 'key', p_key, 'size', p_size));
  perform public.stage_song(v.song_id);
  return 'ok';
end $function$;

-- 7. Buka kunci (admin): lagu kembali ke Staging, jadi vokalis bisa Accept lagi tanpa menunggu render ulang.
create or replace function public.unlock_song(p_song uuid)
 returns void language plpgsql security definer set search_path to ''
as $function$
declare s public.songs;
begin
  if not public.is_admin() then raise exception 'not allowed'; end if;
  update public.songs set accepted_at = null where id = p_song returning * into s;
  if s.id is null then raise exception 'song not found'; end if;
  perform public._cancel_wav_upload(s.id, s.revision);
  insert into public.job_events (kind, song_id, detail) values ('unlock', s.id, jsonb_build_object('revision', s.revision));
  perform public.stage_song(s.id);
end $function$;

-- 8. Ganti file dengan revisi (admin): lagu baru yang sudah punya baris di Staging dipakai sebagai
--    revisi lagu lama. Baris Staging-nya pindah ke lagu lama pada nomor revisi barunya.
create or replace function public.replace_song(p_old uuid, p_new uuid)
 returns jsonb language plpgsql security definer set search_path to ''
as $function$
declare o public.songs; n public.songs;
begin
  if not public.is_admin() then raise exception 'not allowed'; end if;
  if p_old = p_new then raise exception 'choose a different file'; end if;
  select * into o from public.songs where id = p_old for update;
  select * into n from public.songs where id = p_new for update;
  if o.id is null or n.id is null then raise exception 'song not found'; end if;
  if o.accepted_at is not null then raise exception 'this song was accepted by the vocalist (locked); unlock it first'; end if;
  if o.vocalist_id <> n.vocalist_id then raise exception 'the revision file must be from the same vocalist'; end if;
  if n.paid and not o.paid then raise exception 'the replacement file is marked paid on its own; undo that first'; end if;
  if n.accepted_at is not null or exists (select 1 from public.song_versions where song_id = n.id)
     or exists (select 1 from public.wav_uploads where song_id = n.id and sent_at is not null and status <> 'cancelled') then
    raise exception 'the replacement file was already accepted or finalized on its own; it cannot be used as a revision';
  end if;
  -- File Staging lama dicabut; file Staging dari lagu baru menjadi file Staging revisi baru.
  perform public._cancel_wav_upload(o.id, o.revision);
  update public.wav_uploads set song_id = o.id, vocalist_id = o.vocalist_id, song_title = o.title,
         revision = o.revision + 1, updated_at = now()
   where song_id = n.id and status <> 'cancelled';
  update public.audio_files set song_id = o.id, revision = o.revision + 1 + (revision - n.revision)
   where song_id = n.id;
  update public.job_events set song_id = o.id where song_id = n.id;
  update public.jobs set song_id = o.id where song_id = n.id;
  update public.file_candidates set song_id = o.id where song_id = n.id;
  insert into public.ignored_paths (rel_path, song_id, reason) values (o.rel_path, o.id, 'replaced')
  on conflict (rel_path) do update set song_id = excluded.song_id, reason = 'replaced';
  delete from public.songs where id = n.id;
  delete from public.ignored_paths where rel_path = n.rel_path;
  update public.songs set
    rel_path = n.rel_path, file_name = n.file_name, file_size = n.file_size, file_mtime = n.file_mtime,
    missing = n.missing, last_seen = n.last_seen, revision = revision + 1, replaced_at = now()
  where id = o.id;
  update public.wav_uploads set rel_path = n.rel_path where song_id = o.id and revision = o.revision + 1;
  return jsonb_build_object('id', o.id, 'revision', o.revision + 1);
end $function$;

drop function if exists public.auto_accept_song(uuid);

-- 9. Kembalikan 12 lagu yang kemarin ikut ter-Accept otomatis (Carla, Guna): belum di-Accept, antre ke Staging.
update public.songs set accepted_at = null
 where not deleted and accepted_at = '2026-12-15 18:44:14.553892+00';
update public.wav_uploads w set in_staging = false, updated_at = now()
  from public.songs s
 where s.id = w.song_id and s.revision = w.revision and s.accepted_at is null and w.status = 'waiting';

-- 10. Lagu lain yang belum di-Accept tapi sudah punya audio ikut naik ke Staging.
select public.stage_song(id) from public.songs where not deleted and accepted_at is null;
