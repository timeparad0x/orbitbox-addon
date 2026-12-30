const t = require("fs").readFileSync("scripts/.vs2.html", "utf8");
const all = t.match(/<iframe[^>]*>/g) || [];
console.log("all iframes:", all);
const urls = [...new Set((t.match(/https?:\/\/[^"'\s<>()]+/g) || []))].slice(0, 30);
console.log("urls:\n  " + urls.join("\n  "));