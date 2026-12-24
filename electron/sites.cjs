/**
 * Known web addresses and link checks.
 *
 * This file has no Electron import, so the command planner and the tests can
 * use it on their own.
 */

const SITES = {
  youtube: "https://www.youtube.com",
  "youtube music": "https://music.youtube.com",
  gmail: "https://mail.google.com",
  email: "https://mail.google.com",
  mail: "https://mail.google.com",
  whatsapp: "https://web.whatsapp.com",
  "whats app": "https://web.whatsapp.com",
  "what's app": "https://web.whatsapp.com",
  "whatsapp app": "https://web.whatsapp.com",
  "whatsapp desktop": "https://web.whatsapp.com",
  "whatsapp web": "https://web.whatsapp.com",
  instagram: "https://www.instagram.com",
  facebook: "https://www.facebook.com",
  linkedin: "https://www.linkedin.com",
  x: "https://x.com",
  twitter: "https://x.com",
  github: "https://github.com",
  chatgpt: "https://chatgpt.com",
  google: "https://www.google.com",
  maps: "https://maps.google.com",
  "google maps": "https://maps.google.com",
  netflix: "https://www.netflix.com",
  prime: "https://www.primevideo.com",
  "prime video": "https://www.primevideo.com",
  spotify: "https://open.spotify.com",
  reddit: "https://www.reddit.com",
  notion: "https://www.notion.so",
  drive: "https://drive.google.com",
  "google drive": "https://drive.google.com",
  docs: "https://docs.google.com",
  "google docs": "https://docs.google.com",
  calendar: "https://calendar.google.com",
  amazon: "https://www.amazon.com",
  flipkart: "https://www.flipkart.com",
  stackoverflow: "https://stackoverflow.com",
  "stack overflow": "https://stackoverflow.com",
  wikipedia: "https://www.wikipedia.org",
  telegram: "https://web.telegram.org",
  "telegram app": "https://web.telegram.org",
  "spotify app": "https://open.spotify.com",
};

function looksLikeUrl(value) {
  const text = String(value || "").trim();
  if (/^https?:\/\//i.test(text)) return text;
  if (/^[a-z0-9-]+(\.[a-z0-9-]+)+(\/\S*)?$/i.test(text)) return `https://${text}`;
  if (/^[a-z0-9-]+\.(com|org|net|io|in|co|dev|ai|app|me)(\/\S*)?$/i.test(text)) return `https://${text}`;
  return null;
}

function siteFor(name) {
  const key = String(name || "").toLowerCase().trim();
  if (SITES[key]) return SITES[key];
  const partial = Object.keys(SITES).find(
    (k) => key === `${k} website` || key === `${k} site` || key === `the ${k}`,
  );
  return partial ? SITES[partial] : null;
}

module.exports = { SITES, siteFor, looksLikeUrl };
