-- Notificaciones push: suscripciones, preferencias, claves y registro de envíos

-- Preferencias de cada uno (qué notificaciones recibe)
alter table public.profiles add column if not exists notif jsonb not null
  default '{"entrenos":true,"reacciones":true,"foto":true,"recordatorios":true,"comidas":false}'::jsonb;

-- Un registro por celular suscripto
create table if not exists public.push_subs (
  endpoint text primary key,
  user_id uuid not null default auth.uid() references public.profiles on delete cascade,
  p256dh text not null,
  auth text not null,
  ua text,
  created_at timestamptz not null default now()
);
alter table public.push_subs enable row level security;
drop policy if exists "ver propias" on public.push_subs;
drop policy if exists "crear propias" on public.push_subs;
drop policy if exists "editar propias" on public.push_subs;
drop policy if exists "borrar propias" on public.push_subs;
create policy "ver propias" on public.push_subs for select to authenticated using (user_id = auth.uid());
create policy "crear propias" on public.push_subs for insert to authenticated with check (user_id = auth.uid());
create policy "editar propias" on public.push_subs for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy "borrar propias" on public.push_subs for delete to authenticated using (user_id = auth.uid());
grant select, insert, update, delete on public.push_subs to authenticated;
revoke all on public.push_subs from anon;

-- Claves de la app (las genera la función la primera vez). Nadie de la app las puede leer.
create table if not exists public.app_secrets (k text primary key, v text not null);
alter table public.app_secrets enable row level security;
revoke all on public.app_secrets from anon, authenticated;

-- Solo la clave pública se puede leer desde la app
create or replace function public.vapid_public() returns text
language sql stable security definer set search_path = public as $$
  select v from public.app_secrets where k = 'vapid_public'
$$;
revoke all on function public.vapid_public() from public, anon;
grant execute on function public.vapid_public() to authenticated;

-- Registro para no mandar dos veces lo mismo
create table if not exists public.notif_log (k text primary key, created_at timestamptz not null default now());
alter table public.notif_log enable row level security;
revoke all on public.notif_log from anon, authenticated;

-- Avisar a la función cuando pasa algo
create extension if not exists pg_net;
create extension if not exists pg_cron;

create or replace function public.notify_event() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform net.http_post(
    url := 'https://vigmiymufavfutogdzox.supabase.co/functions/v1/notify',
    headers := '{"Content-Type":"application/json"}'::jsonb,
    body := jsonb_build_object('table', tg_table_name, 'op', tg_op, 'record', to_jsonb(new))
  );
  return new;
exception when others then
  return new;
end $$;

drop trigger if exists notify_checkins on public.checkins;
create trigger notify_checkins after insert on public.checkins for each row execute function public.notify_event();
drop trigger if exists notify_reactions on public.reactions;
create trigger notify_reactions after insert or update on public.reactions for each row execute function public.notify_event();
drop trigger if exists notify_cheers on public.cheers;
create trigger notify_cheers after insert on public.cheers for each row execute function public.notify_event();
drop trigger if exists notify_votes on public.votes;
create trigger notify_votes after insert or update on public.votes for each row execute function public.notify_event();

-- Recordatorios programados (horario de Argentina = UTC-3)
do $$ begin perform cron.unschedule(jobname) from cron.job where jobname like 'rtp-%'; exception when others then null; end $$;
select cron.schedule('rtp-noche',   '0 0 * * *',  $c$select net.http_post(url:='https://vigmiymufavfutogdzox.supabase.co/functions/v1/notify', headers:='{"Content-Type":"application/json"}'::jsonb, body:='{"cron":"noche"}'::jsonb)$c$);
select cron.schedule('rtp-viernes', '0 22 * * 5', $c$select net.http_post(url:='https://vigmiymufavfutogdzox.supabase.co/functions/v1/notify', headers:='{"Content-Type":"application/json"}'::jsonb, body:='{"cron":"viernes"}'::jsonb)$c$);
select cron.schedule('rtp-domingo', '0 23 * * 0', $c$select net.http_post(url:='https://vigmiymufavfutogdzox.supabase.co/functions/v1/notify', headers:='{"Content-Type":"application/json"}'::jsonb, body:='{"cron":"domingo"}'::jsonb)$c$);
select cron.schedule('rtp-lunes',   '0 11 * * 1', $c$select net.http_post(url:='https://vigmiymufavfutogdzox.supabase.co/functions/v1/notify', headers:='{"Content-Type":"application/json"}'::jsonb, body:='{"cron":"lunes"}'::jsonb)$c$);
