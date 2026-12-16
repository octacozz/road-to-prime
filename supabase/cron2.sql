-- Horarios: racha a las 23:59, cierre del domingo 20:00, foto de la semana domingo 23:00 (Argentina, UTC-3)
do $$ begin perform cron.unschedule(jobname) from cron.job where jobname in ('rtp-noche','rtp-foto'); exception when others then null; end $$;
select cron.schedule('rtp-noche', '59 2 * * *', $c$select net.http_post(url:='https://vigmiymufavfutogdzox.supabase.co/functions/v1/notify', headers:='{"Content-Type":"application/json"}'::jsonb, body:='{"cron":"noche"}'::jsonb)$c$);
select cron.schedule('rtp-foto',  '0 2 * * 1',  $c$select net.http_post(url:='https://vigmiymufavfutogdzox.supabase.co/functions/v1/notify', headers:='{"Content-Type":"application/json"}'::jsonb, body:='{"cron":"foto"}'::jsonb)$c$);
select jobname, schedule from cron.job order by jobname;
