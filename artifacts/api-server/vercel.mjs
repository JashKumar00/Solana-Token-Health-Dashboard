import { build } from "esbuild";
import { cp, mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const output = resolve(import.meta.dirname, "../../.vercel/output");
const fn = output + "/functions/api.func";
const json = (path, value) => writeFile(path, JSON.stringify(value));
await mkdir(fn, { recursive: true });
await cp(resolve(import.meta.dirname, "../jupiter-dashboard/dist/public"), output + "/static", { recursive: true });
await build({
  stdin: { contents: 'module.exports = require("./src/app").default;', resolveDir: import.meta.dirname },
  outfile: fn + "/index.cjs", platform: "node", format: "cjs", bundle: true,
  target: "node22", define: { "process.env.NODE_ENV": '"production"' }
});
await json(fn + "/.vc-config.json", {
  runtime: "nodejs22.x", handler: "index.cjs", launcherType: "Nodejs", maxDuration: 30
});
await json(output + "/config.json", {
  version: 3,
  routes: [
    { src: "/(.*)", headers: {
      "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer",
      "Content-Security-Policy": "frame-ancestors 'none'; object-src 'none'; base-uri 'self'"
    }, continue: true },
    { src: "/api/(.*)", dest: "/api" },
    { handle: "filesystem" },
    { src: "/(app|donate)/?", dest: "/index.html" }
  ]
});
