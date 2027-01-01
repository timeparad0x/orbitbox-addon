// Tiny static server for the OrbitBox addon folder.
// Usage: node scripts/serve.js [port]   (default 8080, binds 127.0.0.1 only)
var http = require("http");
var fs = require("fs");
var path = require("path");

var ROOT = path.resolve(__dirname, "..");
var PORT = parseInt(process.argv[2], 10) || 8080;

var TYPES = {
  ".json": "application/json",
  ".js": "application/javascript",
  ".md": "text/plain",
  ".html": "text/html",
  ".m3u8": "application/vnd.apple.mpegurl"
};

// --- Android HTTPS helper routing ---
// Inside the OrbitBox app the bundled Node's own HTTPS/TLS stack crashes on the
// phone, so every web request is routed through a small native helper the app
// runs (ORBITBOX_HTTPS_HELPER). The helper re-issues each request with Android's
// network code and returns it. Outside the app (Termux/AntiGem) the env var is
// unset and Node uses its own fetch unchanged.
var __httpsHelper = process.env.ORBITBOX_HTTPS_HELPER;
if (__httpsHelper) {
  var __realFetch = globalThis.fetch;
  globalThis.fetch = function (url, opts) {
    opts = opts || {};
    var u = String(url);
    if (!/^https?:/i.test(u)) return __realFetch(url, opts);
    var hdrs = {};
    var h = opts.headers;
    if (h) {
      if (typeof h.forEach === "function") h.forEach(function (v, k) { hdrs[k] = v; });
      else for (var k in h) if (Object.prototype.hasOwnProperty.call(h, k)) hdrs[k] = h[k];
    }
    return __realFetch(__httpsHelper + "/proxy", {
      method: opts.method || "GET",
      headers: {
        "X-Proxied-Url": u,
        "X-Proxied-Headers": encodeURIComponent(JSON.stringify(hdrs))
      },
      body: opts.body,
      signal: opts.signal
    });
  };
}

// The resolver module (same code Nuvio's plugin runtime would execute).
var provider = require(path.join(ROOT, "providers", "orbitbox-fast.js"));

// Parse a Stremio-style id: "tt1399:1:1", "tmdb:27205", "tt1375666", "27205"
function parseStreamId(rawId) {
  var id = String(rawId || "").replace(/\.json$/i, "");
  var season = null, episode = null;
  var parts = id.split(":");
  if (parts.length >= 3 && /^\d+$/.test(parts[1]) && /^\d+$/.test(parts[2])) {
    season = parseInt(parts[1], 10);
    episode = parseInt(parts[2], 10);
    id = parts[0];
  }
  id = id.replace(/^tmdb:/i, "");
  return { id: id, season: season, episode: episode };
}

// Parse extra-args path segment: "season=1&episode=1" or "1:1"
function parseExtraArgs(raw) {
  var season = null, episode = null;
  if (!raw) return { season: season, episode: episode };
  var s = decodeURIComponent(String(raw)).replace(/\.json$/i, "");
  var qm = s.match(/season=(\d+)/); if (qm) season = parseInt(qm[1], 10);
  var em = s.match(/episode=(\d+)/); if (em) episode = parseInt(em[1], 10);
  if (season == null) {
    var cm = s.match(/^(\d+):(\d+)$/);
    if (cm) { season = parseInt(cm[1], 10); episode = parseInt(cm[2], 10); }
  }
  return { season: season, episode: episode };
}

// Map plugin-style stream objects to Stremio addon stream format.
function toStremioStreams(list) {
  return (list || []).map(function (s) {
    var out = {
      name: s.name,
      title: s.title,
      url: s.url,
      quality: s.quality,
      size: s.size,
      language: s.language,
      behaviorHints: {}
    };
    if (s.headers && Object.keys(s.headers).length) {
      out.behaviorHints.notWebReady = true;
      out.behaviorHints.proxyHeaders = { request: s.headers };
    }
    return out;
  });
}

function jsonRes(res, obj) {
  res.writeHead(200, {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Cache-Control": "no-cache"
  });
  res.end(JSON.stringify(obj));
}

