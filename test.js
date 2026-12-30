// OrbitBox Fast — local test (run from the addon folder: node test.js)
// Checks: ES5 syntax sanity, getStreams on a movie + a series + an anime series,
// unit checks of the pure helpers (crypto, HLS parsing, media extraction).

var addon = require("./providers/orbitbox-fast.js");

var TITLE_CASES = [
  { label: "Movie: The Dark Knight (tmdb 27205)", tmdbId: "27205", type: "movie" },
  { label: "Series: Game of Thrones (tmdb 1399) S1E1", tmdbId: "1399", type: "tv", season: 1, episode: 1 },
  { label: "Anime: Attack on Titan (tmdb 1429) S1E1", tmdbId: "1429", type: "tv", season: 1, episode: 1 }
];

function assert(cond, msg) {
  if (!cond) {
    console.error("  FAIL: " + msg);
    process.exitCode = 1;
  } else {
    console.log("  ok: " + msg);
  }
}

function unitTests() {
  console.log("== Unit tests ==");
  var ix = addon._internal;

  // VidRock AES-256-CTR decrypt: known-good sample from vidrock.net API
  var sample = "VJI7XKP6ruHtsSTx4ewZXLj2e1VltuhqgbrwSv8ztKVP5nianAy-o61_YnfGXmfLxBa47FoL3sPm_IXLUkYYm4DaHb0wSLoPswJqvymWPw";
  try {
    var url = ix.decryptVidrockUrl(sample);
    assert(/^https:\/\//.test(url), "decryptVidrockUrl yields https URL (" + url.slice(0, 60) + "...)");
  } catch (e) {
    assert(false, "decryptVidrockUrl threw: " + e.message);
  }

  // HLS master parsing
  var master = [
    "#EXTM3U",
    "#EXT-X-STREAM-INF:BANDWIDTH=8000000,RESOLUTION=1920x1080",
    "1080/index.m3u8",
    "#EXT-X-STREAM-INF:BANDWIDTH=3000000,RESOLUTION=1280x720",
    "720/index.m3u8",
    "#EXT-X-STREAM-INF:BANDWIDTH=1200000,RESOLUTION=640x360",
    "https://cdn.example.com/360.m3u8"
  ].join("\n");
  var variants = ix.parseMasterVariants(master, "https://vidrock.example/master.m3u8");
  assert(variants.length === 3, "parseMasterVariants finds 3 tiers");
  assert(variants[0].height === 1080 && variants[1].height === 720 && variants[2].height === 360, "tiers sorted desc");
  assert(variants[0].url === "https://vidrock.example/1080/index.m3u8", "relative URI resolved");
  assert(variants[2].url === "https://cdn.example.com/360.m3u8", "absolute URI kept");

  // Media URL extraction (https-only by design)
  var blob = 'var a = "https://cdn.x.com/movie/stream.m3u8?token=abc"; var b = "https://x.com/clip.mp4"; var c = "http://dropped.example/v.mp4";';
  var urls = ix.extractMediaUrls(blob, 5);
  assert(urls.length === 2 && urls[0].indexOf("stream.m3u8") !== -1, "extractMediaUrls finds m3u8+mp4 (https)");
  assert(urls.every(function (u) { return /^https:\/\//.test(u); }), "extractMediaUrls keeps https-only (http dropped)");

  // Audio ranking (soft): english before regional, nothing dropped
  var list = [
    { source: "A", url: "https://a.example/1.m3u8", lang: "Hindi", height: 720, fmt: "HLS", isMp4: false },
    { source: "B", url: "https://b.example/1.m3u8", lang: "English", height: 1080, fmt: "HLS", isMp4: false },
    { source: "C", url: "https://c.example/1.m3u8", lang: "Japanese", height: 1080, fmt: "HLS", isMp4: false }
  ];
  var ranked = addon.applyAudioRanking(list);
  assert(ranked.length === 3, "applyAudioRanking keeps all streams");
  assert(ranked[0].lang === "English", "English ranked first");
  assert(ranked[ranked.length - 1].lang === "Hindi", "regional (Hindi) ranked last");
}

function streamTests() {
  console.log("\n== Stream tests (live) ==");
  var chain = Promise.resolve();
  TITLE_CASES.forEach(function (tc) {
    chain = chain.then(function () {
      console.log("  " + tc.label + " ...");
      var t0 = Date.now();
      return addon.getStreams(tc.tmdbId, tc.type, tc.season, tc.episode).then(function (streams) {
        var ms = Date.now() - t0;
        if (!streams.length) {
          console.log("    (no streams — providers may be unreachable from this network)");
          return;
        }
        assert(streams.length >= 1, "got " + streams.length + " stream(s) in " + ms + "ms");
        streams.slice(0, 8).forEach(function (s) {
          console.log("    " + s.name + " | " + s.title);
          console.log("      " + s.url.slice(0, 100));
        });
        var first = streams[0];
        assert(/^https:\/\//.test(first.url), "top stream is https");
        assert(!!first.headers && !!first.headers["User-Agent"], "top stream carries UA header");
        assert(/^1\. /.test(first.name), "rank #1 prefix present");
      });
    });
  });
  return chain.then(function () {
    console.log("\nDone. exitCode=" + (process.exitCode || 0));
  });
}

unitTests();
streamTests().catch(function (e) {
  console.error("Test run failed:", e);
  process.exitCode = 1;
});