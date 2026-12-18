import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const extensionDir = fileURLToPath(new URL("../extension/", import.meta.url));

// 本地开发时只把插件里的 core/ 和 icons/ 借给页面用（页面里起一个内存引擎看样子）。
// 不能把整个 extension 目录当静态目录，不然会把上次编译出的 dashboard.html 当成页面。
function serveExtensionFiles(): Plugin {
  return {
    name: "serve-extension-files",
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const path = (req.url || "").split("?")[0];
        if (!/^\/(core|icons)\/[\w.-]+$/.test(path)) return next();
        try {
          const body = await readFile(extensionDir + path.slice(1));
          res.setHeader("Content-Type", path.endsWith(".js") ? "text/javascript" : "image/png");
          res.end(body);
        } catch {
          next();
        }
      });
    },
  };
}

// 侧栏（side.html）和大页面（dashboard.html）打包进插件目录，共用 extension/assets/。
export default defineConfig({
  plugins: [react(), tailwindcss(), serveExtensionFiles()],
  base: "./",
  publicDir: false,
  build: {
    outDir: "../extension",
    emptyOutDir: false,
    assetsDir: "assets",
    // 文件名不带随机串，每次编译直接盖掉旧的，安装包里不会攒下没用的文件。
    rollupOptions: {
      input: ["dashboard.html", "side.html"],
      output: { entryFileNames: "assets/[name].js", chunkFileNames: "assets/[name].js", assetFileNames: "assets/[name][extname]" },
    },
  },
  server: { port: 5287, strictPort: true },
});
