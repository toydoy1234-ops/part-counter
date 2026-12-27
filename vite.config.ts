import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig({
  base: '/part-counter/',
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['icon.svg'],
      manifest: {
        name: '부품 카운터 - 볼트·너트·페럴 수량 측정',
        short_name: '부품 카운터',
        description: '볼트, 너트, 와이어페럴 등 소형 부품의 개수를 카메라로 즉시 세는 오프라인 웹앱',
        theme_color: '#0f172a',
        background_color: '#0f172a',
        display: 'standalone',
        orientation: 'portrait',
        start_url: '/part-counter/',
        scope: '/part-counter/',
        icons: [
          {
            src: 'icon.svg',
            sizes: 'any',
            type: 'image/svg+xml',
            purpose: 'any maskable',
          },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,svg,png,ico,woff2}'],
        globIgnores: ['**/._*'],
      },
    }),
  ],
  worker: {
    format: 'es',
  },
  test: {
    // The external drive creates macOS AppleDouble files (._*) next to sources
    exclude: ['**/node_modules/**', '**/dist/**', '**/._*'],
  },
});
