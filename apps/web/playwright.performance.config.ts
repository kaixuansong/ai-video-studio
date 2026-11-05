import { defineConfig } from '@playwright/test'

// 独立生产预览，不复用开发服务器，也不运行会写用户数据库的验收。
export default defineConfig({
  testDir: './e2e', testMatch: 'editor-performance.spec.ts',
  timeout: 180_000, workers: 1, retries: 0,
  reporter: 'list', outputDir: './performance-results',
  use: { baseURL: 'http://127.0.0.1:5175', browserName: 'chromium', channel: 'msedge',
    viewport: { width: 1440, height: 900 }, actionTimeout: 10_000 },
  // 生产预览独立启动/关闭，避免本机Windows运行器托管子进程的退出等待。
})
