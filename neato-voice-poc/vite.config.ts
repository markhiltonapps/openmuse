import { defineConfig } from "vite";

// Builds the page into ./dist, which the Worker serves as static assets.
export default defineConfig({
  // The SDK bundles LiveKit's WebRTC client, which is most of the size.
  build: { outDir: "dist", emptyOutDir: true, chunkSizeWarningLimit: 900 },
});
