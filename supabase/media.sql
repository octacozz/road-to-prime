-- Varias fotos/videos y varias actividades por check-in
alter table public.checkins add column if not exists media jsonb not null default '[]'::jsonb;
alter table public.checkins add column if not exists acts jsonb not null default '[]'::jsonb;
select 'ok';
