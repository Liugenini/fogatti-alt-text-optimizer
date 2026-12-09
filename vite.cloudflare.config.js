import { fileURLToPath } from "node:url";
import { cloudflare } from "@cloudflare/vite-plugin";
import { reactRouter } from "@react-router/dev/vite";
import { defineConfig } from "vite";
import tsconfigPaths from "vite-tsconfig-paths";

const workerShopifyServer = fileURLToPath(
  new URL("./app/shopify.server.worker.js", import.meta.url),
);

function workerShopifyServerPlugin() {
  return {
    name: "fogatti-worker-shopify-server",
    enforce: "pre",
    resolveId(source) {
      if (/(^|\/)shopify\.server(?:\.js)?$/.test(source)) {
        return workerShopifyServer;
      }
      return null;
    },
  };
}

export default defineConfig({
  plugins: [
    cloudflare({ viteEnvironment: { name: "ssr" } }),
    workerShopifyServerPlugin(),
    reactRouter(),
    tsconfigPaths(),
  ],
  build: {
    assetsInlineLimit: 0,
  },
  optimizeDeps: {
    include: ["@shopify/app-bridge-react"],
  },
});
