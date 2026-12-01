import { stat } from 'node:fs/promises'
import { basename, dirname, extname, join } from 'node:path'

/**
 * 原版 1.2.2 `PresetService.getThumbnail` 的语义：
 * 只认与预设同目录、同主干的 `.jpg`；存在返回绝对路径，否则返回空串。
 *
 * 场景 `.json` / 预设 `.vap` 都按“去掉最后一个扩展名 + `.jpg`”找，
 * 不额外猜 `.png`/`.jpeg`（原版同样不猜；`getBase64` 才接受这三种扩展）。
 */
export async function resolvePresetThumbnail(presetPath: string): Promise<string> {
  const stem = basename(presetPath, extname(presetPath))
  if (!stem) return ''
  const candidate = join(dirname(presetPath), `${stem}.jpg`)
  try {
    return (await stat(candidate)).isFile() ? candidate : ''
  } catch {
    return ''
  }
}
