import js from '@eslint/js'
import tsPlugin from '@typescript-eslint/eslint-plugin'
import tsParser from '@typescript-eslint/parser'
import vuePlugin from 'eslint-plugin-vue'
import vueParser from 'vue-eslint-parser'

/**
 * ESLint 9 flat config。
 *
 * 之前 `package.json` 里声明了 `lint: eslint .` 却没有配置文件，
 * ESLint 9 不再读 `.eslintrc.*`，脚本一跑就 exit 2。
 *
 * 规则取舍：只保留「能抓到真实缺陷」的一组（未使用变量、浮空 Promise、
 * 架构不变量），不做格式化（格式化交给 prettier），避免噪声淹没信号。
 */
export default [
  {
    ignores: [
      'node_modules/**',
      'out/**',
      'release/**',
      'test-results/**',
      'playwright-report/**',
      '_archive/**',
      '.probe/**',
      '**/*.d.ts',
      'pnpm-lock.yaml'
    ]
  },

  js.configs.recommended,

  // 主进程 / preload / packages / 测试：Node 环境（含 TS 语法）
  {
    files: [
      'apps/desktop/main/**/*.ts',
      'apps/desktop/preload/**/*.ts',
      'packages/**/*.ts',
      'apps/desktop/tests/**/*.ts',
      'scripts/**/*.{ts,mjs}',
      '*.{ts,mjs}'
    ],
    languageOptions: {
      parser: tsParser,
      parserOptions: { ecmaVersion: 2022, sourceType: 'module' },
      globals: {
        process: 'readonly',
        console: 'readonly',
        Buffer: 'readonly',
        URL: 'readonly',
        setTimeout: 'readonly',
        clearTimeout: 'readonly',
        setInterval: 'readonly',
        clearInterval: 'readonly',
        NodeJS: 'readonly',
        // E2E 里 page.evaluate 的回调跑在浏览器上下文
        window: 'readonly',
        document: 'readonly'
      }
    },
    plugins: { '@typescript-eslint': tsPlugin },
    rules: {
      ...tsPlugin.configs.recommended.rules,
      'no-undef': 'off', // TS 自己会查
      'no-unused-vars': 'off',
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }
      ],
      '@typescript-eslint/no-explicit-any': 'warn',
      'no-console': ['warn', { allow: ['warn', 'error'] }],
      // 文档里刻意保留的 U+FEFF 等字符是断言对象，不是排版错误
      'no-irregular-whitespace': [
        'error',
        { skipStrings: true, skipTemplates: true, skipComments: true }
      ]
    }
  },

  // 渲染层：浏览器环境 + Vue SFC
  {
    files: ['apps/desktop/renderer/**/*.{ts,vue}'],
    languageOptions: {
      parser: vueParser,
      parserOptions: {
        parser: tsParser,
        ecmaVersion: 2022,
        sourceType: 'module',
        extraFileExtensions: ['.vue']
      },
      globals: {
        window: 'readonly',
        document: 'readonly',
        console: 'readonly',
        setTimeout: 'readonly',
        clearTimeout: 'readonly',
        setInterval: 'readonly',
        clearInterval: 'readonly',
        getComputedStyle: 'readonly',
        URL: 'readonly',
        HTMLElement: 'readonly',
        Event: 'readonly',
        securitypolicyviolation: 'readonly'
      }
    },
    plugins: { vue: vuePlugin, '@typescript-eslint': tsPlugin },
    processor: vuePlugin.processors['.vue'],
    rules: {
      ...vuePlugin.configs['flat/recommended'].at(-1).rules,
      'no-undef': 'off',
      'no-unused-vars': 'off',
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }
      ],
      'vue/multi-word-component-names': 'off',
      'vue/max-attributes-per-line': 'off',
      'vue/singleline-html-element-content-newline': 'off',
      'vue/html-self-closing': 'off'
    }
  },

  // 构建脚本：面向终端的输出是其主要职责
  {
    files: ['scripts/**/*.{mjs,ts}'],
    rules: { 'no-console': 'off' }
  },

  // 测试：放宽 no-console 与 any
  {
    files: ['**/tests/**/*.ts', '**/*.spec.ts', '**/*.test.ts'],
    rules: {
      'no-console': 'off',
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-non-null-assertion': 'off'
    }
  }
]
