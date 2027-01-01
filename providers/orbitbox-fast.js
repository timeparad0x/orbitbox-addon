// OrbitBox Fast v0.1.0 — multi-provider Nuvio plugin (movies, series, anime)
// ES5 + Promise chains only: compatible with NuvioMobile QuickJS, NuvioTV timerless
// QuickJS, NuvioTVSmart (webOS/Tizen) and NuvioDesktop.
//
// Waterfall (each step runs only while fewer than MIN_STOP streams are collected,
// results are merged + deduped + capped):
//   Step 1: VidRock API — ALL providers in one call (Astra/Nova/Lyra verified +
//           Elara/Vega/Aether/Solara regional options). 1-2 HTTP calls.
//   Step 2: Vidora Prism JSON (prefer direct MP4, verify max 1 HLS).
//   Step 3: MovySX /seed + miami shard (seattle fallback only if empty).
//   Step 4: VidSrc — vidsrc.to embed -> vidsrc.sh -> vs_src.php JSON -> media scan.
//   Step 5: Superembed JSON API (optional; needs SUPEREMBED_API_KEY).
//
// Anime-aware audio handling: soft ranking (English/Original/OST/Japanese first,
// regional languages last) instead of hard-banning non-English audio.

// ── Config ──────────────────────────────────────────────────────────────────

var UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Safari/537.36";

// VidRock endpoints
var VIDROCK_SITE = "https://vidrock.net";

// Vidora Prism endpoints (Step 2)
var VIDORA_SITE = "https://vidora.ac";
var VIDORA_STREAM = "https://stream.hls.lol";

// MovySX endpoints (Step 3: miami -> seattle)
var MOVY_API = "https://api.wecollege.net";
var MOVY_REFERER = "https://www.movy.sx/";
var MOVY_ORIGIN = "https://www.movy.sx";
var MOVY_SHARDS = ["miami", "seattle"];

// VidSrc endpoints (Step 4)
var VIDSRC_SITE = "https://vidsrc.to";

// Superembed API (Step 5). Register a free key at https://superembed.xyz
// and paste it here; empty string = step skipped.
var SUPEREMBED_API_KEY = "";
var SUPEREMBED_API = "https://api.superembed.xyz";

// Per-hop budgets (ms; applied when timers exist — NuvioTV QuickJS is timerless,
// where the native OkHttp timeout governs instead).
var VIDROCK_API_MS = 2500;
var PLAYLIST_MS = 2000;
var VIDORA_MS = 2800;
var MOVY_MS = 2200;
var VIDSRC_MS = 2500;
var SUPEREMBED_MS = 2800;

// Waterfall tuning
var MAX_RESULTS = 8;          // cap on emitted streams
// Keep querying providers until this many streams are collected (then cap at
// MAX_RESULTS). Higher = more providers queried = more source diversity. At the
// old value of 2 the waterfall stopped after VidRock alone (it returns 4-5 by
// itself), so Vidora/MovySX/VidSrc/Superembed never ran.
var MIN_STOP = 8;

// Soft audio preference: true = rank English/Original/Japanese ahead of regional
// dubs (kept in the list, just lower); false = no ranking, source order wins.
var PREFER_ENGLISH_AUDIO = true;

// Debug beacon: reports provider activity to the local addon server (port 8080)
// so we can see what happens inside Nuvio's QuickJS runtime. Set false when done.
var DEBUG_BEACON = true;
var BEACON_PORT = 8080;

function debugBeacon(evt, data) {
  if (!DEBUG_BEACON) return;
  try {
    if (typeof fetch !== "function") return;
    var qs = "evt=" + encodeURIComponent(evt) +
      (data ? "&" + encodeURIComponent(JSON.stringify(data)) : "");
    var p = fetch("http://127.0.0.1:" + BEACON_PORT + "/__debug?" + qs, {
      headers: { "User-Agent": UA }
    });
    if (p && typeof p.catch === "function") p.catch(function () {});
  } catch (e) { /* never let debugging break resolution */ }
}

// ── IMDb → TMDB id conversion ──────────────────────────────────────────────
// Provider APIs want TMDB numeric ids, but Nuvio/Stremio often hand us IMDb
// ids ("tt..."). Convert via Wikidata SPARQL (free, no key). Robust: 15s
// timeout + one retry, since the app sandbox can be slower than a dev box.
var TMDB_CONVERT_CACHE = {};
function convertImdbToTmdb(imdbId, mediaType, cb) {
  if (TMDB_CONVERT_CACHE[imdbId] !== undefined) { cb(TMDB_CONVERT_CACHE[imdbId]); return; }
  var isTv = mediaType === "series" || mediaType === "tv";
  var q = "SELECT ?m ?tv WHERE { ?item wdt:P345 \"" + imdbId + "\". " +
    "OPTIONAL { ?item wdt:P4947 ?m } OPTIONAL { ?item wdt:P4983 ?tv } } LIMIT 1";
  var url = "https://query.wikidata.org/sparql?query=" + encodeURIComponent(q) + "&format=json";
  function finish(pick) { TMDB_CONVERT_CACHE[imdbId] = pick; cb(pick); }
  function attempt(retriesLeft) {
    // Wikidata rejects generic browser UAs with 403 — use a descriptive one.
    var opts = { headers: { "User-Agent": "OrbitBoxAddon/0.2 (personal addon)" } };
    if (typeof AbortSignal !== "undefined" && AbortSignal.timeout) opts.signal = AbortSignal.timeout(15000);
    fetch(url, opts).then(function (r) { return r.json(); }).then(function (j) {
      var b = ((j.results && j.results.bindings) || [])[0] || {};
      var pick = isTv ? (b.tv ? b.tv.value : (b.m ? b.m.value : null))
                      : (b.m ? b.m.value : (b.tv ? b.tv.value : null));
      if (pick) finish(pick);
      else if (retriesLeft > 0) attempt(retriesLeft - 1);
      else finish(null);
    }).catch(function () {
      if (retriesLeft > 0) attempt(retriesLeft - 1);
      else finish(null);
    });
  }
  attempt(1);
}

// ── Language helpers ────────────────────────────────────────────────────────

var ENGLISH_AUDIO_TOKENS = { en: 1, eng: 1, english: 1 };
var ORIGINAL_AUDIO_TOKENS = {
  ja: 1, jpn: 1, japanese: 1, jp: 1,
  ko: 1, kor: 1, korean: 1,
  zh: 1, zho: 1, chi: 1, chinese: 1, mandarin: 1,
  es: 1, spa: 1, spanish: 1, latino: 1,
  fr: 1, fre: 1, fra: 1, french: 1,
  de: 1, ger: 1, german: 1,
  it: 1, ita: 1, italian: 1,
  pt: 1, por: 1, portuguese: 1,
  ost: 1, original: 1
};
var REGIONAL_AUDIO_TOKENS = {
  hi: 1, hin: 1, hindi: 1,
  ta: 1, tam: 1, tamil: 1,
  te: 1, tel: 1, telugu: 1,
  ml: 1, mal: 1, malayalam: 1,
  kn: 1, kan: 1, kannada: 1,
  bn: 1, beng: 1, bengali: 1,
  mr: 1, mar: 1, marathi: 1,
  pa: 1, pun: 1, punjabi: 1,
  ru: 1, rus: 1, russian: 1,
  ar: 1, ara: 1, arabic: 1,
  tr: 1, tur: 1, turkish: 1,
  th: 1, tha: 1, thai: 1
};

