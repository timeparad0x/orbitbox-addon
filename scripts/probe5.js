const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/137 Safari/537.36";

(async () => {
  const r = await fetch("https://vidlink.pro/movie/27205", { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(15000) });
  const t = await r.text();

  const scripts = [...new Set((t.match(/src="([^"]+\.js[^"]*)"/g) || []).map(s => s.slice(6, -1)))];
  for (const s of scripts) {
    const u = s.startsWith("http") ? s : "https://vidlink.pro" + s;
    try {
      const jr = await fetch(u, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(12000) });
      const jt = await jr.text();
      const hits = {
        m3u8: (jt.match(/[^"'\s]*m3u8[^"'\s]*/gi) || []).slice(0, 6),
        api: [...new Set((jt.match(/["'][^"']*(?:\/api\/|api\.)[^"']*["']/gi) || []))].slice(0, 10),
        sources: (jt.match(/["'][A-Za-z]*[Ss]ources["']/g) || []).slice(0, 4)
      };
      const any = hits.m3u8.length || hits.api.length || hits.sources.length;
      console.log((any ? "*" : " ") + " " + s + " (" + jt.length + "B) HTTP " + jr.status);
      if (hits.m3u8.length) console.log("    m3u8:", hits.m3u8.join(" | ").slice(0, 300));
      if (hits.api.length) console.log("    api:", hits.api.join(" | ").slice(0, 400));
      if (hits.sources.length) console.log("    sources:", hits.sources.join(" | "));
    } catch (e) {
      console.log("X " + s + " FAIL " + e.message);
    }
  }
})();