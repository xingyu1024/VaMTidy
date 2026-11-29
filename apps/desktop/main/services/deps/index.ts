import { getPreciseDependenciesMode } from '../../store'
import { getVamManifestCache, zipPool } from '../vam-index'
import { DependencyParserService } from './service'
import { DependencySessionService } from './session'

let sessions: DependencySessionService | null = null

export function getDependencySessions(): DependencySessionService {
  sessions ??= new DependencySessionService(
    new DependencyParserService(getVamManifestCache(), zipPool),
    { mode: () => getPreciseDependenciesMode() }
  )
  return sessions
}

export { DependencyParserService } from './service'
export { DependencySessionService } from './session'
export { parseDependencyArchive, parseDependencyText } from './parser'
