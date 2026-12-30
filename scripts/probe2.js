const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/137 Safari/537.36";

(async () => {
  for (const p of ["movie/27205", "tv/1399/1/1"]) {
    const r = await fetch("https://vidrock.net/api/" + p, {
      headers: { "User-Agent": UA, Referer: "https://vidrock.net/", Accept: "application/json" }
    });
    const j = await r.json();
    console.log("===", p, r.status);
    for (const k of Object.keys(j)) {
      const v = j[k] || {};
      console.log("  " + k, JSON.stringify({
        url: String(v.url || "").slice(0, 48),
        language: v.language, type: v.type, flag: v.flag
      }).slice(0, 150));
    }
  }
  // vidlink: hunt for api endpoints in page
  const r2 = await fetch("https://vidlink.pro/movie/27205", { headers: { "User-Agent": UA } });
  const t = await r2.text();
  const apis = [...new Set((t.match(/https?:\/\/[^"'\s<>]*(api|embed)[^"'\s<>]*/gi) || []).slice(0, 15))];
  console.log("=== vidlink api-ish urls:\n    " + apis.join("\n    "));
})();