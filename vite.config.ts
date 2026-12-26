import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'

// https://vite.dev/config/
export default defineConfig({
  define: {
    global: 'window',
  },
  resolve: {
    alias: {
      './runtimeConfig': './runtimeConfig.browser',
    },
  },
  plugins: [
    react(),
    // App shell plus clothing photos, so the closet opens without signal.
    // AI proxy and auth requests are not matched, so they are never cached.
    VitePWA({
      registerType: 'autoUpdate',
      manifest: false,
      workbox: {
        globPatterns: ['**/*.{js,css,html,woff2,svg,png,ico,webmanifest}'],
        navigateFallbackDenylist: [/^\/__\//],
        runtimeCaching: [{
          // Only <img> loads: a fetch() of the same URL needs a CORS response, not this opaque one.
          urlPattern: ({ url, request }) =>
            url.hostname === 'firebasestorage.googleapis.com' && request.destination === 'image',
          handler: 'CacheFirst',
          options: {
            cacheName: 'wardrobe-photos',
            expiration: { maxEntries: 200, purgeOnQuotaError: true },
            cacheableResponse: { statuses: [0, 200] },
          },
        }],
      },
    }),
  ],
})
