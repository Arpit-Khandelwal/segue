import { defineConfig } from "cf/config";

// Cloudflare deploy of the static build: `npm run build && npx cf deploy dist`.
export default defineConfig({
  worker: {
    name: "segue-web",
    compatibilityDate: "2026-12-01",
    domains: ["segue.arpitkhandelwal.com"],
  },
});
