// Reads and writes the mod sheet for the Admin page.
// Columns are found by their heading, and only the columns listed here are ever written.
export class UserError extends Error {
  status: number; need?: string;
  constructor(message: string, status = 400, need?: string) { super(message); this.status = status; this.need = need; }
}
export type Rec = Record<string, any>;
type Spec = { tab: string; range: string; key: string; cols: string[]; bools?: string[]; maxRow: number; label: string };

export const SPECS: Record<string, Spec> = {
  staff: { tab: "Staff", range: "Staff!A1:Z", key: "Name", cols: ["Name", "Role", "Picture", "Socials", "Bio"], maxRow: 100, label: "staff member" },
  player: { tab: "Players", range: "Players!A1:Z", key: "Discord ID", cols: ["Discord ID", "Display Name", "Socials", "Other Names Used", "Picture"], maxRow: 296, label: "player" },
  // Dates and Status are worked out by formulas, so they're never written. Dates live in the Event Days tab.
  // Other tabs only read events down to row 20.
  event: { tab: "Events", range: "Events!A1:Z", key: "Code", cols: ["Code", "Event", "Game", "Winning Team", "Runner Up", "Third Place", "Notes", "Canceled", "Sign Up Link"], bools: ["Canceled"], maxRow: 20, label: "event" },
  // Hall of Fame. Name is always filled in, even for players, so the sheet is easy to read.
  inductee: { tab: "Inductees", range: "Inductees!A1:Z", key: "Name", cols: ["Discord ID", "Name", "Year", "Reason", "Picture"], maxRow: 200, label: "inductee" },
};
const DAYS = { tab: "Event Days", range: "'Event Days'!A1:C", maxRow: 300 };
const TEAMS_RANGE = "'Colors Used'!A1:D";
// Where the names people played under are written down, and the columns that hold them.
const PLAYED: [string, string[]][] = [["Rosters", ["Name", "IGN If Needed"]], ["Rivals Stats", ["Player"]], ["Valorant Stats", ["Player"]], ["League Stats", ["Player"]]];
// "Wolfs_Light", "Wolfs Light" and "wolfslight" count as the same name.
export const nameKey = (v: any) => { const t = text(v).normalize("NFKC").toLowerCase(); return t.replace(/[^\p{L}\p{N}]/gu, "") || t; };
const DAY = 86400000, EPOCH = Date.UTC(1899, 11, 30);
export const toSerial = (iso: string) => Math.round((Date.parse(iso + "T00:00:00Z") - EPOCH) / DAY);
export const toIso = (n: number) => new Date(EPOCH + Math.floor(n) * DAY).toISOString().slice(0, 10);
const colLetter = (i: number) => (i >= 26 ? String.fromCharCode(64 + Math.floor(i / 26)) : "") + String.fromCharCode(65 + (i % 26));
const text = (v: any) => String(v ?? "").trim();
const isTrue = (v: any) => v === true || text(v).toUpperCase() === "TRUE";
const same = (a: any, b: any) => JSON.stringify(a ?? "") === JSON.stringify(b ?? "");

const b64url = (data: Uint8Array | string) => {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
  let s = ""; for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
let cached: { token: string; until: number } | null = null;
export async function googleToken(account: { client_email: string; private_key: string }, f: typeof fetch = fetch): Promise<string> {
  if (cached && cached.until > Date.now()) return cached.token;
  const now = Math.floor(Date.now() / 1000);
  const body = `${b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }))}.${b64url(JSON.stringify({
    iss: account.client_email, scope: "https://www.googleapis.com/auth/spreadsheets", aud: "https://oauth2.googleapis.com/token", iat: now, exp: now + 3600,
  }))}`;
  const der = Uint8Array.from(atob(account.private_key.replace(/-----[^-]+-----|\s/g, "")), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey("pkcs8", der, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(body)));
  const res = await f("https://oauth2.googleapis.com/token", {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: `${body}.${b64url(sig)}` }),
  });
  if (!res.ok) { console.error("Google sign-in", res.status, await res.text()); throw new UserError("Google didn't accept the site's key. The owner needs to check it in Supabase.", 502); }
  const out = await res.json();
  cached = { token: out.access_token, until: Date.now() + 50 * 60000 };
  return cached.token;
}

export class ModSheet {
  id: string; token: () => Promise<string>; f: typeof fetch;
  constructor(id: string, token: () => Promise<string>, f: typeof fetch = fetch) { this.id = id; this.token = token; this.f = f; }

