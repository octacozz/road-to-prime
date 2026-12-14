-- Videos en los check-ins (la foto queda como portada)
alter table public.checkins add column if not exists video text;
alter table public.checkins add column if not exists video_path text;
update storage.buckets
set file_size_limit = 52428800,
    allowed_mime_types = array['image/jpeg','image/png','image/webp','video/mp4','video/quicktime','video/webm']
where id = 'fotos';
