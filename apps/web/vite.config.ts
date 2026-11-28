import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  base: './',
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    port: 37000,
  },
  preview: {
    host: '127.0.0.1',
    port: 37001,
  },
  build: {
    target: 'es2022',
    sourcemap: true,
    rollupOptions: {
      output: {
        manualChunks(id: string) {
          if (id.includes('/node_modules/@trimjs/')) return 'fnos-sdk';
          if (id.includes('/node_modules/react/') || id.includes('/node_modules/react-dom/') || id.includes('/node_modules/zustand/')) return 'react-vendor';
          if (id.includes('/node_modules/@codemirror/language-data/') || id.includes('/node_modules/@codemirror/legacy-modes/')) return undefined;
          if (id.includes('/node_modules/@codemirror/lang-')) return undefined;
          if (id.includes('/node_modules/codemirror/') || id.includes('/node_modules/@codemirror/')) return 'codemirror-core';
          return undefined;
        },
      },
    },
  },
});
