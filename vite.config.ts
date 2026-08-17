// defineConfig 从 vitest/config 取（vite 的超集，多带 test 字段的类型）——
// 只为了下面能写 test.exclude，插件/build 行为不变。
import { defineConfig, configDefaults } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { crx, type ManifestV3Export } from '@crxjs/vite-plugin';
import manifest from './manifest.json' with { type: 'json' };

export default defineConfig({
  plugins: [react(), crx({ manifest: manifest as ManifestV3Export })],
  build: {
    emptyOutDir: true,
    target: 'es2022',
    rollupOptions: {
      // 欢迎页不挂在 manifest 任何字段上（不是 popup、不是 options_page），
      // 只由 background 的 onInstalled 用 chrome.tabs.create 打开，所以入口得手动加。
      input: { welcome: 'src/welcome/index.html' },
    },
  },
  test: {
    // mcp-server 是独立发版的 npm 包，自带跑 node 内置 runner 的测试
    // （cd mcp-server && npm test），本来就不该被扩展侧的 vitest 接管：
    // node:test 文件被 vitest 捞进来解析不出 suite → 整个 npx vitest run 报红。
    exclude: [...configDefaults.exclude, 'mcp-server/**'],
  },
});
