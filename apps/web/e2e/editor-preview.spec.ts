import { test, expect } from '@playwright/test'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

// 与手动入口复用同一真实媒体场景，全部API在子浏览器内回显，不写用户数据库。
test('唯一WebAV预览：三轨播放、编辑历史、区间试听与离页释放', async ({ baseURL }) => {
  const { stdout } = await promisify(execFile)(process.execPath, ['e2e/check-project-preview.mjs', '--editor'], {
    env: { ...process.env, PREVIEW_LAB_URL: baseURL }, timeout: 110_000,
  })
  expect(stdout).toContain('"singleEngine":true')
  expect(stdout).toContain('"released":true')
})
