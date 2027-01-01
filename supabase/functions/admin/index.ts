// The Admin page's service. Every request is checked here: who is logged in, whether they're on the admin list,
// and whether they've entered a code from their authenticator app.
// The one thing non-admins can do is send in, check or withdraw a picture or a preferred name for their own profile.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.45.4";
import { googleToken, ModSheet, nameKey, type Rec, SPECS, UserError } from "./sheets.ts";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false, autoRefreshToken: false } });
const ORIGINS = ["https://clashclassic.com", "https://www.clashclassic.com", "http://localhost:8767"];
const MAX_IMAGE = 2 * 1024 * 1024;
const DAILY_REQUESTS = 5;
const CODE_HOURS = 12;     // how long one authenticator code lasts
const FRESH_MINUTES = 10;  // changing who's an admin needs a code this recent
const HOURLY_CHANGES = 100; // per admin, so a hijacked login can't rewrite everything at once
const HOME = "#home"; // the home page picture's place in site_art; event codes can't contain #
const OWNER_ONLY = ["add-admin", "remove-admin", "reset-code"];

const must = <T>(r: { data: T; error: any }): T => {
  if (r.error) { console.error(r.error); throw new UserError("The database returned an error. Try again.", 500); }
  return r.data;
};
const str = (v: unknown, name: string, max: number, required = false): string => {
  if (v != null && typeof v !== "string") throw new UserError(`${name} should be text.`);
  const s = (v as string ?? "").trim();
  if (required && !s) throw new UserError(`${name} can't be empty.`);
  if (s.length > max) throw new UserError(`${name} is too long (${max} characters at most).`);
  return s;
};

async function sheet(): Promise<ModSheet> {
  const raw = Deno.env.get("GOOGLE_SERVICE_ACCOUNT_JSON");
  if (!raw) throw new UserError("SETUP", 503);
  let account: any;
  try { account = JSON.parse(raw); } catch { throw new UserError("The Google key saved in Supabase isn't complete. Paste the whole file again.", 503); }
  if (!account.client_email || !account.private_key) throw new UserError("The Google key saved in Supabase isn't the right kind of file.", 503);
  const id = must(await db.from("admin_settings").select("value").eq("key", "mod_sheet_id").single()).value;
  return new ModSheet(id, () => googleToken(account));
}

// ---- the second step: a code from an authenticator app ----
// Only call this with a token Supabase has already confirmed is real.
export function checkCode(token: string, action: string, now = Date.now()) {
  let claims: any = {};
  try {
    const part = token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    claims = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(part), (c) => c.charCodeAt(0))));
  } catch { /* treated as no code */ }
  const times = (Array.isArray(claims.amr) ? claims.amr : []).filter((m: any) => m?.method === "totp").map((m: any) => Number(m.timestamp) * 1000).filter((t: number) => t > 0);
  const minutes = times.length ? (now - Math.max(...times)) / 60000 : Infinity;
  if (claims.aal !== "aal2" || !(minutes < CODE_HOURS * 60)) throw new UserError("Enter the code from your authenticator app.", 403, "code");
  if (OWNER_ONLY.includes(action) && !(minutes < FRESH_MINUTES)) throw new UserError("Changing who's an admin needs a new code from your authenticator app.", 403, "code");
}

// ---- pictures ----
function decodeImage(v: unknown): { bytes: Uint8Array; type: string; ext: string } {
  if (typeof v !== "string" || v.length > MAX_IMAGE * 1.4) throw new UserError("That picture is too big.");
  let bytes: Uint8Array;
  try { bytes = Uint8Array.from(atob(v), (c) => c.charCodeAt(0)); } catch { throw new UserError("That picture couldn't be read."); }
  if (bytes.length > MAX_IMAGE) throw new UserError("That picture is too big.");
  const at = (i: number, s: string) => [...s].every((c, n) => bytes[i + n] === c.charCodeAt(0));
  if (at(0, "RIFF") && at(8, "WEBP")) return { bytes, type: "image/webp", ext: "webp" };
  if (bytes[0] === 0x89 && at(1, "PNG")) return { bytes, type: "image/png", ext: "png" };
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return { bytes, type: "image/jpeg", ext: "jpg" };
  throw new UserError("Pictures need to be PNG, JPG or WebP.");
}
async function store(bucket: string, folder: string, img: { bytes: Uint8Array | Blob; type: string; ext: string }): Promise<string> {
  const path = `${folder}/${crypto.randomUUID()}.${img.ext}`;
  must(await db.storage.from(bucket).upload(path, img.bytes, { contentType: img.type, cacheControl: "31536000" }) as any);
  return path;
}
const publicUrl = (path: string) => db.storage.from("site-pictures").getPublicUrl(path).data.publicUrl;

