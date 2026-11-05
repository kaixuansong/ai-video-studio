import { fileURLToPath } from 'node:url'
import { mergeConfig, defineConfig, configDefaults } from 'vitest/config'
import viteConfig from './vite.config'

export default mergeConfig(
  viteConfig,
  defineConfig({
    test: {
      environment: 'jsdom',
      // 组件样式入口是JS模块，会继续import CSS；交给Vite处理，不让Node直接加载CSS。
      server: { deps: { inline: [/element-plus[\\/]es[\\/]components[\\/].*[\\/]style[\\/]/] } },
      exclude: [...configDefaults.exclude, 'e2e/**'],
      root: fileURLToPath(new URL('./', import.meta.url)),
    },
  }),
)
