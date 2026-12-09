/**
 * Prettier 配置。
 *
 * 目标不是重排整个仓库（一次性 format 会产生巨大 diff，且中文注释里的
 * 对齐会被打乱），而是把**当前代码的实际风格**固定下来，让 `format:check`
 * 能抓到新写入的不一致。所以这里的取值来自现有代码的多数形态：
 * 无分号、单引号、100 列、箭头函数参数总带括号。
 *
 * `endOfLine: 'auto'` 而非 `'lf'`：仓库 blob 存 LF，但本机 git
 * `core.autocrlf=true` 会把工作区检出为 CRLF。写死 `'lf'` 时每个文件
 * 都会被判为不合规（191 个文件「需要格式化」，diff 其实是纯行尾差异）。
 * `'auto'` 接受环境给的行尾，两边都不会误报。
 */
export default {
  semi: false,
  singleQuote: true,
  printWidth: 100,
  tabWidth: 2,
  useTabs: false,
  arrowParens: 'always',
  trailingComma: 'none',
  endOfLine: 'auto',
  vueIndentScriptAndStyle: false,
  overrides: [
    {
      files: ['*.md'],
      options: { proseWrap: 'preserve' }
    }
  ]
}
