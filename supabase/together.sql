-- Entrenamos juntos (amigos etiquetados en un check-in) y marcos de perfil
alter table public.checkins add column if not exists with_ids uuid[] not null default '{}';
alter table public.profiles add column if not exists frame text check (frame is null or char_length(frame) <= 20);
select 'ok';
