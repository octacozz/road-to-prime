-- Reacciones con emoji en las fotos (una por persona y foto, como en WhatsApp)
create table if not exists public.reactions (
  user_id uuid not null default auth.uid() references public.profiles on delete cascade,
  checkin_id uuid not null references public.checkins on delete cascade,
  emoji text not null check (char_length(emoji) between 1 and 16),
  created_at timestamptz not null default now(),
  primary key (user_id, checkin_id)
);
alter table public.reactions enable row level security;
drop policy if exists "leer" on public.reactions;
drop policy if exists "crear propio" on public.reactions;
drop policy if exists "editar propio" on public.reactions;
drop policy if exists "borrar propio o admin" on public.reactions;
create policy "leer" on public.reactions for select to authenticated using (true);
create policy "crear propio" on public.reactions for insert to authenticated with check (user_id = auth.uid());
create policy "editar propio" on public.reactions for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy "borrar propio o admin" on public.reactions for delete to authenticated using (user_id = auth.uid() or public.is_admin());
grant select, insert, update, delete on public.reactions to authenticated;
revoke all on public.reactions from anon;
do $$ begin
  alter publication supabase_realtime add table public.reactions;
exception when duplicate_object then null; end $$;
