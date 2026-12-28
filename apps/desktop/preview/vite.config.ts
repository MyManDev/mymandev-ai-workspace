import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const root = fileURLToPath(new URL(".", import.meta.url));
const renderer = fileURLToPath(new URL("../src/renderer", import.meta.url));
const shared = fileURLToPath(new URL("../src/shared", import.meta.url));

/**
 * The cache of this worktree. It is outside node_modules, which worktrees can
 * share, and not one folder for all of them: Vite deletes a cache that
 * another folder's preview made, also while that preview runs.
 */
const cache = join(
  tmpdir(),
  `mymandev-desktop-preview-${createHash("sha256").update(root).digest("hex").slice(0, 12)}`,
);

export default defineConfig({
  root,
  cacheDir: process.env["PREVIEW_CACHE_DIR"] ?? cache,
  plugins: [react()],
  server: {
    host: "127.0.0.1",
    port: 5199,
    strictPort: true,
    fs: { allow: [root, renderer, shared] },
  },
});
