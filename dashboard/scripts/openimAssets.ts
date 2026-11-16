import { createReadStream, readFileSync } from "node:fs";
import path from "node:path";
import type { Plugin } from "vite";

const ASSETS = path.resolve(
  __dirname,
  "../node_modules/@openim/wasm-client-sdk/assets",
);
const FILES: Record<string, string> = {
  "openIM.wasm": "application/wasm",
  "sql-wasm.wasm": "application/wasm",
  "wasm_exec.js": "text/javascript",
};

/**
 * Ship the OpenIM web SDK runtime (Go wasm core, sql.js, Go glue) same-origin
 * under `openim/<sdk version>/`, so the directory can be cached immutably.
 * Exposes that directory to the app as `__OPENIM_ASSET_DIR__`.
 */
export function openimAssets(): Plugin {
  const version = readFileSync(path.join(ASSETS, "version"), "utf8").trim();
  const dir = `openim/${version}/`;
  return {
    name: "octop-openim-assets",
    config() {
      return { define: { __OPENIM_ASSET_DIR__: JSON.stringify(dir) } };
    },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = req.url?.split("?")[0] ?? "";
        const at = url.indexOf(`/${dir}`);
        if (at < 0) return next();
        const name = url.slice(at + dir.length + 1);
        const type = FILES[name];
        if (!type) return next();
        res.setHeader("Content-Type", type);
        createReadStream(path.join(ASSETS, name)).pipe(res);
      });
    },
    generateBundle() {
      for (const name of Object.keys(FILES)) {
        this.emitFile({
          type: "asset",
          fileName: `${dir}${name}`,
          source: readFileSync(path.join(ASSETS, name)),
        });
      }
    },
  };
}