// IMDb (tt...) -> TMDB numeric id via Wikidata SPARQL (free, keyless).
// P4947 = TMDB movie ID, P4983 = TMDB TV series ID. Cached in memory.
var TMDB_CACHE = {};

function tmdbFromImdb(imdbId, mediaType, cb) {
  if (TMDB_CACHE[imdbId] !== undefined) { cb(TMDB_CACHE[imdbId]); return; }
  var q = "SELECT ?m ?tv WHERE { ?item wdt:P345 \"" + imdbId + "\". " +
    "OPTIONAL { ?item wdt:P4947 ?m } OPTIONAL { ?item wdt:P4983 ?tv } } LIMIT 1";
  var url = "https://query.wikidata.org/sparql?query=" + encodeURIComponent(q) + "&format=json";
  fetch(url, {
    headers: { "User-Agent": "OrbitBoxAddon/0.2 (personal addon)" },
    signal: AbortSignal.timeout(8000)
  }).then(function (r) { return r.json(); }).then(function (j) {
    var b = ((j.results && j.results.bindings) || [])[0] || {};
    var isTv = mediaType === "series" || mediaType === "tv";
    var pick = isTv
      ? (b.tv ? b.tv.value : (b.m ? b.m.value : null))
      : (b.m ? b.m.value : (b.tv ? b.tv.value : null));
    TMDB_CACHE[imdbId] = pick;
    cb(pick);
  }).catch(function () {
    TMDB_CACHE[imdbId] = null;
    cb(null);
  });
}

function logLine(status, req, extra) {
  console.log(new Date().toISOString() + " [" + status + "] " + req.method + " " + req.url +
    " ip=" + (req.socket && req.socket.remoteAddress || "?") +
    " UA=" + (req.headers["user-agent"] || "-") + (extra ? " " + extra : ""));
}

http.createServer(function (req, res) {
  var urlPath = decodeURIComponent(req.url.split("?")[0]);
  logLine("...", req);
  if (urlPath === "/") urlPath = "/manifest.json";

  // Stremio addon stream endpoint: /stream/{type}/{id}[/extra].json
  var sm = urlPath.match(/^\/stream\/(movie|series|tv|anime)\/([^\/]+?)(?:\/([^\/]+?))?(?:\.json)?$/i);
  if (sm) {
    var type = sm[1].toLowerCase();
    if (type === "anime") type = "tv"; // anime handled as tv series
    var parsed = parseStreamId(sm[2]);
    var ex = parseExtraArgs(sm[3]);
    var season = parsed.season != null ? parsed.season : ex.season;
    var episode = parsed.episode != null ? parsed.episode : ex.episode;
    // IMDb ids need converting to TMDB numeric before the providers run.
    var resolveId = function (cb) {
      if (/^tt\d+$/i.test(parsed.id)) {
        tmdbFromImdb(parsed.id, type, function (tmdbId) { cb(tmdbId || parsed.id); });
      } else {
        cb(parsed.id);
      }
    };
    resolveId(function (id) {
      provider.getStreams(id, type, season, episode).then(function (streams) {
        jsonRes(res, { streams: toStremioStreams(streams) });
      }).catch(function () {
        jsonRes(res, { streams: [] });
      });
    });
    return;
  }

  var file = path.normalize(path.join(ROOT, urlPath));
  // Prevent path traversal outside the addon root.
  if (file.indexOf(ROOT) !== 0) {
    res.writeHead(403); res.end("forbidden");
    logLine(403, req, "path-forbidden");
    return;
  }
  fs.readFile(file, function (err, buf) {
    if (err) {
      res.writeHead(404, { "Content-Type": "text/plain" });
      res.end("not found");
      logLine(404, req, "missing=" + urlPath);
      return;
    }
    var ext = path.extname(file).toLowerCase();
    res.writeHead(200, {
      "Content-Type": (TYPES[ext] || "application/octet-stream") + "; charset=utf-8",
      "Access-Control-Allow-Origin": "*",
      "Cache-Control": "no-cache"
    });
    res.end(buf);
    logLine(200, req, buf.length + "B");
  });
}).listen(PORT, "127.0.0.1", function () {
  console.log("OrbitBox addon serving on http://127.0.0.1:" + PORT + "/manifest.json");
});