export type DraftResolvePhase = 'confirm' | 'loading' | 'writing'

export type DraftSaveState = {
  online: boolean
  blocked: boolean
  conflict?: boolean
  resolving?: boolean | DraftResolvePhase
}

export type DraftSaveViewState = DraftSaveState & {
  saving: boolean
}

const AUTO_SAVE_SUFFIX = '，正在自动保存'
const CONFIRM_SUFFIX = '，等待弹窗确认'
const LOADING_SUFFIX = '，正在读取最新草稿…'
const SAVING_SUFFIX = '，正在保存…'
const MERGING_SUFFIX = '，正在合并保存…'
const SAVED_SUFFIX = '，已保存'
const OFFLINE_SUFFIX = '，但本机服务已断开暂未保存；请先点提示栏「重连」恢复后再试'
const CONFLICT_SUFFIX = '，但因草稿冲突已暂停自动保存；请点提示栏「保留本窗修改」或「载入最新」'
const FAILED_SUFFIX = '，但因上次保存失败已暂停自动保存；请点提示栏「重试保存」或「载入最新」'

const DRAFT_SAVE_SUFFIXES = [
  AUTO_SAVE_SUFFIX,
  CONFIRM_SUFFIX,
  LOADING_SUFFIX,
  SAVING_SUFFIX,
  MERGING_SUFFIX,
  SAVED_SUFFIX,
  OFFLINE_SUFFIX,
  CONFLICT_SUFFIX,
  FAILED_SUFFIX,
] as const

export function draftSaveFeedback(applied: string, state?: DraftSaveState): string {
  if (!state) return `${applied}${AUTO_SAVE_SUFFIX}`
  if (!state.online) return `${applied}${OFFLINE_SUFFIX}`
  if (state.blocked) {
    if (state.resolving === 'confirm') return `${applied}${CONFIRM_SUFFIX}`
    if (state.resolving === 'loading') return `${applied}${LOADING_SUFFIX}`
    if (state.resolving) return `${applied}${state.conflict ? MERGING_SUFFIX : SAVING_SUFFIX}`
    return `${applied}${state.conflict ? CONFLICT_SUFFIX : FAILED_SUFFIX}`
  }
  return `${applied}${AUTO_SAVE_SUFFIX}`
}

function parseDraftSaveNotice(message: string): string | undefined {
  for (const suffix of DRAFT_SAVE_SUFFIXES) {
    if (message.endsWith(suffix)) {
      const applied = message.slice(0, -suffix.length)
      if (applied) return applied
    }
  }
  return undefined
}

export function isDraftSaveNotice(message: string): boolean {
  return parseDraftSaveNotice(message) !== undefined
}

export function resolveDraftSaveNotice(message: string, state: DraftSaveViewState): string {
  const applied = parseDraftSaveNotice(message)
  if (!applied) return message
  if (!state.blocked && !state.saving) return `${applied}${SAVED_SUFFIX}`
  return draftSaveFeedback(applied, state)
}
