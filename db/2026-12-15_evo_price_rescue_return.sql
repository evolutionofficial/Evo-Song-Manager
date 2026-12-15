-- Evo Assistant: isi harga lagu dan rescue WAV lewat kunci agen 'evo'; admin: kembalikan 1-3 order terakhir.

-- Hanya kunci agen 'evo' (bukan kunci sinkron/drive) yang boleh menyentuh harga dan status WAV.
create or replace function public._evo_ok(p_secret text)
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce(length(p_secret) > 0, false)
     and exists (select 1 from public.agent_secret where agent = 'evo' and secret = p_secret);
$$;
revoke all on function public._evo_ok(text) from public, anon, authenticated;

create or replace function public.evo_unpriced_songs(p_secret text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not public._evo_ok(p_secret) then raise exception 'invalid agent secret'; end if;
  return coalesce((select jsonb_agg(x) from (
    select s.id, s.title, v.display_name as vocalist
      from public.songs s join public.vocalists v on v.id = s.vocalist_id
     where not coalesce(s.deleted, false) and s.purged_at is null and s.price is null and not coalesce(s.paid, false)
     order by coalesce(s.file_mtime, s.sort_date) desc nulls last limit 30) x), '[]'::jsonb);
end $$;

create or replace function public.evo_set_price(p_secret text, p_song uuid, p_price integer)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare s public.songs; v_name text;
begin
  if not public._evo_ok(p_secret) then raise exception 'invalid agent secret'; end if;
  if p_price is null or not (p_price = 0 or p_price between 1000 and 10000000) then raise exception 'price out of range'; end if;
  update public.songs set price = p_price
   where id = p_song and not coalesce(deleted, false) and not coalesce(paid, false)
   returning * into s;
  if s.id is null then raise exception 'song not found or already paid'; end if;
  select display_name into v_name from public.vocalists where id = s.vocalist_id;
  return jsonb_build_object('id', s.id, 'title', s.title, 'vocalist', v_name, 'price', s.price);
end $$;

create or replace function public.evo_rescue_list(p_secret text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not public._evo_ok(p_secret) then raise exception 'invalid agent secret'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('id', w.id, 'title', w.song_title, 'vocalist', v.display_name,
             'status', w.status, 'token', v.share_token, 'song_id', w.song_id) order by w.accepted_at desc)
      from public.wav_uploads w join public.vocalists v on v.id = w.vocalist_id
     where w.status in ('waiting', 'failed', 'uploading', 'needs_admin')), '[]'::jsonb);
end $$;

create or replace function public.evo_rescue_info(p_secret text, p_upload uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare r jsonb;
begin
  if not public._evo_ok(p_secret) then raise exception 'invalid agent secret'; end if;
  select jsonb_build_object('id', w.id, 'status', w.status, 'vocalist', v.display_name,
         'upload_date', w.upload_date, 'rel_path', w.rel_path) into r
    from public.wav_uploads w join public.vocalists v on v.id = w.vocalist_id where w.id = p_upload;
  if r is null then raise exception 'upload not found'; end if;
  if r->>'status' not in ('waiting', 'failed', 'uploading', 'needs_admin') then
    raise exception 'upload not pending (%)', r->>'status';
  end if;
  return r;
end $$;

create or replace function public.evo_rescue_complete(p_secret text, p_upload uuid, p_drive_file_id text, p_size bigint, p_md5 text)
returns text language plpgsql security definer set search_path = '' as $$
declare w public.wav_uploads;
begin
  if not public._evo_ok(p_secret) then raise exception 'invalid agent secret'; end if;
  select * into w from public.wav_uploads where id = p_upload for update;
  if w.id is null then raise exception 'upload not found'; end if;
  if w.status not in ('waiting', 'failed', 'uploading', 'needs_admin') then
    raise exception 'upload not pending (%)', w.status;
  end if;
  update public.wav_uploads set status = 'complete', drive_file_id = p_drive_file_id,
         size_bytes = p_size, md5 = p_md5, uploaded_at = now(), last_error = null,
         drive_deleted_at = null, next_attempt_at = null, updated_at = now()
   where id = p_upload;
  insert into public.job_events (kind, upload_id, song_id, detail)
  values ('wav_rescue_upload', p_upload, w.song_id,
          jsonb_build_object('size', p_size, 'drive_file_id', p_drive_file_id, 'from', 'm4a', 'by', 'evo'));
  perform public._enforce_wav_limit(w.vocalist_id);
  return 'complete';
end $$;

-- Satu "pesanan" = satu group (medley dihitung satu). Yang sedang diunduh tidak disentuh.
create or replace function public.admin_return_orders(p_vocalist uuid, p_count integer)
returns integer language plpgsql security definer set search_path = '' as $$
declare n integer;
begin
  if not public.is_admin() then raise exception 'not allowed'; end if;
  if p_count is null or p_count < 1 or p_count > 3 then raise exception 'count must be 1 to 3'; end if;
  with pick as (
    select coalesce(o.group_id, o.id) as g from public.song_orders o
     where o.vocalist_id = p_vocalist
     group by 1
    having bool_or(o.status in ('accepted', 'done', 'failed')) and not bool_or(o.status = 'downloading')
     order by max(o.accepted_at) desc nulls last limit p_count
  ), upd as (
    update public.song_orders o
       set status = 'waiting', accepted_at = null, date_folder = null, progress = null, result = null,
           fail_count = 0, last_error = null, lease_owner = null, lease_until = null, updated_at = now()
      from pick where coalesce(o.group_id, o.id) = pick.g and o.status in ('accepted', 'done', 'failed')
    returning pick.g
  )
  select count(distinct g) into n from upd;
  return n;
end $$;

revoke all on function public.evo_unpriced_songs(text), public.evo_set_price(text, uuid, integer),
  public.evo_rescue_list(text), public.evo_rescue_info(text, uuid),
  public.evo_rescue_complete(text, uuid, text, bigint, text), public.admin_return_orders(uuid, integer) from public, anon, authenticated;
grant execute on function public.evo_unpriced_songs(text), public.evo_set_price(text, uuid, integer),
  public.evo_rescue_list(text), public.evo_rescue_info(text, uuid),
  public.evo_rescue_complete(text, uuid, text, bigint, text) to anon, authenticated;
grant execute on function public.admin_return_orders(uuid, integer) to authenticated;
