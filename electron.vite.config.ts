import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import vue from '@vitejs/plugin-vue'
import { resolve } from 'node:path'

const root = (...p: string[]): string => resolve(__dirname, ...p)

/**
 * 三段构建：main / preload / renderer。
 * contracts 与 vam-formats 是源码级 workspace 包（不预编译），
 * 因此三端都要显式 alias，否则 externalizeDepsPlugin 会尝试按 node_modules 解析。
 */
export default defineConfig({
  main: {
    // workspace 源码包必须内联进产物；其余依赖走 external
    plugins: [externalizeDepsPlugin({ exclude: ['@vamtidy/contracts', '@vamtidy/vam-formats'] })],
    resolve: {
      alias: {
        '@vamtidy/contracts': root('packages/contracts/src/index.ts'),
        '@vamtidy/vam-formats': root('packages/vam-formats/src/index.ts')
      }
    },
    build: {
      lib: {
        entry: root('apps/desktop/main/index.ts'),
        formats: ['cjs'],
        fileName: () => 'index.js'
      },
      outDir: root('out/main'),
      emptyOutDir: true,
      rollupOptions: { external: ['electron'] }
    }
  },
  preload: {
    plugins: [externalizeDepsPlugin({ exclude: ['@vamtidy/contracts'] })],
    resolve: {
      alias: {
        '@vamtidy/contracts': root('packages/contracts/src/index.ts')
      }
    },
    build: {
      lib: {
        entry: root('apps/desktop/preload/index.ts'),
        formats: ['cjs'],
        fileName: () => 'index.js'
      },
      outDir: root('out/preload'),
      emptyOutDir: true
    }
  },
  renderer: {
    root: root('apps/desktop/renderer'),
    plugins: [vue()],
    resolve: {
      alias: {
        '@vamtidy/contracts': root('packages/contracts/src/index.ts'),
        '@vamtidy/vam-formats': root('packages/vam-formats/src/index.ts'),
        '@renderer': root('apps/desktop/renderer/src')
      }
    },
    build: {
      outDir: root('out/renderer'),
      emptyOutDir: true,
      rollupOptions: { input: root('apps/desktop/renderer/index.html') }
    }
  }
})
