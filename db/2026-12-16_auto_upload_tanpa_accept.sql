-- Tanpa Accept vokalis: begitu audio + WAV sebuah lagu selesai terdaftar, lagu otomatis ditandai
-- siap (songs.accepted_at) dan baris wav_uploads dibuat, sehingga program di komputer studio
-- langsung mengunggah WAV ke Google Drive. Revision, Send to FC, kunci lagu, dan versi tetap sama.

-- 1. Inti yang dulu ada di accept_song, tanpa token vokalis. Hanya dipanggil dari fungsi lain.
create or replace function public.auto_accept_song(p_song uuid)
 returns timestamptz language plpgsql security definer set search_path to ''
as $function$
declare s public.songs;
begin
  select * into s from public.songs where id = p_song and not deleted for update;
  if s.id is null then return null; end if;
  if s.revision_requested_at is not null then return null; end if;   -- sedang direvisi: tunggu versi baru
  if s.accepted_at is not null then return s.accepted_at; end if;     -- sudah siap: tidak ada yang berubah
  -- Harus ada audio untuk revisi yang sekarang (atau versi aktif), supaya yang diunggah bukan lagu kosong.
  if s.active_version_id is null
     and not exists (select 1 from public.audio_files a where a.song_id = s.id and a.revision = s.revision) then
    return null;
  end if;

  update public.songs set accepted_at = now() where id = p_song returning * into s;
  insert into public.wav_uploads (song_id, vocalist_id, song_title, revision, rel_path, accepted_at, upload_date,
                                  version_id, expected_sha256, device_id)
  select s.id, s.vocalist_id, s.title, s.revision, s.rel_path, s.accepted_at,
         (s.accepted_at at time zone 'Asia/Jakarta')::date, av.id, av.sha256, av.device_id
    from (select 1) x left join public.song_versions av on av.id = s.active_version_id
  on conflict (song_id, revision) do update set
    status = 'waiting', drive_file_id = null, size_bytes = null, md5 = null, uploaded_at = null,
    drive_deleted_at = null, cleanup_eligible_at = null,
    sent_at = null, downloaded_at = null, download_count = 0,
    attempts = 0, last_error = null, next_attempt_at = null, updated_at = now(),
    accepted_at = excluded.accepted_at, upload_date = excluded.upload_date,
    rel_path = excluded.rel_path, song_title = excluded.song_title,
    version_id = excluded.version_id, expected_sha256 = excluded.expected_sha256, device_id = excluded.device_id
  where public.wav_uploads.status = 'cancelled';
  insert into public.job_events (kind, song_id, detail)
  values ('accept', s.id, jsonb_build_object('revision', s.revision, 'title', s.title, 'auto', true));
  return s.accepted_at;
end $function$;
revoke all on function public.auto_accept_song(uuid) from public, anon, authenticated;

-- 2. Mode otomatis: audio terdaftar → lagu siap.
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
  perform public.auto_accept_song(s.id);
  return jsonb_build_object('song_id', s.id, 'revision', s.revision, 'title', s.title);
end $function$;

-- 3. Mode manual (Selesaikan & Upload): versi aktif → lagu siap.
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
  perform public.auto_accept_song(v.song_id);
  return 'ok';
end $function$;

-- 4. Tombol Accept vokalis dihapus.
drop function if exists public.accept_song(text, uuid);

-- 5. Lagu yang sekarang masih menunggu Accept (sudah punya audio) ikut siap dan terunggah.
select public.auto_accept_song(id) from public.songs where not deleted and accepted_at is null;
