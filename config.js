// Clash Classic site settings. Safe to edit; no coding needed.
window.CLASH_CONFIG = {
  // Name shown in the header, browser tab and home page.
  siteName: "Clash Classic",
  tagline: "Community tournaments, stats and champions.",

  // The PUBLIC data sheet (Clash Classic Public Data), not the mod sheet.
  // It's the long ID in the sheet's link: docs.google.com/spreadsheets/d/<THIS PART>/edit
  sheetId: "1pdvm3KIi-9FQXgBwab1HuxdJUW7_xK-oFVkvyleSfKU",

  // Discord login and sign-up counts (Supabase project "Clash Classic Stats").
  // This key is the public "publishable" key and is safe to have here.
  supabaseUrl: "https://fxjcabjzhmtasfhlehrc.supabase.co",
  supabaseKey: "sb_publishable_zKwXrBVYNucym8mAdF5THQ_dlwmyVof",

  // Optional link. Leave as "" to hide it.
  discordInvite: "",
  // Clash's own social pages: buttons on the home page and at the bottom of every page.
  // One link per line, in quotes, with a comma after each.
  socials: [
    "https://www.twitch.tv/theclashclassic",
    "https://x.com/theclashclassic",
    "https://www.youtube.com/@theclashclassic",
  ],
  // Sign-up buttons come from the "Sign Up Link" column in the Events tab of the mod sheet.

  // How many players each leaderboard shows.
  leaderboardSize: 10
};
