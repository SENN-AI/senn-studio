import { describe, expect, it } from 'vitest';
import { getLiveActionUiState, getTemplateContentSummary, isDraftSynced } from '../src/shared/control-workflow.js';
import { createDefaultState } from '../src/shared/state.js';

describe('导播操作栏状态', () => {
  it('按草稿差异和输出可见性切换主次按钮', () => {
    expect(getLiveActionUiState({ connected: true, busy: false, draftSynced: false, liveVisible: true })).toMatchObject({
      primaryLabel: '同步并显示',
      primaryDisabled: false,
      secondaryLabel: '同步但保持隐藏',
      secondaryDisabled: false,
    });
    expect(getLiveActionUiState({ connected: true, busy: false, draftSynced: true, liveVisible: false })).toMatchObject({
      primaryLabel: '显示画面',
      primaryDisabled: false,
      secondaryLabel: '同步但保持隐藏',
      secondaryDisabled: true,
    });
    expect(getLiveActionUiState({ connected: true, busy: false, draftSynced: true, liveVisible: true })).toMatchObject({
      primaryLabel: '已显示',
      primaryDisabled: true,
      secondaryLabel: '同步但保持隐藏',
      secondaryDisabled: true,
    });
  });

  it('处理中或本地服务断开时禁用直播操作', () => {
    expect(getLiveActionUiState({ connected: true, busy: true, draftSynced: false, liveVisible: false })).toMatchObject({
      primaryLabel: '正在输出…',
      primaryDisabled: true,
      secondaryDisabled: true,
    });
    expect(getLiveActionUiState({ connected: false, busy: false, draftSynced: false, liveVisible: false })).toMatchObject({
      primaryDisabled: true,
      secondaryDisabled: true,
    });
  });

  it('只比较当前模板，并生成简短的编辑与播出摘要', () => {
    const state = createDefaultState();
    expect(isDraftSynced(state.draft, state.live)).toBe(true);
    state.draft.holding.videos.push({ id: 'video-1', name: '国服.mp4', url: '/assets/videos/video-1.mp4', mimeType: 'video/mp4', sizeBytes: 1024 });
    expect(isDraftSynced(state.draft, state.live)).toBe(true);
    state.draft.todayMatches[0].time = '20:00';
    expect(isDraftSynced(state.draft, state.live)).toBe(false);
    expect(getTemplateContentSummary(state.draft, 'holding')).toBe('1 场 · 1 个视频');
    expect(getTemplateContentSummary(state.draft, 'bp')).toBe('BO3');
  });
});