function tokenizeLangFields(s) {
  var fields = [
    s && s.lang, s && s.language, s && s.name, s && s.title,
    s && s.description, s && s.filename, s && s.quality, s && s.source
  ];
  var padded = " ";
  for (var f = 0; f < fields.length; f++) {
    var raw = String(fields[f] || "").toLowerCase();
    if (!raw) continue;
    var tok = "";
    for (var i = 0; i <= raw.length; i++) {
      var code = i < raw.length ? raw.charCodeAt(i) : 32;
      var isAlphaNum = (code >= 97 && code <= 122) || (code >= 48 && code <= 57);
      if (isAlphaNum) {
        tok += raw.charAt(i);
      } else if (tok) {
        padded += tok + " ";
        tok = "";
      }
    }
  }
  return padded;
}

// Soft audio class: "english" | "original" | "regional" | "unknown"
function classifyAudio(s) {
  var padded = tokenizeLangFields(s);
  var toks = padded.split(" ");
  var hasEnglish = false, hasOriginal = false, hasRegional = false;
  for (var i = 0; i < toks.length; i++) {
    var t = toks[i];
    if (!t) continue;
    if (ENGLISH_AUDIO_TOKENS[t]) hasEnglish = true;
    else if (ORIGINAL_AUDIO_TOKENS[t]) hasOriginal = true;
    else if (REGIONAL_AUDIO_TOKENS[t]) hasRegional = true;
  }
  if (hasEnglish) return "english";
  if (hasOriginal) return "original";
  if (hasRegional) return "regional";
  return "unknown";
}

var AUDIO_CLASS_RANK = { english: 0, original: 1, unknown: 2, regional: 3 };

// Stable soft-ranking of a stream list by audio class (does NOT drop anything).
function applyAudioRanking(list) {
  if (!PREFER_ENGLISH_AUDIO || !list || !list.length) return list || [];
  try {
    var ranked = [];
    for (var i = 0; i < list.length; i++) {
      var cls = classifyAudio(list[i]);
      ranked.push({ s: list[i], rank: AUDIO_CLASS_RANK[cls] != null ? AUDIO_CLASS_RANK[cls] : 2, idx: i });
    }
    ranked.sort(function (a, b) {
      if (a.rank !== b.rank) return a.rank - b.rank;
      return a.idx - b.idx; // stable: keep source order within a class
    });
    var out = [];
    for (var k = 0; k < ranked.length; k++) out.push(ranked[k].s);
    return out;
  } catch (e) {
    return list;
  }
}

function normalizeLang(raw, strictUnknown) {
  var s = String(raw || "").trim();
  if (!s) return "Unknown";
  var low = s.toLowerCase();
  if (/\b(en|eng|english)\b/.test(low)) return "English";
  if (/\b(ja|jpn|japanese|jp)\b/.test(low)) return "Japanese";
  if (/\b(ost|original)\b/.test(low)) return "Original";
  if (/\b(es|spa|spanish)\b/.test(low)) return "Spanish";
  if (/\b(fr|fre|fra|french)\b/.test(low)) return "French";
  if (/\b(ko|kor|korean)\b/.test(low)) return "Korean";
  if (/\b(hi|hin|hindi)\b/.test(low)) return "Hindi";
  if (/\b(ta|tam|tamil)\b/.test(low)) return "Tamil";
  if (/\b(te|tel|telugu)\b/.test(low)) return "Telugu";
  return strictUnknown ? "Unknown" : s;
}

// ── Runtime helpers (timerless-QuickJS safe) ────────────────────────────────

var HAS_TIMERS = typeof setTimeout === "function" && typeof clearTimeout === "function";

function nowMs() {
  return Date.now ? Date.now() : new Date().getTime();
}

function withTimeout(promise, ms) {
  if (!HAS_TIMERS) return promise;
  return new Promise(function (resolve, reject) {
    var done = false;
    var timer = setTimeout(function () {
      if (!done) {
        done = true;
        reject(new Error("timeout"));
      }
    }, ms);
    promise.then(
      function (v) {
        if (!done) {
          done = true;
          clearTimeout(timer);
          resolve(v);
        }
      },
      function (e) {
        if (!done) {
          done = true;
          clearTimeout(timer);
          reject(e);
        }
      }
    );
  });
}

