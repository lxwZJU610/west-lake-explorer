import { defineConfig } from "vite";

export default defineConfig({
  base: "./",
  server: {
    host: "127.0.0.1",
    port: 5180,
    strictPort: false,
    watch: {
      /**
       * Never watch generated artefacts, browser profiles or test output.
       *
       * Rationale: the file watcher is recursive, so any tool that writes into
       * the project (an automation browser profile, a screenshot folder, a
       * build output dir) can make Vite's chokidar watcher hit Windows
       * `EBUSY: resource busy or locked` on files that the other process holds
       * open. Those errors are noise, and each one costs a failed read.
       */
      ignored: [
        "**/.chrome*/**",
        "**/dist/**",
        "**/artifacts/**",
        "**/node_modules/**",
        "**/.npm-cache/**",
        "**/*.glb",
      ],
    },
  },
  build: {
    target: "es2020",
    outDir: "dist",
    assetsInlineLimit: 0,
    chunkSizeWarningLimit: 1600,
    rollupOptions: {
      output: {
        // Keep Three.js in its own chunk so scene code can be cached
        // separately across rebuilds.
        manualChunks(id: string) {
          if (id.includes("node_modules/three")) return "three";
          return undefined;
        },
      },
    },
  },
});
