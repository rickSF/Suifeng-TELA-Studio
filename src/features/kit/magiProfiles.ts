import type { MagiSettings } from './magi2'

export const magiProfiles = {
  standard: { fps: 25, steps: 16, spark: true, dmd2: false, attention: 'native' },
  preview: { fps: 12.5, steps: 8, spark: false, dmd2: true, attention: 'native' },
} as const

// Restore dimensions and timing without bringing back deprecated manual combinations.
export function restoreProfile(s: MagiSettings): MagiSettings {
  const preview = s.fps === 12.5 && s.steps === 8 && s.dmd2 === true
  return { ...s, ...(preview ? magiProfiles.preview : magiProfiles.standard) }
}
