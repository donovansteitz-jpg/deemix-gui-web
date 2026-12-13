import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react()],
  server: {
    host: true,
    port: 3000,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:6595',
        changeOrigin: true,
        // The API always sees this machine, so tell it who really called.
        // Without this, every device on the network would look local during development.
        configure: (proxy) => {
          proxy.on('proxyReq', (proxyReq, req) => {
            const peer = req.socket.remoteAddress;
            if (peer) proxyReq.setHeader('x-deemix-peer', peer);
          });
        },
      },
    },
  },
  preview: {
    host: true,
    port: 3000,
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: false,
  },
});
