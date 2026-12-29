import type { GraphicDraft, TemplateName } from './state.js';
import { activeTodayMatches, contentFingerprint } from './draft-content.mjs';

export type LiveActionUiState = {
  primaryLabel: string;
  primaryDisabled: boolean;
  secondaryLabel: string;
  secondaryDisabled: boolean;
};

export function graphicDraftFingerprint(draft: GraphicDraft): string {
  return contentFingerprint(draft);
}

export function isDraftSynced(draft: GraphicDraft, live: GraphicDraft): boolean {
  return graphicDraftFingerprint(draft) === graphicDraftFingerprint(live);
}

export function getLiveActionUiState({
  connected,
  busy,
  draftSynced,
  liveVisible,
}: {
  connected: boolean;
  busy: boolean;
  draftSynced: boolean;
  liveVisible: boolean;
}): LiveActionUiState {
  if (busy) {
    return {
      primaryLabel: '正在输出…',
      primaryDisabled: true,
      secondaryLabel: '处理中…',
      secondaryDisabled: true,
    };
  }

  const unavailable = !connected;
  return {
    primaryLabel: draftSynced ? (liveVisible ? '已显示' : '显示画面') : '同步并显示',
    primaryDisabled: unavailable || (draftSynced && liveVisible),
    secondaryLabel: '同步但保持隐藏',
    secondaryDisabled: unavailable || draftSynced,
  };
}

export function getTemplateContentSummary(draft: GraphicDraft, template: TemplateName): string {
  if (template === 'today') return `${activeTodayMatches(draft).length} 场`;
  if (template === 'bp') return draft.bp.mode;
  if (template === 'holding') {
    const videoSummary = draft.holding.videos.length ? ` · ${draft.holding.videos.length} 个视频` : '';
    return `${draft.holding.matchCount} 场${videoSummary}`;
  }
  return `${draft.match.teamA.shortName || draft.match.teamA.name} VS ${draft.match.teamB.shortName || draft.match.teamB.name}`;
}
