import { defineConfig, devices } from '@playwright/test'

export default defineConfig({
  testDir: './e2e',
  timeout: 60_000,
  retries: 1,
  projects: [
    { name: 'desktop', use: { viewport: { width: 1280, height: 800 } } },
    { name: 'mobile', use: { ...devices['Pixel 5'] } },
  ],
  use: { baseURL: 'http://127.0.0.1:4173' },
  webServer: {
    command: (process.env.PREVIEW_BUILT ? '' : 'npm run build -- --outDir node_modules/.cache/e2e && ') + 'npm run preview -- --outDir node_modules/.cache/e2e --host 127.0.0.1 --port 4173 --strictPort',
    env: { VITE_SUPABASE_URL: 'https://test.invalid', VITE_SUPABASE_ANON_KEY: 'test-only', VITE_GEMINI_API_KEY: '' },
    url: 'http://127.0.0.1:4173',
    timeout: 300_000,
  },
})
