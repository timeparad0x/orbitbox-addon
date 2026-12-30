const t = require("fs").readFileSync("scripts/.vsrc2.html", "utf8");
// Print body without scripts/styles to see structure
const body = t
  .replace(/<script[\s\S]*?<\/script>/g, "")
  .replace(/<style[\s\S]*?<\/style>/g, "");
console.log(body.slice(0, 2500));
console.log("\n--- iframe tags ---");
console.log(t.match(/<iframe[^>]*>/g));