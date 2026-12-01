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
      rollupOptions: {
        input: root('apps/desktop/renderer/index.html'),
        output: {
          /**
           * 手动分包（性能计划 P5）。
           *
           * 实测入口 chunk 曾达 1,094 KB：naive-ui 运行时、Dexie、pinia、
           * vue-router、vue-i18n 全被塞进入口，首屏必须解析完这 1 MB 才能出页面。
           * 这里按库拆成独立的 vendor 块——它们体量大、变动少，拆开后
           * 入口只剩路由表 + 根组件，且 vendor 块能长期命中 HTTP 缓存
           * （Electron 下是磁盘缓存）。
           *
           * 注意不要把 `vue` 单拆：naive-ui 与 vue-router 都依赖它，
           * 单独拆会造出一个几乎所有块都要引用的「枢纽块」，反而更慢。
           */
          manualChunks(id: string): string | undefined {
            if (!id.includes('node_modules')) return undefined
            if (id.includes('/dexie/') || id.includes('\\dexie\\')) return 'vendor-dexie'
            if (id.includes('vue-i18n') || id.includes('@intlify')) return 'vendor-i18n'
            if (id.includes('vue-router')) return 'vendor-router'
            if (id.includes('/pinia/')) return 'vendor-pinia'
            return undefined
          }
        }
      }
    }
  }
})
