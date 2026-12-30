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

function logLine(status, req, extra) {
  console.log(new Date().toISOString() + " [" + status + "] " + req.method + " " + req.url +
    " ip=" + (req.socket && req.socket.remoteAddress || "?") +
    " UA=" + (req.headers["user-agent"] || "-") + (extra ? " " + extra : ""));
}

http.createServer(function (req, res) {
  var urlPath = decodeURIComponent(req.url.split("?")[0]);
  logLine("...", req);
  if (urlPath === "/") urlPath = "/manifest.json";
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