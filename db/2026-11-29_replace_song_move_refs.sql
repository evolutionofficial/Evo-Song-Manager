-- replace_song: pindahkan rujukan (job_events, jobs, file_candidates) dari baris file revisi ke
-- lagu lama sebelum baris itu dihapus. Sebelumnya gagal dengan
-- "violates foreign key constraint job_events_song_id_fkey" begitu file revisi sudah punya
-- catatan (mis. unggah M4A). Juga menolak dengan pesan jelas kalau file revisi sudah di-Accept/
-- difinalisasi sendiri (wav_uploads / song_versions merujuknya).
create or replace function public.replace_song(p_old uuid, p_new uuid)
 returns jsonb language plpgsql security definer set search_path = '' as $function$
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
  if n.accepted_at is not null or exists (select 1 from public.wav_uploads where song_id = n.id)
     or exists (select 1 from public.song_versions where song_id = n.id) then
    raise exception 'the replacement file was already accepted or finalized on its own; it cannot be used as a revision';
  end if;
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
  return jsonb_build_object('id', o.id, 'revision', o.revision + 1);
end $function$;
