import { describe, expect, it } from 'vitest'
import { parseVarFileName, formatVarFileName, compareVarVersion } from '../src/var-name'

describe('parseVarFileName', () => {
  it('解析标准 VAR 文件名', () => {
    const r = parseVarFileName('AcidBubbles.EyeMovement.12.var')
    expect(r).not.toBeNull()
    expect(r).toMatchObject({
      creator: 'AcidBubbles',
      packageName: 'EyeMovement',
      version: '12',
      isLatest: false
    })
  })

  it('解析 .latest 后缀', () => {
    const r = parseVarFileName('MeshedVR.VamStyleGuys.1.latest.var')
    expect(r).toMatchObject({
      creator: 'MeshedVR',
      packageName: 'VamStyleGuys',
      version: '1',
      isLatest: true
    })
  })

  // 实测 F:/VaM/AddonPackages 下 4055 个 .var 全部为四段（作者.包名.版本.var），
  // 无多点包名样本；此处按宽松规则处理，多余点号并入包名，保证未来命名不被拒。
  it('包名本身含点号时全部并入 packageName', () => {
    const r = parseVarFileName('Creator.Some.Package.Name.3.var')
    expect(r).toMatchObject({ creator: 'Creator', packageName: 'Some.Package.Name', version: '3' })
  })

  it('大小写不敏感匹配扩展名', () => {
    expect(parseVarFileName('a.b.1.VAR')).not.toBeNull()
  })

  it('非 .var 文件返回 null', () => {
    expect(parseVarFileName('a.b.1.zip')).toBeNull()
    expect(parseVarFileName('readme.txt')).toBeNull()
  })

  it('版本段非数字时退回包名解析（不判非法）', () => {
    // 无版本号：整段成为包名，version 取不到数字 → null
    expect(parseVarFileName('Creator.Package.var')).toBeNull()
    expect(parseVarFileName('Creator.var')).toBeNull()
  })

  it('尾段非纯数字时按包名吸收，版本取不到则非法', () => {
    expect(parseVarFileName('Creator.Package.abc.var')).toBeNull()
    // 'Creator.Package.1.2.var' → 版本 '2'，包名 'Package.1'（宽松规则）
    expect(parseVarFileName('Creator.Package.1.2.var')).toMatchObject({
      creator: 'Creator',
      packageName: 'Package.1',
      version: '2'
    })
  })

  it('空作者或空包名为非法', () => {
    expect(parseVarFileName('.Package.1.var')).toBeNull()
    expect(parseVarFileName('Creator..1.var')).toBeNull()
  })

  it('解析目录路径时只取文件名部分', () => {
    const r = parseVarFileName('F:\\VaM\\AddonPackages\\Creator.Package.2.var')
    expect(r).toMatchObject({ creator: 'Creator', packageName: 'Package', version: '2' })
  })

  it('忽略路径末尾的分隔符且不依赖 Node API', () => {
    expect(parseVarFileName('F:/VaM/Creator.Package.2.var/')).toMatchObject({
      creator: 'Creator',
      packageName: 'Package',
      version: '2'
    })
    expect(parseVarFileName('/')).toBeNull()
  })
})

describe('formatVarFileName', () => {
  it('与 parse 互为逆运算', () => {
    const name = 'Creator.Package.7.latest.var'
    const parsed = parseVarFileName(name)!
    expect(formatVarFileName(parsed)).toBe(name)
  })

  it('不带 latest 时省略后缀', () => {
    expect(
      formatVarFileName({ creator: 'A', packageName: 'B', version: '1', isLatest: false })
    ).toBe('A.B.1.var')
  })
})

describe('compareVarVersion', () => {
  it('按整数比较版本而非字典序', () => {
    expect(compareVarVersion('9', '10')).toBeLessThan(0)
    expect(compareVarVersion('10', '9')).toBeGreaterThan(0)
    expect(compareVarVersion('7', '7')).toBe(0)
  })

  it('大版本号不溢出', () => {
    expect(compareVarVersion('999999999', '1000000000')).toBeLessThan(0)
  })
})
