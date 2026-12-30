// Probe 1: VidRock + VidSrc with tt-format IDs. Probe 2: Wikidata TMDb properties.
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/137 Safari/537.36";

(async () => {
  // 1. VidRock with IMDb id
  try {
    const r = await fetch("https://vidrock.net/api/movie/tt1375666", {
      headers: { "User-Agent": UA, Referer: "https://vidrock.net/", Accept: "application/json" },
      signal: AbortSignal.timeout(12000)
    });
    const t = await r.text();
    console.log("VidRock tt1375666: HTTP", r.status, t.length + "B", t.slice(0, 150));
  } catch (e) { console.log("VidRock tt: FAIL", e.message); }

  // 2. VidSrc with IMDb id
  try {
    const r = await fetch("https://vidsrc.to/embed/movie/tt1375666", {
      headers: { "User-Agent": UA }, signal: AbortSignal.timeout(12000)
    });
    const t = await r.text();
    const ifr = t.match(/<iframe[^>]+src="([^"]+)"/);
    console.log("VidSrc tt1375666: HTTP", r.status, t.length + "B", "iframe:", ifr ? ifr[1] : "(none)");
  } catch (e) { console.log("VidSrc tt: FAIL", e.message); }

  // 3. Wikidata: properties with "TMDb" in their English label, used by the tt1375666 item
  const q = encodeURIComponent(
    'SELECT ?p ?v WHERE { ?item wdt:P345 "tt1375666". ?p rdfs:label ?label. ' +
    'FILTER(LANG(?label) = "en" && CONTAINS(?label, "TMDb")). ?item ?p ?v. } LIMIT 20'
  );
  try {
    const r = await fetch("https://query.wikidata.org/sparql?query=" + q + "&format=json", {
      headers: { "User-Agent": "OrbitBoxAddon/0.2 (personal addon development)" },
      signal: AbortSignal.timeout(20000)
    });
    const j = await r.json();
    const b = (j.results && j.results.bindings) || [];
    console.log("Wikidata TMDb props:", b.length);
    for (const x of b) console.log("  ", x.p.value.split("/").pop(), "=", x.v.value);
  } catch (e) { console.log("Wikidata: FAIL", e.message); }
})();