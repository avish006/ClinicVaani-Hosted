// Serve the built dashboard and proxy its API on a single loopback origin.
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer, request } from "node:http";
import { extname, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const dist = fileURLToPath(new URL("../dist/", import.meta.url));
const apiPort = Number(process.env.PORT || 8787);
const webPort = Number(process.env.PUBLIC_WEB_PORT || 8790);
const mime = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8", ".json": "application/json",
  ".svg": "image/svg+xml", ".png": "image/png", ".webp": "image/webp",
  ".jpg": "image/jpeg", ".ico": "image/x-icon", ".ttf": "font/ttf", ".woff2": "font/woff2",
};

export function createWebServer(apiPort) {
  return createServer(async (req, res) => {
    const url = new URL(req.url || "/", "http://localhost");
    if (url.pathname === "/health" || /^\/(api|pay)(\/|$)/.test(url.pathname)) {
      const upstream = request({
        hostname: "127.0.0.1", port: apiPort, method: req.method, path: req.url,
        headers: { ...req.headers, host: `127.0.0.1:${apiPort}` }, timeout: 30000,
      }, (response) => {
        res.writeHead(response.statusCode, response.headers);
        response.pipe(res);
      });
      upstream.on("timeout", () => upstream.destroy());
      upstream.on("error", () => {
        if (res.headersSent) return res.destroy();
        res.writeHead(502, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "The API is starting or unavailable." }));
      });
      req.on("aborted", () => upstream.destroy());
      req.pipe(upstream);
      return;
    }
    if (req.method !== "GET" && req.method !== "HEAD") {
      res.writeHead(405, { Allow: "GET, HEAD" });
      return res.end();
    }
    let path;
    try {
      const decoded = decodeURIComponent(url.pathname);
      if (/(^|[\\/])\./.test(decoded)) { res.writeHead(404); return res.end(); }
      path = resolve(dist, "." + decoded);
    }
    catch { res.writeHead(400); return res.end(); }
    const root = resolve(dist);
    if (path !== root && !path.startsWith(root + sep)) {
      res.writeHead(403);
      return res.end();
    }
    let info = await stat(path).catch(() => null);
    if (!info?.isFile()) {
      if (extname(path)) { res.writeHead(404); return res.end(); }
      path = resolve(dist, "index.html");
      info = await stat(path).catch(() => null);
    }
    if (!info?.isFile()) { res.writeHead(503); return res.end("Build the dashboard first."); }
    res.writeHead(200, {
      "Content-Type": mime[extname(path)] || "application/octet-stream",
      "Content-Length": info.size,
      "Cache-Control": extname(path) === ".html" ? "no-cache" : "public, max-age=3600",
      "X-Content-Type-Options": "nosniff",
    });
    if (req.method === "HEAD") return res.end();
    createReadStream(path).on("error", () => res.destroy()).pipe(res);
});
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const server = createWebServer(apiPort);
  server.listen(webPort, "127.0.0.1", () => console.log(`Local dashboard http://127.0.0.1:${webPort}`));
  process.on("SIGTERM", () => server.close(() => process.exit()));
}
