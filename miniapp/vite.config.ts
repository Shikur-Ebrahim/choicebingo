import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import crypto from 'crypto';

function sha256Hex(val: string): string {
  return crypto.createHash('sha256').update(val).digest('hex');
}

export default defineConfig(({ mode }) => {
  const env = { ...loadEnv(mode, process.cwd(), ''), ...process.env };
  const clean = (v?: string) => (v || '').trim().replace(/^["']|["']$/g, '').trim();

  const saId = clean(
    env.SUPER_ADMIN_ID ||
    env.VITE_SUPER_ADMIN_ID ||
    env.SUPERADMIN_ID ||
    env.VITE_SUPERADMIN_ID
  );
  const saPass = clean(
    env.SUPER_ADMIN_PASSWORD ||
    env.VITE_SUPER_ADMIN_PASSWORD ||
    env.SUPERADMIN_PASSWORD ||
    env.VITE_SUPERADMIN_PASSWORD
  );

  return {
    plugins: [react()],
    define: {
      __SUPER_ADMIN_ID_HASH__: JSON.stringify(saId ? sha256Hex(saId) : ''),
      __SUPER_ADMIN_PASS_HASH__: JSON.stringify(saPass ? sha256Hex(saPass) : ''),
    },
    server: { port: 5173, host: true },
    build: {
      outDir: 'dist',
      minify: 'terser',
      terserOptions: {
        compress: {
          drop_console: true,   // Remove all console.log in production
          drop_debugger: true,
        },
      },
      rollupOptions: {
        output: {
          // Split vendor libraries into separate cacheable chunks
          manualChunks: {
            react: ['react', 'react-dom'],
            router: ['react-router-dom'],
            zustand: ['zustand'],
          },
        },
      },
      // Increase chunk warning limit
      chunkSizeWarningLimit: 600,
    },
  };
});
