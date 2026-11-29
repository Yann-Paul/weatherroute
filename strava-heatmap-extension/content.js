// Runs only on WeatherRoute pages (manifest "matches"): stores your Strava
// heatmap cookies where the map picks them up (MapLayers.tsx
// stravaTransformRequest) and tells the page they changed.
async function update() {
  let cookie;
  try {
    cookie = await chrome.runtime.sendMessage("getStravaCookie");
  } catch {
    return; // extension reloaded or removed; a page reload reconnects
  }
  if (cookie) localStorage.setItem("stravaHeatmapCookie", cookie);
  else localStorage.removeItem("stravaHeatmapCookie");
  window.dispatchEvent(new Event("strava-heatmap-cookie"));
}

update();
setInterval(update, 10 * 60 * 1000);
