import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';

const css = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');
const mainSource = readFileSync(new URL('../src/main.tsx', import.meta.url), 'utf8');
const workflowSource = readFileSync(new URL('../src/shared/control-workflow.ts', import.meta.url), 'utf8');

describe('BP card animation styles', () => {
  it('bundles the display and Chinese fonts locally for offline OBS use', () => {
    expect(mainSource).toContain("@fontsource/barlow-condensed/latin-800.css");
    expect(mainSource).toContain("@fontsource-variable/noto-sans-sc/wght.css");
    expect(css).toContain("'Noto Sans SC Variable'");
    expect(css).not.toContain('fonts.googleapis.com');
    expect(css).not.toMatch(/@import\s+url\(['\"]https?:\/\//);
  });

  it('provides a dedicated CSPL BP intro lockup', () => {
    expect(css).toMatch(/\.bp-intro-screen\s*\{/);
    expect(css).toMatch(/\.bp-intro-lockup\s*\{/);
    expect(css).toMatch(/@keyframes\s+bp-intro-lockup/);
  });

  it('keeps the card border fully opaque while the card drops', () => {
    const dropKeyframes = css.split('\n').find((line) => line.includes('@keyframes bp-drop')) ?? '';

    expect(dropKeyframes).not.toMatch(/opacity\s*:/);
    expect(css).toMatch(/\.bp-card\.is-revealed\s*\{[^}]*opacity:\s*1/);
  });

  it('keeps the border container stationary and animates only card contents', () => {
    const cardRule = css.match(/\.bp-card\s*\{([^}]*)\}/)?.[1] ?? '';
    const revealedRule = css.match(/\.bp-card\.is-revealed\s*\{([^}]*)\}/)?.[1] ?? '';

    expect(cardRule).not.toMatch(/transform\s*:/);
    expect(revealedRule).not.toMatch(/transform\s*:/);
    expect(css).toMatch(/\.bp-card\.is-dropping\s*>\s*\*\s*\{[^}]*animation:\s*bp-drop/);
    expect(css).not.toMatch(/\.bp-card\.is-dropping\s*\{[^}]*animation:/);
    expect(css).not.toMatch(/\.bp-card\.is-dropping\s*\{[^}]*filter:/);
  });

  it('uses one shared BP background and crossfades into the matchup finale', () => {
    const introRule = css.match(/\.bp-intro-screen\s*\{([^}]*)\}/)?.[1] ?? '';

    expect(introRule).not.toMatch(/background\s*:/);
    expect(css).toMatch(/\.bp-stage-main\s*\{/);
    expect(css).toMatch(/\.bp-finale\s*\{/);
    expect(css).toMatch(/\.bp-backdrop\s*\{/);
    expect(css).toMatch(/@keyframes\s+bp-finale-in/);
    expect(mainSource).toContain('function MatchupScene');
    expect(mainSource).toContain('className="bp-backdrop"');
  });

  it('transitions the complete BP stage into the matchup without animating the shared background', () => {
    expect(mainSource).toContain('phase-${playback.phase}');
    expect(css).toMatch(/\.bp-stage-main\.phase-cards\s*\{[^}]*animation:\s*bp-stage-enter/);
    expect(css).toMatch(/\.bp-stage-main\.phase-matchup\s*\{[^}]*animation:\s*bp-stage-exit/);
    expect(css).toMatch(/\.bp-transition-sweep\s*\{/);
    expect(css).toMatch(/@keyframes\s+bp-transition-sweep/);

    const backdropRule = css.match(/\.bp-backdrop\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(backdropRule).not.toMatch(/animation\s*:/);
    expect(backdropRule).not.toMatch(/filter\s*:/);
  });

  it('stages the matchup teams, versus, and metadata entrances', () => {
    expect(css).toMatch(/\.bp-finale\s+\.team-block:first-child/);
    expect(css).toMatch(/\.bp-finale\s+\.versus/);
    expect(css).toMatch(/\.bp-finale\s+\.team-block:last-child/);
    expect(css).toMatch(/\.bp-finale\s+\.matchup-meta/);
  });

  it('aligns every BP action zone with fixed rows, dividers, and enlarged logos', () => {
    expect(css).toMatch(/\.bp-card-actions\s*\{[^}]*display:\s*grid/);
    expect(css).toMatch(/\.bp-action-row\s*\{[^}]*min-height:/);
    expect(css).toMatch(/\.bp-card-actions\s+\.team-logo/);
    expect(css).toMatch(/\.bp-action-row\s*\+\s*\.bp-action-row\s*\{[^}]*border-top:/);
  });

  it('adds restrained ambient motion to the schedule preview and disables it for reduced motion', () => {
    expect(css).toMatch(/@keyframes\s+today-ambient-drift/);
    expect(css).toMatch(/@keyframes\s+today-card-sweep/);
    expect(css).toMatch(/\.today-screen::after\s*\{[^}]*mix-blend-mode:\s*normal/);
    expect(css).not.toContain('.live-ribbon');
    expect(css).toMatch(/prefers-reduced-motion:[^{]+\{[\s\S]*\.today-screen::after/);
  });

  it('renames the schedule template and keeps the header free of a live ribbon', () => {
    expect(mainSource).toContain("today: '赛程预告'");
    expect(mainSource).toContain('title="赛程预告"');
    expect(mainSource).toContain('english="SCHEDULE PREVIEW"');
    expect(mainSource).not.toContain('live-ribbon');
  });

  it('provides all five BP workflow sections', () => {
    const visibleBpTabs = mainSource.match(/const visibleBpEditorTabs = \[[\s\S]*?\];/)?.[0] ?? '';

    expect(visibleBpTabs).toContain("id: 'bp-setup'");
    expect(visibleBpTabs).toContain("id: 'bp-audio'");
    expect(visibleBpTabs).toContain("id: 'bp-import'");
    expect(visibleBpTabs).toContain("id: 'bp-maps'");
    expect(visibleBpTabs).toContain("id: 'bp-sides'");
  });

  it('mounts a non-looping BP audio player while the BP picture remains active', () => {
    expect(mainSource).toContain('function BpAudioPlayer');
    expect(mainSource).toContain('loop={false}');
    expect(mainSource).toContain('bp.audio.tracks');
    expect(mainSource).toContain('audioTrackId');
    expect(mainSource).toContain('BpAudioPlaylist');
    expect(mainSource).toContain('系统每次自动随机播放 1 首');
  });

  it('uses concise BP mode and preview labels', () => {
    expect(mainSource).toContain(">BO5</button>");
    expect(mainSource).toContain(">BO3</button>");
    expect(mainSource).toContain(">BO1</button>");
    expect(mainSource).toContain('>预览播放</button>');
    expect(mainSource).not.toContain('选择 BO5 规则');
    expect(mainSource).not.toContain('在预览区播放 BP');
  });

  it('adds a separate OBS audio console with pause and victory playlists', () => {
    expect(mainSource).toContain('音频控制台');
    expect(mainSource).toContain('function AudioConsolePanel');
    expect(mainSource).toContain('function AudioCuePlaylistPanel');
    expect(mainSource).toContain('cue="pause"');
    expect(mainSource).toContain('cue="victory"');
    expect(mainSource).toContain('随机播放');
    expect(mainSource).toContain('停止并淡出');
    expect(mainSource).toContain('/api/audio-cues/complete');
    expect(mainSource).toContain('function AudioCuePlayer');
    expect(mainSource).toContain('AUDIO_CUE_FADE_IN_MS');
    expect(mainSource).toContain('AUDIO_CUE_FADE_OUT_MS');
    expect(mainSource).toContain('audioCueApiAvailable');
    expect(mainSource).toContain('AUDIO_CUE_API_RESTART_MESSAGE');
    expect(css).toContain('.audio-console-panel');
    expect(css).toContain('.audio-cue-api-warning');
    expect(css).toContain('.audio-cue-player');
  });

  it('uses a compact single-line desktop control header', () => {
    const headerRule = css.match(/\.console-header\s*\{([^}]*)\}/)?.[1] ?? '';

    expect(headerRule).toMatch(/width:\s*min\(100%,\s*1560px\)/);
    expect(headerRule).toMatch(/grid-template-columns:\s*auto\s+minmax\(0,\s*1fr\)\s+auto/);
    expect(mainSource).toContain('className="console-brand"');
    expect(mainSource).toContain('<nav className="console-view-tabs" aria-label="主要工作区">');
  });

  it('keeps the supplied holding master intact and out of unconditional backgrounds', () => {
    expect(mainSource).toContain('function HoldingGraphic');
    expect(mainSource).toContain('function HoldingEditor');
    expect(mainSource).toContain('中场挂机');
    expect(css).toMatch(/\.holding-screen\s*\{/);
    const master = readFileSync(new URL('../public/holding/cspl-holding-bg.jpg', import.meta.url));
    const output = readFileSync(new URL('../src/director/output.css', import.meta.url), 'utf8');
    expect(createHash('sha256').update(master).digest('hex')).toBe('ed05ff9ea9c78ceaaa5b325325130f9488579301f19040fce69a78bdae9c1d96');
    expect(mainSource).toContain("const holdingSource = '/holding/cspl-holding-bg.jpg'");
    expect(css + output).not.toMatch(/cspl-holding-bg\.jpg|holding-ambient-grain/);
    expect(output).toMatch(/\.custom-brand \.holding-hero-art\{[^}]*var\(--event-art\)[^}]*#101010/);
    expect(css).toMatch(/@keyframes\s+holding-ticker/);
    expect(css).toMatch(/prefers-reduced-motion:[^{]+\{[\s\S]*\.holding-ticker-track/);
  });

  it('plays the holding playlist inside the right hero while preserving a static capture fallback', () => {
    const videoRule = css.match(/\.holding-video-stage video\s*\{([^}]*)\}/)?.[1] ?? '';

    expect(mainSource).toContain('function HoldingVideoStage');
    expect(mainSource).toContain('enableVideo={!capture}');
    expect(mainSource).toContain('videoMuted={preview || !data.holding.videoAudioEnabled}');
    expect(mainSource).toContain('loop={playableCount === 1}');
    expect(css).toMatch(/\.holding-video-stage\s*\{/);
    expect(videoRule).toMatch(/object-fit:\s*contain/);
    expect(videoRule).toMatch(/transition:\s*opacity 180ms linear/);
  });

  it('provides per-video visibility and a one-click global mute control', () => {
    expect(mainSource).toContain('隐藏并静音');
    expect(mainSource).toContain('一键静音所有视频');
    expect(mainSource).toContain('getVisibleHoldingVideos');
    expect(css).toContain('.holding-video-visibility.is-hidden');
  });

  it('lays out the holding screen as three non-overlapping data modules', () => {
    expect(mainSource).toContain('className="holding-bottom-strip"');
    expect(mainSource).toContain('className="holding-ticker-panel"');
    expect(mainSource).toContain('className="holding-sponsor-panel"');

    const matchPanel = css.match(/\.holding-match-panel\s*\{([^}]*)\}/)?.[1] ?? '';
    const countdownPanel = css.match(/\.holding-countdown-panel\s*\{([^}]*)\}/)?.[1] ?? '';
    const bottomStrip = Array.from(css.matchAll(/\.holding-bottom-strip\s*\{([^}]*)\}/g)).at(-1)?.[1] ?? '';

    expect(matchPanel).toMatch(/left:\s*14px/);
    expect(matchPanel).toMatch(/top:\s*326px/);
    expect(matchPanel).toMatch(/width:\s*342px/);
    expect(matchPanel).toMatch(/height:\s*554px/);
    expect(countdownPanel).toMatch(/left:\s*14px/);
    expect(countdownPanel).toMatch(/top:\s*923px/);
    expect(countdownPanel).toMatch(/width:\s*342px/);
    expect(countdownPanel).toMatch(/height:\s*143px/);
    expect(bottomStrip).toMatch(/left:\s*356px/);
    expect(bottomStrip).toMatch(/right:\s*14px/);
    expect(bottomStrip).toMatch(/top:\s*923px/);
    expect(bottomStrip).toMatch(/height:\s*143px/);
    expect(bottomStrip).toMatch(/grid-template-columns:\s*3fr\s+1fr/);
  });

  it('gives square holding logos a larger readable footprint', () => {
    const teamLogoRule = css.match(/\.holding-team-logo\.team-logo, \.holding-versus-row \.shield\s*\{([^}]*)\}/)?.[1] ?? '';
    const sponsorLogoRule = css.match(/\.holding-sponsor-logos img\s*\{([^}]*)\}/)?.[1] ?? '';

    expect(teamLogoRule).toMatch(/width:\s*80px/);
    expect(teamLogoRule).toMatch(/height:\s*80px/);
    expect(sponsorLogoRule).toMatch(/width:\s*92px/);
    expect(sponsorLogoRule).toMatch(/height:\s*88px/);
  });

  it('uses one border per holding module and one divider inside the bottom strip', () => {
    const moduleRule = css.match(/\.holding-match-panel, \.holding-countdown-panel, \.holding-bottom-strip\s*\{([^}]*)\}/)?.[1] ?? '';
    const sponsorRule = css.match(/\.holding-sponsor-panel\s*\{([^}]*)\}/)?.[1] ?? '';

    expect(mainSource).not.toContain('className="holding-hero-frame"');
    expect(css).not.toMatch(/\.holding-hero-frame\s*\{/);
    expect(moduleRule).toMatch(/border:\s*1px solid rgba\(242,242,240,\.34\)/);
    expect(sponsorRule).toMatch(/border-left:\s*1px solid rgba\(242,242,240,\.14\)/);
    expect(css).not.toMatch(/\.holding-ticker-panel\s*\{[^}]*border:/);
  });

  it('aligns the holding left data modules with the shared frame line', () => {
    const matchPanel = css.match(/\.holding-match-panel\s*\{([^}]*)\}/)?.[1] ?? '';
    const countdownPanel = css.match(/\.holding-countdown-panel\s*\{([^}]*)\}/)?.[1] ?? '';

    expect(matchPanel).toMatch(/left:\s*14px/);
    expect(matchPanel).toMatch(/width:\s*342px/);
    expect(countdownPanel).toMatch(/left:\s*14px/);
    expect(countdownPanel).toMatch(/width:\s*342px/);
  });

  it('isolates holding artwork so baked edge colors cannot leak around live modules', () => {
    expect(mainSource).not.toContain('className="holding-legacy-mask"');
    expect(mainSource).toContain('className="holding-hero-art" aria-hidden="true"');
    expect(css).toMatch(/\.holding-hero-art:has\(video\)\s*\{\s*z-index:\s*3;/);

    const screenRule = css.match(/\.holding-screen\s*\{([^}]*)\}/)?.[1] ?? '';
    const holdingFrameRule = css.match(/\.holding-screen::before\s*\{([^}]*)\}/)?.[1] ?? '';
    const heroRule = css.match(/\.holding-hero-art\s*\{([^}]*)\}/)?.[1] ?? '';

    expect(screenRule).toMatch(/background:\s*#090909/);
    expect(screenRule).not.toContain('background-image');
    expect(holdingFrameRule).toMatch(/z-index:\s*5/);
    expect(holdingFrameRule).toMatch(/clip-path:\s*none/);
    expect(heroRule).toMatch(/left:\s*356px/);
    expect(heroRule).toMatch(/top:\s*15px/);
    expect(heroRule).toMatch(/right:\s*14px/);
    expect(heroRule).toMatch(/height:\s*865px/);
    expect(heroRule).not.toMatch(/background|url\(/);
    expect(heroRule).toContain('overflow: hidden');
    const masks = readFileSync(new URL('../public/holding/cspl-holding-masks.svg', import.meta.url), 'utf8');
    expect(masks).toContain('viewBox="0 0 1920 1080"');
    expect(masks).not.toMatch(/<image|<script|data:image/);
    for (const layer of ['storm', 'wordmark', 'season', 'print', 'figures']) {
      expect(css).toContain(`url('/holding/cspl-holding-masks.svg#${layer}')`);
      expect(masks).toContain(`<g id="${layer}">`);
    }
    expect(masks).toMatch(/id="clear"[\s\S]*?href="#pair"[\s\S]*?id="print"[^]*?mask="url\(#clear\)"/);
    expect(masks).toContain('<g id="figures"><use xlink:href="#pair"');
  });

  it('rebuilds the holding brand block on black and keeps the hero below the top frame', () => {
    const screenRule = css.match(/\.holding-screen\s*\{([^}]*)\}/)?.[1] ?? '';
    const brandRule = css.match(/\.holding-brand-mask\s*\{([^}]*)\}/)?.[1] ?? '';
    const brandArtRule = css.match(/\.holding-brand-art\s*\{([^}]*)\}/)?.[1] ?? '';

    expect(mainSource).toContain('className="holding-brand-mask"');
    expect(mainSource).toContain('className="holding-brand-art"');
    expect(screenRule).toMatch(/background:\s*#090909/);
    expect(brandRule).toMatch(/background:\s*#090909/);
    expect(brandArtRule).toContain('mix-blend-mode: screen');
    expect(brandArtRule).toContain('grayscale(1) contrast(2.4) brightness(1.08)');
    for (const layer of ['title', 'number', 'emblem']) {
      expect(mainSource).toContain(`className="holding-${layer}" src={holdingSource}`);
      expect(css).toContain(`.holding-${layer} { clip-path: inset(`);
    }
  });

  it('removes the BP bottom team key and keeps the final remaining map in full color', () => {
    const bpLeftImageRule = css.match(/\.bp-left \.bp-map-image > img\s*\{([^}]*)\}/)?.[1] ?? '';

    expect(mainSource).not.toContain('<div className="bp-team-key">');
    expect(bpLeftImageRule).toMatch(/filter:\s*none/);
  });

  it('centers the holding countdown and removes the overlapping left module border', () => {
    const countdownPanel = css.match(/\.holding-countdown-panel\s*\{([^}]*)\}/)?.[1] ?? '';
    const countdownLabel = css.match(/\.holding-countdown-panel span\s*\{([^}]*)\}/)?.[1] ?? '';
    const countdownValue = css.match(/\.holding-countdown-panel strong\s*\{([^}]*)\}/)?.[1] ?? '';

    expect(countdownPanel).toMatch(/align-items:\s*center/);
    expect(countdownPanel).toMatch(/text-align:\s*center/);
    expect(countdownPanel).toMatch(/border-left:\s*0/);
    expect(countdownLabel).toMatch(/font-size:\s*15px/);
    expect(countdownValue).toMatch(/font-size:\s*64px/);
  });

  it('enlarges holding schedule times and announcement copy', () => {
    const timeLabel = css.match(/\.holding-time-label\s*\{([^}]*)\}/)?.[1] ?? '';
    const tickerText = css.match(/\.holding-ticker-set span\s*\{([^}]*)\}/)?.[1] ?? '';

    expect(timeLabel).toMatch(/font-size:\s*22px/);
    expect(tickerText).toMatch(/font-size:\s*20px/);
  });

  it('uses the BP contour background for matchup and removes the date field everywhere', () => {
    const matchupGraphic = mainSource.match(/function MatchupGraphic[^\n]+/)?.[0] ?? '';

    expect(css).toMatch(/\.matchup-screen,\s*\.bp-screen\s*\{/);
    expect(matchupGraphic).toContain('className="bp-backdrop"');
    expect(mainSource).not.toContain('<label>比赛日期');
    expect(mainSource).not.toContain('{item.date} SUN');
  });

  it('removes the day card from both the preview and editor', () => {
    expect(mainSource).not.toContain('className="day-block"');
    expect(mainSource).not.toContain('<label>日期标签');
    expect(mainSource).not.toContain('<label>日期');
    expect(mainSource).not.toContain('<label>星期');
    expect(css).not.toMatch(/\.day-block(?:\s|\.)/);
  });

  it('keeps today team labels readable without overpowering the match card', () => {
    const teamRow = css.match(/\.card-teams\s*\{([^}]*)\}/)?.[1] ?? '';
    const teamLabels = css.match(/\.card-teams > span\s*\{([^}]*)\}/)?.[1] ?? '';

    expect(teamRow).toMatch(/left:\s*30px/);
    expect(teamRow).toMatch(/right:\s*12px/);
    expect(teamRow).toMatch(/grid-template-columns:\s*48px minmax\(0,\s*1\.25fr\) 36px 48px minmax\(0,\s*1\.25fr\)/);
    expect(teamRow).toMatch(/gap:\s*8px/);
    expect(teamLabels).toMatch(/font-size:\s*clamp\(28px,\s*2vw,\s*38px\)/);
    expect(teamLabels).toMatch(/padding-left:\s*16px/);
    expect(teamLabels).toMatch(/font-weight:\s*600/);
    expect(css).toContain('.card-teams > span.is-medium { font-size: clamp(24px, 1.7vw, 32px); }');
    expect(css).toContain('.card-teams > span.is-long { font-size: clamp(20px, 1.4vw, 28px); }');
    expect(mainSource).toContain("todayTeamNameClass(item.teamA.name)");
    expect(mainSource).toContain("todayTeamNameClass(item.teamB.name)");
  });

  it('joins the holding bottom modules into one continuous frame edge', () => {
    const holdingFrameRule = css.match(/\.holding-screen::before\s*\{([^}]*)\}/)?.[1] ?? '';
    const countdownPanel = css.match(/\.holding-countdown-panel\s*\{([^}]*)\}/)?.[1] ?? '';
    const bottomStrip = Array.from(css.matchAll(/\.holding-bottom-strip\s*\{([^}]*)\}/g)).at(-1)?.[1] ?? '';
    const holdingGraphic = mainSource.match(/function HoldingGraphic[\s\S]*?function GraphicHeader/)?.[0] ?? '';

    expect(holdingFrameRule).toMatch(/border-bottom-color:\s*transparent/);
    expect(countdownPanel).toMatch(/border-bottom:\s*1px solid rgba\(242,242,240,\.34\)/);
    expect(bottomStrip).toMatch(/border-bottom:\s*1px solid rgba\(242,242,240,\.34\)/);
    expect(countdownPanel).toMatch(/width:\s*342px/);
    expect(countdownPanel).toMatch(/height:\s*143px/);
    expect(bottomStrip).toMatch(/left:\s*356px/);
    expect(bottomStrip).toMatch(/right:\s*14px/);
    expect(bottomStrip).toMatch(/height:\s*143px/);
    expect(holdingGraphic).not.toContain('<i aria-hidden="true" />');
    expect(css).not.toMatch(/\.holding-countdown-panel i/);
  });

  it('excludes the baked stage from all three crops around the live label', () => {
    const stageLabel = css.match(/\.holding-stage-label\s*\{([^}]*)\}/)?.[1] ?? '';

    expect(mainSource).toContain('赛事阶段文案');
    expect(mainSource).toContain('holding.stageLabel');
    expect(mainSource).toContain('className="holding-stage-label"');
    expect(css).not.toContain('.holding-brand-mask::after');
    expect(css).toMatch(/\.holding-title \{ clip-path: inset\(34px 1730px 980px 65px\)/);
    expect(css).toMatch(/\.holding-number \{ clip-path: inset\(34px 1639px 980px 190px\)/);
    expect(css).toMatch(/\.holding-emblem \{ clip-path: inset\(135px 1665px 792px 90px\)/);
    expect(stageLabel).toMatch(/top:\s*107px/);
  });

  it('keeps the shared top frame line continuous across every template', () => {
    const frameRule = css.match(/\.graphic::before\s*\{([^}]*)\}/)?.[1] ?? '';

    expect(frameRule).toContain('clip-path: polygon(1.2% 0, 98.8% 0');
    expect(frameRule).not.toContain('34.8% .9%');
  });

  it('uses explicit OBS and countdown action labels in the control console', () => {
    expect(mainSource).toContain('同步并显示');
    expect(workflowSource).toContain('同步但保持隐藏');
    expect(mainSource).not.toContain('>在 OBS 中显示</button>');
    expect(mainSource).toContain('void hideOutput()');
    expect(mainSource).toContain('编辑预览');
    expect(mainSource).toContain('当前输出版本 · 静音');
    expect(mainSource).toContain('开始倒计时');
    expect(mainSource).toContain('暂停倒计时');
    expect(mainSource).toContain('继续倒计时');
    expect(mainSource).toContain('立即影响输出页');
    expect(mainSource).toContain('重置为 {formatCountdown(holding.countdownDurationSeconds)}');
  });

  it('keeps live actions and the preview reachable during long edits', () => {
    const actionBar = css.match(/\.live-action-bar\s*\{([^}]*)\}/)?.[1] ?? '';
    const previewPanel = Array.from(css.matchAll(/\.preview-panel\s*\{([^}]*)\}/g)).find((match) => /position:\s*sticky/.test(match[1]))?.[1] ?? '';

    expect(mainSource).toContain('className="live-action-bar"');
    expect(actionBar).toMatch(/position:\s*fixed/);
    expect(actionBar).toMatch(/bottom:\s*0/);
    expect(previewPanel).toMatch(/position:\s*sticky/);
    expect(previewPanel).toMatch(/top:\s*18px/);
  });

  it('keeps the header lightweight and separates edit, broadcast, and output status in the action bar', () => {
    expect(mainSource).toContain('服务已连接');
    expect(mainSource).toContain('编辑内容自动保存，确认后再上屏。');
    expect(mainSource).toContain('当前输出版本');
    expect(mainSource).toContain('output-status-line');
    expect(mainSource).not.toContain('<b>OBS 画面</b>');
    expect(mainSource).toContain('<aside className="live-action-bar"');
    expect(mainSource).toContain('aria-live="polite"');
    expect(mainSource).toContain("type SaveStatus = 'saving' | 'saved' | 'error'");
  });

  it('renders one accessible editor panel at a time across all templates', () => {
    const fileInput = css.match(/\.file-button input\s*\{([^}]*)\}/)?.[1] ?? '';
    const controlPanels = css.match(/\.editor-panel, \.preview-panel\s*\{([^}]*)\}/)?.[1] ?? '';

    expect(mainSource).toContain('function EditorSectionTabs');
    expect(mainSource).toContain('role="tablist"');
    expect(mainSource).toContain('role="tab"');
    expect(mainSource).toContain('role="tabpanel"');
    expect(mainSource).toContain('aria-selected={activeId === item.id}');
    expect(mainSource).toContain("event.key === 'ArrowRight'");
    expect(mainSource).toContain('label="赛程预告场次"');
    expect(mainSource).toContain('label="本场对阵编辑分区"');
    expect(mainSource).toContain('label="地图 BP 编辑分区"');
    expect(mainSource).toContain('label="中场挂机编辑分区"');
    expect(mainSource).toContain("activeSection === 'holding-matches' &&");
    expect(mainSource).toContain("activeSection === 'holding-countdown' &&");
    expect(mainSource).toContain("activeSection === 'holding-announcements' &&");
    expect(mainSource).toContain("activeSection === 'holding-sponsors' &&");
    expect(mainSource).toContain("activeSection === 'holding-videos' &&");
    expect(mainSource).toContain('jumpToIssue');
    expect(css).toMatch(/\.editor-section-tabs\s*\{/);
    expect(css).toMatch(/\.editor-subpanel\s*\{/);
    expect(css).not.toMatch(/\.holding-section-nav\s*\{/);
    expect(fileInput).not.toMatch(/display:\s*none/);
    expect(fileInput).toMatch(/position:\s*absolute/);
    expect(css).toMatch(/\.file-button:focus-within\s*\{/);
    expect(controlPanels).toMatch(/min-width:\s*0/);
    expect(css).toMatch(/\.template-tabs\s*\{[^}]*grid-template-columns:\s*repeat\(4,\s*minmax\(0,\s*1fr\)\)/);
    expect(css).toMatch(/@media \(max-width:\s*760px\)[\s\S]*\.editor-section-tabs[^}]*overflow-x:\s*auto/);
  });

  it('orders holding controls by the live workflow and defaults each slot to the matching schedule entry', () => {
    const holdingTabs = mainSource.match(/const holdingEditorTabs = \[[\s\S]*?\];/)?.[0] ?? '';

    expect(holdingTabs).toMatch(/holding-videos[\s\S]*holding-matches[\s\S]*holding-countdown[\s\S]*holding-announcements[\s\S]*holding-sponsors/);
    expect(mainSource).toContain('setTodayImportIndex(Math.min(safeMatchIndex, Math.max(0, todayMatches.length - 1)))');
  });

  it('keeps the desktop console within the viewport and scrolls only the editor when needed', () => {
    expect(css).toContain('.console-shell:not(.is-library-view) { min-height: 0; height: 100dvh; display: flex; flex-direction: column; overflow: hidden; padding: 12px 28px 76px; }');
    expect(css).toContain('.editor-panel { overflow-y: auto; overscroll-behavior: contain;');
    expect(css).toContain('.live-action-bar { min-height: 64px;');
  });

  it('keeps the BP map list scrollable without a visible scrollbar and allows map swapping', () => {
    const mapList = css.match(/\.bp-map-editor-list\s*\{([^}]*)\}/)?.[1] ?? '';
    const matchTabLabels = mainSource.match(/label: `第 \$\{index \+ 1\} 场`/g) ?? [];

    expect(mapList).toMatch(/overflow-y:\s*auto/);
    expect(mapList).toMatch(/scrollbar-width:\s*none/);
    expect(css).toMatch(/\.bp-map-editor-list::\-webkit-scrollbar\s*\{[^}]*display:\s*none/);
    expect(mainSource).toContain('replaceOrSwapBpMap');
    expect(mainSource).not.toContain('usedMapIds');
    expect(mainSource).not.toContain('disabled={item.id !== map.libraryId');
    expect(matchTabLabels).toHaveLength(2);
    expect(mainSource).toContain('<span>第 {safeMatchIndex + 1} 场</span>');
  });

  it('exposes concise BO5 controls and a compact video playlist editor', () => {
    const videoList = css.match(/\.holding-video-editor-list\s*\{([^}]*)\}/)?.[1] ?? '';

    expect(mainSource).toContain("bp.mode === 'BO5'");
    expect(mainSource).toContain('>BO5</button>');
    expect(mainSource).toContain('选择本地轮播视频');
    expect(mainSource).toContain('OBS 播放视频原声');
    expect(videoList).toMatch(/overflow-y:\s*auto/);
    expect(videoList).toMatch(/scrollbar-width:\s*none/);
  });
});