  async call(path: string, init: RequestInit = {}) {
    const f = this.f;
    const res = await f(`https://sheets.googleapis.com/v4/spreadsheets/${this.id}/${path}`, {
      ...init, headers: { Authorization: `Bearer ${await this.token()}`, "Content-Type": "application/json" },
    });
    if (res.ok) return await res.json();
    console.error("Sheets", res.status, await res.text());
    if (res.status === 403 || res.status === 404) throw new UserError("The site can't edit the mod sheet yet. Share the sheet with the site's Google account as an Editor.", 502);
    if (res.status === 429) throw new UserError("Google is busy. Wait a minute and try again.", 503);
    throw new UserError("Google Sheets returned an error. Nothing was confirmed as saved, so reload and check.", 502);
  }
  async ranges(list: string[]): Promise<any[][][]> {
    const q = list.map((r) => `ranges=${encodeURIComponent(r)}`).join("&");
    const out = await this.call(`values:batchGet?${q}&valueRenderOption=UNFORMATTED_VALUE&dateTimeRenderOption=SERIAL_NUMBER`);
    return out.valueRanges.map((v: any) => v.values ?? []);
  }
  async write(data: { range: string; values: any[][] }[]) {
    if (!data.length) return;
    // RAW: whatever an admin types is saved as plain text and can never run as a formula.
    await this.call("values:batchUpdate", { method: "POST", body: JSON.stringify({ valueInputOption: "RAW", data }) });
  }

  parse(kind: string, values: any[][]) {
    const spec = SPECS[kind];
    const head = (values[0] ?? []).map(text);
    const at: Record<string, number> = {};
    for (const c of spec.cols) {
      const i = head.indexOf(c);
      if (i < 0 || head.lastIndexOf(c) !== i) throw new UserError(`The ${spec.tab} tab needs exactly one column headed "${c}".`, 500);
      at[c] = i;
    }
    const rows = values.slice(1).map((r, i) => ({
      row: i + 2,
      rec: Object.fromEntries(spec.cols.map((c) => [c, spec.bools?.includes(c) ? isTrue(r[at[c]]) : text(r[at[c]])])) as Rec,
    }));
    return { at, rows };
  }
  parseDays(values: any[][]) {
    const head = (values[0] ?? []).map(text);
    if (head[0] !== "Event" || head[1] !== "Date") throw new UserError("The Event Days tab should start with the columns Event and Date.", 500);
    return values.slice(1).map((r, i) => ({ row: i + 2, event: text(r[0]), date: typeof r[1] === "number" ? toIso(r[1]) : "", blank: !text(r[0]) && !text(r[1]) && !text(r[2]), noDate: text(r[1]) === "" }));
  }
  static datesOf(days: any[], event: string): string[] {
    return [...new Set(days.filter((d) => d.event === event && d.date).map((d) => d.date))].sort() as string[];
  }

  async load() {
    const [staff, players, events, days, teams, inductees] = await this.ranges([SPECS.staff.range, SPECS.player.range, SPECS.event.range, DAYS.range, TEAMS_RANGE, SPECS.inductee.range]);
    const list = (kind: string, v: any[][]) => this.parse(kind, v).rows.map((r) => r.rec).filter((r) => r[SPECS[kind].key]);
    const dayRows = this.parseDays(days);
    const teamsByEvent: Record<string, string[]> = {};
    for (const r of teams.slice(1)) {
      const ev = text(r[0]), t = text(r[2]);
      if (ev && t) { teamsByEvent[ev] ??= []; if (!teamsByEvent[ev].includes(t)) teamsByEvent[ev].push(t); }
    }
    return {
      staff: list("staff", staff), players: list("player", players), inductees: list("inductee", inductees),
      events: list("event", events).map((e) => ({ ...e, Dates: ModSheet.datesOf(dayRows, e.Event) })), teams: teamsByEvent,
    };
  }
  // Every player, plus the names one of them has played under in a Clash.
  async playersAndNames(id: string): Promise<{ players: Rec[]; played: Set<string> }> {
    const [list, ...tabs] = await this.ranges([SPECS.player.range, ...PLAYED.map(([tab]) => `'${tab}'!A1:Z`)]);
    const played = new Set<string>();
    PLAYED.forEach(([tab, cols], n) => {
      const head = (tabs[n][0] ?? []).map(text), who = head.indexOf("Discord ID"), at = cols.map((c) => head.indexOf(c));
      if (who < 0 || at.includes(-1)) throw new UserError(`The ${tab} tab's headings have changed, so names can't be checked. Let a Clash admin know.`, 500);
      for (const r of tabs[n].slice(1)) if (text(r[who]) === id) for (const i of at) if (text(r[i])) played.add(nameKey(r[i]));
    });
    return { players: this.parse("player", list).rows.map((r) => r.rec).filter((r) => r["Discord ID"]), played };
  }
  async findPlayer(id: string): Promise<Rec | null> {
    const [v] = await this.ranges([SPECS.player.range]);
    return this.parse("player", v).rows.find((r) => r.rec["Discord ID"] === id)?.rec ?? null;
  }

