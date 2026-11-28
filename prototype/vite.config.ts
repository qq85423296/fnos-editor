import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  base: './',
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    port: 37300,
  },
  preview: {
    host: '127.0.0.1',
    port: 37301,
  },
  build: {
    target: 'es2022',
    sourcemap: true,
  },
});
