import { describe, expect, it } from 'vitest'
import {
  isInside,
  assertInside,
  assertInsideAny,
  pathKey,
  samePath
} from '../../main/util/path-guard'
import { AppError, ERROR_CODE } from '@vamtidy/contracts'

const ROOT = process.platform === 'win32' ? 'C:\\VaM' : '/vam'

describe('isInside', () => {
  it('子路径在父目录内', () => {
    expect(isInside(ROOT, `${ROOT}/AddonPackages/a.var`)).toBe(true)
  })

  it('父目录自身算在内', () => {
    expect(isInside(ROOT, ROOT)).toBe(true)
  })

  it('前缀相同但不同目录不算在内（C:\\VaM vs C:\\VaM2）', () => {
    const sibling = process.platform === 'win32' ? 'C:\\VaM2\\x.var' : '/vam2/x.var'
    expect(isInside(ROOT, sibling)).toBe(false)
  })

  it('上级目录不算在内', () => {
    const parent = process.platform === 'win32' ? 'C:\\' : '/'
    expect(isInside(ROOT, parent)).toBe(false)
  })

  it('路径穿越被规范化后仍判为越界', () => {
    expect(isInside(ROOT, `${ROOT}/../secret.txt`)).toBe(false)
  })

  it('混合分隔符在 Windows 上正确处理', () => {
    if (process.platform !== 'win32') return
    expect(isInside('C:\\VaM', 'C:/VaM/AddonPackages/b.var')).toBe(true)
  })
})

describe('assertInside', () => {
  it('合法路径返回规范化绝对路径', () => {
    const result = assertInside(ROOT, `${ROOT}/Saves/scene.json`)
    expect(result).toContain('scene.json')
  })

  it('越界抛 pathOutsideRoot', () => {
    try {
      assertInside(ROOT, process.platform === 'win32' ? 'D:\\evil.exe' : '/etc/passwd')
      throw new Error('应当抛出')
    } catch (err) {
      expect(err).toBeInstanceOf(AppError)
      expect((err as AppError).code).toBe(ERROR_CODE.pathOutsideRoot)
    }
  })
})

describe('assertInsideAny', () => {
  it('命中任一库根即通过', () => {
    const roots = process.platform === 'win32' ? ['C:\\VaM', 'D:\\VaM2'] : ['/vam', '/vam2']
    const target = process.platform === 'win32' ? 'D:\\VaM2\\x.var' : '/vam2/x.var'
    expect(assertInsideAny(roots, target)).toBeTruthy()
  })

  it('空库根列表给出可执行提示', () => {
    try {
      assertInsideAny([], ROOT)
      throw new Error('应当抛出')
    } catch (err) {
      expect((err as AppError).code).toBe(ERROR_CODE.invalidArgument)
      expect((err as AppError).hint).toContain('设置')
    }
  })

  it('全部不命中抛 pathOutsideRoot', () => {
    const roots = process.platform === 'win32' ? ['C:\\VaM'] : ['/vam']
    expect(() => assertInsideAny(roots, process.platform === 'win32' ? 'E:\\x' : '/x')).toThrow(
      AppError
    )
  })
})

describe('pathKey / samePath', () => {
  it('Windows 下大小写不敏感', () => {
    if (process.platform !== 'win32') return
    expect(samePath('C:\\VaM\\a.var', 'c:\\vam\\A.VAR')).toBe(true)
  })

  it('pathKey 稳定可作 Map 键', () => {
    expect(pathKey(ROOT)).toBe(pathKey(ROOT))
  })
})
