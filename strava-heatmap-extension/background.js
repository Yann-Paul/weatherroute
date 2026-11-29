// Gives WeatherRoute pages (content.js) your own Strava heatmap cookies and
// keeps them fresh: reloads the heatmap page in the background at browser start
// and hourly, because Strava reissues its 24 h tile cookies on that response.
// Needs you to be logged in to Strava in this browser.
// Install: edge://extensions (or chrome://extensions) -> developer mode ->
// "Load unpacked" -> select this folder. The icon renews the cookies right away.
const HEATMAP_PAGE = "https://www.strava.com/maps/global-heatmap";
// The only cookies the tile server checks (verified 2026-11); your login session never leaves the browser.
const NAMES = ["_strava_idcf", "CloudFront-Key-Pair-Id", "CloudFront-Policy", "CloudFront-Signature"];

async function readCookie() {
  const all = await chrome.cookies.getAll({ domain: "strava.com" });
  const picked = NAMES.map((n) => all.find((c) => c.name === n));
  if (picked.includes(undefined)) return null; // not logged in, or heatmap never issued
  return picked.map((c) => `${c.name}=${c.value}`).join("; ");
}

async function refresh() {
  try {
    await fetch(HEATMAP_PAGE, { credentials: "include" }); // response sets fresh cookies
  } catch {
    // offline; retry next hour
  }
}

function start() {
  chrome.alarms.create("refresh", { periodInMinutes: 60 });
  refresh();
}

// Only this extension's own content scripts can send runtime messages.
chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  if (msg !== "getStravaCookie") return;
  readCookie()
    .then(async (cookie) => cookie ?? (await refresh(), await readCookie()))
    .then(reply);
  return true; // reply asynchronously
});
chrome.alarms.onAlarm.addListener(refresh);
chrome.action.onClicked.addListener(refresh);
chrome.runtime.onInstalled.addListener(start);
chrome.runtime.onStartup.addListener(start);
