// Road to Prime · manda las notificaciones push del grupo y los recordatorios.
// Se llama desde la base (triggers y cron) y desde la app (activar / probar).
// No confía en lo que le mandan: vuelve a leer cada dato de la base y no repite avisos.
import webpush from "npm:web-push@3.6.7";
import { createClient } from "npm:@supabase/supabase-js@2.49.4";

const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false },
});
const BASE = "/road-to-prime/";
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, content-type, apikey, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const DEF = { entrenos: true, reacciones: true, foto: true, recordatorios: true, comidas: false } as Record<string, boolean>;

// ---------- Fechas (Argentina, UTC-3) ----------
const pad = (n: number) => String(n).padStart(2, "0");
const artNow = () => new Date(Date.now() - 3 * 3600e3);
const keyOf = (d: Date) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
const parse = (s: string) => new Date(s + "T00:00:00Z");
const addDays = (d: Date, n: number) => new Date(d.getTime() + n * 864e5);
const mondayOf = (s: string) => { const d = parse(s); return keyOf(addDays(d, -((d.getUTCDay() + 6) % 7))); };

// ---------- Claves ----------
let ready: Promise<string> | null = null;
function setup(): Promise<string> {
  if (!ready) ready = (async () => {
    const read = async () => {
      const { data } = await sb.from("app_secrets").select("k,v").in("k", ["vapid_public", "vapid_private"]);
      const m: Record<string, string> = {};
      (data || []).forEach((r: { k: string; v: string }) => (m[r.k] = r.v));
      return m;
    };
    let m = await read();
    if (!m.vapid_public || !m.vapid_private) {
      const k = webpush.generateVAPIDKeys();
      await sb.from("app_secrets").upsert(
        [{ k: "vapid_public", v: k.publicKey }, { k: "vapid_private", v: k.privateKey }],
        { onConflict: "k", ignoreDuplicates: true },
      );
      m = await read();
    }
    webpush.setVapidDetails("https://octacozz.github.io/road-to-prime/", m.vapid_public, m.vapid_private);
    return m.vapid_public;
  })();
  return ready;
}

