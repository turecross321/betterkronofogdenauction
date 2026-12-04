import { defineConfig } from 'vite'

export default defineConfig({
  ssr: { noExternal: true },
  build: {
    ssr: 'src/server/index.ts',
    target: 'node24',
    outDir: 'dist-server',
    emptyOutDir: true,
    rolldownOptions: { external: ['cloudflare:sockets'], output: { entryFileNames: 'index.mjs' } },
  },
})
