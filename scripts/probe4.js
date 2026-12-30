const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/137 Safari/537.36";

(async () => {
  const r = await fetch("https://vidlink.pro/movie/27205", { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(15000) });
  const t = await r.text();
  console.log("page:", r.status, t.length + "B");

  // Collect script srcs
  const scripts = [...new Set((t.match(/src="([^"]+\.js[^"]*)"/g) || []).map(s => s.slice(6, -1)))];
  console.log("scripts:", scripts.length);
  scripts.slice(0, 10).forEach(s => console.log("  ", s));

  // Look for api hints inline
  const apiHits = [...new Set((t.match(/https?:\/\/[^"'\s<>]*(?:api|vidlink)[^"'\s<>]*/gi) || []))].slice(0, 20);
  console.log("inline api urls:", apiHits);

  // Fetch the largest JS chunks and search for fetch endpoints
  for (const s of scripts.slice(0, 8)) {
    try {
      const jr = await fetch(s.startsWith("http") ? s : "https://vidlink.pro" + s, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(12000) });
      const jt = await jr.text();
      const urls = [...new Set((jt.match(/https?:\/\/[a-z0-9.-]+\/[A-Za-z0-9_\/{}$.-]*(?:api|embed|stream|source)[A-Za-z0-9_\/{}$.-]*/gi) || []))].slice(0, 25);
      if (urls.length) {
        console.log("== " + s + " (" + jt.length + "B):");
        urls.forEach(u => console.log("   ", u));
      }
    } catch (e) { /* skip */ }
  }
})();