// ---------- Envío ----------
async function once(k: string) {
  const { error } = await sb.from("notif_log").insert({ k });
  return !error;
}
type Msg = { title: string; body: string; url?: string; tag?: string };
async function pushTo(uid: string, msg: Msg) {
  const { data: subs } = await sb.from("push_subs").select("*").eq("user_id", uid);
  let sent = 0;
  for (const s of subs || []) {
    try {
      await webpush.sendNotification(
        { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
        JSON.stringify({ url: BASE, ...msg }),
        { TTL: 60 * 60 * 12, urgency: "high" },
      );
      sent++;
    } catch (e) {
      const code = (e as { statusCode?: number }).statusCode;
      if (code === 404 || code === 410) await sb.from("push_subs").delete().eq("endpoint", s.endpoint);
      else console.error("push", code, (e as Error).message);
    }
  }
  return sent;
}
async function send(uids: string[], pref: string, dedup: string, msg: Msg | ((uid: string) => Msg | null)) {
  if (!uids.length) return 0;
  const { data: ps } = await sb.from("profiles").select("id,notif").in("id", uids);
  let n = 0;
  for (const p of ps || []) {
    const pr = { ...DEF, ...(p.notif || {}) };
    if (!pr[pref]) continue;
    const m = typeof msg === "function" ? msg(p.id) : msg;
    if (!m) continue;
    if (!(await once(`${dedup}:${p.id}`))) continue;
    n += await pushTo(p.id, m);
  }
  return n;
}

// ---------- Datos ----------
async function people() {
  const { data } = await sb.from("profiles").select("id,name,goal,since,notif");
  return data || [];
}
async function entrenoDates(since: string) {
  const { data } = await sb.from("checkins").select("user_id,date,kind,with_ids").gte("date", since);
  const m: Record<string, Set<string>> = {};
  (data || []).forEach((r: { user_id: string; date: string; kind: string; with_ids: string[] }) => {
    if ((r.kind || "entreno") !== "entreno") return;
    (m[r.user_id] ||= new Set()).add(r.date);
    (r.with_ids || []).forEach((t) => (m[t] ||= new Set()).add(r.date));
  });
  return m;
}
const weekCount = (S: Set<string> | undefined, wk: string) => [...(S || [])].filter((d) => mondayOf(d) === wk).length;
async function voteLeader(week: string) {
  const { data: vs } = await sb.from("votes").select("checkin_id").eq("week", week);
  const t: Record<string, number> = {};
  (vs || []).forEach((v: { checkin_id: string }) => (t[v.checkin_id] = (t[v.checkin_id] || 0) + 1));
  const ids = Object.keys(t);
  if (!ids.length) return null;
  const { data: cs } = await sb.from("checkins").select("id,user_id,ts,date").in("id", ids);
  let best: { id: string; user_id: string; n: number; ts: string } | null = null;
  for (const c of cs || []) {
    if (mondayOf(c.date) !== week) continue;
    const n = t[c.id];
    if (!best || n > best.n || (n === best.n && c.ts < best.ts)) best = { id: c.id, user_id: c.user_id, n, ts: c.ts };
  }
  return best;
}
const plural = (n: number, a: string, b: string) => `${n} ${n === 1 ? a : b}`;

// ---------- Eventos ----------
async function onCheckin(id: string) {
  const { data: c } = await sb.from("checkins").select("*").eq("id", id).maybeSingle();
  if (!c) return 0;
  if (Date.now() - Date.parse(c.ts) > 30 * 60e3) return 0; // solo publicaciones recién hechas
  const ps = await people();
  const me = ps.find((p: { id: string }) => p.id === c.user_id);
  if (!me) return 0;
  const withIds: string[] = (c.with_ids || []).filter((t: string) => t !== c.user_id && ps.some((p: { id: string }) => p.id === t));
  const others = ps.filter((p: { id: string }) => p.id !== c.user_id && !withIds.includes(p.id)).map((p: { id: string }) => p.id);
  const allOthers = ps.filter((p: { id: string }) => p.id !== c.user_id).map((p: { id: string }) => p.id);
  const kind = c.kind || "entreno";
  let n = 0;
  if (kind === "entreno") {
    const actsArr: { type?: string; min?: number; km?: number }[] = Array.isArray(c.acts) && c.acts.length ? c.acts : [{ type: c.type, min: c.min, km: c.km }];
    const head = actsArr.map((a) => [a.type, a.min ? `${a.min} min` : "", Number(a.km) ? `${Number(a.km)} km` : ""].filter(Boolean).join(" · ")).filter(Boolean).join(" + ");
    const nm = Array.isArray(c.media) ? c.media.length : 0;
    const body = (head + (c.text ? `${head ? " · " : ""}«${c.text}»` : "") || "Entrá a ver la foto.") + (nm > 1 ? ` (${nm} fotos)` : "");
    const names = withIds.map((t) => ps.find((p: { id: string }) => p.id === t)?.name).filter(Boolean);
    const con = names.length ? ` con ${names.length > 1 ? names.slice(0, -1).join(", ") + " y " + names[names.length - 1] : names[0]}` : "";
    n += await send(others, "entrenos", `ck:${c.id}`, { title: con ? `🔥 ${me.name} entrenó${con}` : `🔥 ${me.name} subió su entreno`, body, url: BASE + "#muro", tag: `ck-${c.id}` });
    if (withIds.length) n += await send(withIds, "entrenos", `tag:${c.id}`, { title: `🤝 ${me.name} te sumó a su entreno`, body: "Te cuenta como día entrenado. ¡Bien ahí!", url: BASE + "#muro", tag: `ck-${c.id}` });
    // ¿Con este día llegó a la meta?
    const wk = mondayOf(c.date);
    if (wk === mondayOf(keyOf(artNow()))) {
      const { data: mine } = await sb.from("checkins").select("id,date,kind").eq("user_id", c.user_id).gte("date", wk);
      const ent = (mine || []).filter((r: { kind: string }) => (r.kind || "entreno") === "entreno");
      const days = new Set(ent.map((r: { date: string }) => r.date));
      const sameDay = ent.filter((r: { date: string }) => r.date === c.date).length;
      const goal = me.goal || 3;
      if (days.size === goal && sameDay === 1) {
        n += await send(allOthers, "entrenos", `meta:${c.user_id}:${wk}`, {
          title: `🏁 ${me.name} cumplió su meta`, body: `${goal} de ${goal} días esta semana. Mandale un aliento.`, url: BASE + "#tabla",
        });
      }
    }
  } else {
    const title = kind === "comida" ? `🍽️ ${me.name} subió su ${(c.type || "comida").toLowerCase()}` : `✨ ${me.name} sumó un extra`;
    n += await send(others, "comidas", `ck:${c.id}`, { title, body: c.text || c.type || "Entrá a ver la foto.", url: BASE + "#muro", tag: `ck-${c.id}` });
  }
  return n;
}

async function onReaction(r: { user_id: string; checkin_id: string }) {
  const { data: rx } = await sb.from("reactions").select("*").eq("user_id", r.user_id).eq("checkin_id", r.checkin_id).maybeSingle();
  if (!rx) return 0;
  const { data: c } = await sb.from("checkins").select("id,user_id,type,kind").eq("id", rx.checkin_id).maybeSingle();
  if (!c || c.user_id === rx.user_id) return 0;
  const { data: who } = await sb.from("profiles").select("name").eq("id", rx.user_id).maybeSingle();
  const { count } = await sb.from("reactions").select("user_id", { count: "exact", head: true }).eq("checkin_id", c.id);
  const what = c.type ? `Tu ${String(c.type).toLowerCase()}` : "Tu foto";
  return send([c.user_id], "reacciones", `rx:${rx.user_id}:${c.id}:${rx.emoji}`, {
    title: `${rx.emoji} ${who?.name || "Alguien"} reaccionó a tu foto`,
    body: `${what} ya tiene ${plural(count || 1, "reacción", "reacciones")}.`, url: BASE + "#muro",
  });
}

async function onCheer(r: { user_id: string; target: string; week: string }) {
  const { data: ch } = await sb.from("cheers").select("*").eq("user_id", r.user_id).eq("target", r.target).eq("week", r.week).maybeSingle();
  if (!ch) return 0;
  const { data: who } = await sb.from("profiles").select("name").eq("id", ch.user_id).maybeSingle();
  const { data: tg } = await sb.from("profiles").select("goal").eq("id", ch.target).maybeSingle();
  const D = await entrenoDates(ch.week);
  const need = (tg?.goal || 3) - weekCount(D[ch.target], ch.week);
  return send([ch.target], "reacciones", `ch:${ch.user_id}:${ch.target}:${ch.week}`, {
    title: `💪 ${who?.name || "Alguien"} te mandó un aliento`,
    body: need > 0 ? `Te ${need === 1 ? "falta 1 día" : `faltan ${need} días`} para cumplir la semana. ¡Vamos!` : "Ya cumpliste la semana. ¡Seguí así!",
    url: BASE + "#tabla",
  });
}

async function onVote(r: { user_id: string; week: string }) {
  const { data: v } = await sb.from("votes").select("*").eq("user_id", r.user_id).eq("week", r.week).maybeSingle();
  if (!v) return 0;
  const lead = await voteLeader(v.week);
  if (!lead || lead.id !== v.checkin_id) return 0;
  return send([lead.user_id], "foto", `lead:${v.week}:${lead.id}`, {
    title: "🏆 Tu foto va ganando",
    body: `${plural(lead.n, "voto", "votos")} en la foto de la semana. Cierra el domingo.`, url: BASE + "#muro",
  });
}

// ---------- Recordatorios ----------
async function onCron(kind: string) {
  const today = keyOf(artNow());
  const wk = mondayOf(today);
  const ps = await people();
  const D = await entrenoDates(keyOf(addDays(parse(today), -120)));
  const ids = ps.map((p: { id: string }) => p.id);
  const byId: Record<string, { name: string; goal: number }> = {};
  ps.forEach((p: { id: string; name: string; goal: number }) => (byId[p.id] = p));

  if (kind === "noche") {
    return send(ids, "recordatorios", `noche:${today}`, (uid) => {
      const S = D[uid] || new Set();
      if (S.has(today)) return null;
      let s = 0, d = addDays(parse(today), -1);
      while (S.has(keyOf(d))) { s++; d = addDays(d, -1); }
      if (s < 2) return null;
      return { title: `Tenés ${s} días de racha 🔥`, body: "Hoy todavía no subiste tu entreno. ¿La cortás o la seguís?" };
    });
  }
  if (kind === "viernes") {
    return send(ids, "recordatorios", `viernes:${wk}`, (uid) => {
      const S = D[uid];
      const need = (byId[uid].goal || 3) - weekCount(S, wk);
      const dow = (parse(today).getUTCDay() + 6) % 7;
      const avail = 7 - dow - (S && S.has(today) ? 1 : 0);
      if (need <= 0 || need > avail) return null;
      return {
        title: `📅 Te ${need === 1 ? "falta 1 día" : `faltan ${need} días`} y ${avail === 1 ? "queda 1" : `quedan ${avail}`}`,
        body: need === avail ? "Sin margen: entrená todos los días que quedan para cumplir la semana." : "Todavía llegás a cumplir la semana. ¡Vamos!",
      };
    });
  }
  if (kind === "domingo") {
    const active = ps.filter((p: { since: string }) => !p.since || p.since <= today);
    const metP = active.filter((p: { id: string; goal: number }) => weekCount(D[p.id], wk) >= (p.goal || 3));
    const names = metP.map((p: { name: string }) => p.name);
    const list = names.length > 1 ? names.slice(0, -1).join(", ") + " y " + names[names.length - 1] : names[0] || "";
    return send(ids, "recordatorios", `domingo:${wk}`, (uid) => {
      const mine = metP.some((p: { id: string }) => p.id === uid);
      return {
        title: `🏁 Cierre de semana: ${metP.length} de ${active.length} cumplieron`,
        body: (names.length ? `Cumplieron su meta: ${list}.` : "Esta semana nadie llegó a la meta.") + (mine ? " ¡Vos también!" : " La semana que viene va la tuya."),
        url: BASE + "#tabla",
      };
    });
  }
  if (kind === "foto") {
    const lead = await voteLeader(wk);
    if (!lead) return 0;
    const who = byId[lead.user_id]?.name || "alguien";
    return send(ids, "foto", `fotowin:${wk}`, (uid) => uid === lead.user_id
      ? { title: "🏆 ¡Tu foto es la foto de la semana!", body: `Ganaste con ${plural(lead.n, "voto", "votos")}.`, url: BASE + "#muro" }
      : { title: `🏆 La foto de la semana es de ${who}`, body: `Ganó con ${plural(lead.n, "voto", "votos")}. Entrá a verla.`, url: BASE + "#muro" });
  }
  if (kind === "lunes") {
    return send(ids, "recordatorios", `lunes:${wk}`, (uid) => ({
      title: "Nueva semana, nueva racha", body: `Tu meta: ${byId[uid].goal || 3} días. Arrancá hoy y el equipo lo ve.`,
    }));
  }
  return 0;
}

// ---------- Entrada ----------
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const json = (o: unknown, status = 200) =>
    new Response(JSON.stringify(o), { status, headers: { ...CORS, "Content-Type": "application/json" } });
  try {
    const publicKey = await setup();
    const b = await req.json().catch(() => ({}));
    if (b.setup) return json({ publicKey });
    if (b.test) {
      const token = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
      const { data } = await sb.auth.getUser(token);
      const uid = data?.user?.id;
      if (!uid) return json({ error: "sin sesión" }, 401);
      const minute = Math.floor(Date.now() / 60e3);
      if (!(await once(`test:${uid}:${minute}`))) return json({ sent: 0, note: "esperá un minuto" });
      const wait = Math.min(20, Math.max(0, Number(b.delay) || 0));
      if (wait) await new Promise((r) => setTimeout(r, wait * 1000));
      const sent = await pushTo(uid, wait
        ? { title: "Prueba con el celu bloqueado 🔒", body: "Si ves esto en la pantalla bloqueada, las notificaciones andan perfecto." }
        : { title: "Notificaciones activadas ✅", body: "Así te van a llegar los avisos del grupo." });
      return json({ sent });
    }
    if (b.cron) return json({ sent: await onCron(String(b.cron)) });
    const r = b.record || {};
    let sent = 0;
    if (b.table === "checkins" && r.id) sent = await onCheckin(r.id);
    else if (b.table === "reactions" && r.user_id && r.checkin_id) sent = await onReaction(r);
    else if (b.table === "cheers" && r.user_id && r.target && r.week) sent = await onCheer(r);
    else if (b.table === "votes" && r.user_id && r.week) sent = await onVote(r);
    return json({ sent });
  } catch (e) {
    console.error(e);
    return json({ error: (e as Error).message }, 500);
  }
});
