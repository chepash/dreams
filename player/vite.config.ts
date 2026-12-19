import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { defineConfig, type Plugin } from "vite";

/** Dev only: POST /__shot?name=x saves a PNG frame to ../out/player-shots/x.png (for comparing with the game). */
function shots(): Plugin {
  const folder = resolve(__dirname, "../out/player-shots");
  return {
    name: "lodreams-shots",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use("/__shot", (req, res) => {
        const name = new URL(req.url ?? "", "http://x").searchParams.get("name")?.replace(/[^\w.-]/g, "_") || "shot";
        const chunks: Buffer[] = [];
        req.on("data", (c: Buffer) => chunks.push(c));
        req.on("end", () => {
          mkdirSync(folder, { recursive: true });
          writeFileSync(resolve(folder, `${name}.png`), Buffer.concat(chunks));
          res.end("ok");
        });
      });
    },
  };
}

export default defineConfig({
  base: "./",
  server: { port: 5180 },
  plugins: [shots()],
});