  // before = what the admin saw, after = what it should become. null before = add, null after = remove.
  async change(kind: string, before: Rec | null, after: Rec | null) {
    const spec = SPECS[kind];
    const isEvent = kind === "event";
    const [values, dayValues] = await this.ranges(isEvent ? [spec.range, DAYS.range] : [spec.range]);
    const { at, rows } = this.parse(kind, values);
    const days = isEvent ? this.parseDays(dayValues) : [];
    const withKey = (k: string) => rows.filter((r) => r.rec[spec.key] === k);
    const data: { range: string; values: any[][] }[] = [];
    const put = (row: number, col: string, v: any) => data.push({ range: `${spec.tab}!${colLetter(at[col])}${row}`, values: [[v]] });

    let row: number;
    if (before) {
      const hits = withKey(before[spec.key]);
      if (!hits.length) throw new UserError(`That ${spec.label} isn't in the sheet any more. Reload and try again.`, 409);
      if (hits.length > 1) throw new UserError(`The sheet has more than one ${spec.label} with the same ${spec.key} (${before[spec.key]}). Fix that in the sheet first.`, 409);
      row = hits[0].row;
      const now: Rec = { ...hits[0].rec };
      if (isEvent) now.Dates = ModSheet.datesOf(days, now.Event);
      const moved = [...spec.cols, ...(isEvent ? ["Dates"] : [])].filter((c) => !same(now[c], before[c]));
      if (moved.length) throw new UserError(`Someone changed this in the sheet since you opened it (${moved.join(", ")}). Reload to see the latest, then try again.`, 409);
    } else {
      // The first row with none of our columns filled in.
      const used = new Set(rows.filter((r) => spec.cols.some((c) => r.rec[c] !== "" && r.rec[c] !== false)).map((r) => r.row));
      row = 2; while (used.has(row)) row++;
      if (row > spec.maxRow) throw new UserError(`The ${spec.tab} tab is full (row ${spec.maxRow}). Its formulas need extending before another can be added.`, 409);
    }
    if (after) {
      const clash = withKey(after[spec.key]).some((r) => r.row !== row) || (isEvent && rows.some((r) => r.row !== row && r.rec.Event === after.Event));
      if (clash) throw new UserError(`There's already ${/^[aeiou]/.test(spec.label) ? "an" : "a"} ${spec.label} with that name or code.`, 409);
      if (kind === "inductee" && after["Discord ID"] && rows.some((r) => r.row !== row && r.rec["Discord ID"] === after["Discord ID"])) throw new UserError("That player is already in the Hall of Fame.", 409);
    }
    for (const c of spec.cols) {
      const v = after ? after[c] : spec.bools?.includes(c) ? false : "";
      if (!before || !same(before[c], v)) put(row, c, v);
    }
    if (isEvent) {
      const event = (after ?? before)!.Event;
      const want: string[] = after?.Dates ?? [];
      const have = new Set<string>();
      const open: number[] = []; // rows that can take a date: this event's own first, then blank ones
      for (const d of days.filter((d) => d.event === event)) {
        if (d.date && want.includes(d.date) && !have.has(d.date)) have.add(d.date);
        else if (d.date) { open.push(d.row); data.push({ range: `'Event Days'!B${d.row}`, values: [[""]] }); }
        else if (d.noDate) open.push(d.row);
      }
      const blank = days.filter((d) => d.blank).map((d) => d.row);
      for (let r = days.length + 2; r <= DAYS.maxRow; r++) blank.push(r);
      open.push(...blank);
      for (const iso of want.filter((d) => !have.has(d))) {
        const r = open.shift();
        if (!r) throw new UserError("The Event Days tab is full.", 409);
        const clear = data.findIndex((x) => x.range === `'Event Days'!B${r}`);
        if (clear >= 0) data.splice(clear, 1);
        data.push({ range: `'Event Days'!A${r}:B${r}`, values: [[event, toSerial(iso)]] });
      }
    }
    await this.write(data);
    return data.length;
  }
}
