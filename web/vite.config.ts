import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath, URL } from "node:url";
import { defineConfig, type Plugin } from "vite";

import { readPrettyLatticeVersion } from "./projectMetadata";

const apiTarget = process.env.PRETTY_LATTICE_API_URL ?? "http://127.0.0.1:8765";
const prettyLatticeVersion = readPrettyLatticeVersion();
const apiProxy = {
  "/api": {
    target: apiTarget,
    changeOrigin: true,
  },
};

function devFaviconPlugin(): Plugin {
  return {
    name: "pretty-lattice-dev-favicon",
    apply: "serve",
    transformIndexHtml(html) {
      return html.replace('href="/favicon.svg"', 'href="/favicon.dev.svg"');
    },
  };
}

function devRenderRoutePlugin(): Plugin {
  return {
    name: "pretty-lattice-dev-render-route",
    configureServer(server) {
      server.middlewares.use((req, _res, next) => {
        if (req.url === "/render" || req.url?.startsWith("/render?")) {
          req.url = req.url.replace(/^\/render\b/, "/render.html");
        }
        next();
      });
    },
  };
}

export default defineConfig({
  define: {
    "import.meta.env.VITE_PRETTY_LATTICE_VERSION": JSON.stringify(prettyLatticeVersion),
  },
  plugins: [devFaviconPlugin(), devRenderRoutePlugin(), react(), tailwindcss()],
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  server: {
    port: 5173,
    strictPort: true,
    proxy: apiProxy,
  },
  preview: {
    port: 4173,
    strictPort: true,
    proxy: apiProxy,
  },
  build: {
    chunkSizeWarningLimit: 2000,
    rollupOptions: {
      input: {
        index: fileURLToPath(new URL("./index.html", import.meta.url)),
        render: fileURLToPath(new URL("./render.html", import.meta.url)),
      },
    },
  },
});
