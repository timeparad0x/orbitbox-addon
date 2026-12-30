// Test candidate Wikidata properties for TMDb IDs from an IMDb ID.
const q = encodeURIComponent(
  'SELECT ?m ?tv WHERE { ?item wdt:P345 "tt1375666". ' +
  'OPTIONAL { ?item wdt:P4947 ?m } OPTIONAL { ?item wdt:P10568 ?tv } } LIMIT 5'
);
fetch("https://query.wikidata.org/sparql?query=" + q + "&format=json", {
  headers: { "User-Agent": "OrbitBoxAddon/0.2 (personal addon development)" },
  signal: AbortSignal.timeout(20000)
})
  .then((r) => r.json())
  .then((j) => {
    const b = (j.results && j.results.bindings) || [];
    console.log("bindings:", b.length);
    for (const x of b) {
      console.log("  P4947:", x.m ? x.m.value : "(none)", "| P10568:", x.tv ? x.tv.value : "(none)");
    }
  })
  .catch((e) => console.log("FAIL:", e.message));