import { defineConfig } from 'vite';

export default defineConfig({
  server: {
    host: '::',
    port: 8080,
  },
  build: {
    target: 'es2020',
    cssCodeSplit: true,
    minify: 'esbuild',
  },
});
