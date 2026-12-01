import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { resolvePresetThumbnail } from '../../main/services/preset/thumbnail'

/**
 * 原版 1.2.2 `PresetService.getThumbnail` 只认 `<主干>.jpg`。
 * 这里守住三件事：路径正确、缺图返回空串、`.png` 不会被当成缩略图。
 */
describe('预设缩略图解析', () => {
  it('同名 .jpg 存在时返回绝对路径', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'vamtidy-preset-thumb-'))
    const preset = join(dir, 'Look.vap')
    writeFileSync(preset, '{}')
    writeFileSync(join(dir, 'Look.jpg'), 'jpg')

    expect(await resolvePresetThumbnail(preset)).toBe(join(dir, 'Look.jpg'))
  })

  it('场景 .json 同样按主干找 .jpg', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'vamtidy-preset-thumb-'))
    const scene = join(dir, 'Scene.json')
    writeFileSync(scene, '{}')
    writeFileSync(join(dir, 'Scene.jpg'), 'jpg')

    expect(await resolvePresetThumbnail(scene)).toBe(join(dir, 'Scene.jpg'))
  })

  it('缺同名 .jpg 时返回空串，且不猜 .png', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'vamtidy-preset-thumb-'))
    const preset = join(dir, 'Look.vap')
    writeFileSync(preset, '{}')
    writeFileSync(join(dir, 'Look.png'), 'png')

    expect(await resolvePresetThumbnail(preset)).toBe('')
  })

  it('同名路径是目录时不算缩略图', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'vamtidy-preset-thumb-'))
    const preset = join(dir, 'Look.vap')
    writeFileSync(preset, '{}')
    mkdirSync(join(dir, 'Look.jpg'))

    expect(await resolvePresetThumbnail(preset)).toBe('')
  })
})
