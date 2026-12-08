import { defineConfig } from 'vite';

/*
 * Bundles the receipt assistant's command-line device for Node, or with
 * `--mode mcp` the same commands as an MCP server (src/agent/mcp-main.ts).
 *
 * Kept apart from vite.config.ts on purpose: none of the app's plugins
 * belong here, and a service worker generated for a command-line tool would
 * be nonsense. Dependencies stay external and are loaded from node_modules,
 * because this only ever runs from a checkout of the repository.
 */
export default defineConfig(({ mode }) => ({
  // The app's public folder holds the OCR engine; none of it belongs here.
  publicDir: false,
  /*
   * Everything bundled into the one file, dependencies included. The
   * receipt watcher runs it from a directory of its own on the server, not
   * from a checkout whose node_modules an `npm ci` can pull from under it.
   */
  ssr: { noExternal: true },
  build: {
    ssr: mode === 'mcp' ? 'src/agent/mcp-main.ts' : 'src/agent/main.ts',
    outDir: 'dist-agent',
    // The two builds share the folder, each its one file.
    emptyOutDir: false,
    target: 'node20',
    rollupOptions: {
      output: {
        entryFileNames: mode === 'mcp' ? 'bokfink-mcp.mjs' : 'kontera-agent.mjs',
      },
    },
  },
}));
