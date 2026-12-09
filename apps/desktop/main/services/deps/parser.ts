import {
  AppError,
  ERROR_CODE,
  type DepParseResult,
  type DependencyScanMode
} from '@vamtidy/contracts'
import {
  extractDependenciesFromJsonText,
  extractDependenciesFromText,
  normalizeDependencies,
  type EntryReader,
  type VarManifest
} from '@vamtidy/vam-formats'

const MAX_TEXT_ENTRY_BYTES = 8 * 1024 * 1024
const SCAN_EXTENSION = /\.(json|vap|vaj|clothingplugins)$/i

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new AppError(ERROR_CODE.aborted, '依赖解析已取消')
}

function isMetaEntry(path: string): boolean {
  return path.replace(/\\/g, '/').split('/').pop()?.toLowerCase() === 'meta.json'
}

function dependencySegment(text: string): string | null {
  const marker = text.indexOf('"dependencies"')
  if (marker === -1) return null
  const customOptions = text.indexOf('"customOptions"', marker)
  return text.slice(marker, customOptions === -1 ? text.length : customOptions)
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function parseDependencyText(text: string, mode: DependencyScanMode): DepParseResult {
  throwIfAborted()
  if (mode === 'off') {
    return {
      dependencies: [],
      mode,
      viaMeta: false,
      scannedEntries: 0,
      skipped: []
    }
  }
  const dependencies = normalizeDependencies([
    ...extractDependenciesFromText(text),
    ...extractDependenciesFromJsonText(text)
  ])
  return {
    dependencies,
    mode,
    viaMeta: false,
    scannedEntries: 1,
    skipped: []
  }
}

export async function parseDependencyArchive(
  filePath: string,
  mode: DependencyScanMode,
  manifest: VarManifest,
  reader: EntryReader,
  signal?: AbortSignal
): Promise<DepParseResult> {
  throwIfAborted(signal)
  const metaEntry = manifest.entries.find((entry) => isMetaEntry(entry.path))
  const skipped: DepParseResult['skipped'] = []

  const readMeta = async (): Promise<string | null> => {
    if (!metaEntry) return null
    if (metaEntry.size > MAX_TEXT_ENTRY_BYTES) {
      skipped.push({ path: metaEntry.path, reason: '文本条目超过 8 MB' })
      return null
    }
    try {
      throwIfAborted(signal)
      const text = await reader.readText(metaEntry.path, MAX_TEXT_ENTRY_BYTES)
      throwIfAborted(signal)
      return text
    } catch (error) {
      if (signal?.aborted) throw error
      skipped.push({ path: metaEntry.path, reason: errorMessage(error) })
      return null
    }
  }

  if (mode === 'off') {
    if (!metaEntry) {
      return { dependencies: [], mode, viaMeta: false, scannedEntries: 0, skipped: [] }
    }
    const metaText = await readMeta()
    const segment = metaText === null ? null : dependencySegment(metaText)
    return {
      dependencies:
        segment === null ? [] : normalizeDependencies(extractDependenciesFromText(segment)),
      mode,
      viaMeta: segment !== null,
      scannedEntries: 0,
      skipped
    }
  }

  let metaText: string | null = null
  let metaRead = false
  if (mode === 'fallback' && metaEntry) {
    metaText = await readMeta()
    metaRead = true
    const segment = metaText === null ? null : dependencySegment(metaText)
    if (segment !== null) {
      return {
        dependencies: normalizeDependencies(extractDependenciesFromText(segment), filePath),
        mode,
        viaMeta: true,
        scannedEntries: 0,
        skipped
      }
    }
  }

  const actualMode: DependencyScanMode = 'full'
  const candidates = manifest.entries.filter(
    (entry) => SCAN_EXTENSION.test(entry.path) && (actualMode === 'full' || isMetaEntry(entry.path))
  )
  const dependencies: string[] = []
  let scannedEntries = 0

  for (const entry of candidates) {
    throwIfAborted(signal)
    scannedEntries += 1
    let text: string | null
    if (isMetaEntry(entry.path)) {
      if (!metaRead) {
        metaText = await readMeta()
        metaRead = true
      }
      text = metaText
    } else {
      if (entry.size > MAX_TEXT_ENTRY_BYTES) {
        skipped.push({ path: entry.path, reason: '文本条目超过 8 MB' })
        continue
      }
      try {
        text = await reader.readText(entry.path, MAX_TEXT_ENTRY_BYTES)
        throwIfAborted(signal)
      } catch (error) {
        if (signal?.aborted) throw error
        skipped.push({ path: entry.path, reason: errorMessage(error) })
        continue
      }
    }
    if (text === null) continue
    if (isMetaEntry(entry.path)) {
      const segment = dependencySegment(text)
      if (segment !== null) dependencies.push(...extractDependenciesFromText(segment))
    } else {
      dependencies.push(...extractDependenciesFromJsonText(text))
    }
  }

  return {
    dependencies: normalizeDependencies(dependencies, filePath),
    mode: actualMode,
    viaMeta: false,
    scannedEntries,
    skipped
  }
}
