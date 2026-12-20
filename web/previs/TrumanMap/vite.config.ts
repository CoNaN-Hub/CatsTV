import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

export default defineConfig(({ mode }) => ({
  base: './',
  plugins: [vue()],
  // The embedded editor is already lazy-loaded in a frame. Keep its runtime
  // together so a rebuild cannot remove a pending scene or exporter chunk.
  build: {
    outDir: mode === "catstv" ? "dist/embedded" : "dist",
    emptyOutDir: mode === "catstv",
    target: 'es2022',
    rollupOptions: mode === "catstv"
      ? { input: "studio.html", output: { codeSplitting: false } }
      : { input: ["index.html", "studio.html"] },
    chunkSizeWarningLimit: 17000,
  },
}))
