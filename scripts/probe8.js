// Probe Wikidata SPARQL for IMDb (P345) -> TMDb id properties.
const q = encodeURIComponent(
  'SELECT ?p ?v WHERE { ?item wdt:P345 "tt1375666". ?item ?p ?v } LIMIT 100'
);
fetch("https://query.wikidata.org/sparql?query=" + q + "&format=json", {
  headers: { "User-Agent": "OrbitBoxAddon/0.2 (personal addon development)" }
})
  .then((r) => r.json())
  .then((j) => {
    const bindings = (j.results && j.results.bindings) || [];
    console.log("bindings:", bindings.length);
    const props = {};
    for (const b of bindings) {
      const p = b.p.value.split("/").pop();
      props[p] = b.v.value;
    }
    console.log("all props:", Object.keys(props).join(", "));
    for (const k of Object.keys(props)) {
      if (/tmdb|4947|4982|10568|100461/i.test(k + props[k])) console.log("  HIT:", k, "=", props[k]);
    }
  })
  .catch((e) => console.log("FAIL:", e.message));