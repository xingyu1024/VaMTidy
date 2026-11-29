function packageBaseName(value: string): string {
  const fileName = value.replace(/\\/g, '/').split('/').pop() ?? value
  return fileName
    .replace(/\.var$/i, '')
    .replace(/(?:\.(?:\d+|latest|min\d+))+$/i, '')
    .toLowerCase()
}

export function varPackageBaseName(filePath: string): string {
  return packageBaseName(filePath)
}

export function dependencyPackageBaseName(dependency: string): string {
  return packageBaseName(dependency)
}

export function findMissingDependencies(
  dependencies: readonly string[],
  installedVarFiles: readonly string[]
): string[] {
  const installed = new Set(installedVarFiles.map(varPackageBaseName))
  return dependencies.filter((dependency) => !installed.has(dependencyPackageBaseName(dependency)))
}

export function presetTypeFromPath(filePath: string): 'looks' | 'general' {
  const normalized = filePath.replace(/\\/g, '/').toLowerCase()
  return /\/saves\/presets(?:\/|$)/.test(normalized) ? 'looks' : 'general'
}
