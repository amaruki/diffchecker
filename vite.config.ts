import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";

/**
 * Strict Content Security Policy for production builds.
 * Keeps `script-src 'self'` (no unsafe-inline) and restricts network connections to `'self'`,
 * reinforcing the privacy guarantee that files never leave the browser.
 *
 * NOTE for production web servers: Dedicated Web Workers (`/assets/*.worker-*.js`) only
 * inherit CSP from HTTP response headers, not from HTML `<meta>` tags. Always serve all
 * assets (including worker JS files) with the headers below.
 */
const PRODUCTION_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self'",
  "worker-src 'self'",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join("; ");

const headers = {
  "Content-Security-Policy": `${PRODUCTION_CSP}; frame-ancestors 'none'`,
  "X-Frame-Options": "DENY",
  "X-Content-Type-Options": "nosniff",
};

function productionCspPlugin(): Plugin {
  return {
    name: "diffcheck-production-csp",
    generateBundle() {
      const rules = Object.entries(headers).map(([name, value]) => `  ${name}: ${value}`);
      this.emitFile({ type: "asset", fileName: "_headers", source: ["/*", ...rules, ""].join("\n") });
      const tag = process.env.RELEASE_TAG;
      if (tag) {
        const source = JSON.stringify({ tag, version: tag.slice(1), commit: process.env.GITHUB_SHA });
        this.emitFile({ type: "asset", fileName: "version.json", source });
      }
    },
    transformIndexHtml: {
      order: "post",
      handler(html, ctx) {
        if (ctx.server) return html;
        return {
          html,
          tags: [
            {
              tag: "meta",
              attrs: { "http-equiv": "Content-Security-Policy", content: PRODUCTION_CSP },
              injectTo: "head-prepend",
            },
          ],
        };
      },
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), productionCspPlugin()],
  define: { "import.meta.env.VITE_RELEASE_TAG": JSON.stringify(process.env.RELEASE_TAG ?? "") },
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  worker: { format: "es" },
  build: {
    // Keep `?url` assets (e.g. bundled .xlsx samples) as `'self'` files instead of `data:` URLs blocked by `connect-src 'self'`.
    assetsInlineLimit: 0,
  },
  server: { port: 5173 },
  preview: { headers },
});
