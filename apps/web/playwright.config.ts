import { defineConfig } from '@playwright/test'

// 这是会真实上传、保存的本地验收，不使用 route.fulfill 替换业务接口。
// 请先启动本地 API/MySQL。每次保留一个 E2E 测试工程和三份测试资产，供人工复查。
export default defineConfig({
  testDir: './e2e',
  testIgnore: '**/editor-performance.spec.ts', // 性能基线使用独立生产预览配置。
  timeout: 120_000,
  expect: { timeout: 10_000 },
  workers: 1,
  retries: 0, // 不自动重跑，避免失败时重复制造资产和工程。
  reporter: 'list',
  outputDir: './test-results',
  use: {
    baseURL: 'http://localhost:5173',
    browserName: 'chromium',
    channel: 'msedge', // 使用已安装的桌面 Edge，无需再下载 Chromium。
    viewport: { width: 1440, height: 900 },
    actionTimeout: 10_000,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  webServer: {
    command: 'node node_modules/vite/bin/vite.js --host localhost --port 5173 --strictPort',
    url: 'http://localhost:5173',
    reuseExistingServer: true,
  },
})