function getHost(url) {
  var m = String(url || "").match(/^https?:\/\/([^/:?#]+)/i);
  return m ? m[1].toLowerCase() : "";
}

function isSafeHttpsUrl(url) {
  if (!/^https:\/\//i.test(url)) return false;
  var h = getHost(url);
  if (!h || h === "localhost" || /\.local$/.test(h)) return false;
  if (/^(127\.|10\.|192\.168\.|169\.254\.|0\.)/.test(h)) return false;
  if (/^172\.(1[6-9]|2[0-9]|3[0-1])\./.test(h)) return false;
  return true;
}

function isHlsLolHost(url) {
  var h = getHost(url);
  return h === "hls.lol" || /\.hls\.lol$/.test(h);
}

function containsPlaceholderMarker(text) {
  var low = String(text || "").toLowerCase();
  return (
    low.indexOf("stand-in") !== -1 ||
    low.indexOf("stand_in") !== -1 ||
    low.indexOf("standin") !== -1 ||
    low.indexOf("placeholder") !== -1
  );
}

function resolveUrl(base, rel) {
  var r = String(rel || "").trim();
  if (!r) return "";
  if (/^https?:\/\//i.test(r)) return r;
  if (r.indexOf("//") === 0) {
    var proto = String(base || "").match(/^(https?:)/i);
    return (proto ? proto[1] : "https:") + r;
  }
  var originM = String(base || "").match(/^(https?:\/\/[^/?#]+)/i);
  if (!originM) return r;
  var origin = originM[1];
  if (r.charAt(0) === "/") return origin + r;
  var noHash = String(base || "").split("#")[0].split("?")[0];
  var slash = noHash.lastIndexOf("/");
  var dir = slash >= origin.length ? noHash.slice(0, slash + 1) : origin + "/";
  return dir + r;
}

// ── HLS parsing helpers ─────────────────────────────────────────────────────

var PLACEHOLDER_MAX_SEGMENTS = 24;
var PLACEHOLDER_MAX_SECONDS = 180;
var MIN_MEDIA_PLAYLIST_BYTES = 1024;

function firstHlsVariant(master) {
  var lines = String(master || "").split(/\r?\n/);
  for (var i = 0; i < lines.length; i++) {
    if (lines[i].trim().indexOf("#EXT-X-STREAM-INF") === 0) {
      for (var j = i + 1; j < lines.length; j++) {
        var cand = lines[j].trim();
        if (cand && cand.charAt(0) !== "#") return cand;
      }
    }
  }
  return null;
}

function parseHeight(raw, url) {
  var comb = (String(raw || "") + " " + String(url || "")).toLowerCase();
  if (comb.indexOf("2160") !== -1 || comb.indexOf("4k") !== -1 || comb.indexOf("uhd") !== -1) return 2160;
  if (comb.indexOf("1440") !== -1 || comb.indexOf("2k") !== -1) return 1440;
  if (comb.indexOf("1080") !== -1 || comb.indexOf("fhd") !== -1) return 1080;
  if (comb.indexOf("720") !== -1) return 720;
  if (comb.indexOf("480") !== -1) return 480;
  if (comb.indexOf("360") !== -1) return 360;
  return 1080;
}

function heightFromDims(w, h, url) {
  if (w >= 3200 || h >= 1800) return 2160;
  if (w >= 2400 || h >= 1300) return 1440;
  if (w >= 1600 || h >= 900) return 1080;
  if (w >= 1100 || h >= 600) return 720;
  if (w >= 760 || h >= 420) return 480;
  if (w >= 500 || h >= 240) return 360;
  return parseHeight("", url);
}

function parseMasterVariants(master, baseUrl) {
  var lines = String(master || "").split(/\r?\n/);
  var variants = [];
  for (var i = 0; i < lines.length; i++) {
    var line = lines[i].trim();
    if (line.indexOf("#EXT-X-STREAM-INF") !== 0) continue;
    var bwM = line.match(/BANDWIDTH=(\d+)/);
    var resM = line.match(/RESOLUTION=(\d+)x(\d+)/);
    var bw = bwM ? parseInt(bwM[1], 10) : 0;
    var w = resM ? parseInt(resM[1], 10) : 0;
    var h = resM ? parseInt(resM[2], 10) : 0;
    var uri = "";
    for (var j = i + 1; j < lines.length; j++) {
      var cand = lines[j].trim();
      if (cand && cand.charAt(0) !== "#") {
        uri = cand;
        break;
      }
    }
    if (!uri) continue;
    var absUrl = resolveUrl(baseUrl, uri);
    if (!isSafeHttpsUrl(absUrl)) continue;
    var height = heightFromDims(w, h, absUrl);
    variants.push({ bw: bw, w: w, h: h, height: height, url: absUrl });
  }
  variants.sort(function (a, b) {
    if (b.height !== a.height) return b.height - a.height;
    return b.bw - a.bw;
  });
  var seenH = {};
  var out = [];
  for (var k = 0; k < variants.length; k++) {
    if (seenH[variants[k].height]) continue;
    seenH[variants[k].height] = true;
    out.push(variants[k]);
  }
  return out;
}

function isSuspiciousM3u8(text) {
  var trimmed = String(text || "").replace(/^\s+/, "");
  if (trimmed.indexOf("#EXTM3U") !== 0 || containsPlaceholderMarker(text)) return true;
  if (text.indexOf("#EXT-X-STREAM-INF") !== -1) return !firstHlsVariant(text);
  if (text.length < MIN_MEDIA_PLAYLIST_BYTES) return true;
  var lines = text.split(/\r?\n/);
  var segs = 0;
  var total = 0;
  for (var i = 0; i < lines.length; i++) {
    var line = lines[i].trim();
    if (line.indexOf("#EXTINF:") === 0) {
      var dur = parseFloat(line.slice(8).split(",")[0]);
      if (!isNaN(dur)) {
        segs++;
        total += dur;
      }
    }
  }
  return segs > 0 && segs <= PLACEHOLDER_MAX_SEGMENTS && total <= PLACEHOLDER_MAX_SECONDS;
}

function fetchPlaylistMeta(url, headers) {
  var t0 = nowMs();
  return withTimeout(
    fetch(url, { headers: headers || { "User-Agent": UA } }).then(function (r) {
      if (!r.ok) throw new Error("HTTP " + r.status);
      return r.text().then(function (text) {
        return { text: text, ms: Math.round(nowMs() - t0) };
      });
    }),
    PLAYLIST_MS
  );
}

// ── Crypto helpers (VidRock AES-256-CTR + MovySX mvm1) ─────────────────────

var B64_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function b64urlToBytes(input) {
  var str = String(input || "").replace(/-/g, "+").replace(/_/g, "/").replace(/=+$/, "");
  var out = [];
  var i = 0;
  while (i < str.length) {
    var c1 = B64_CHARS.indexOf(str.charAt(i++));
    var c2 = i < str.length ? B64_CHARS.indexOf(str.charAt(i++)) : -1;
    var c3 = i < str.length ? B64_CHARS.indexOf(str.charAt(i++)) : -1;
    var c4 = i < str.length ? B64_CHARS.indexOf(str.charAt(i++)) : -1;
    if (c1 < 0 || c2 < 0) break;
    out.push(((c1 << 2) | (c2 >> 4)) & 255);
    if (c3 >= 0) {
      out.push((((c2 & 15) << 4) | (c3 >> 2)) & 255);
      if (c4 >= 0) out.push((((c3 & 3) << 6) | c4) & 255);
    }
  }
  return out;
}

function utf8BytesToString(bytes) {
  var out = "";
  var i = 0;
  while (i < bytes.length) {
    var b1 = bytes[i++];
    if (b1 < 128) {
      out += String.fromCharCode(b1);
    } else if (b1 >= 192 && b1 < 224) {
      out += String.fromCharCode(((b1 & 31) << 6) | (bytes[i++] & 63));
    } else if (b1 >= 224 && b1 < 240) {
      var c2 = bytes[i++] & 63;
      var c3 = bytes[i++] & 63;
      out += String.fromCharCode(((b1 & 15) << 12) | (c2 << 6) | c3);
    } else {
      var d2 = bytes[i++] & 63;
      var d3 = bytes[i++] & 63;
      var d4 = bytes[i++] & 63;
      var cp = (((b1 & 7) << 18) | (d2 << 12) | (d3 << 6) | d4) - 0x10000;
      out += String.fromCharCode(0xd800 + (cp >> 10), 0xdc00 + (cp & 0x3ff));
    }
  }
  return out;
}

function stringToUtf8Bytes(str) {
  var bytes = [];
  for (var i = 0; i < str.length; i++) {
    var cp = str.charCodeAt(i);
    if (cp < 128) bytes.push(cp);
    else if (cp < 2048) bytes.push(192 | (cp >> 6), 128 | (cp & 63));
    else bytes.push(224 | (cp >> 12), 128 | ((cp >> 6) & 63), 128 | (cp & 63));
  }
  return bytes;
}

var AES_SBOX = [99,124,119,123,242,107,111,197,48,1,103,43,254,215,171,118,202,130,201,125,250,89,71,240,173,212,162,175,156,164,114,192,183,253,147,38,54,63,247,204,52,165,229,241,113,216,49,21,4,199,35,195,24,150,5,154,7,18,128,226,235,39,178,117,9,131,44,26,27,110,90,160,82,59,214,179,41,227,47,132,83,209,0,237,32,252,177,91,106,203,190,57,74,76,88,207,208,239,170,251,67,77,51,133,69,249,2,127,80,60,159,168,81,163,64,143,146,157,56,245,188,182,218,33,16,255,243,210,205,12,19,236,95,151,68,23,196,167,126,61,100,93,25,115,96,129,79,220,34,42,144,136,70,238,184,20,222,94,11,219,224,50,58,10,73,6,36,92,194,211,172,98,145,149,228,121,231,200,55,109,141,213,78,169,108,86,244,234,101,122,174,8,186,120,37,46,28,166,180,198,232,221,116,31,75,189,139,138,112,62,181,102,72,3,246,14,97,53,87,185,134,193,29,158,225,248,152,17,105,217,142,148,155,30,135,233,206,85,40,223,140,161,137,13,191,230,66,104,65,153,45,15,176,84,187,22];
var VIDROCK_KEY_SCHEDULE = [127,62,156,42,139,93,31,78,106,156,59,125,46,95,138,28,75,109,158,47,90,140,27,77,126,159,42,92,139,29,78,127,218,17,78,23,81,76,81,89,59,208,106,36,21,143,224,56,18,30,127,40,72,146,100,101,54,13,78,57,189,16,0,70,18,114,20,109,67,62,69,52,120,238,47,16,109,97,207,40,46,241,245,28,102,99,145,121,80,110,223,64,237,126,223,6,229,236,123,56,166,210,62,12,222,60,17,28,179,93,222,52,67,189,232,4,37,222,121,125,117,176,166,61,152,206,121,59,102,90,153,126,192,136,167,114,30,180,182,110,173,233,104,90,214,163,173,186,243,125,212,199,134,205,114,250,30,3,11,193,13,113,225,12,205,249,70,126,211,77,240,16,126,164,152,74,37,234,235,108,214,151,63,171,80,90,77,81,78,89,70,144,230,43,129,35,43,210,199,93,248,159,55,77,134,59,175,7,97,8,146,169,183,159,173,2,231,197,224,83,169,156,166,195,120,15,175,240,83,221,104,173,171,66,95,224,45,121,240,231];

function aes256EncryptBlock(input, schedule) {
  var sbox = AES_SBOX;
  var s = input.slice(0, 16);
  var i, r, c, t, o, a0, a1, a2, a3, x0, x1, x2, x3, base;
  for (i = 0; i < 16; i++) s[i] ^= schedule[i];
  for (r = 1; r <= 14; r++) {
    for (i = 0; i < 16; i++) s[i] = sbox[s[i]];
    t = s[1]; s[1] = s[5]; s[5] = s[9]; s[9] = s[13]; s[13] = t;
    t = s[2]; s[2] = s[10]; s[10] = t;
    t = s[6]; s[6] = s[14]; s[14] = t;
    t = s[15]; s[15] = s[11]; s[11] = s[7]; s[7] = s[3]; s[3] = t;
    if (r !== 14) {
      for (c = 0; c < 4; c++) {
        o = c * 4;
        a0 = s[o]; a1 = s[o + 1]; a2 = s[o + 2]; a3 = s[o + 3];
        x0 = ((a0 << 1) ^ ((a0 & 128) ? 27 : 0)) & 255;
        x1 = ((a1 << 1) ^ ((a1 & 128) ? 27 : 0)) & 255;
        x2 = ((a2 << 1) ^ ((a2 & 128) ? 27 : 0)) & 255;
        x3 = ((a3 << 1) ^ ((a3 & 128) ? 27 : 0)) & 255;
        s[o] = x0 ^ x1 ^ a1 ^ a2 ^ a3;
        s[o + 1] = a0 ^ x1 ^ x2 ^ a2 ^ a3;
        s[o + 2] = a0 ^ a1 ^ x2 ^ x3 ^ a3;
        s[o + 3] = x0 ^ a0 ^ a1 ^ a2 ^ x3;
      }
    }
    base = r * 16;
    for (i = 0; i < 16; i++) s[i] ^= schedule[base + i];
  }
  return s;
}

function decryptVidrockUrl(b64url) {
  var raw = b64urlToBytes(b64url);
  if (raw.length <= 28) throw new Error("short vidrock payload");
  var ctLen = raw.length - 28;
  var out = new Array(ctLen);
  var ctrBlock = new Array(16);
  for (var i = 0; i < 12; i++) ctrBlock[i] = raw[i];
  var counter = 2;
  for (var pos = 0; pos < ctLen; pos += 16) {
    ctrBlock[12] = (counter >>> 24) & 255;
    ctrBlock[13] = (counter >>> 16) & 255;
    ctrBlock[14] = (counter >>> 8) & 255;
    ctrBlock[15] = counter & 255;
    var ks = aes256EncryptBlock(ctrBlock, VIDROCK_KEY_SCHEDULE);
    var n = Math.min(16, ctLen - pos);
    for (var j = 0; j < n; j++) out[pos + j] = raw[12 + pos + j] ^ ks[j];
    counter = (counter + 1) >>> 0;
  }
  return utf8BytesToString(out);
}

var CIPHER_SLOTS = 61;
var CIPHER_MS = 2654435769;
var CIPHER_ACC_XOR = 2779096485;

function imul(a, b) {
  return Math.imul ? Math.imul(a | 0, b | 0) >>> 0 : (((a & 0xffff) * b) + ((((a >>> 16) * b) & 0xffff) << 16)) >>> 0;
}

function rotl(x, n) {
  var s = n & 31;
  return s === 0 ? (x >>> 0) : (((x << s) | (x >>> (32 - s))) >>> 0);
}

function mixHash(l) {
  l = l >>> 0;
  l = (l ^ (l >>> 16)) >>> 0;
  l = imul(l, 2246822507);
  l = (l ^ (l >>> 13)) >>> 0;
  l = imul(l, 3266489909);
  return (l ^ (l >>> 16)) >>> 0;
}

function fnvSeed(s) {
  var o = 2166136261;
  var bytes = stringToUtf8Bytes(s);
  for (var i = 0; i < bytes.length; i++) o = imul((o ^ bytes[i]) >>> 0, 16777619);
  return mixHash(o);
}

function decryptMovysx(enc, seed, tmdbIdNum) {
  if (!enc || !seed) throw new Error("empty payload");
  var raw = b64urlToBytes(String(enc).trim());
  if (raw.length < 4) throw new Error("short payload");
  var slots = new Array(CIPHER_SLOTS);
  var present = new Array(CIPHER_SLOTS);
  for (var z = 0; z < CIPHER_SLOTS; z++) { slots[z] = 0; present[z] = false; }
  var stateI = mixHash((fnvSeed(seed) ^ mixHash((tmdbIdNum ^ CIPHER_MS) >>> 0)) >>> 0);
  for (var r = 0; r < 8; r++) {
    var n = stateI % CIPHER_SLOTS;
    stateI = rotl((stateI + CIPHER_MS) >>> 0, 7 + (r & 7));
    slots[n] = (stateI ^ mixHash(stateI)) >>> 0;
    present[n] = true;
    stateI = mixHash((stateI + n) >>> 0);
  }
  var acc = mixHash((stateI ^ CIPHER_ACC_XOR) >>> 0);
  var offset = 0;
  var idx = 0;
  while (idx < raw.length) {
    var rr = acc % CIPHER_SLOTS;
    var neg = present[rr] ? 0xffffffff : 0;
    var u = slots[rr];
    var d = imul(CIPHER_MS, (offset + 1) >>> 0);
    var x = (u ^ d) >>> 0;
    var g = ((acc ^ x) | (acc & x & neg)) >>> 0;
    g = (rotl((g + acc) >>> 0, rr & 31) ^ rotl(acc, (rr * 7) & 31)) >>> 0;
    acc = mixHash((g + CIPHER_MS) >>> 0);
    slots[rr] = acc;
    present[rr] = true;
    offset = (offset + 1) >>> 0;
    for (var k = 0; k < 4 && idx < raw.length; k++) {
      raw[idx] = raw[idx] ^ ((acc >>> (8 * k)) & 255);
      idx++;
    }
  }
  if (raw[0] !== 109 || raw[1] !== 118 || raw[2] !== 109 || raw[3] !== 49) {
    throw new Error("bad magic");
  }
  return utf8BytesToString(raw.slice(4));
}

// ── Shared stream ranking / dedup ───────────────────────────────────────────

function rankFallbackStream(s) {
  var score = 0;
  var l = String(s.lang || "").toLowerCase();
  if (l === "english") score += 2000;
  else if (l === "original" || l === "japanese" || l === "spanish" || l === "french" || l === "korean") score += 1400;
  else if (l !== "hindi" && l !== "tamil" && l !== "telugu") score += 1100;
  else score -= 1000;
  if (s.height >= 2160) score += 620;
  else if (s.height >= 1440) score += 580;
  else if (s.height >= 1080) score += 550;
  else if (s.height >= 720) score += 280;
  else score += 50;
  if (s.isMp4) score += 260;
  return score;
}

function dedupAndCap(list, cap) {
  var seenUrl = {};
  var seenCard = {};
  var out = [];
  var limit = cap || MAX_RESULTS;
  for (var i = 0; i < list.length && out.length < limit; i++) {
    var s = list[i];
    if (!s || !s.url || seenUrl[s.url]) continue;
    var ck = s.source + "|" + s.height + "|" + s.fmt + "|" + s.lang;
    if (seenCard[ck]) continue;
    seenUrl[s.url] = true;
    seenCard[ck] = true;
    out.push(s);
  }
  return out;
}

// Scan an HTML/JSON blob for direct media URLs (m3u8 / mp4).
function extractMediaUrls(text, max) {
  var out = [];
  var seen = {};
  var rx = /https?:\/\/[^"'\s<>\\]+\.(?:m3u8|mp4)[^"'\s<>\\]*/gi;
  var m;
  var limit = max || 6;
  while ((m = rx.exec(String(text || ""))) && out.length < limit) {
    var u = m[0].replace(/\\+$/, "").replace(/["'\\].*$/, "");
    if (!u || seen[u] || !isSafeHttpsUrl(u)) continue;
    if (containsPlaceholderMarker(u)) continue;
    seen[u] = true;
    out.push(u);
  }
  return out;
}

function makeStreamItem(source, url, lang, height, isMp4, speedTag, headers) {
  var h = headers || {};
  // Derive Referer/Origin from the stream's own URL so players and embeds
  // accept playback from the "right" referrer. Sites like atlantic.bz show
  // an "Unauthorized streaming" page when the embed is loaded cross-origin;
  // sending their own origin as Referer/Origin makes the player treat it as
  // an authorized load. Only fill in headers that aren't already set.
  var base = String(url).match(/^https?:\/\/[^/]+/);
  if (base) {
    if (!h["Referer"] && !h["referer"]) h["Referer"] = base[0] + "/";
    if (!h["Origin"] && !h["origin"]) h["Origin"] = base[0];
  }
  if (!h["User-Agent"] && !h["user-agent"]) h["User-Agent"] = UA;
  return {
    source: source,
    url: url,
    fmt: isMp4 ? "MP4" : "HLS",
    isMp4: !!isMp4,
    height: height,
    lang: lang,
    speedTag: speedTag,
    headers: h
  };
}

// ── Step 1: VidRock — ALL providers in one API call ─────────────────────────

// Provider preference order for the primary (playlist-verified) slot.
var VIDROCK_PRIMARY_ORDER = ["Astra", "Nova", "Lyra", "Atlas", "Orion", "Luna"];
// Regional/alternative providers emitted as unverified labeled options.
var VIDROCK_EXTRA_ORDER = ["Elara", "Vega", "Aether", "Solara", "Altair", "Cyra", "Seren", "Aeris", "Vela"];

function tryVidrock(idStr, isTv, se, ep) {
  var epPath = isTv ? "tv/" + encodeURIComponent(idStr) + "/" + se + "/" + ep : "movie/" + encodeURIComponent(idStr);
  var apiUrl = VIDROCK_SITE + "/api/" + epPath;
  var tApi = nowMs();

  return withTimeout(
    fetch(apiUrl, {
      headers: {
        "User-Agent": UA,
        "Referer": VIDROCK_SITE + "/",
        "Origin": VIDROCK_SITE,
        "Accept": "application/json"
      }
    }).then(function (r) {
      if (!r.ok) throw new Error("HTTP " + r.status);
      return r.text();
    }),
    VIDROCK_API_MS
  ).then(function (rawBody) {
    if (!rawBody || rawBody.charAt(0) !== "{") return [];
    var payload = JSON.parse(rawBody);
    if (!payload || typeof payload !== "object") return [];
    var apiMs = Math.round(nowMs() - tApi);

    // Decrypt every provider entry that carries a URL.
    var entries = [];
    var i, name, ent;
    for (i = 0; i < VIDROCK_PRIMARY_ORDER.length; i++) {
      name = VIDROCK_PRIMARY_ORDER[i];
      ent = payload[name];
      if (ent && ent.url) {
        try {
          var du = /^https?:\/\//i.test(ent.url) ? ent.url : decryptVidrockUrl(ent.url);
          if (isSafeHttpsUrl(du)) entries.push({ name: name, url: du, lang: normalizeLang(ent.language || "English") });
        } catch (e) { /* skip broken entry */ }
      }
    }
    for (i = 0; i < VIDROCK_EXTRA_ORDER.length; i++) {
      name = VIDROCK_EXTRA_ORDER[i];
      ent = payload[name];
      if (ent && ent.url) {
        try {
          var eu = /^https?:\/\//i.test(ent.url) ? ent.url : decryptVidrockUrl(ent.url);
          if (isSafeHttpsUrl(eu)) entries.push({ name: name, url: eu, lang: normalizeLang(ent.language || "English") });
        } catch (e) { /* skip */ }
      }
    }
    if (!entries.length) return [];

    var primary = entries[0];
    var backups = entries.slice(1);

    function backupItems() {
      var out = [];
      for (var b = 0; b < backups.length; b++) {
        out.push(makeStreamItem(
          "VidRock " + backups[b].name,
          backups[b].url,
          backups[b].lang,
          parseHeight("", backups[b].url),
          false,
          "HLS • Backup",
          { "User-Agent": UA }
        ));
      }
      return out;
    }

    // Verify ONLY the primary's tiny master playlist (1 extra call on typical hit).
    return fetchPlaylistMeta(primary.url).then(function (res) {
      var trimmed = String(res.text || "").replace(/^\s+/, "");
      if (trimmed.indexOf("#EXTM3U") !== 0 || containsPlaceholderMarker(res.text)) {
        // Playlist unusable: emit primary + backups unverified.
        return dedupAndCap([makeStreamItem(
          "VidRock " + primary.name, primary.url, primary.lang,
          parseHeight("", primary.url), false, "HLS • " + res.ms + "ms", { "User-Agent": UA }
        )].concat(backupItems()));
      }
      var variants = parseMasterVariants(res.text, primary.url);
      var out = [];
      if (variants.length) {
        for (var vi = 0; vi < variants.length; vi++) {
          var v = variants[vi];
          out.push(makeStreamItem(
            "VidRock " + primary.name, v.url, primary.lang, v.height, false,
            "HLS • " + res.ms + "ms (api " + apiMs + "ms)", { "User-Agent": UA }
          ));
        }
      } else {
        out.push(makeStreamItem(
          "VidRock " + primary.name, primary.url, primary.lang,
          parseHeight("", primary.url), false, "HLS • " + res.ms + "ms (api " + apiMs + "ms)", { "User-Agent": UA }
        ));
      }
      return dedupAndCap(out.concat(backupItems()));
    }).catch(function () {
      // Playlist fetch failed: emit everything unverified rather than miss.
      return dedupAndCap([makeStreamItem(
        "VidRock " + primary.name, primary.url, primary.lang,
        parseHeight("", primary.url), false, "HLS • unverified", { "User-Agent": UA }
      )].concat(backupItems()));
    });
  }).catch(function () { return []; });
}

// ── Step 2: Vidora Prism JSON fallback ──────────────────────────────────────

function tryVidoraPrism(idStr, isTv, se, ep) {
  var url = isTv
    ? VIDORA_STREAM + "/mbox?tmdbId=" + encodeURIComponent(idStr) + "&type=tv&seasonId=" + se + "&episodeId=" + ep
    : VIDORA_STREAM + "/mbox?tmdbId=" + encodeURIComponent(idStr) + "&type=movie";
  var t0 = nowMs();

  return withTimeout(
    fetch(url, {
      headers: {
        "User-Agent": UA,
        "Referer": VIDORA_SITE + "/",
        "Origin": VIDORA_SITE,
        "Accept": "application/json"
      }
    }).then(function (r) {
      if (!r.ok) throw new Error("HTTP " + r.status);
      return r.json();
    }),
    VIDORA_MS
  ).then(function (payload) {
    var ms = Math.round(nowMs() - t0);
    var tracks = Array.isArray(payload && payload.tracks) ? payload.tracks : [];
    var mp4s = [];
    var hls = [];
    for (var i = 0; i < tracks.length; i++) {
      var tr = tracks[i];
      var u = String((tr && tr.url) || "").trim();
      if (!u || !isSafeHttpsUrl(u)) continue;
      if (containsPlaceholderMarker(u) || containsPlaceholderMarker(tr.quality) || containsPlaceholderMarker(tr.lang)) continue;
      var kind = String((tr && tr.kind) || "").toLowerCase();
      var low = u.toLowerCase();
      if (kind === "dash" || kind === "mpd" || low.indexOf(".mpd") !== -1) continue;
      var isMp4 = kind === "mp4" || (kind !== "hls" && kind !== "m3u8" && low.indexOf(".mp4") !== -1);
      var headers = { "User-Agent": UA };
      if (isHlsLolHost(u)) headers["Referer"] = VIDORA_SITE + "/";
      var item = makeStreamItem(
        "Vidora", u, normalizeLang(tr.lang), parseHeight(tr.quality, u), isMp4,
        (isMp4 ? "MP4" : "HLS") + " • " + ms + "ms", headers
      );
      if (isMp4) mp4s.push(item);
      else hls.push(item);
    }

    if (mp4s.length) {
      mp4s.sort(function (a, b) { return rankFallbackStream(b) - rankFallbackStream(a); });
      return dedupAndCap(mp4s);
    }
    if (!hls.length) return [];
    hls.sort(function (a, b) { return rankFallbackStream(b) - rankFallbackStream(a); });

    // Verify at most the top 1 HLS playlist (avoid fan-out).
    var top = hls[0];
    return withTimeout(
      fetch(top.url, {
        headers: { "User-Agent": UA, "Referer": VIDORA_SITE + "/", "Origin": VIDORA_SITE }
      }).then(function (r) {
        if (!r.ok) throw new Error("HTTP " + r.status);
        return r.text();
      }),
      PLAYLIST_MS
    ).then(function (text) {
      var trimmed = String(text || "").replace(/^\s+/, "");
      if (trimmed.indexOf("#EXTM3U") !== 0 || containsPlaceholderMarker(text)) return [];
      if (text.indexOf("#EXT-X-STREAM-INF") === -1 && isSuspiciousM3u8(text)) return [];
      return [top];
    }).catch(function () { return []; });
  }).catch(function () { return []; });
}

// ── Step 3: MovySX fallback (miami -> seattle) ──────────────────────────────

function fetchMovyShard(shard, qs, seed, tmdbIdNum) {
  var t0 = nowMs();
  return withTimeout(
    fetch(MOVY_API + "/" + shard + "/sources?" + qs, {
      headers: {
        "User-Agent": UA,
        "Referer": MOVY_REFERER,
        "Origin": MOVY_ORIGIN,
        "Accept": "application/json, text/plain, */*",
        "Accept-Language": "en-US,en;q=0.9"
      }
    }).then(function (r) { return r.ok ? r.text() : null; }),
    MOVY_MS
  ).then(function (body) {
    if (!body) return [];
    var ms = Math.round(nowMs() - t0);
    var payload = JSON.parse(decryptMovysx(body, seed, tmdbIdNum));
    var sources = Array.isArray(payload && payload.sources) ? payload.sources : [];
    var out = [];
    for (var k = 0; k < sources.length; k++) {
      var src = sources[k];
      var u = String((src && (src.url || src.file)) || "").trim();
      if (!u || !isSafeHttpsUrl(u)) continue;
      var qStr = String((src && src.quality) || "auto");
      var langStr = String((src && (src.lang || src.language)) || "");
      var isMp4 = u.toLowerCase().indexOf(".mp4") !== -1;
      out.push(makeStreamItem(
        "MovySX", u, normalizeLang(qStr + " " + langStr, true), parseHeight(qStr, u), isMp4,
        (isMp4 ? "MP4" : "HLS") + " • " + ms + "ms",
        { "User-Agent": UA, "Referer": MOVY_REFERER, "Origin": MOVY_ORIGIN }
      ));
    }
    out.sort(function (a, b) { return rankFallbackStream(b) - rankFallbackStream(a); });
    return dedupAndCap(out);
  }).catch(function () { return []; });
}

function tryMovysxFallback(idStr, tmdbIdNum, isTv, se, ep) {
  return withTimeout(
    fetch(MOVY_API + "/seed?mediaId=" + encodeURIComponent(idStr), {
      headers: {
        "User-Agent": UA,
        "Referer": MOVY_REFERER,
        "Origin": MOVY_ORIGIN,
        "Accept-Language": "en-US,en;q=0.9"
      }
    }).then(function (r) {
      if (!r.ok) throw new Error("seed HTTP " + r.status);
      return r.json();
    }),
    MOVY_MS
  ).then(function (d) {
    var seed = d && typeof d.seed === "string" ? d.seed.trim() : "";
    if (!seed) return [];
    var qs =
      "mediaType=" + (isTv ? "tv" : "movie") +
      "&tmdbId=" + encodeURIComponent(idStr) +
      "&episodeId=" + ep +
      "&seasonId=" + se +
      "&enc=2" +
      "&seed=" + encodeURIComponent(seed);
    return fetchMovyShard(MOVY_SHARDS[0], qs, seed, tmdbIdNum).then(function (list) {
      if (list && list.length) return list;
      return fetchMovyShard(MOVY_SHARDS[1], qs, seed, tmdbIdNum);
    });
  }).catch(function () { return []; });
}

// ── Step 4: VidSrc (embed -> iframe -> vs_src.php JSON -> media scan) ───────

function tryVidsrc(idStr, isTv, se, ep) {
  var embedUrl = isTv
    ? VIDSRC_SITE + "/embed/tv/" + encodeURIComponent(idStr) + "/" + se + "/" + ep
    : VIDSRC_SITE + "/embed/movie/" + encodeURIComponent(idStr);
  var t0 = nowMs();

  return withTimeout(
    fetch(embedUrl, {
      headers: { "User-Agent": UA, "Accept": "text/html" }
    }).then(function (r) {
      if (!r.ok) throw new Error("HTTP " + r.status);
      return r.text();
    }),
    VIDSRC_MS
  ).then(function (html) {
    // 1. Find the player iframe.
    var m = String(html).match(/<iframe[^>]+src="([^"]+)"/);
    if (!m) return [];
    var inner = resolveUrl(embedUrl, m[1].replace(/&amp;/g, "&"));
    if (!isSafeHttpsUrl(inner)) return [];

    // 2. Fetch the inner player page; find its data-api endpoint.
    return withTimeout(
      fetch(inner, {
        headers: { "User-Agent": UA, "Referer": embedUrl, "Accept": "text/html" }
      }).then(function (r) {
        if (!r.ok) throw new Error("HTTP " + r.status);
        return r.text();
      }),
      VIDSRC_MS
    ).then(function (page) {
      var apiM = String(page).match(/data-api="([^"]+)"/);
      var candidates = [];
      if (apiM) {
        var apiPath = apiM[1].replace(/&amp;/g, "&");
        candidates.push(resolveUrl(inner, apiPath));
      }
      // Fallback guesses if data-api is missing.
      var originM = String(inner).match(/^(https?:\/\/[^/?#]+)/i);
      if (originM) {
        var base = originM[1];
        var typeStr = isTv ? "tv" : "movie";
        candidates.push(base + "/vs_src.php?type=" + typeStr + "&id=" + encodeURIComponent(idStr) +
          (isTv ? "&season=" + se + "&episode=" + ep : ""));
        candidates.push(base + "/data/api.php?type=" + typeStr + "&id=" + encodeURIComponent(idStr) +
          (isTv ? "&season=" + se + "&episode=" + ep : ""));
      }

      // 3. Try each API candidate until one yields media URLs or a .src embed.
      function tryCandidate(i) {
        if (i >= candidates.length) return Promise.resolve([]);
        return withTimeout(
          fetch(candidates[i], {
            headers: {
              "User-Agent": UA,
              "Referer": inner,
              "Accept": "application/json, text/plain, */*"
            }
          }).then(function (r) {
            if (!r.ok) throw new Error("HTTP " + r.status);
            return r.text();
          }),
          VIDSRC_MS
        ).then(function (body) {
          var ms = Math.round(nowMs() - t0);
          var direct = extractMediaUrls(body, 4);
          if (direct.length) {
            var items = [];
            for (var d = 0; d < direct.length; d++) {
              var isMp4 = direct[d].toLowerCase().indexOf(".mp4") !== -1;
              items.push(makeStreamItem(
                "VidSrc", direct[d], "Unknown", parseHeight("", direct[d]), isMp4,
                (isMp4 ? "MP4" : "HLS") + " • " + ms + "ms",
                { "User-Agent": UA, "Referer": inner }
              ));
            }
            items.sort(function (a, b) { return rankFallbackStream(b) - rankFallbackStream(a); });
            return dedupAndCap(items);
          }
          // Maybe a JSON wrapper with a .src embed URL to chase.
          var srcM = String(body).match(/"src"\s*:\s*"(https?:[^"]+)"/);
          if (srcM) {
            var srcUrl = srcM[1].replace(/\\u0026/g, "&").replace(/\\\//g, "/");
            if (isSafeHttpsUrl(srcUrl)) {
              return withTimeout(
                fetch(srcUrl, {
                  headers: { "User-Agent": UA, "Referer": inner }
                }).then(function (r) {
                  if (!r.ok) throw new Error("HTTP " + r.status);
                  return r.text();
                }),
                VIDSRC_MS
              ).then(function (page2) {
                var urls = extractMediaUrls(page2, 4);
                var items2 = [];
                for (var u = 0; u < urls.length; u++) {
                  var mp4 = urls[u].toLowerCase().indexOf(".mp4") !== -1;
                  items2.push(makeStreamItem(
                    "VidSrc", urls[u], "Unknown", parseHeight("", urls[u]), mp4,
                    (mp4 ? "MP4" : "HLS") + " • " + ms + "ms",
                    { "User-Agent": UA, "Referer": srcUrl }
                  ));
                }
                if (items2.length) return dedupAndCap(items2);
                return tryCandidate(i + 1);
              }).catch(function () { return tryCandidate(i + 1); });
            }
          }
          return tryCandidate(i + 1);
        }).catch(function () { return tryCandidate(i + 1); });
      }
      return tryCandidate(0);
    });
  }).catch(function () { return []; });
}

// ── Step 5: Superembed JSON API (optional; needs a free API key) ────────────

function trySuperembed(idStr, isTv, se, ep) {
  if (!SUPEREMBED_API_KEY) return Promise.resolve([]);
  var path = isTv
    ? "series/tmdb/" + encodeURIComponent(idStr) + "/" + se + "/" + ep
    : "movie/tmdb/" + encodeURIComponent(idStr);
  var url = SUPEREMBED_API + "/embed/" + path + "?api_key=" + encodeURIComponent(SUPEREMBED_API_KEY);
  var t0 = nowMs();

  return withTimeout(
    fetch(url, {
      headers: { "User-Agent": UA, "Accept": "application/json" }
    }).then(function (r) {
      if (!r.ok) throw new Error("HTTP " + r.status);
      return r.json();
    }),
    SUPEREMBED_MS
  ).then(function (payload) {
    var ms = Math.round(nowMs() - t0);
    var links = Array.isArray(payload && payload.links) ? payload.links : [];
    var items = [];
    for (var i = 0; i < links.length && items.length < 4; i++) {
      var lk = links[i];
      var embed = String((lk && (lk.embed_url || lk.link || lk.url)) || "").trim();
      if (!embed || !isSafeHttpsUrl(embed)) continue;
      // Resolve each embed page to direct media URLs (best effort, max 4 links).
      items.push({ embed: embed, label: String((lk && (lk.title || lk.provider || lk.quality)) || "Superembed") });
    }
    if (!items.length) return [];

    function resolveOne(i) {
      if (i >= items.length) return Promise.resolve([]);
      return withTimeout(
        fetch(items[i].embed, {
          headers: { "User-Agent": UA, "Accept": "text/html" }
        }).then(function (r) {
          if (!r.ok) throw new Error("HTTP " + r.status);
          return r.text();
        }),
        SUPEREMBED_MS
      ).then(function (body) {
        var urls = extractMediaUrls(body, 3);
        var out = [];
        for (var u = 0; u < urls.length; u++) {
          var mp4 = urls[u].toLowerCase().indexOf(".mp4") !== -1;
          out.push(makeStreamItem(
            "Superembed", urls[u], "Unknown", parseHeight("", urls[u]), mp4,
            (mp4 ? "MP4" : "HLS") + " • " + ms + "ms",
            { "User-Agent": UA, "Referer": items[i].embed }
          ));
        }
        return out;
      }).catch(function () { return []; }).then(function (resolved) {
        if (resolved.length) return resolved;
        return resolveOne(i + 1);
      });
    }
    return resolveOne(0).then(function (list) {
      if (!list.length) return [];
      list.sort(function (a, b) { return rankFallbackStream(b) - rankFallbackStream(a); });
      return dedupAndCap(list);
    });
  }).catch(function () { return []; });
}

// ── Waterfall orchestrator ──────────────────────────────────────────────────

function formatStreams(list) {
  var ranked = applyAudioRanking(list);
  return ranked.slice(0, MAX_RESULTS).map(function (s, idx) {
    var rank = idx + 1;
    var qLabel = s.height >= 2160 ? "4K" : s.height + "p";
    var bolt = idx === 0 ? "⚡ " : "";
    var prefix = rank + ". " + bolt;
    return {
      name: prefix + "OrbitBox • " + qLabel,
      title: prefix + qLabel + " • " + s.speedTag + " • " + s.lang + " • " + s.source,
      url: s.url,
      quality: qLabel,
      size: s.speedTag,
      language: s.lang,
      provider: "OrbitBox Fast",
      type: s.isMp4 ? "mp4" : "hls",
      headers: s.headers
    };
  });
}

var STEP_NAMES = ["vidrock", "vidora", "movysx", "vidsrc", "superembed"];

function getStreams(tmdbId, mediaType, season, episode, _noConvert) {
  var idStr = String(tmdbId || "").trim();
  // Provider APIs want TMDB numeric ids; Nuvio/Stremio often hand us IMDb
  // ids. Convert once here so the waterfall — and standalone plugin use —
  // always gets a usable id, whether or not the caller pre-converted.
  if (!_noConvert && /^tt\d+$/i.test(idStr)) {
    return new Promise(function (resolve) {
      convertImdbToTmdb(idStr, mediaType, function (converted) {
        resolve(getStreams(converted || idStr, mediaType, season, episode, true));
      });
    });
  }
  // Accept TMDB numeric ids, IMDb ids (tt...) or prefixed forms (tmdb:27205).
  var tmdbIdNum = parseInt(idStr, 10);
  if (isNaN(tmdbIdNum)) {
    // Try to salvage a number from prefixed ids like "tmdb:27205" or "tt1399:1:1"
    var dm = idStr.match(/(\d{2,8})/);
    if (dm) tmdbIdNum = parseInt(dm[1], 10);
  }
  // Strip a leading tmdb: prefix for providers that want the bare id.
  idStr = idStr.replace(/^tmdb:/i, "");
  debugBeacon("start", { id: idStr, rawId: String(tmdbId), type: String(mediaType), season: season, episode: episode, idValid: !isNaN(tmdbIdNum) });
  if (!idStr) return Promise.resolve([]);
  var isTv = mediaType === "tv" || mediaType === "series" || (season != null && episode != null);
  var se = season != null ? Number(season) : 1;
  var ep = episode != null ? Number(episode) : 1;

  var steps = [
    function () { return tryVidrock(idStr, isTv, se, ep); },
    function () { return tryVidoraPrism(idStr, isTv, se, ep); },
    function () { return tryMovysxFallback(idStr, tmdbIdNum, isTv, se, ep); },
    function () { return tryVidsrc(idStr, isTv, se, ep); },
    function () { return trySuperembed(idStr, isTv, se, ep); }
  ];

  var collected = [];

  function runStep(i) {
    // Query every provider (each is a distinct streaming source, so we want the
    // source diversity), merge + dedup, then cap at MAX_RESULTS. MIN_STOP is the
    // minimum number of streams we consider "enough" — the waterfall runs past
    // it to gather options from all sources before the final cap is applied.
    if (i >= steps.length) {
      return Promise.resolve(collected);
    }
    return steps[i]().then(function (list) {
      debugBeacon("step", { step: STEP_NAMES[i], n: list ? list.length : 0 });
      if (list && list.length) {
        // Merge without URL/card duplicates.
        var seen = {};
        for (var c = 0; c < collected.length; c++) seen[collected[c].url] = true;
        for (var j = 0; j < list.length; j++) {
          if (!seen[list[j].url]) {
            seen[list[j].url] = true;
            collected.push(list[j]);
          }
        }
      }
      return runStep(i + 1);
    }).catch(function (err) {
      debugBeacon("stepError", { step: STEP_NAMES[i], msg: String(err && err.message ? err.message : err) });
      return runStep(i + 1);
    });
  }

  return runStep(0).then(function (all) {
    debugBeacon("done", { total: all.length });
    if (!all.length) return [];
    all.sort(function (a, b) { return rankFallbackStream(b) - rankFallbackStream(a); });
    return formatStreams(dedupAndCap(all));
  }).catch(function (err) {
    debugBeacon("fatal", { msg: String(err && err.message ? err.message : String(err)) });
    console.error("[OrbitBox] Error:", err && err.message ? err.message : String(err));
    return [];
  });
}

module.exports = {
  getStreams: getStreams,
  formatStreams: formatStreams,
  applyAudioRanking: applyAudioRanking,
  // Exposed for local testing
  _internal: {
    decryptVidrockUrl: decryptVidrockUrl,
    decryptMovysx: decryptMovysx,
    parseMasterVariants: parseMasterVariants,
    extractMediaUrls: extractMediaUrls,
    convertImdbToTmdb: convertImdbToTmdb
  }
};