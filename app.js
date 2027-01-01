/* Clash Classic site logic. Reads the public Google Sheet and renders the pages.
   Pages: #/  #/leaderboards/<game>/<event>  #/players  #/player/<discordId>
          #/events  #/event/<code>  #/admin (see admin.js)                      */
(function () {
  "use strict";
  const CFG = window.CLASH_CONFIG || {};
  const app = document.getElementById("app");
  const TABS = ["Events", "Players", "PlayerRecords", "Rosters", "Colors", "Stats", "LeaderboardConfig", "Records"];

  // ---------- helpers ----------
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const num = (v) => {
    if (v == null || v === "") return NaN;
    const s = String(v).replace(/,/g, "").trim();
    if (s.endsWith("%")) return parseFloat(s) / 100;
    return parseFloat(s);
  };
  const isTrue = (v) => String(v).trim().toUpperCase() === "TRUE";
  const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  const splitList = (s) => String(s || "").split(",").map((x) => x.trim()).filter(Boolean);

  // "Mar 20, 2027, Mar 21, 2027" -> "Mar 20-21, 2027"
  // "Oct 3, 2026, Oct 4, 2026, Oct 10, 2026, Oct 11, 2026" -> "Oct 3-4 & 10-11, 2026"
  // Anything that isn't a list of dates (like "No dates yet") is shown as written.
  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  function formatDates(text) {
    const raw = String(text || "").trim();
    const found = [...raw.matchAll(/([A-Za-z]{3})[a-z]*\.? (\d{1,2}), (\d{4})/g)];
    if (!found.length || found.map((m) => m[0]).join(", ") !== raw.replace(/\s+/g, " ")) return raw;
    const days = found.map((m) => new Date(Date.UTC(+m[3], MONTHS.indexOf(m[1][0].toUpperCase() + m[1].slice(1, 3).toLowerCase()), +m[2])));
    if (days.some((d) => isNaN(d))) return raw;
    days.sort((a, b) => a - b);
    // Group back-to-back days into runs.
    const runs = [];
    days.forEach((d) => {
      const last = runs[runs.length - 1];
      if (last && d - last.end === 86400000) last.end = d;
      else if (!last || d - last.end > 0) runs.push({ start: d, end: d });
    });
    const mon = (d) => MONTHS[d.getUTCMonth()];
    const byYear = new Map();
    runs.forEach((r, i) => {
      const y = r.end.getUTCFullYear();
      // A run across New Year needs both years: "Dec 31, 2026-Jan 1, 2027".
      const key = r.start.getUTCFullYear() === y ? y : `span${i}`;
      if (!byYear.has(key)) byYear.set(key, []);
      byYear.get(key).push(r);
    });
    return [...byYear.entries()].map(([year, list]) => {
      if (typeof year === "string") {
        const r = list[0];
        return `${mon(r.start)} ${r.start.getUTCDate()}, ${r.start.getUTCFullYear()}-${mon(r.end)} ${r.end.getUTCDate()}, ${r.end.getUTCFullYear()}`;
      }
      let prevMonth = null;
      const parts = list.map((r) => {
        const sm = mon(r.start), em = mon(r.end);
        let s = (sm === prevMonth ? "" : sm + " ") + r.start.getUTCDate();
        if (r.end > r.start) s += "-" + (em === sm ? "" : em + " ") + r.end.getUTCDate();
        prevMonth = em;
        return s;
      });
      const joined = parts.length === 2 ? parts.join(" & ") : parts.join(", ");
      return `${joined}, ${year}`;
    }).join("; ");
  }
  const normGame = (g) => {
    const s = String(g).toLowerCase();
    if (s.includes("valorant")) return "Valorant";
    if (s.includes("rivals")) return "Marvel Rivals";
    if (s.includes("league")) return "League Of Legends";
    if (s.includes("overwatch")) return "OverWatch";
    return String(g).trim();
  };
  const gameVar = (g) => {
    const n = normGame(g);
    return { "Valorant": "--game-valorant", "Marvel Rivals": "--game-rivals", "League Of Legends": "--game-league", "OverWatch": "--game-overwatch" }[n] || "--game-other";
  };
  const gameChip = (g) => `<span class="chip" style="--chip: var(${gameVar(g)})">${esc(normGame(g) === "OverWatch" ? "Overwatch" : normGame(g))}</span>`;
  const statusChip = (s) => {
    const k = String(s || "").toLowerCase();
    const cls = k.includes("finish") ? "status-finished" : /upcoming|registration/.test(k) ? "status-upcoming" : k.includes("cancel") ? "status-canceled" : "";
    return `<span class="chip ${cls}">${esc(s || "TBA")}</span>`;
  };

  function parseCSV(text) {
    const rows = []; let row = []; let f = ""; let q = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (q) {
        if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; }
        else f += c;
      } else if (c === '"') q = true;
      else if (c === ",") { row.push(f); f = ""; }
      else if (c === "\n") { row.push(f); rows.push(row); row = []; f = ""; }
      else if (c !== "\r") f += c;
    }
    if (f !== "" || row.length) { row.push(f); rows.push(row); }
    return rows;
  }

  async function fetchTab(tab) {
    const url = `https://docs.google.com/spreadsheets/d/${CFG.sheetId}/gviz/tq?tqx=out:csv&headers=1&sheet=${encodeURIComponent(tab)}`;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Couldn't read the "${tab}" tab (HTTP ${res.status}).`);
    const text = await res.text();
    if (text.trim().startsWith("<")) throw new Error(`The "${tab}" tab isn't public. Share the public data sheet as "Anyone with the link can view".`);
    return parseCSV(text);
  }
  const toObjects = (rows) => {
    const [head, ...body] = rows;
    return body.filter((r) => r.some((c) => c !== "")).map((r) => Object.fromEntries(head.map((h, i) => [h.trim(), (r[i] ?? "").trim()])));
  };

  // ---------- pictures and social links ----------
  // A picture can be a Google Drive share link, any https image link, or a file name in the given assets folder.
  function pictureUrl(text, folder) {
    const t = (text || "").trim();
    if (!t) return "";
    const drive = /^https:\/\/drive\.google\.com\//i.test(t) && (t.match(/\/d\/([\w-]+)/) || t.match(/[?&]id=([\w-]+)/));
    if (drive) return `https://lh3.googleusercontent.com/d/${drive[1]}=w400`;
    if (/^https:\/\//i.test(t)) return t;
    return /^[\w .-]+$/.test(t) ? `assets/${folder}/${encodeURIComponent(t)}` : "";
  }
  // Round picture with the person's first initial behind it, which shows when there's no picture.
  function photo(name, picture, folder) {
    const src = pictureUrl(picture, folder);
    return `<div class="photo"><span aria-hidden="true">${esc(([...String(name)][0] || "").toUpperCase())}</span>${src ? `<img src="${esc(src)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : ""}</div>`;
  }
  const SOCIAL_SITES = { "twitch.tv": "Twitch", "youtube.com": "YouTube", "youtu.be": "YouTube", "x.com": "X", "twitter.com": "X", "tiktok.com": "TikTok", "instagram.com": "Instagram", "bsky.app": "Bluesky", "discord.gg": "Discord", "discord.com": "Discord", "facebook.com": "Facebook", "threads.net": "Threads", "threads.com": "Threads", "kick.com": "Kick", "linktr.ee": "Linktree", "github.com": "GitHub", "ko-fi.com": "Ko-fi" };
  // Site icons (from simpleicons.org). A site without one here shows its name instead.
  const ICONS = {
    Discord: "M20.317 4.3698a19.7913 19.7913 0 00-4.8851-1.5152.0741.0741 0 00-.0785.0371c-.211.3753-.4447.8648-.6083 1.2495-1.8447-.2762-3.68-.2762-5.4868 0-.1636-.3933-.4058-.8742-.6177-1.2495a.077.077 0 00-.0785-.037 19.7363 19.7363 0 00-4.8852 1.515.0699.0699 0 00-.0321.0277C.5334 9.0458-.319 13.5799.0992 18.0578a.0824.0824 0 00.0312.0561c2.0528 1.5076 4.0413 2.4228 5.9929 3.0294a.0777.0777 0 00.0842-.0276c.4616-.6304.8731-1.2952 1.226-1.9942a.076.076 0 00-.0416-.1057c-.6528-.2476-1.2743-.5495-1.8722-.8923a.077.077 0 01-.0076-.1277c.1258-.0943.2517-.1923.3718-.2914a.0743.0743 0 01.0776-.0105c3.9278 1.7933 8.18 1.7933 12.0614 0a.0739.0739 0 01.0785.0095c.1202.099.246.1981.3728.2924a.077.077 0 01-.0066.1276 12.2986 12.2986 0 01-1.873.8914.0766.0766 0 00-.0407.1067c.3604.698.7719 1.3628 1.225 1.9932a.076.076 0 00.0842.0286c1.961-.6067 3.9495-1.5219 6.0023-3.0294a.077.077 0 00.0313-.0552c.5004-5.177-.8382-9.6739-3.5485-13.6604a.061.061 0 00-.0312-.0286zM8.02 15.3312c-1.1825 0-2.1569-1.0857-2.1569-2.419 0-1.3332.9555-2.4189 2.157-2.4189 1.2108 0 2.1757 1.0952 2.1568 2.419 0 1.3332-.9555 2.4189-2.1569 2.4189zm7.9748 0c-1.1825 0-2.1569-1.0857-2.1569-2.419 0-1.3332.9554-2.4189 2.1569-2.4189 1.2108 0 2.1757 1.0952 2.1568 2.419 0 1.3332-.946 2.4189-2.1568 2.4189Z",
    Twitch: "M11.571 4.714h1.715v5.143H11.57zm4.715 0H18v5.143h-1.714zM6 0L1.714 4.286v15.428h5.143V24l4.286-4.286h3.428L22.286 12V0zm14.571 11.143l-3.428 3.428h-3.429l-3 3v-3H6.857V1.714h13.714Z",
    YouTube: "M23.498 6.186a3.016 3.016 0 0 0-2.122-2.136C19.505 3.545 12 3.545 12 3.545s-7.505 0-9.377.505A3.017 3.017 0 0 0 .502 6.186C0 8.07 0 12 0 12s0 3.93.502 5.814a3.016 3.016 0 0 0 2.122 2.136c1.871.505 9.376.505 9.376.505s7.505 0 9.377-.505a3.015 3.015 0 0 0 2.122-2.136C24 15.93 24 12 24 12s0-3.93-.502-5.814zM9.545 15.568V8.432L15.818 12l-6.273 3.568z",
    X: "M18.901 1.153h3.68l-8.04 9.19L24 22.846h-7.406l-5.8-7.584-6.638 7.584H.474l8.6-9.83L0 1.154h7.594l5.243 6.932ZM17.61 20.644h2.039L6.486 3.24H4.298Z",
    TikTok: "M12.525.02c1.31-.02 2.61-.01 3.91-.02.08 1.53.63 3.09 1.75 4.17 1.12 1.11 2.7 1.62 4.24 1.79v4.03c-1.44-.05-2.89-.35-4.2-.97-.57-.26-1.1-.59-1.62-.93-.01 2.92.01 5.84-.02 8.75-.08 1.4-.54 2.79-1.35 3.94-1.31 1.92-3.58 3.17-5.91 3.21-1.43.08-2.86-.31-4.08-1.03-2.02-1.19-3.44-3.37-3.65-5.71-.02-.5-.03-1-.01-1.49.18-1.9 1.12-3.72 2.58-4.96 1.66-1.44 3.98-2.13 6.15-1.72.02 1.48-.04 2.96-.04 4.44-.99-.32-2.15-.23-3.02.37-.63.41-1.11 1.04-1.36 1.75-.21.51-.15 1.07-.14 1.61.24 1.64 1.82 3.02 3.5 2.87 1.12-.01 2.19-.66 2.77-1.61.19-.33.4-.67.41-1.06.1-1.79.06-3.57.07-5.36.01-4.03-.01-8.05.02-12.07z",
    Instagram: "M7.0301.084c-1.2768.0602-2.1487.264-2.911.5634-.7888.3075-1.4575.72-2.1228 1.3877-.6652.6677-1.075 1.3368-1.3802 2.127-.2954.7638-.4956 1.6365-.552 2.914-.0564 1.2775-.0689 1.6882-.0626 4.947.0062 3.2586.0206 3.6671.0825 4.9473.061 1.2765.264 2.1482.5635 2.9107.308.7889.72 1.4573 1.388 2.1228.6679.6655 1.3365 1.0743 2.1285 1.38.7632.295 1.6361.4961 2.9134.552 1.2773.056 1.6884.069 4.9462.0627 3.2578-.0062 3.668-.0207 4.9478-.0814 1.28-.0607 2.147-.2652 2.9098-.5633.7889-.3086 1.4578-.72 2.1228-1.3881.665-.6682 1.0745-1.3378 1.3795-2.1284.2957-.7632.4966-1.636.552-2.9124.056-1.2809.0692-1.6898.063-4.948-.0063-3.2583-.021-3.6668-.0817-4.9465-.0607-1.2797-.264-2.1487-.5633-2.9117-.3084-.7889-.72-1.4568-1.3876-2.1228C21.2982 1.33 20.628.9208 19.8378.6165 19.074.321 18.2017.1197 16.9244.0645 15.6471.0093 15.236-.005 11.977.0014 8.718.0076 8.31.0215 7.0301.0839m.1402 21.6932c-1.17-.0509-1.8053-.2453-2.2287-.408-.5606-.216-.96-.4771-1.3819-.895-.422-.4178-.6811-.8186-.9-1.378-.1644-.4234-.3624-1.058-.4171-2.228-.0595-1.2645-.072-1.6442-.079-4.848-.007-3.2037.0053-3.583.0607-4.848.05-1.169.2456-1.805.408-2.2282.216-.5613.4762-.96.895-1.3816.4188-.4217.8184-.6814 1.3783-.9003.423-.1651 1.0575-.3614 2.227-.4171 1.2655-.06 1.6447-.072 4.848-.079 3.2033-.007 3.5835.005 4.8495.0608 1.169.0508 1.8053.2445 2.228.408.5608.216.96.4754 1.3816.895.4217.4194.6816.8176.9005 1.3787.1653.4217.3617 1.056.4169 2.2263.0602 1.2655.0739 1.645.0796 4.848.0058 3.203-.0055 3.5834-.061 4.848-.051 1.17-.245 1.8055-.408 2.2294-.216.5604-.4763.96-.8954 1.3814-.419.4215-.8181.6811-1.3783.9-.4224.1649-1.0577.3617-2.2262.4174-1.2656.0595-1.6448.072-4.8493.079-3.2045.007-3.5825-.006-4.848-.0608M16.953 5.5864A1.44 1.44 0 1 0 18.39 4.144a1.44 1.44 0 0 0-1.437 1.4424M5.8385 12.012c.0067 3.4032 2.7706 6.1557 6.173 6.1493 3.4026-.0065 6.157-2.7701 6.1506-6.1733-.0065-3.4032-2.771-6.1565-6.174-6.1498-3.403.0067-6.156 2.771-6.1496 6.1738M8 12.0077a4 4 0 1 1 4.008 3.9921A3.9996 3.9996 0 0 1 8 12.0077",
    Bluesky: "M12 10.8c-1.087-2.114-4.046-6.053-6.798-7.995C2.566.944 1.561 1.266.902 1.565.139 1.908 0 3.08 0 3.768c0 .69.378 5.65.624 6.479.815 2.736 3.713 3.66 6.383 3.364.136-.02.275-.039.415-.056-.138.022-.276.04-.415.056-3.912.58-7.387 2.005-2.83 7.078 5.013 5.19 6.87-1.113 7.823-4.308.953 3.195 2.05 9.271 7.733 4.308 4.267-4.308 1.172-6.498-2.74-7.078a8.741 8.741 0 0 1-.415-.056c.14.017.279.036.415.056 2.67.297 5.568-.628 6.383-3.364.246-.828.624-5.79.624-6.478 0-.69-.139-1.861-.902-2.206-.659-.298-1.664-.62-4.3 1.24C16.046 4.748 13.087 8.687 12 10.8Z",
    Facebook: "M9.101 23.691v-7.98H6.627v-3.667h2.474v-1.58c0-4.085 1.848-5.978 5.858-5.978.401 0 .955.042 1.468.103a8.68 8.68 0 0 1 1.141.195v3.325a8.623 8.623 0 0 0-.653-.036 26.805 26.805 0 0 0-.733-.009c-.707 0-1.259.096-1.675.309a1.686 1.686 0 0 0-.679.622c-.258.42-.374.995-.374 1.752v1.297h3.919l-.386 2.103-.287 1.564h-3.246v8.245C19.396 23.238 24 18.179 24 12.044c0-6.627-5.373-12-12-12s-12 5.373-12 12c0 5.628 3.874 10.35 9.101 11.647Z",
    Threads: "M12.186 24h-.007c-3.581-.024-6.334-1.205-8.184-3.509C2.35 18.44 1.5 15.586 1.472 12.01v-.017c.03-3.579.879-6.43 2.525-8.482C5.845 1.205 8.6.024 12.18 0h.014c2.746.02 5.043.725 6.826 2.098 1.677 1.29 2.858 3.13 3.509 5.467l-2.04.569c-1.104-3.96-3.898-5.984-8.304-6.015-2.91.022-5.11.936-6.54 2.717C4.307 6.504 3.616 8.914 3.589 12c.027 3.086.718 5.496 2.057 7.164 1.43 1.783 3.631 2.698 6.54 2.717 2.623-.02 4.358-.631 5.8-2.045 1.647-1.613 1.618-3.593 1.09-4.798-.31-.71-.873-1.3-1.634-1.75-.192 1.352-.622 2.446-1.284 3.272-.886 1.102-2.14 1.704-3.73 1.79-1.202.065-2.361-.218-3.259-.801-1.063-.689-1.685-1.74-1.752-2.964-.065-1.19.408-2.285 1.33-3.082.88-.76 2.119-1.207 3.583-1.291a13.853 13.853 0 0 1 3.02.142c-.126-.742-.375-1.332-.75-1.757-.513-.586-1.308-.883-2.359-.89h-.029c-.844 0-1.992.232-2.721 1.32L7.734 7.847c.98-1.454 2.568-2.256 4.478-2.256h.044c3.194.02 5.097 1.975 5.287 5.388.108.046.216.094.321.142 1.49.7 2.58 1.761 3.154 3.07.797 1.82.871 4.79-1.548 7.158-1.85 1.81-4.094 2.628-7.277 2.65Zm1.003-11.69c-.242 0-.487.007-.739.021-1.836.103-2.98.946-2.916 2.143.067 1.256 1.452 1.839 2.784 1.767 1.224-.065 2.818-.543 3.086-3.71a10.5 10.5 0 0 0-2.215-.221z",
    Kick: "M1.333 0h8v5.333H12V2.667h2.667V0h8v8H20v2.667h-2.667v2.666H20V16h2.667v8h-8v-2.667H12v-2.666H9.333V24h-8Z",
    Linktree: "m13.73635 5.85251 4.00467-4.11665 2.3248 2.3808-4.20064 4.00466h5.9085v3.30473h-5.9365l4.22865 4.10766-2.3248 2.3338L12.0005 12.099l-5.74052 5.76852-2.3248-2.3248 4.22864-4.10766h-5.9375V8.12132h5.9085L3.93417 4.11666l2.3248-2.3808 4.00468 4.11665V0h3.4727zm-3.4727 10.30614h3.4727V24h-3.4727z",
    GitHub: "M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12",
    "Ko-fi": "M11.351 2.715c-2.7 0-4.986.025-6.83.26C2.078 3.285 0 5.154 0 8.61c0 3.506.182 6.13 1.585 8.493 1.584 2.701 4.233 4.182 7.662 4.182h.83c4.209 0 6.494-2.234 7.637-4a9.5 9.5 0 0 0 1.091-2.338C21.792 14.688 24 12.22 24 9.208v-.415c0-3.247-2.13-5.507-5.792-5.87-1.558-.156-2.65-.208-6.857-.208m0 1.947c4.208 0 5.09.052 6.571.182 2.624.311 4.13 1.584 4.13 4v.39c0 2.156-1.792 3.844-3.87 3.844h-.935l-.156.649c-.208 1.013-.597 1.818-1.039 2.546-.909 1.428-2.545 3.064-5.922 3.064h-.805c-2.571 0-4.831-.883-6.078-3.195-1.09-2-1.298-4.155-1.298-7.506 0-2.181.857-3.402 3.012-3.714 1.533-.233 3.559-.26 6.39-.26m6.547 2.287c-.416 0-.65.234-.65.546v2.935c0 .311.234.545.65.545 1.324 0 2.051-.754 2.051-2s-.727-2.026-2.052-2.026m-10.39.182c-1.818 0-3.013 1.48-3.013 3.142 0 1.533.858 2.857 1.949 3.897.727.701 1.87 1.429 2.649 1.896a1.47 1.47 0 0 0 1.507 0c.78-.467 1.922-1.195 2.623-1.896 1.117-1.039 1.974-2.364 1.974-3.897 0-1.662-1.247-3.142-3.039-3.142-1.065 0-1.792.545-2.338 1.298-.493-.753-1.246-1.298-2.312-1.298",
  };
  const icon = (site) => `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="${ICONS[site]}"/></svg>`;
  const loginButton = (cls, more = "") => `<button class="${cls}" type="button" data-action="login" title="Login with Discord">${icon("Discord")}Login${more}</button>`;
  // Links become icon buttons; anything else is shown as plain text.
  function socialLinks(items) {
    return items.map((x) => String(x).trim()).filter(Boolean).map((item) => {
      const bare = /^(www\.)?[a-z0-9-]+(\.[a-z]{2,})+\/\S+$/i.test(item);
      if (/^https?:\/\/\S+$/i.test(item) || bare) {
        try {
          const url = new URL(bare ? `https://${item}` : item);
          const host = url.hostname.toLowerCase().replace(/^(www|m)\./, "");
          const site = SOCIAL_SITES[host];
          const attrs = `href="${esc(url.href)}" target="_blank" rel="noopener noreferrer"`;
          return ICONS[site] ? `<a class="social-icon" ${attrs} aria-label="${site}" title="${site}">${icon(site)}</a>` : `<a ${attrs}>${esc(site || host)}</a>`;
        } catch (e) { /* not a real link: show the text */ }
      }
      return `<span>${esc(item)}</span>`;
    }).join("");
  }
  const clashSocials = socialLinks(CFG.socials || []);

  // ---------- data model ----------
  let M = null;
  let currentLbGame = "";

  // ---------- Discord login (Supabase) ----------
  const sb = window.supabase && CFG.supabaseUrl && CFG.supabaseKey
    ? window.supabase.createClient(CFG.supabaseUrl, CFG.supabaseKey, { auth: { flowType: "pkce", detectSessionInUrl: true, persistSession: true } })
    : null;
  let me = null; // { id, name, username } of the logged-in Discord user
  let isAdmin = false; // only shows or hides the Admin link; the server checks every change

  function readUser(user) {
    if (!user) return null;
    const ident = (user.identities || []).find((i) => i.provider === "discord");
    const idata = (ident && ident.identity_data) || {};
    const md = user.user_metadata || {};
    const id = idata.provider_id || idata.sub || md.provider_id || md.sub || "";
    const username = String(md.name || idata.name || "").replace(/#0$/, "");
    const name = (md.custom_claims && md.custom_claims.global_name) || md.full_name || username || "Player";
    return id ? { id: String(id), name, username } : null;
  }

  async function login() {
    if (!sb) return;
    try { sessionStorage.setItem("clash-return", location.hash || "#/"); } catch (e) { /* storage blocked */ }
    const { error } = await sb.auth.signInWithOAuth({ provider: "discord", options: { redirectTo: location.origin + location.pathname } });
    if (error) alertBox(`Couldn't start Discord login: ${error.message}`);
  }
  async function logout() {
    if (sb) await sb.auth.signOut();
    me = null; isAdmin = false; if (window.ClashAdmin) window.ClashAdmin.reset(); renderAuth(); route();
  }
  function alertBox(msg) {
    const div = document.createElement("div");
    div.className = "error"; div.textContent = msg;
    app.prepend(div);
  }

  function renderAuth() {
    const slot = document.getElementById("nav-auth");
    if (!slot) return;
    if (!sb) { slot.innerHTML = ""; return; }
    slot.innerHTML = me
      ? `${isAdmin ? '<a href="#/admin" data-nav="admin">Admin</a>' : ""}<a href="#/me" data-nav="me">My profile</a><button class="nav-logout" type="button" data-action="logout">Log out</button>`
      : loginButton("nav-login");
  }

  document.addEventListener("click", (ev) => {
    const btn = ev.target.closest("[data-action]");
    if (!btn) return;
    if (btn.dataset.action === "login") { ev.preventDefault(); login(); }
    if (btn.dataset.action === "logout") { ev.preventDefault(); logout(); }
  });

  // ---------- event sign-ups ----------
  const isPastEvent = (e) => e.canceled || !!e.winner || /finish|cancel/i.test(e.status);
  function nextEvent() {
    const future = M.events.filter((e) => !isPastEvent(e));
    return future.find((e) => /upcoming|registration/i.test(e.status)) || future[0] || null;
  }
  // The event's Tally link with hidden fields filled in, so each response carries the event and Discord ID.
  function signupLink(e, withUser) {
    try {
      const u = new URL(e.signupUrl);
      u.searchParams.set("event", e.code);
      if (withUser && me) { u.searchParams.set("discord_id", me.id); u.searchParams.set("discord_username", me.username); }
      return u.toString();
    } catch (err) { return e.signupUrl; }
  }
  function signupBlock(e) {
    if (!e || !e.signupUrl) return "";
    let main;
    if (me) main = `<a class="btn btn-primary" href="${esc(signupLink(e, true))}" target="_blank" rel="noopener" data-signup-btn="${esc(e.code)}">Sign up for ${esc(e.name)}</a>`;
    else if (sb) main = loginButton("btn btn-primary btn-discord", " to sign up");
    else main = `<a class="btn btn-primary" href="${esc(signupLink(e, false))}" target="_blank" rel="noopener">Sign up for ${esc(e.name)}</a>`;
    const alt = !me && sb ? `<a class="signup-alt" href="${esc(signupLink(e, false))}" target="_blank" rel="noopener">or sign up without logging in</a>` : "";
    return `<div class="signup">${main}${alt}<span class="signup-count" data-count="${esc(e.code)}"></span></div>`;
  }
  // Fill in sign-up counts and "already signed up" states after a page renders.
  async function fillSignupInfo() {
    if (!sb) return;
    for (const el of app.querySelectorAll("[data-count]")) {
      const { data, error } = await sb.rpc("signup_count", { p_event: el.dataset.count });
      if (error || typeof data !== "number") continue;
      el.textContent = data === 0 ? "Be the first to sign up" : `${data} ${data === 1 ? "player" : "players"} signed up`;
    }
    if (!me) return;
    for (const btn of app.querySelectorAll("[data-signup-btn]")) {
      const { data } = await sb.rpc("is_signed_up", { p_event: btn.dataset.signupBtn });
      if (data === true) { btn.textContent = "You're signed up (edit your answers)"; btn.classList.remove("btn-primary"); }
    }
  }
  function readStaff(rows) {
    const head = (rows[0] || []).map((h) => h.trim());
    // Google sends back a different tab when "Staff" doesn't exist, so check the headings first.
    if (!["Name", "Role", "Picture", "Socials"].every((h) => head.includes(h))) return [];
    return toObjects(rows).filter((s) => s.Name && !s.Name.startsWith("#")).map((s) => ({ name: s.Name, role: s.Role, picture: s.Picture, socials: s.Socials, bio: s.Bio || "" }));
  }
  async function load() {
    // The Staff tab is optional: if it's missing or can't be read, the rest of the site still works.
    const staffTab = fetchTab("Staff").catch(() => []);
    const raw = Object.fromEntries(await Promise.all(TABS.map(async (t) => [t, await fetchTab(t)])));
    const m = {};
    m.staff = readStaff(await staffTab);

    m.events = toObjects(raw.Events).map((e, i) => ({
      order: i, code: e.Code, name: e.Event, games: splitList(e.Game).map(normGame), dates: formatDates(e.Dates),
      status: e.Status, winner: e["Winning Team"], notes: e.Notes, canceled: isTrue(e.Canceled),
      runnerUp: e["Runner Up"] || "", third: e["Third Place"] || "", signupUrl: /^https:\/\//i.test(e["Sign Up Link"] || "") ? e["Sign Up Link"] : "",
    }));
    // 1 = champions, 2 = runner up, 3 = third place, 0 = no placement.
    m.placement = (eventName, team) => {
      const e = m.eventByName.get(eventName);
      if (!e || !team) return 0;
      return team === e.winner ? 1 : team === e.runnerUp ? 2 : team === e.third ? 3 : 0;
    };
    m.eventByName = new Map(m.events.map((e) => [e.name, e]));
    m.eventOrder = (name) => (m.eventByName.get(name) || { order: 999 }).order;

    m.players = new Map();
    toObjects(raw.Players).forEach((p) => m.players.set(p["Discord ID"], {
      id: p["Discord ID"], name: p["Display Name"] || p["Discord ID"], socials: p.Socials, picture: p.Picture || "",
      aliases: p["Other Names Used"], appearances: num(p["Events Played"]) || 0, wins: 0, eventsWon: [], eventsPlayed: [],
    }));
    toObjects(raw.PlayerRecords).forEach((r) => {
      const p = m.players.get(r["Discord ID"]); if (!p) return;
      p.appearances = num(r.Appearances) || p.appearances;
      p.wins = num(r.Wins) || 0;
      p.eventsPlayed = splitList(r["Events Played"]);
      p.eventsWon = splitList(r["Events Won"]);
    });

    m.rosters = toObjects(raw.Rosters).map((r) => ({
      // A roster cell can list several games, e.g. "Valorant, Marvel Rivals, OverWatch".
      event: r.Event, game: normGame(r.Game), games: splitList(r.Game).map(normGame), team: r.Team, name: r.Name, id: r["Discord ID"], sub: isTrue(r.Sub),
    }));
    m.subs = new Set(m.rosters.filter((r) => r.sub).map((r) => `${r.event}|${r.id}`));

    m.colors = new Map();
    toObjects(raw.Colors).forEach((c) => m.colors.set(`${c.Event}|${c.Team}`, c.Hex));
    m.teamColor = (event, team) => m.colors.get(`${event}|${team}`) || "";

    // Stats keep their original column positions so LeaderboardConfig's column numbers line up.
    const [statHead, ...statBody] = raw.Stats;
    m.statHead = statHead || [];
    m.stats = statBody.filter((r) => r[0]).map((r) => ({
      event: r[0], game: normGame(r[1]), team: r[2], ign: r[3], id: r[4], maps: num(r[5]) || 0, cells: r,
      sub: false,
    }));
    m.stats.forEach((s) => { s.sub = m.subs.has(`${s.event}|${s.id}`); });

    m.lbConfig = toObjects(raw.LeaderboardConfig).filter((c) => c.Game && c.Category).map((c) => ({
      game: normGame(c.Game), category: c.Category, col: parseInt(c["Stats Column"], 10), lowest: /low/i.test(c.Order), perRound: isTrue(c["Per Round"]),
    }));

    m.records = toObjects(raw.Records).map((r) => ({
      event: r.Event, game: normGame(r.Game), type: r.Type, category: r.Category, rank: num(r.Rank), id: r["Discord ID"], player: r.Player, value: r.Value,
    }));

    m.name = (id, fallback) => (m.players.get(id) || {}).name || fallback || id;
    m.games = [...new Set(m.lbConfig.map((c) => c.game))];
    return m;
  }

  // Team colour dot; teams with no colour in the sheet get a neutral dot so rows still line up.
  function teamDot(event, team) {
    const c = M.teamColor(event, team);
    return `<span class="team-dot"${c ? ` style="--team:${esc(c)}"` : ""}></span>`;
  }

  // Event and team pictures, listed in assets/art.js. No picture = "" (the page falls back to text and dots).
  const ART = window.CLASH_ART || {};
  const ART_VERSION = ((document.querySelector('script[src*="app.js"]') || {}).src || "").split("?")[1] || "";
  const artUrl = (file) => /^https:/.test(file) ? file : `assets/${file}${ART_VERSION ? "?" + ART_VERSION : ""}`;
  // Pictures uploaded from the Admin page take the place of the built-in ones.
  const BUILT_IN = { events: { ...ART.events }, teams: Object.fromEntries(Object.entries(ART.teams || {}).map(([k, v]) => [k, { ...v }])) };
  const teamKey = (list, team) => Object.keys(list || {}).find((k) => slug(k) === slug(team));
  function builtInArt(code, team) {
    const list = BUILT_IN.teams[code] || {};
    const file = team ? list[teamKey(list, team)] : BUILT_IN.events[code];
    return file ? artUrl(file) : "";
  }
  function setArt(code, team, url) {
    ART.events = ART.events || {}; ART.teams = ART.teams || {};
    const list = team ? (ART.teams[code] = ART.teams[code] || {}) : ART.events;
    const key = team ? teamKey(list, team) || team : code;
    const was = team ? (BUILT_IN.teams[code] || {})[key] : BUILT_IN.events[code];
    if (url || was) list[key] = url || was; else delete list[key];
  }
  // The big picture on the home page. One uploaded from the Admin page is kept under this name, which no event code can have.
  const HOME = "#home";
  function splash() {
    const up = (ART.events || {})[HOME];
    const pic = up ? `src="${esc(up)}"` : 'src="assets/splash.webp" srcset="assets/splash-small.webp 1000w, assets/splash.webp 2000w" sizes="(max-width: 1212px) calc(100vw - 32px), 1180px"';
    return `<img class="splash${up ? " uploaded" : ""}" ${pic} alt="${esc(CFG.siteName || "Clash Classic")}">`;
  }
  // If this can't be reached in a few seconds, the built-in pictures are used.
  async function loadArt() {
    if (!sb) return;
    const ask = sb.from("site_art").select("event_code, team, url").then(({ data }) => (data || []).forEach((a) => setArt(a.event_code, a.team, a.url)));
    await Promise.race([ask, new Promise((r) => setTimeout(r, 4000))]).catch(() => {});
  }
  const codeOf = (event) => (M.eventByName.get(event) || {}).code;
  function teamArt(event, team) {
    const list = (ART.teams || {})[codeOf(event)] || {};
    const key = teamKey(list, team);
    return key ? artUrl(list[key]) : "";
  }
  function eventLogo(e) {
    const file = (ART.events || {})[e.code];
    return file ? `<img class="event-logo" src="${esc(artUrl(file))}" alt="">` : "";
  }
  // The home page glow, main button and link take their colour from the next event's logo (most vivid pixels count most).
  // No upcoming event or no logo: it stays the theme's accent colour.
  async function tintHome() {
    const next = nextEvent();
    const file = next && (ART.events || {})[next.code];
    if (!file) return;
    try {
      const img = new Image();
      img.crossOrigin = "anonymous";
      img.src = artUrl(file);
      await img.decode();
      const c = document.createElement("canvas");
      c.width = 60; c.height = 30;
      const ctx = c.getContext("2d");
      ctx.drawImage(img, 0, 0, 60, 30);
      const px = ctx.getImageData(0, 0, 60, 30).data;
      let r = 0, g = 0, b = 0, total = 0;
      for (let i = 0; i < px.length; i += 4) {
        const w = (px[i + 3] / 255) * (Math.max(px[i], px[i + 1], px[i + 2]) - Math.min(px[i], px[i + 1], px[i + 2])) ** 2;
        r += px[i] * w; g += px[i + 1] * w; b += px[i + 2] * w; total += w;
      }
      const hero = document.querySelector(".hero");
      if (!hero || !total) return;
      const rgb = [r, g, b].map((v) => Math.round(v / total));
      // Button text: white or dark, whichever is easier to read on this colour.
      const lightness = (c) => {
        const [lr, lg, lb] = c.map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
        return 0.2126 * lr + 0.7152 * lg + 0.0722 * lb;
      };
      hero.style.setProperty("--glow", `rgb(${rgb.join(" ")})`);
      hero.style.setProperty("--glow-ink", lightness(rgb) > 0.18 ? "var(--accent-ink)" : "#fff");
      // Links are thin text on the dark page, so they get a brighter version of the colour.
      let bright = rgb.map((v) => (v * 255) / Math.max(...rgb));
      while (lightness(bright) < 0.22) bright = bright.map((v) => v + (255 - v) * 0.05);
      const link = document.querySelector(".home-link");
      if (link) link.style.color = `rgb(${bright.map(Math.round).join(" ")})`;
    } catch (e) { /* picture didn't load: keep the default colour */ }
  }
  // Small mark beside a team name: its logo if there is one, otherwise the colour dot.
  function teamMark(event, team) {
    const src = teamArt(event, team);
    return src ? `<img class="team-mark" src="${esc(src)}" alt="">` : teamDot(event, team);
  }

  const PLACE_LABEL = { 1: "Champions", 2: "Runner-up", 3: "3rd place" };
  function placeChip(n, singular) {
    if (!n) return "";
    const label = n === 1 && singular ? "Champion" : PLACE_LABEL[n];
    return `<span class="chip place-${n}">${label}</span>`;
  }

  // ---------- leaderboard maths ----------
  const RATIO = /k\/d|acs|kda|avg|adr|%|kast|accuracy|dd/i;
  function isPercentCat(cat, head) { return /%|kast|accuracy/i.test(cat) || /%|kast|accuracy/i.test(head || ""); }
  function fmt(v, cat, head) {
    if (!isFinite(v)) return "–";
    if (isPercentCat(cat, head) && Math.abs(v) <= 1.5) return `${(v * 100).toFixed(0)}%`;
    if (Number.isInteger(v)) return v.toLocaleString();
    return Math.abs(v) >= 100 ? Math.round(v).toLocaleString() : v.toFixed(2);
  }

  /** Rank players for one category. event = event name or "all". */
  function leaderboard(cfg, event, limit) {
    const rows = M.stats.filter((s) => s.game === cfg.game && !s.sub && (event === "all" || s.event === event));
    const head = M.statHead[cfg.col - 1] || cfg.category;
    const ratio = !cfg.perRound && RATIO.test(cfg.category);
    const agg = new Map();
    rows.forEach((s) => {
      const v = num(s.cells[cfg.col - 1]);
      if (!isFinite(v)) return;
      const a = agg.get(s.id) || { id: s.id, ign: s.ign, sum: 0, wsum: 0, maps: 0, events: 0 };
      a.sum += v; a.wsum += v * (s.maps || 1); a.maps += s.maps || 1; a.events += 1;
      agg.set(s.id, a);
    });
    // All-time "lowest" stats (deaths) are compared per map so part-timers don't win by default.
    const perMapLowest = cfg.lowest && event === "all";
    const list = [...agg.values()].map((a) => {
      let value;
      if (cfg.perRound || perMapLowest) value = a.sum / a.maps;
      else if (ratio) value = a.wsum / a.maps;
      else value = a.sum;
      return { ...a, value };
    }).filter((a) => isFinite(a.value));
    list.sort((x, y) => (cfg.lowest ? x.value - y.value : y.value - x.value));
    const note = cfg.perRound || perMapLowest ? "per map" : ratio && event === "all" ? "career avg" : event === "all" ? "career total" : "";
    return { rows: list.slice(0, limit), note, head };
  }

  function eventsWithStats(game) {
    return [...new Set(M.stats.filter((s) => s.game === game).map((s) => s.event))].sort((a, b) => M.eventOrder(a) - M.eventOrder(b));
  }

  function lbCard(cfg, event, limit) {
    const { rows, note, head } = leaderboard(cfg, event, limit);
    const items = rows.length
      ? rows.map((r, i) => `<li><span class="rank">${i + 1}</span><span class="who"><a href="#/player/${encodeURIComponent(r.id)}">${esc(M.name(r.id, r.ign))}</a>${event === "all" ? `<span class="meta">${r.events} ev</span>` : ""}</span><span class="val">${fmt(r.value, cfg.category, head)}</span></li>`).join("")
      : `<li class="empty">No stats yet.</li>`;
    return `<div class="card lb"><h3>${esc(cfg.category)}${note ? `<small>${note}</small>` : ""}</h3><ol>${items}</ol></div>`;
  }

  // ---------- per-game stat lists (the same stats the Discord bot's /stats shows) ----------
  // kind: "sum" adds up across events, "avg" is a per-map average (weighted by maps),
  // "kd" is kills / deaths and "kda" is (kills + assists) / deaths, both recalculated from the totals.
  const GAME_STATS = {
    "Valorant": {
      start: (h) => h.indexOf("ACS"),
      fields: [["ACS", "avg"], ["K", "sum"], ["D", "sum"], ["A", "sum"], ["+/-", "sum"], ["K/D", "kd"], ["DDΔ", "avg"],
        ["ADR", "avg"], ["HS%", "avg"], ["KAST", "avg"], ["FK", "avg"], ["FD", "avg"], ["MK", "sum"]],
      kda: ["K", "D", "A"],
    },
    "Marvel Rivals": {
      start: (h) => h.indexOf("Kills"),
      fields: [["Kills", "sum"], ["Deaths", "sum"], ["Assists", "sum"], ["Most Damage", "sum"], ["Most Kills", "sum"],
        ["Most Damaged Blocked", "sum"], ["Most Healing", "sum"], ["Most Assists", "sum"], ["3k", "sum"], ["4k", "sum"],
        ["5k", "sum"], ["6k", "sum"], ["Final Hits", "sum"], ["Damage", "sum"], ["Damage Blocked", "sum"],
        ["Healing", "sum"], ["AVG Accuracy", "avg"], ["MVP/SVP", "sum"]],
      kda: ["Kills", "Deaths", "Assists"],
    },
    "League Of Legends": {
      start: (h) => h.lastIndexOf("Kills"),
      fields: [["Kills", "sum"], ["Deaths", "sum"], ["Assists", "sum"], ["KDA", "kda"], ["Avg Damage", "avg"], ["Avg Gold", "avg"]],
      kda: ["Kills", "Deaths", "Assists"],
    },
  };

  // Column positions for one game's stats. Games reuse names like "Kills", so each
  // game's fields are looked up only inside its own block of columns.
  const fieldCache = {};
  function gameFields(game) {
    if (fieldCache[game]) return fieldCache[game];
    const head = M.statHead;
    const spec = GAME_STATS[game];
    if (!spec) return (fieldCache[game] = []);
    const starts = Object.values(GAME_STATS).map((g) => g.start(head)).filter((i) => i >= 0).sort((a, b) => a - b);
    const start = spec.start(head);
    const end = starts.find((i) => i > start) ?? head.length;
    fieldCache[game] = spec.fields.map(([name, kind]) => {
      const col = head.indexOf(name, start);
      return { name, kind, col: col >= 0 && col < end ? col : -1 };
    }).filter((f) => f.col >= 0);
    return fieldCache[game];
  }

  const total = (rows, f) => {
    const vals = rows.map((s) => num(s.cells[f.col])).filter(isFinite);
    return vals.length ? vals.reduce((t, v) => t + v, 0) : NaN;
  };
  function careerValue(f, rows, fields) {
    const byName = (n) => fields.find((x) => x.name === n);
    if (f.kind === "sum") return total(rows, f);
    if (f.kind === "kd" || f.kind === "kda") {
      const [k, d, a] = (GAME_STATS[rows[0].game] || {}).kda || [];
      const kills = byName(k) ? total(rows, byName(k)) : NaN;
      const deaths = byName(d) ? total(rows, byName(d)) : NaN;
      const assists = byName(a) ? total(rows, byName(a)) : NaN;
      if (!(deaths > 0)) return NaN;
      return f.kind === "kd" ? kills / deaths : (kills + assists) / deaths;
    }
    const vals = rows.map((s) => [num(s.cells[f.col]), s.maps || 1]).filter(([v]) => isFinite(v));
    const weight = vals.reduce((t, [, w]) => t + w, 0);
    return weight ? vals.reduce((t, [v, w]) => t + v * w, 0) / weight : NaN;
  }

  // The bot's "Career Summary": maps, kills/deaths/assists, K/D or KDA and per-map rates.
  function careerSummary(game, rows, fields) {
    const spec = GAME_STATS[game];
    if (!spec) return [];
    const f = (n) => fields.find((x) => x.name === n);
    const [k, d, a] = spec.kda;
    const kills = f(k) ? total(rows, f(k)) : NaN;
    const deaths = f(d) ? total(rows, f(d)) : NaN;
    const assists = f(a) ? total(rows, f(a)) : NaN;
    const maps = rows.reduce((t, s) => t + (s.maps || 0), 0);
    const out = [["Maps", maps || "–"], ["Kills", fmt(kills)], ["Deaths", fmt(deaths)], ["Assists", fmt(assists)]];
    if (game === "League Of Legends") out.push(["KDA", fmt(deaths > 0 ? (kills + assists) / deaths : NaN)]);
    else out.push(["K/D", fmt(deaths > 0 ? kills / deaths : NaN)]);
    if (game === "Marvel Rivals") {
      ["Final Hits", "Damage", "Damage Blocked", "Healing", "MVP/SVP"].forEach((n) => f(n) && out.push([n, fmt(total(rows, f(n)))]));
    } else if (maps) {
      out.push(["Kills / map", fmt(kills / maps)], ["Deaths / map", fmt(deaths / maps)], ["Assists / map", fmt(assists / maps)]);
    }
    return out;
  }

  // ---------- pages ----------
  function pageHome() {
    const finished = M.events.filter((e) => /finish/i.test(e.status));
    const latest = finished[finished.length - 1];
    const upcoming = nextEvent();
    const signup = signupBlock(upcoming);
    const latestColor = latest ? M.teamColor(latest.name, latest.winner) : "";

    const featured = M.games.map((g) => {
      const evs = eventsWithStats(g);
      if (!evs.length) return "";
      const cfg = M.lbConfig.find((c) => c.game === g);
      return lbCard({ ...cfg, category: `${g === "League Of Legends" ? "League" : g}: ${cfg.category}` , game: g, col: cfg.col }, "all", 5);
    }).join("");

    return `
      <section class="hero">
        <h1>${splash()}</h1>
        <div class="hero-bar">
          ${signup}
          <div class="hero-actions">
            <a class="btn ${signup ? "" : "btn-primary"}" href="#/leaderboards">View leaderboards</a>
            <a class="btn" href="#/events">Past events</a>
          </div>
          ${clashSocials ? `<nav class="social-links hero-socials" aria-label="Clash social pages">${clashSocials}</nav>` : ""}
        </div>
      </section>

      <section class="stat-row">
        <div class="card stat"><div class="value num">${M.players.size}</div><div class="label">Players</div></div>
        <div class="card stat"><div class="value num">${finished.length}</div><div class="label">Events played</div></div>
        <div class="card stat"><div class="value small">${latest ? `${teamMark(latest.name, latest.winner)} ${esc(latest.winner)}` : "–"}</div><div class="label">${latest ? `${esc(latest.name)} champions` : "Latest champions"}</div></div>
        <div class="card stat"><div class="value small">${upcoming ? esc(upcoming.name) : "TBA"}</div><div class="label">${upcoming ? `Next up · ${esc(upcoming.dates)}` : "Next event"}</div></div>
      </section>

      <section class="section">
        <div class="section-head"><h2>All-time leaders</h2><a class="home-link" href="#/leaderboards">All leaderboards →</a></div>
        <div class="lb-grid">${featured}</div>
      </section>`;
  }

  function pageLeaderboards(gameSlug, eventSlug) {
    const games = M.games.filter((g) => eventsWithStats(g).length);
    const game = games.find((g) => slug(g) === gameSlug) || games[0];
    if (!game) return `<p class="muted">No stats yet.</p>`;
    currentLbGame = slug(game);
    const evs = eventsWithStats(game);
    const event = evs.find((e) => slug(e) === eventSlug) || "all";
    const cfgs = M.lbConfig.filter((c) => c.game === game);
    const limit = CFG.leaderboardSize || 10;

    const tabs = games.map((g) => `<a class="tab ${g === game ? "active" : ""}" style="--tab: var(${gameVar(g)})" href="#/leaderboards/${slug(g)}/all">${esc(g)}</a>`).join("");
    const opts = [`<option value="all">All events (career)</option>`, ...evs.map((e) => `<option value="${esc(slug(e))}" ${e === event ? "selected" : ""}>${esc(e)}</option>`)].join("");

    const recs = M.records.filter((r) => r.game === game && !/event total/i.test(r.type) && (event === "all" || r.event === event));
    const recGroups = new Map();
    recs.forEach((r) => { const k = r.category; if (!recGroups.has(k)) recGroups.set(k, []); recGroups.get(k).push(r); });
    const recCards = [...recGroups.entries()].map(([cat, list]) => {
      const top = list.slice().sort((a, b) => num(b.value) - num(a.value)).slice(0, 5);
      return `<div class="card lb"><h3>${esc(cat)}<small>one round</small></h3><ol>${top.map((r, i) => `<li><span class="rank">${i + 1}</span><span class="who"><a href="#/player/${encodeURIComponent(r.id)}">${esc(M.name(r.id, r.player))}</a>${event === "all" ? `<span class="meta">${esc(r.event)}</span>` : ""}</span><span class="val">${fmt(num(r.value), cat)}</span></li>`).join("")}</ol></div>`;
    }).join("");

    return `
      <section class="section">
        <h1>Leaderboards</h1>
        <div class="tabs" role="tablist">${tabs}</div>
        <div class="controls">
          <label for="lb-event">Event <select id="lb-event">${opts}</select></label>
          <span class="muted">Subs aren't ranked.</span>
        </div>
      </section>
      <section class="lb-grid">${cfgs.map((c) => lbCard(c, event, limit)).join("")}</section>
      ${recCards ? `<section class="section"><h2>Single-round records</h2><div class="lb-grid">${recCards}</div></section>` : ""}`;
  }

  function pagePlayers() {
    return `
      <section class="section">
        <h1>Players</h1>
        <div class="controls">
          <label for="player-search">Search <input id="player-search" type="search" placeholder="Name or alias" autocomplete="off"></label>
          <label for="player-sort">Sort <select id="player-sort"><option value="apps">Most events</option><option value="wins">Most wins</option><option value="name">Name</option></select></label>
        </div>
      </section>
      <section class="grid" id="player-grid"></section>`;
  }
  // Cards show two other names; the player's own page lists them all.
  // Names that match the search come first, so it's clear why someone was found.
  function shortAka(aliases, q) {
    const all = (aliases || "").split(",").map((n) => n.trim()).filter(Boolean);
    if (!all.length) return "";
    const hit = (n) => q && n.toLowerCase().includes(q);
    const names = [...all.filter(hit), ...all.filter((n) => !hit(n))].slice(0, 2);
    const more = all.length - names.length;
    return `<span class="aka">aka ${esc(names.join(", "))}${more ? ` <span class="more">+${more} more</span>` : ""}</span>`;
  }
  function renderPlayerGrid() {
    const q = (document.getElementById("player-search").value || "").toLowerCase();
    const sort = document.getElementById("player-sort").value;
    let list = [...M.players.values()].filter((p) => !q || p.name.toLowerCase().includes(q) || (p.aliases || "").toLowerCase().includes(q));
    list.sort((a, b) => sort === "name" ? a.name.localeCompare(b.name) : sort === "wins" ? b.wins - a.wins || b.appearances - a.appearances : b.appearances - a.appearances || b.wins - a.wins);
    document.getElementById("player-grid").innerHTML = list.map((p) => `
      <a class="card player-card" href="#/player/${encodeURIComponent(p.id)}">
        ${photo(p.name, p.picture, "players")}
        <div class="about">
          <span class="name">${esc(p.name)}</span>
          ${shortAka(p.aliases, q)}
          <span class="line"><span><b class="num">${p.appearances}</b> events</span><span><b class="num">${p.wins}</b> ${p.wins ? '<span class="trophy">wins</span>' : "wins"}</span></span>
        </div>
      </a>`).join("") || `<p class="muted">No players match "${esc(q)}".</p>`;
    watchPhotos();
  }

  function pagePlayer(id) {
    const p = M.players.get(id);
    if (!p) return `<p class="muted">That player isn't on the list. <a href="#/players">Back to players</a></p>`;
    // One line per event: a player who played several games at the same event
    // (e.g. Clash 5 Valorant and Marvel Rivals) gets one line with every game listed.
    const byEvent = new Map();
    M.rosters.filter((r) => r.id === id).forEach((r) => {
      const e = byEvent.get(r.event) || { event: r.event, teams: [], games: [], sub: false };
      if (!e.teams.includes(r.team)) e.teams.push(r.team);
      (r.games.length ? r.games : [r.game]).forEach((g) => { if (!e.games.includes(g)) e.games.push(g); });
      e.sub = e.sub || r.sub;
      byEvent.set(r.event, e);
    });
    const history = [...byEvent.values()].sort((a, b) => M.eventOrder(a.event) - M.eventOrder(b.event));
    const histRows = history.map((r) => {
      const ev = M.eventByName.get(r.event);
      const places = r.teams.map((t) => M.placement(r.event, t)).filter(Boolean);
      const place = places.length ? Math.min(...places) : 0;
      const teams = r.teams.map((t) => `${teamMark(r.event, t)}<span>${esc(t)}</span>`).join("");
      return `<div class="card history-row">
        <a href="#/event/${encodeURIComponent(ev ? ev.code : r.event)}">${esc(r.event)}</a>
        <span class="team">${teams}${r.sub ? '<span class="sub-tag">Sub</span>' : ""}</span>
        <span class="game-slot">${r.games.map(gameChip).join("")}</span>
        <span class="champ-slot">${placeChip(place, true)}</span>
      </div>`;
    }).join("");

    const games = [...new Set(M.stats.filter((s) => s.id === id).map((s) => s.game))];
    const statTables = games.map((g) => {
      const rows = M.stats.filter((s) => s.id === id && s.game === g).sort((a, b) => M.eventOrder(a.event) - M.eventOrder(b.event));
      const fields = gameFields(g);
      const titles = new Set(rows.filter((s) => M.placement(s.event, s.team) === 1).map((s) => s.event)).size;
      const summary = careerSummary(g, rows, fields)
        .map(([label, value]) => `<div class="sum-item"><span class="sum-label">${esc(label)}</span><span class="sum-value num">${value}</span></div>`).join("");
      const body = rows.map((s) => `<tr><td>${esc(s.event)}${s.sub ? ' <span class="sub-tag">Sub</span>' : ""}</td><td>${s.maps || "–"}</td>${fields.map((f) => `<td>${fmt(num(s.cells[f.col]), f.name)}</td>`).join("")}</tr>`).join("");
      const career = fields.map((f) => `<td>${fmt(careerValue(f, rows, fields), f.name)}</td>`).join("");
      const totMaps = rows.reduce((t, s) => t + (s.maps || 0), 0);
      return `<div class="section">
        <h3>${gameChip(g)}</h3>
        <div class="career-summary">
          <div class="sum-item"><span class="sum-label">Events</span><span class="sum-value num">${rows.length}</span></div>
          <div class="sum-item"><span class="sum-label">Championships</span><span class="sum-value num">${titles}</span></div>
          ${summary}
        </div>
        <div class="table-scroll"><table>
        <thead><tr><th>Event</th><th>Maps</th>${fields.map((f) => `<th>${esc(f.name)}</th>`).join("")}</tr></thead>
        <tbody>${body}${rows.length > 1 ? `<tr class="career"><td>Career</td><td>${totMaps || "–"}</td>${career}</tr>` : ""}</tbody></table></div></div>`;
    }).join("");

    return `
      <section class="profile-head">
        <a class="muted" href="#/players">← All players</a>
        <div class="profile-id">
          ${photo(p.name, p.picture, "players")}
          <div class="profile-text">
            <h1>${esc(p.name)}</h1>
            ${p.aliases ? `<div class="aka">Also played as ${esc(p.aliases)}</div>` : ""}
            ${p.socials ? `<div class="muted">Socials: ${esc(p.socials)}</div>` : ""}
          </div>
        </div>
        ${me && me.id === id ? '<div id="my-picture"></div>' : ""}
      </section>
      <section class="stat-row">
        <div class="card stat"><div class="value num">${p.appearances}</div><div class="label">Events played</div></div>
        <div class="card stat"><div class="value num">${p.wins}</div><div class="label">Championships</div></div>
        <div class="card stat"><div class="value small">${p.eventsWon.length ? p.eventsWon.map(esc).join(", ") : "–"}</div><div class="label">Titles</div></div>
      </section>
      ${statTables ? `<section class="section"><h2>Stats</h2>${statTables}</section>` : ""}
      <section class="section"><h2>Event history</h2><div class="history">${histRows || '<p class="muted">No roster history yet.</p>'}</div></section>`;
  }

  // ---------- staff ----------
  function pageStaff() {
    const cards = M.staff.map((s) => {
      const socials = socialLinks(String(s.socials || "").split(/[,\n]+/));
      const roles = String(s.role || "").split(/[,\n]+/).map((r) => r.trim()).filter(Boolean);
      return `
      <article class="card staff-card">
        ${photo(s.name, s.picture, "staff")}
        <h2 class="name">${esc(s.name)}</h2>
        ${roles.length ? `<div class="staff-roles">${roles.map((r) => `<span class="role">${esc(r)}</span>`).join("")}</div>` : ""}
        ${s.bio ? `<p class="staff-bio">${esc(s.bio)}</p>` : ""}
        ${socials ? `<div class="social-links">${socials}</div>` : ""}
      </article>`;
    }).join("");
    return `
      <section class="section">
        <h1>Staff</h1>
        <p class="muted">The people who run Clash.</p>
      </section>
      ${cards ? `<section class="staff-grid">${cards}</section>` : `<p class="muted">The staff list isn't up yet.</p>`}`;
  }

  // Past events (finished, canceled, or already have a winner) plus only the next upcoming one.
  function visibleEvents() {
    const next = nextEvent();
    return M.events.filter((e) => isPastEvent(e) || e === next);
  }

  function pageEvents() {
    const list = visibleEvents().reverse();
    return `
      <section class="section"><h1>Events</h1><p class="muted">Every Clash, newest first.</p></section>
      <section class="grid">${list.map((e) => {
        const color = M.teamColor(e.name, e.winner);
        return `<a class="card event-card" href="#/event/${encodeURIComponent(e.code)}">
          <div class="top"><span class="code">${esc(e.code)}</span>${statusChip(e.canceled ? "Canceled" : e.status)}</div>
          ${eventLogo(e)}
          <h3>${esc(e.name)}</h3>
          <div class="chips">${e.games.map(gameChip).join("")}</div>
          <div class="muted">${esc(e.dates)}</div>
          ${!isPastEvent(e) && e.signupUrl ? `<div class="card-signup">${/registration/i.test(e.status) ? "" : `<span class="chip status-upcoming">Sign-ups open</span>`}<span class="signup-count" data-count="${esc(e.code)}"></span></div>` : ""}
          ${e.winner ? `<ol class="podium">${[e.winner, e.runnerUp, e.third].map((t, i) => t ? `<li class="podium-${i + 1}"><span class="podium-rank">${["1st", "2nd", "3rd"][i]}</span>${teamMark(e.name, t)}<span>${esc(t)}</span></li>` : "").join("")}</ol>` : ""}
        </a>`;
      }).join("")}</section>`;
  }

  function pageEvent(code) {
    const e = M.events.find((x) => x.code === code || x.name === code);
    if (!e) return `<p class="muted">Event not found. <a href="#/events">Back to events</a></p>`;
    const teams = new Map();
    M.rosters.filter((r) => r.event === e.name).forEach((r) => { if (!teams.has(r.team)) teams.set(r.team, []); teams.get(r.team).push(r); });
    const rank = (t) => M.placement(e.name, t) || 9;
    const teamOrder = [...teams.keys()].sort((a, b) => rank(a) - rank(b));
    const teamCards = teamOrder.map((t) => `
      <div class="card team-card" style="--team:${esc(M.teamColor(e.name, t))}">
        ${teamArt(e.name, t) ? `<img class="team-logo" src="${esc(teamArt(e.name, t))}" alt="">` : ""}
        <h3><span>${esc(t)}</span>${placeChip(M.placement(e.name, t))}</h3>
        <ul>${teams.get(t).map((r) => `<li><a href="#/player/${encodeURIComponent(r.id)}">${esc(M.name(r.id, r.name))}</a>${r.sub ? '<span class="sub-tag">Sub</span>' : ""}</li>`).join("")}</ul>
      </div>`).join("");

    const statGames = [...new Set(M.stats.filter((s) => s.event === e.name).map((s) => s.game))];
    const leaders = statGames.map((g) => `
      <div class="section-head"><h3>${gameChip(g)}</h3><a href="#/leaderboards/${slug(g)}/${slug(e.name)}">Full leaderboard →</a></div>
      <div class="lb-grid">${M.lbConfig.filter((c) => c.game === g).slice(0, 3).map((c) => lbCard(c, e.name, 3)).join("")}</div>`).join("");

    return `
      <section class="profile-head">
        <a class="muted" href="#/events">← All events</a>
        <div class="chips">${statusChip(e.canceled ? "Canceled" : e.status)}${e.games.map(gameChip).join("")}</div>
        ${eventLogo(e)}
        <h1>${esc(e.name)}</h1>
        <div class="muted">${esc(e.dates)}</div>
        ${e.notes ? `<p class="muted">${esc(e.notes)}</p>` : ""}
        ${e === nextEvent() ? signupBlock(e) : ""}
      </section>
      ${leaders ? `<section class="section"><h2>Top performers</h2>${leaders}</section>` : ""}
      <section class="section"><h2>Teams</h2>${teamCards ? `<div class="grid">${teamCards}</div>` : '<p class="muted">Rosters haven\'t been posted yet.</p>'}</section>`;
  }

  function pageMe() {
    if (!sb) return `<p class="muted">Discord login isn't set up on this site yet.</p>`;
    if (!me) return `
      <section class="profile-head">
        <h1>My profile</h1>
        <p class="muted">Log in with Discord to see your Clash stats and sign up for events.</p>
        <div>${loginButton("btn btn-primary btn-discord")}</div>
      </section>`;
    if (M.players.has(me.id)) return pagePlayer(me.id);
    const next = nextEvent();
    return `
      <section class="profile-head">
        <h1>Welcome, ${esc(me.name)}</h1>
        <p class="muted">You don't have any Clash stats yet. Once you've played in an event, your profile shows up here.</p>
        ${next && next.signupUrl ? signupBlock(next) : `<p class="muted">Sign-ups for the next Clash aren't open yet.</p>`}
      </section>`;
  }

  // Logos that won't load are removed. (Image errors don't bubble, so this listens on the way down.)
  document.addEventListener("error", (ev) => { if (ev.target.matches && ev.target.matches("img.event-logo, img.team-logo")) ev.target.remove();
    // An uploaded home page picture that won't load: show the original.
    else if (ev.target.matches && ev.target.matches("img.splash.uploaded")) { ev.target.classList.remove("uploaded"); ev.target.src = "assets/splash.webp"; }
  }, true);
  // A picture that won't load is removed, leaving the person's initial.
  function watchPhotos() {
    document.querySelectorAll(".photo img").forEach((img) => img.addEventListener("error", () => img.remove()));
  }
  // What admin.js uses from this file.
  window.ClashSite = { loginButton, CFG, sb, esc, photo, watchPhotos, formatDates, builtInArt, setArt, HOME, splash, me: () => me };

  // ---------- router ----------
  function markNav() {
    const [page = "home", id] = location.hash.replace(/^#\/?/, "").split("/").map(decodeURIComponent);
    const ownProfile = me && page === "player" && id === me.id;
    const navKey = ownProfile ? "me" : ({ player: "players", event: "events", "": "home" }[page] || page);
    document.querySelectorAll("[data-nav]").forEach((a) => a.classList.toggle("active", a.dataset.nav === navKey));
  }
  function route() {
    if (!M) return;
    const parts = (location.hash.replace(/^#\/?/, "") || "").split("/").map(decodeURIComponent);
    const page = parts[0] || "home";
    let html;
    switch (page) {
      case "leaderboards": html = pageLeaderboards(parts[1], parts[2]); break;
      case "players": html = pagePlayers(); break;
      case "player": html = pagePlayer(parts[1]); break;
      case "events": html = pageEvents(); break;
      case "event": html = pageEvent(parts[1]); break;
      case "me": html = pageMe(); break;
      case "staff": html = pageStaff(); break;
      case "admin": html = '<div id="admin"></div>'; break;
      default: html = pageHome();
    }
    app.innerHTML = html;
    markNav();
    window.scrollTo(0, 0);
    fillSignupInfo();
    if (document.querySelector(".hero")) tintHome();

    watchPhotos();
    const adminBox = document.getElementById("admin"), mineBox = document.getElementById("my-picture");
    if (adminBox) window.ClashAdmin.open(adminBox);
    if (mineBox) window.ClashAdmin.myPicture(mineBox);

    if (page === "players") {
      renderPlayerGrid();
      document.getElementById("player-search").addEventListener("input", renderPlayerGrid);
      document.getElementById("player-sort").addEventListener("change", renderPlayerGrid);
    }
    if (page === "leaderboards") {
      document.getElementById("lb-event").addEventListener("change", (ev) => {
        location.hash = `#/leaderboards/${currentLbGame}/${ev.target.value}`;
      });
    }
  }

  // ---------- start ----------
  document.querySelectorAll("[data-site-name]").forEach((el) => { el.textContent = CFG.siteName || "Clash Classic"; });
  document.title = CFG.siteName || "Clash Classic";
  if (clashSocials) { const f = document.getElementById("footer-socials"); f.innerHTML = clashSocials; f.hidden = false; }
  if (CFG.discordInvite) { const a = document.getElementById("footer-discord"); a.href = CFG.discordInvite; a.hidden = false; }
  window.addEventListener("hashchange", route);
  renderAuth();

  // After Discord sends the player back, tidy the address bar and return them to the page they were on.
  function afterLogin() {
    if (/[?&](code|error)=/.test(location.search)) history.replaceState(null, "", location.pathname + location.hash);
    let back = null;
    try { back = sessionStorage.getItem("clash-return"); sessionStorage.removeItem("clash-return"); } catch (e) { /* storage blocked */ }
    if (back && back !== location.hash) location.hash = back;
  }
  if (sb) {
    sb.auth.onAuthStateChange((event, session) => {
      const next = readUser(session && session.user);
      const changed = (next && next.id) !== (me && me.id);
      me = next;
      if (event === "SIGNED_IN" && changed) afterLogin();
      if (changed) {
        isAdmin = false; if (window.ClashAdmin) window.ClashAdmin.reset();
        renderAuth(); route();
        // Asked a moment later because Supabase can't take questions from inside this callback.
        if (me) setTimeout(() => sb.rpc("is_admin").then(({ data }) => { if (data === true && me) { isAdmin = true; renderAuth(); markNav(); } }), 0);
      }
    });
  }

  Promise.all([load(), loadArt()]).then(([m]) => {
    M = m;
    const next = nextEvent();
    if (next && next.signupUrl) { const a = document.getElementById("nav-signup"); a.href = `#/event/${encodeURIComponent(next.code)}`; a.hidden = false; }
    document.getElementById("nav-staff").hidden = !M.staff.length;
    route();
  }).catch((err) => {
    console.error(err);
    app.innerHTML = `<div class="error"><strong>Couldn't load the stats.</strong><p>${esc(err.message)}</p></div>`;
  });
})();
