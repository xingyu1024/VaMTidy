import { describe, expect, it } from 'vitest'
import { extractDependenciesFromJsonText, extractDependenciesFromText } from '../src/deps/extract'

describe('依赖文本抽取', () => {
  it('匹配数字、latest、minN 与多点包名，并剔除纯数字伪匹配', () => {
    const text = `{
      "dependencies": {
        "AcidBubbles.EyeMovement.12": "/x",
        "AcidBubbles.EyeMovement.latest": "/x",
        "Creator.Multi.Part.Name.min30": "/x",
        "1.2.3": "/x"
      }
    }`

    expect(extractDependenciesFromText(text)).toEqual([
      'AcidBubbles.EyeMovement.12',
      'AcidBubbles.EyeMovement.latest',
      'Creator.Multi.Part.Name.min30'
    ])
  })

  it('保持首次出现顺序并去重', () => {
    expect(extractDependenciesFromText('"Creator.Pkg.2" "Creator.Pkg.2" "Creator.Pkg.1"')).toEqual([
      'Creator.Pkg.2',
      'Creator.Pkg.1'
    ])
  })

  it('结构化规则接收 name.version:/path 写法', () => {
    const text = `"Creator.Good.1:/Custom/Good"
"Creator.Latest.latest:/Custom/Latest"`

    expect(extractDependenciesFromJsonText(text)).toEqual([
      'Creator.Good.1',
      'Creator.Latest.latest'
    ])
  })

  it('排除 self、布尔值、多层路径和名称含冒号的项', () => {
    const text = `"self:/Creator.Bad.2:/Custom/Bad"
"Creator.Bool.3:true"
"Creator.Multi.4:/a" "Creator.Other.5:/b"
"Creator:Bad.Name.6:/x"`

    expect(extractDependenciesFromJsonText(text)).toEqual([])
  })
})