// ---- preferred names ----
const sameName = (a: string, b: string) => a.normalize("NFKC").toLowerCase() === b.normalize("NFKC").toLowerCase();
export function cleanName(v: unknown): string {
  const name = str(v, "Your name", 200, true).normalize("NFC").replace(/\p{Zs}+/gu, " ");
  // Hidden, direction-changing and line-break characters can be used to fake someone else's name.
  if (/[\p{Cc}\p{Cf}\p{Co}\p{Cs}\p{Zl}\p{Zp}\u115F\u1160\u3164\uFFA0\u2800]/u.test(name)) throw new UserError("That name has hidden characters in it. Type it in instead of pasting it.");
  if ([...name].length > 32) throw new UserError("That name is too long (32 characters at most).");
  if (!/[\p{L}\p{N}]/u.test(name)) throw new UserError("Your name needs at least one letter or number.");
  if (name.includes(",")) throw new UserError("Names can't have a comma in them.");
  return name;
}
// The player asking, and which of their names they've played under in a Clash.
async function playerForName(s: ModSheet, id: string) {
  const { players, played } = await s.playersAndNames(id);
  const player = players.find((p) => p["Discord ID"] === id);
  if (!player) throw new UserError("You need to have played in a Clash before you can change your name here.", 403);
  return { player, others: otherNames(player), used: (n: string) => played.has(nameKey(n)), taken: (n: string) => players.some((p) => p !== player && sameName(p["Display Name"], n)) };
}
const otherNames = (p: Rec) => String(p["Other Names Used"]).split(",").map((n) => n.trim()).filter(Boolean);
// The old name joins "Other Names Used", and the names in remove are left out.
export function renamed(before: Rec, name: string, remove: string[]): Rec {
  const old = before["Display Name"];
  const others = otherNames(before);
  if (!sameName(old, name) && !others.includes(old)) others.unshift(old);
  return { ...before, "Display Name": name, "Other Names Used": others.filter((n) => n !== name && !remove.includes(n)).join(", ") };
}

// ---- history ----
type Who = { id: string; name: string; owner: boolean };
async function log(who: Who, kind: string, target: string, summary: string, before: Rec | null, after: Rec | null) {
  must(await db.from("admin_changes").insert({ admin_id: who.id, admin_name: who.name, kind, target, summary, before, after }) as any);
}
function describe(before: Rec | null, after: Rec | null): string {
  if (!before) return "Added";
  if (!after) return "Removed";
  const names = Object.keys(after).filter((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]));
  return names.length ? `Changed ${names.join(", ")}` : "No changes";
}
const titleOf = (kind: string, r: Rec) => kind === "staff" || kind === "inductee" ? r.Name : kind === "player" ? r["Display Name"] : r.Event;

