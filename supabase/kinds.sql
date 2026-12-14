-- Publicaciones que no son entrenamiento: comidas y extras (no suman a la racha)
alter table public.checkins add column if not exists kind text not null default 'entreno';
alter table public.checkins drop constraint if exists checkins_kind_check;
alter table public.checkins add constraint checkins_kind_check check (kind in ('entreno','comida','extra'));
