import { defineConfig } from 'vite';

// 仅构建 Capacitor 壳内的扩音路由验证页（native-app/ → native-dist/）。
export default defineConfig({
  root: 'native-app',
  base: './',
  server: {
    host: '0.0.0.0',
    port: 5174,
    strictPort: true,
    allowedHosts: true,
  },
  build: {
    outDir: '../native-dist',
    emptyOutDir: true,
    target: 'es2020',
  },
});
