-- Road to Prime · esquema de Supabase
-- Perfiles, check-ins, "bien ahí", alientos, votos de la foto de la semana y fotos.

create table if not exists public.profiles (
  id uuid primary key references auth.users on delete cascade,
  name text not null check (char_length(name) between 1 and 24),
  goal int not null default 3 check (goal between 1 and 7),
  types text[] not null default array['Gimnasio'],
  photo text,
  photo_path text,
  since date not null default current_date,
  is_admin boolean not null default false,
  created_at timestamptz not null default now()
);

create table if not exists public.checkins (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references public.profiles on delete cascade,
  date date not null,
  ts timestamptz not null default now(),
  type text check (char_length(type) <= 20),
  min int check (min between 0 and 600),
  km numeric(5,1) check (km between 0 and 500),
  text text check (char_length(text) <= 280),
  img text,
  img_path text
);
create index if not exists checkins_user_idx on public.checkins (user_id, date);

create table if not exists public.kudos (
  user_id uuid not null default auth.uid() references public.profiles on delete cascade,
  checkin_id uuid not null references public.checkins on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, checkin_id)
);

create table if not exists public.cheers (
  user_id uuid not null default auth.uid() references public.profiles on delete cascade,
  target uuid not null references public.profiles on delete cascade,
  week date not null,
  created_at timestamptz not null default now(),
  primary key (user_id, target, week)
);

create table if not exists public.votes (
  user_id uuid not null default auth.uid() references public.profiles on delete cascade,
  week date not null,
  checkin_id uuid not null references public.checkins on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, week)
);

-- ¿El usuario actual es admin?
create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select is_admin from public.profiles where id = auth.uid()), false)
$$;

-- Nadie se puede dar admin a sí mismo desde la app (sí desde el SQL Editor, donde auth.uid() es null).
create or replace function public.guard_admin() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null and not public.is_admin() then
    if tg_op = 'INSERT' then new.is_admin := false;
    else new.is_admin := old.is_admin; new.since := old.since; end if;
  end if;
  return new;
end $$;
drop trigger if exists guard_admin on public.profiles;
create trigger guard_admin before insert or update on public.profiles
  for each row execute function public.guard_admin();

-- Un voto solo vale para una foto de otro, de la misma semana.
create or replace function public.check_vote() returns trigger
language plpgsql security definer set search_path = public as $$
declare c record;
begin
  select user_id, date into c from public.checkins where id = new.checkin_id;
  if c.user_id = new.user_id then raise exception 'No podés votar tu propia foto'; end if;
  if date_trunc('week', c.date)::date <> new.week then raise exception 'La foto no es de esta semana'; end if;
  return new;
end $$;
drop trigger if exists check_vote on public.votes;
create trigger check_vote before insert or update on public.votes
  for each row execute function public.check_vote();

-- Seguridad por fila: todos los usuarios logueados leen; cada uno escribe lo suyo; el admin modera.
alter table public.profiles enable row level security;
alter table public.checkins enable row level security;
alter table public.kudos enable row level security;
alter table public.cheers enable row level security;
alter table public.votes enable row level security;

do $$
declare t text;
begin
  foreach t in array array['profiles','checkins','kudos','cheers','votes'] loop
    execute format('drop policy if exists "leer" on public.%I', t);
    execute format('drop policy if exists "crear propio" on public.%I', t);
    execute format('drop policy if exists "editar propio" on public.%I', t);
    execute format('drop policy if exists "borrar propio o admin" on public.%I', t);
    execute format('create policy "leer" on public.%I for select to authenticated using (true)', t);
  end loop;
end $$;

create policy "crear propio" on public.profiles for insert to authenticated with check (id = auth.uid());
create policy "editar propio" on public.profiles for update to authenticated using (id = auth.uid() or public.is_admin()) with check (id = auth.uid() or public.is_admin());
create policy "borrar propio o admin" on public.profiles for delete to authenticated using (id = auth.uid() or public.is_admin());

create policy "crear propio" on public.checkins for insert to authenticated with check (user_id = auth.uid());
create policy "editar propio" on public.checkins for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy "borrar propio o admin" on public.checkins for delete to authenticated using (user_id = auth.uid() or public.is_admin());

create policy "crear propio" on public.kudos for insert to authenticated with check (user_id = auth.uid());
create policy "borrar propio o admin" on public.kudos for delete to authenticated using (user_id = auth.uid() or public.is_admin());

create policy "crear propio" on public.cheers for insert to authenticated with check (user_id = auth.uid() and target <> auth.uid());
create policy "borrar propio o admin" on public.cheers for delete to authenticated using (user_id = auth.uid() or public.is_admin());

create policy "crear propio" on public.votes for insert to authenticated with check (user_id = auth.uid());
create policy "editar propio" on public.votes for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy "borrar propio o admin" on public.votes for delete to authenticated using (user_id = auth.uid() or public.is_admin());

grant select, insert, update, delete on public.profiles, public.checkins, public.kudos, public.cheers, public.votes to authenticated;
revoke all on public.profiles, public.checkins, public.kudos, public.cheers, public.votes from anon;

-- Cambios en vivo
do $$
declare t text;
begin
  foreach t in array array['profiles','checkins','kudos','cheers','votes'] loop
    begin
      execute format('alter publication supabase_realtime add table public.%I', t);
    exception when duplicate_object then null;
    end;
  end loop;
end $$;

-- Fotos: bucket público de lectura; cada uno sube y borra solo en su carpeta (el admin borra cualquiera).
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('fotos', 'fotos', true, 6291456, array['image/jpeg','image/png','image/webp'])
on conflict (id) do update set public = true, file_size_limit = 6291456, allowed_mime_types = array['image/jpeg','image/png','image/webp'];

drop policy if exists "fotos subir propias" on storage.objects;
drop policy if exists "fotos borrar propias o admin" on storage.objects;
create policy "fotos subir propias" on storage.objects for insert to authenticated
  with check (bucket_id = 'fotos' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "fotos borrar propias o admin" on storage.objects for delete to authenticated
  using (bucket_id = 'fotos' and ((storage.foldername(name))[1] = auth.uid()::text or public.is_admin()));
