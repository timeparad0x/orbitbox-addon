const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Safari/537.36";

async function tryGet(url, opts, label) {
  for (let i = 1; i <= 3; i++) {
    try {
      const r = await fetch(url, Object.assign({ headers: { "User-Agent": UA }, signal: AbortSignal.timeout(12000) }, opts || {}));
      const t = await r.text();
      console.log(label + " attempt " + i + " -> HTTP " + r.status + " " + t.length + "B");
      return { status: r.status, text: t, finalUrl: r.url };
    } catch (e) {
      console.log(label + " attempt " + i + " -> FAIL " + e.message);
    }
  }
  return null;
}

(async () => {
  // VidSrc movie embed
  let r = await tryGet("https://vidsrc.to/embed/movie/27205", null, "vidsrc movie");
  if (r) {
    const ifr = r.text.match(/<iframe[^>]+src="([^"]+)"/);
    console.log("  iframe src:", ifr ? ifr[1] : "(none found)");
    const urls = (r.text.match(/https?:\/\/[^"'\s<>]+\.(?:m3u8|mp4)[^"'\s<>]*/g) || []).slice(0, 5);
    console.log("  media urls:", urls);
  }
  // VidSrc tv embed
  r = await tryGet("https://vidsrc.to/embed/tv/1399/1/1", null, "vidsrc tv");
  if (r) {
    const ifr = r.text.match(/<iframe[^>]+src="([^"]+)"/);
    console.log("  iframe src:", ifr ? ifr[1] : "(none found)");
  }
  // Superembed API (no key)
  r = await tryGet("https://api.superembed.xyz/embed/movie/tmdb/27205", { headers: { "User-Agent": UA, Accept: "application/json" } }, "superembed");
  if (r) console.log("  body:", r.text.slice(0, 250));
})();