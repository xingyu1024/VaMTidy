import { join } from 'node:path'
import { VarManifestCache } from './manifest-cache'
import { ZipPool } from './zip-pool'

export const zipPool = new ZipPool()
let manifestCache: VarManifestCache | null = null

export function configureVamIndex(userDataDir: string): void {
  manifestCache ??= new VarManifestCache({
    cacheDir: join(userDataDir, 'cache', 'manifests'),
    pool: zipPool
  })
}

export function getVamManifestCache(): VarManifestCache {
  if (!manifestCache) throw new Error('VAR 索引尚未初始化')
  return manifestCache
}

export async function closeVamIndex(): Promise<void> {
  await zipPool.closeAll()
}

export { VarManifestCache } from './manifest-cache'
export { ZipPool } from './zip-pool'
export { readZipEntries } from './fs-reader'
