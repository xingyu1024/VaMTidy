import { defineConfig } from 'vitest/config'
import { resolve } from 'node:path'

const root = (p: string) => resolve(__dirname, p)

export default defineConfig({
  resolve: {
    alias: {
      '@vamtidy/contracts': root('packages/contracts/src/index.ts'),
      '@vamtidy/vam-formats': root('packages/vam-formats/src/index.ts')
    }
  },
  test: {
    projects: [
      {
        test: {
          name: 'unit',
          include: [
            'packages/**/tests/**/*.test.ts',
            'apps/desktop/tests/unit/**/*.test.ts'
          ],
          environment: 'node'
        }
      },
      {
        test: {
          name: 'contract',
          include: ['apps/desktop/tests/contract/**/*.test.ts'],
          environment: 'node'
        }
      }
    ],
    exclude: ['**/node_modules/**', '_archive/**', 'out/**', 'release/**']
  }
})