// ---- checking what an admin sent ----
const EDITABLE: Record<string, [string, number][]> = {
  staff: [["Name", 60], ["Role", 200], ["Socials", 1000], ["Bio", 1000]],
  player: [["Display Name", 60], ["Socials", 1000], ["Other Names Used", 500]],
  inductee: [["Discord ID", 60], ["Name", 60], ["Year", 4], ["Reason", 1000]],
  event: [["Game", 200], ["Winning Team", 80], ["Runner Up", 80], ["Third Place", 80], ["Notes", 1000], ["Sign Up Link", 500]],
};
function cleanAfter(kind: string, before: Rec | null, sent: Rec): Rec {
  const after: Rec = {};
  for (const c of SPECS[kind].cols) after[c] = before ? before[c] : c === "Canceled" ? false : "";
  for (const [c, max] of EDITABLE[kind]) after[c] = str(sent[c], c, max);
  if (kind === "staff") str(after.Name, "Name", 60, true);
  if (kind === "player") str(after["Display Name"], "Display Name", 60, true);
  if (kind === "inductee") {
    if (!after["Discord ID"]) str(after.Name, "Name", 60, true);
    if (!/^20\d\d$/.test(after.Year)) throw new UserError("The year should look like 2026.");
    str(after.Reason, "Reason", 1000, true);
  }
  if (kind !== "event" && sent.Picture === "") after.Picture = "";
  if (kind === "event") {
    if (!before) { after.Code = str(sent.Code, "Code", 20, true); after.Event = str(sent.Event, "Event name", 60, true); }
    if (/[\/#?%]/.test(after.Code)) throw new UserError("The code can't contain / # ? or %.");
    after.Canceled = sent.Canceled === true;
    if (after["Sign Up Link"] && !/^https:\/\/\S+$/.test(after["Sign Up Link"])) throw new UserError("The sign-up link should start with https://");
    const dates = sent.Dates ?? [];
    if (!Array.isArray(dates) || dates.length > 20 || dates.some((d) => typeof d !== "string" || !/^20\d\d-\d\d-\d\d$/.test(d) || isNaN(Date.parse(d)) || new Date(d).toISOString().slice(0, 10) !== d)) throw new UserError("One of the dates isn't valid.");
    after.Dates = [...new Set(dates)].sort();
  }
  return after;
}
function cleanBefore(kind: string, sent: unknown): Rec | null {
  if (sent == null) return null;
  if (typeof sent !== "object") throw new UserError("Something was missing. Reload and try again.");
  const out: Rec = {};
  for (const c of SPECS[kind].cols) out[c] = c === "Canceled" ? (sent as Rec)[c] === true : str((sent as Rec)[c], c, 5000);
  if (kind === "event") out.Dates = Array.isArray((sent as Rec).Dates) ? (sent as Rec).Dates.map(String) : [];
  if (!out[SPECS[kind].key]) throw new UserError("Something was missing. Reload and try again.");
  return out;
}

async function setArt(event: string, team: string, url: string | null) {
  if (url) must(await db.from("site_art").upsert({ event_code: event, team, url, updated_at: new Date().toISOString() }) as any);
  else must(await db.from("site_art").delete().eq("event_code", event).eq("team", team) as any);
}
const getArt = async (event: string, team: string): Promise<string | null> =>
  (must(await db.from("site_art").select("url").eq("event_code", event).eq("team", team).maybeSingle()) as any)?.url ?? null;

const recentChanges = () => db.from("admin_changes").select("id, created_at, admin_name, kind, target, summary, undone_at, undone_by").order("id", { ascending: false }).limit(50);

// ---- what admins can do ----
const adminActions: Record<string, (who: Who, b: Rec) => Promise<unknown>> = {
  async load(who) {
    let data: Rec = { staff: [], players: [], events: [], inductees: [], teams: {} };
    let setupNeeded = false;
    try { data = await (await sheet()).load(); }
    catch (e) { if (e instanceof UserError && e.message === "SETUP") setupNeeded = true; else throw e; }
    const [art, requests, names, changes, admins] = await Promise.all([
      db.from("site_art").select("event_code, team, url"),
      db.from("picture_requests").select("id, discord_id, player_name, path, created_at").eq("status", "pending").order("created_at"),
      db.from("name_requests").select("id, discord_id, player_name, name, remove, created_at").eq("status", "pending").order("created_at"),
      recentChanges(),
      who.owner ? db.from("admins").select("discord_id, name, is_owner").order("added_at") : Promise.resolve({ data: null, error: null }),
    ]);
    const list = must(admins as any) as any[] | null;
    if (list) {
      const codes = must(await db.rpc("admin_code_status")) as any[];
      for (const a of list) a.has_code = codes.some((c) => c.discord_id === a.discord_id && c.has_code);
    }
    const waiting = await Promise.all((must(requests as any) as any[]).map(async ({ path, ...r }) => ({
      ...r, url: (await db.storage.from("picture-requests").createSignedUrl(path, 3600)).data?.signedUrl ?? "",
    })));
    return { ...data, setupNeeded, me: { name: who.name, owner: who.owner }, art: must(art as any), requests: waiting, names: must(names as any), changes: must(changes as any), admins: list };
  },

  // Asked every few seconds while the History tab is open, so it only reads the history.
  async history() {
    return { changes: must(await recentChanges() as any) };
  },

  // Add, edit or remove a staff member or inductee; edit a player; add or edit an event.
  async save(who, b) {
    const kind = String(b.kind);
    if (!Object.hasOwn(EDITABLE, kind)) throw new UserError("Unknown kind of change.");
    const before = cleanBefore(kind, b.before);
    if (b.remove === true) {
      if ((kind !== "staff" && kind !== "inductee") || !before) throw new UserError("Only staff members and inductees can be removed here.");
      await (await sheet()).change(kind, before, null);
      await log(who, kind, titleOf(kind, before), "Removed", before, null);
      return { ok: true, record: null };
    }
    if (!before && kind === "player") throw new UserError("Players are added in the sheet, with their Discord ID.");
    if (!b.after || typeof b.after !== "object") throw new UserError("Something was missing. Reload and try again.");
    const after = cleanAfter(kind, before, b.after);
    const s = await sheet();
    if (kind === "inductee" && after["Discord ID"]) {
      const player = await s.findPlayer(after["Discord ID"]);
      if (!player) throw new UserError("That player isn't in the sheet any more.", 409);
      after.Name = player["Display Name"] || after["Discord ID"];
    }
    if (b.image != null) {
      if (kind === "event") throw new UserError("Event pictures are saved separately.");
      after.Picture = publicUrl(await store("site-pictures", kind, decodeImage(b.image)));
    }
    if (before && JSON.stringify(before) === JSON.stringify(after)) return { ok: true, record: after, unchanged: true };
    await s.change(kind, before, after);
    await log(who, kind, titleOf(kind, after), describe(before, after), before, after);
    return { ok: true, record: after };
  },

  // Home page picture, event logo (no team) or team logo.
  async art(who, b) {
    const event = str(b.event, "Event", 20, true), team = str(b.team, "Team", 80);
    let target = "Home page", folder = "home";
    if (event !== HOME) {
      const data = await (await sheet()).load();
      const ev = data.events.find((e) => e.Code === event);
      if (!ev) throw new UserError("That event isn't in the sheet.");
      if (team && !(data.teams[ev.Event] ?? []).includes(team)) throw new UserError("That team isn't listed for this event in the Colors Used tab.");
      target = team ? `${team} (${ev.Event})` : ev.Event;
      folder = team ? "teams" : "events";
    } else if (team) throw new UserError("Something was missing. Reload and try again.");
    const old = await getArt(event, team);
    const url = b.image != null ? publicUrl(await store("site-pictures", folder, decodeImage(b.image))) : null;
    if (!url && !old) return { ok: true, url: null };
    await setArt(event, team, url);
    await log(who, "art", target, url ? "New picture" : "Removed the uploaded picture", { event, team, url: old }, { event, team, url });
    return { ok: true, url };
  },

  async decide(who, b) {
    const r: any = must(await db.from("picture_requests").select("*").eq("id", Number(b.id)).eq("status", "pending").maybeSingle());
    if (!r) throw new UserError("That picture was already dealt with.", 409);
    const decided = { status: b.approve === true ? "approved" : "declined", decided_at: new Date().toISOString(), decided_by: who.name };
    const s = b.approve === true ? await sheet() : null;
    // Claim it first, so two admins can't both decide.
    const claimed: any = must(await db.from("picture_requests").update(decided).eq("id", r.id).eq("status", "pending").select("id"));
    if (!claimed.length) throw new UserError("That picture was already dealt with.", 409);
    if (s) {
      try {
        const before = await s.findPlayer(r.discord_id);
        if (!before) throw new UserError("That player isn't in the sheet any more.", 409);
        const file = must(await db.storage.from("picture-requests").download(r.path) as any) as Blob;
        const after = { ...before, Picture: publicUrl(await store("site-pictures", "player", { bytes: file, type: file.type, ext: r.path.split(".").pop() })) };
        await s.change("player", before, after);
        await log(who, "player", before["Display Name"], "Approved the player's new picture", before, after);
      } catch (e) {
        await db.from("picture_requests").update({ status: "pending", decided_at: null, decided_by: null }).eq("id", r.id);
        throw e;
      }
    }
    await db.storage.from("picture-requests").remove([r.path]);
    return { ok: true };
  },

  async "decide-name"(who, b) {
    const gone = "That name was already dealt with.";
    const r: any = must(await db.from("name_requests").select("*").eq("id", Number(b.id)).eq("status", "pending").maybeSingle());
    if (!r) throw new UserError(gone, 409);
    const approve = b.approve === true;
    const s = approve ? await sheet() : null;
    // Claim it first, so two admins can't both decide.
    const claimed: any = must(await db.from("name_requests").update({ status: approve ? "approved" : "declined", decided_at: new Date().toISOString(), decided_by: who.name }).eq("id", r.id).eq("status", "pending").select("id"));
    if (!claimed.length) throw new UserError(gone, 409);
    if (s) {
      try {
        const { player: before, used, taken } = await playerForName(s, r.discord_id);
        const name = r.name === r.player_name ? before["Display Name"] : r.name; // only removing names: keep whatever they're called now
        if (taken(name)) throw new UserError("Another player already goes by that name.", 409);
        // Checked again, in case they've played under one of these since asking.
        const remove = r.remove.filter((n: string) => !used(n));
        const after = renamed(before, name, remove);
        const parts = [name !== before["Display Name"] ? `new name: ${name}` : "", remove.length ? `removing: ${remove.join(", ")}` : ""].filter(Boolean);
        if (JSON.stringify(before) !== JSON.stringify(after)) {
          await s.change("player", before, after);
          await log(who, "player", before["Display Name"], `Approved the player's ${parts.join("; ")}`, before, after);
        }
      } catch (e) {
        await db.from("name_requests").update({ status: "pending", decided_at: null, decided_by: null }).eq("id", r.id);
        throw e;
      }
    }
    return { ok: true };
  },

  async undo(who, b) {
    const c: any = must(await db.from("admin_changes").select("*").eq("id", Number(b.id)).maybeSingle());
    if (!c || c.kind === "admin") throw new UserError("That change can't be undone.");
    if (c.undone_at) throw new UserError("That change was already undone.", 409);
    if (c.kind === "art") {
      if (await getArt(c.after.event, c.after.team) !== c.after.url) throw new UserError("This picture has been changed again since. Undo the newer change first.", 409);
      await setArt(c.after.event, c.after.team, c.before.url);
    } else await (await sheet()).change(c.kind, c.after, c.before);
    must(await db.from("admin_changes").update({ undone_at: new Date().toISOString(), undone_by: who.name }).eq("id", c.id) as any);
    return { ok: true };
  },

  async "add-admin"(who, b) {
    if (!who.owner) throw new UserError("Only the site owner can change who's an admin.", 403);
    const id = str(b.id, "Discord ID", 22, true), name = str(b.name, "Name", 60, true);
    if (!/^\d{15,22}$/.test(id)) throw new UserError("A Discord ID is a long number, like 123456789012345678.");
    const { error } = await db.from("admins").insert({ discord_id: id, name, added_by: who.name });
    if (error?.code === "23505") throw new UserError("That person is already an admin.", 409);
    must({ data: null, error });
    await log(who, "admin", name, "Added as an admin", null, null);
    return { ok: true };
  },
  async "remove-admin"(who, b) {
    if (!who.owner) throw new UserError("Only the site owner can change who's an admin.", 403);
    const gone: any = must(await db.from("admins").delete().eq("discord_id", String(b.id)).eq("is_owner", false).select("name"));
    if (!gone.length) throw new UserError("That person isn't an admin, or is the owner.");
    await log(who, "admin", gone[0].name, "Removed as an admin", null, null);
    return { ok: true };
  },
  // For an admin who lost their phone: they set up a new code the next time they open the Admin page.
  async "reset-code"(who, b) {
    if (!who.owner) throw new UserError("Only the site owner can reset someone's code.", 403);
    const id = String(b.id);
    if (id === who.id) throw new UserError("You can't reset your own code here.");
    const person = (must(await db.rpc("admin_code_status")) as any[]).find((a) => a.discord_id === id);
    if (!person?.user_id) throw new UserError("That person hasn't logged in to the site yet.");
    const { factors } = must(await db.auth.admin.mfa.listFactors({ userId: person.user_id }) as any) as any;
    for (const f of factors) must(await db.auth.admin.mfa.deleteFactor({ userId: person.user_id, id: f.id }) as any);
    const row: any = must(await db.from("admins").select("name").eq("discord_id", id).single());
    await log(who, "admin", row.name, "Reset their authenticator code", null, null);
    return { ok: true };
  },
};

// ---- what any logged-in player can do, for their own profile only ----
const playerActions: Record<string, (id: string, b: Rec) => Promise<unknown>> = {
  async "my-picture"(id) {
    const r: any = must(await db.from("picture_requests").select("status, path, created_at").eq("discord_id", id).neq("status", "withdrawn").order("id", { ascending: false }).limit(1).maybeSingle());
    if (!r) return { status: null };
    const url = r.status === "pending" ? (await db.storage.from("picture-requests").createSignedUrl(r.path, 3600)).data?.signedUrl : undefined;
    return { status: r.status, url };
  },
  async "send-picture"(id, b) {
    const img = decodeImage(b.image);
    const since = new Date(Date.now() - 86400000).toISOString();
    const { count, error } = await db.from("picture_requests").select("id", { count: "exact", head: true }).eq("discord_id", id).gte("created_at", since);
    must({ data: null, error });
    if ((count ?? 0) >= DAILY_REQUESTS) throw new UserError("You've sent a few pictures today. Try again tomorrow.", 429);
    const player = await (await sheet()).findPlayer(id);
    if (!player) throw new UserError("You need to have played in a Clash before you can add a picture.", 403);
    const path = await store("picture-requests", id, img);
    await playerActions["withdraw-picture"](id, {});
    const { error: failed } = await db.from("picture_requests").insert({ discord_id: id, player_name: player["Display Name"], path });
    if (failed) { await db.storage.from("picture-requests").remove([path]); must({ data: null, error: failed }); }
    return playerActions["my-picture"](id, {});
  },
  async "withdraw-picture"(id) {
    const old: any = must(await db.from("picture_requests").update({ status: "withdrawn", decided_at: new Date().toISOString() }).eq("discord_id", id).eq("status", "pending").select("path"));
    if (old.length) await db.storage.from("picture-requests").remove(old.map((o: any) => o.path));
    return { status: null };
  },

  async "my-name"(id) {
    const { player, others, used } = await playerForName(await sheet(), id);
    const r: any = must(await db.from("name_requests").select("status, name, remove").eq("discord_id", id).neq("status", "withdrawn").order("id", { ascending: false }).limit(1).maybeSingle());
    const mine = { current: player["Display Name"], names: [player["Display Name"], ...others].map((name) => ({ name, used: used(name) })) };
    return r ? { ...mine, status: r.status, name: r.name, remove: r.remove } : { ...mine, status: null };
  },
  async "send-name"(id, b) {
    const wanted = typeof b.name === "string" && !b.name.trim() ? null : cleanName(b.name); // left empty: keep the name, only remove others
    const remove = b.remove ?? [];
    if (!Array.isArray(remove) || remove.length > 50 || remove.some((n) => typeof n !== "string")) throw new UserError("Something was missing. Reload and try again.");
    const since = new Date(Date.now() - 86400000).toISOString();
    const { count, error } = await db.from("name_requests").select("id", { count: "exact", head: true }).eq("discord_id", id).gte("created_at", since);
    must({ data: null, error });
    if ((count ?? 0) >= DAILY_REQUESTS) throw new UserError("You've asked for a few names today. Try again tomorrow.", 429);
    const { player, others, used, taken } = await playerForName(await sheet(), id);
    const now = player["Display Name"], name = wanted ?? now;
    if (wanted && taken(wanted)) throw new UserError("Another player already goes by that name.", 409);
    for (const n of remove) {
      if (n === name) throw new UserError(`You can't remove "${n}" while it's the name you go by here.`);
      if (n !== now && !others.includes(n)) throw new UserError("Your names have changed since you opened this page. Reload and try again.", 409);
      if (used(n)) throw new UserError(`You played as "${n}" in a Clash, so it has to stay on your profile.`);
    }
    if (name === now && !remove.length) throw new UserError(wanted ? "That's already your name on the site." : "Type a new name, or tick a name to remove.");
    await playerActions["withdraw-name"](id, { quiet: true });
    must(await db.from("name_requests").insert({ discord_id: id, player_name: now, name, remove }) as any);
    return playerActions["my-name"](id, {});
  },
  async "withdraw-name"(id, b) {
    must(await db.from("name_requests").update({ status: "withdrawn", decided_at: new Date().toISOString() }).eq("discord_id", id).eq("status", "pending") as any);
    return b.quiet ? null : playerActions["my-name"](id, {});
  },
};

Deno.serve(async (req) => {
  const origin = req.headers.get("Origin") ?? "";
  const headers: Record<string, string> = {
    "Content-Type": "application/json", "Vary": "Origin", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
    "Access-Control-Allow-Origin": ORIGINS.includes(origin) ? origin : ORIGINS[0],
    "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info", "Access-Control-Allow-Methods": "POST, OPTIONS",
  };
  const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers });
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers });
  if (req.method !== "POST") return reply({ error: "Use POST" }, 405);
  try {
    if (Number(req.headers.get("Content-Length") ?? 0) > 4 * 1024 * 1024) throw new UserError("That's too big to send.", 413);
    const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
    const { data, error } = await db.auth.getUser(token);
    // identities comes from Discord through Supabase; unlike user_metadata, people can't edit it.
    const discordId = data?.user?.identities?.find((i) => i.provider === "discord")?.id;
    if (error || !discordId) throw new UserError("Log in with Discord first.", 401);
    const raw = await req.text();
    if (raw.length > 4 * 1024 * 1024) throw new UserError("That's too big to send.", 413);
    let body: any = null;
    try { body = JSON.parse(raw); } catch { /* answered below */ }
    if (!body || typeof body !== "object") throw new UserError("Something was missing. Reload and try again.");
    const action = String(body.action);
    if (Object.hasOwn(playerActions, action)) return reply(await playerActions[action](discordId, body));

    const admin: any = must(await db.from("admins").select("name, is_owner").eq("discord_id", discordId).maybeSingle());
    if (!admin) throw new UserError("Only Clash admins can do that.", 403);
    if (!Object.hasOwn(adminActions, action)) throw new UserError("Unknown action.");
    checkCode(token, action);
    if (["save", "art", "decide", "decide-name"].includes(action)) {
      const { count, error: failed } = await db.from("admin_changes").select("id", { count: "exact", head: true }).eq("admin_id", discordId).gte("created_at", new Date(Date.now() - 3600000).toISOString());
      must({ data: null, error: failed });
      if ((count ?? 0) >= HOURLY_CHANGES) throw new UserError("That's a lot of changes in one hour. Take a break and try again later.", 429);
    }
    return reply(await adminActions[action]({ id: discordId, name: admin.name, owner: admin.is_owner }, body));
  } catch (e) {
    if (e instanceof UserError) return reply({ error: e.message === "SETUP" ? "Saving isn't set up yet: the Google key hasn't been added." : e.message, need: e.need }, e.status);
    console.error(e);
    return reply({ error: "Something went wrong. Reload and check before trying again." }, 500);
  }
});
