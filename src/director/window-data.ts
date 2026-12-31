import { activeEvent } from '../season/model'
import type { GraphicDraft } from '../shared/state'
import { previewScene, profile, scene, type Scene, type Snapshot } from './model'

type WindowSource = Omit<Snapshot, 'draft'> & { draft: GraphicDraft; hasMatches?: boolean }

export function monitorScene(snapshot: WindowSource | undefined, preview: string) {
  if (!snapshot) return preview
  const hasMatches = snapshot.hasMatches ?? activeEvent(snapshot.studio.book).matches.length > 0
  return previewScene(profile(snapshot.studio).brand, preview, !hasMatches)
}

// The mini desk only controls the current fixture. Keep its effective media and
// action mappings, including overrides, but never send the rest of the schedule.
export function miniSnapshot(snapshot: WindowSource) {
  const { studio, revision } = snapshot
  const event = activeEvent(studio.book)
  const current = event.matches.find(match => match.id === event.currentId)
  return {
    ...snapshot,
    // Deleting the current fixture can leave a nonempty schedule with no selection.
    hasMatches: event.matches.length > 0,
    studio: {
      ...studio,
      // A change outside this projection must still invalidate a pending cut.
      miniRevision: revision,
      book: { activeId: event.id, events: [{ ...event, matches: current ? [current] : [] }] },
      catalog: [],
      library: { teams: [], maps: [] },
    },
    versions: [],
  }
}

export function captureSnapshot({ studio, draft, live, clock }: WindowSource, mode: string) {
  return {
    data: mode.startsWith('draft-') ? scene(studio, draft, mode.slice(6)) : live,
    bpPlayback: live.bpPlayback,
    clock,
  }
}

// A monitor poll never publishes. Share the last projection between windows,
// but recheck the current program and files on disk for every request.
export function monitorPreview() {
  let last: { revision: number; base: GraphicDraft; action: string; data: Scene } | undefined
  return ({ studioRevision: revision, draft: base, studio }: {
    studioRevision: number; draft: GraphicDraft; studio: Snapshot['studio']
  }, action: string) => {
    if (!last || last.revision !== revision || last.base !== base || last.action !== action)
      last = { revision, base, action, data: scene(studio, base, action) }
    return last.data
  }
}
