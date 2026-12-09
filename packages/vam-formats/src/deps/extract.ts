const TEXT_PATTERN = /[^"\r\n/]+?\.[^"\r\n/]+?\.(\d+|latest|min\d+)/g
const STRUCTURED_PATTERN = /"([^"\r\n]+?\.[^"\r\n]+?\.(\d+|latest|min\d+)):(\/[^"\r\n]*)"/gi

function isNumericVersion(value: string): boolean {
  return value.split('.').every((part) => /^\d+$/.test(part))
}

function unique(values: string[]): string[] {
  return [...new Set(values)]
}

export function extractDependenciesFromText(text: string): string[] {
  const marker = text.indexOf('"dependencies"')
  const segment = marker === -1 ? text : text.slice(marker)
  return unique(
    [...segment.matchAll(TEXT_PATTERN)]
      .map((match) => match[0])
      .filter((value) => !isNumericVersion(value))
  )
}

export function extractDependenciesFromJsonText(text: string): string[] {
  const dependencies: string[] = []
  for (const match of text.matchAll(STRUCTURED_PATTERN)) {
    const value = match[0]
    const name = match[1]
    const lineStart =
      Math.max(text.lastIndexOf('\n', match.index), text.lastIndexOf('\r', match.index)) + 1
    const lineEnd = text.indexOf('\n', match.index)
    const line = text.slice(lineStart, lineEnd === -1 ? text.length : lineEnd)
    if (name.includes(':') || /self:\//i.test(value)) continue
    if (/^:(true|false)$/i.test(match[3] ?? '')) continue
    if ((line.match(/:\//g) ?? []).length >= 2) continue
    if (!isNumericVersion(name)) dependencies.push(name)
  }
  return unique(dependencies)
}
