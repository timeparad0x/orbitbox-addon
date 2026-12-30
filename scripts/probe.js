// Probe script: fetch candidate provider endpoints and dump interesting URLs/JSON shapes.
// Usage: node -I probe.js
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Safari/537.36";

async function get(url, headers) {
  try {
    const r = await fetch(url, { headers: Object.assign({ "User-Agent": UA }, headers || {}), redirect: "follow", signal: AbortSignal.timeout(15000) });
    const text = await r.text();
    return { status: r.status, url: r.url, text };
  } catch (e) {
    return { status: 0, url, text: "", err: e.message };
  }
}

function findUrls(text, re) {
  const out = [];
  let m;
  const rx = new RegExp(re, "gi");
  while ((m = rx.exec(text)) && out.length < 12) out.push(m[0].slice(0, 200));
  return out;
}

(async () => {
  // 1. VidSrc embed page
  let r = await get("https://vidsrc.to/embed/movie/27205");
  console.log("=== vidsrc.to/embed/movie/27205 ->", r.status, r.text.length + "B");
  console.log("  iframes:", findUrls(r.text, "<iframe[^>]*src=\"[^\"]+\""));
  console.log("  urls:", findUrls(r.text, "https?://[^\"'\\s<>]+\\.(?:m3u8|mp4)[^\"'\\s<>]*"));

  // 2. VidLink page (Next.js) — look for embedded stream data
  r = await get("https://vidlink.pro/movie/27205");
  console.log("=== vidlink.pro/movie/27205 ->", r.status, r.text.length + "B");
  console.log("  m3u8/mp4:", findUrls(r.text, "https?://[^\"'\\\\\\s<>]+\\.(?:m3u8|mp4)[^\"'\\\\\\s<>]*"));
  // Next.js flight data: look for JSON keys
  const keys = new Set();
  const kr = new RegExp("\"([A-Za-z_]{3,20})\":", "g");
  let m; let n = 0;
  while ((m = kr.exec(r.text)) && n < 400) { keys.add(m[1]); n++; }
  console.log("  jsonKeys:", [...keys].slice(0, 40).join(", "));

  // 3. VidSrc TV embed
  r = await get("https://vidsrc.to/embed/tv/1399/1/1");
  console.log("=== vidsrc.to/embed/tv/1399/1/1 ->", r.status, r.text.length + "B");
  console.log("  iframes:", findUrls(r.text, "<iframe[^>]*src=\"[^\"]+\""));

  // 4. Superembed API (retry)
  r = await get("https://api.superembed.xyz/embed/movie/tmdb/27205", { Accept: "application/json" });
  console.log("=== api.superembed.xyz ->", r.status, r.err || "", r.text.slice(0, 200));

  // 5. MovySX seed with proper headers
  r = await get("https://api.wecollege.net/seed?mediaId=27205", {
    Referer: "https://www.movy.sx/", Origin: "https://www.movy.sx", Accept: "application/json, text/plain, */*"
  });
  console.log("=== movysx seed ->", r.status, r.text.slice(0, 200));

  // 6. VidRock (known good) — confirm shape incl. all keys
  r = await get("https://vidrock.net/api/movie/27205", { Referer: "https://vidrock.net/", Accept: "application/json" });
  console.log("=== vidrock api ->", r.status);
  try { console.log("  keys:", Object.keys(JSON.parse(r.text)).join(", ")); } catch (e) { console.log("  parse fail"); }
})();