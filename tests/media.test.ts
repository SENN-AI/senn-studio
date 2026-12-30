import { buildSync } from 'esbuild';
import { chromium, type Browser, type Page } from 'playwright';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDefaultState } from '../src/shared/state';
import { MediaPanel, Mixer, type MediaCommand, type MediaConfig, type MediaStatus } from '../src/media';
import { available, createMediaConfig, isLocalMedia, level, type Channel, type Track } from '../src/media/model';
import { Playlist } from '../src/media/playlist';
import { MediaSession } from '../src/media/session';
import { Ramp } from '../src/media/ramp';
import { checkFiles, move, updateList } from '../src/media/library';

it.each(['resume', 'game'])('%s 时让提示音淡出，结束后不再续播', action => {
  const media = config();
  media.playlists.pause = songs;
  media.playlists.victory = songs;
  const session = new MediaSession(media);
  for (const cue of ['pause', 'victory']) {
    session.dispatch({ id: cue, action: cue });
    const voice = session.runs()[0];
    expect(voice.kind).toBe(cue);
    session.dispatch({ id: action + cue, action });
    expect(voice.fadeOut).toBe(media.fadeOutMs);
    session.finish(voice);
    expect(session.runs()).toHaveLength(0);
  }
});

function config() {
  const state = createDefaultState();
  return createMediaConfig(state.draft, state.audioCues);
}

const songs = ['A', 'B', 'C'].map(id => ({ id, name: id, url: '/assets/' + id + '.wav' }));

it('从旧草稿和提示音复制各赛事独立配置，不恢复播放状态', () => {
  const { draft, audioCues } = createDefaultState();
  draft.bp.audio.tracks = songs;
  draft.holding.videoAudioEnabled = false;
  draft.holding.videos.push({
    id: 'a', url: '/assets/videos/a.mp4', name: '开场', mimeType: 'video/mp4', sizeBytes: 50,
    muted: true, visible: false,
  });
  audioCues.pause.push({ ...songs[0], sizeBytes: 40, mimeType: 'audio/wav' });
  audioCues.victory.push({ ...songs[1], sizeBytes: 80, mimeType: 'audio/wav' });
  audioCues.playback = { status: 'playing', cue: 'victory', trackId: 'B', requestId: 42 };
  const media = createMediaConfig(draft, audioCues);
  expect(media.playlists).toEqual({ pause: audioCues.pause, victory: audioCues.victory, bp: songs, holding: [], effect: [] });
  expect(media.videos).toEqual(draft.holding.videos);
  expect(media.holdingSource).toBe('silent');
  expect(media).not.toHaveProperty('playback');
  media.playlists.pause[0].name = '场次二';
  media.videos[0].visible = true;
  expect(audioCues.pause[0].name).toBe('A');
  expect(draft.holding.videos[0].visible).toBe(false);
  expect(JSON.parse(JSON.stringify(media))).toEqual(media);
});

it('分组、排序、禁用、单条音量和声源互斥均在实际播放列表生效', () => {
  const media = config();
  media.videoGroup = '赛间';
  media.videos = songs.map((item, index) => ({
    ...item, mimeType: 'video/webm', sizeBytes: 100, group: index ? '赛间' : '其他', volume: 50, visible: index !== 2,
  }));
  const next = updateList(media, 'video', move(media.videos, 1, 0));
  expect(available(next, 'video').map(v => v.id)).toEqual(['B']);
  expect(media.videos[0].id).toBe('A');
  next.channels.video.volume = 60;
  expect(level(next, 'video', next.videos[0])).toBeCloseTo(0.3);
  next.holdingSource = 'music';
  expect(level(next, 'video', next.videos[0])).toBe(0);
  expect(level(next, 'holding', songs[0])).toBe(1);
  next.holdingSource = 'silent';
  expect(level(next, 'holding', songs[0])).toBe(0);
  expect(updateList(next, 'video', []).videoGroup).toBe('');
});

it('拒绝外部资源和不匹配的文件类型', () => {
  expect(isLocalMedia('//example.org/a.mp3')).toBe(false);
  expect(isLocalMedia('https://example.org/a.mp3')).toBe(false);
  expect(isLocalMedia('/assets/a.mp3')).toBe(true);
  expect(checkFiles(config(), 'video', [new File(['a'], 'a.mp3')])).toMatch(/格式/);
  expect(checkFiles(config(), 'pause', [new File([], 'empty.wav')])).toMatch(/空文件/);
});

it('随机连播避免相邻重复，上一首返回实播曲目，一轮全坏后停止', () => {
  const queue = new Playlist();
  let last = queue.choose(songs, 'random', 'start');
  for (let i = 0; i < 100; i++) {
    const next = queue.choose(songs, 'random', 'ended');
    expect(next?.id).not.toBe(last?.id);
    last = next;
  }
  queue.choose(songs, 'random', 'next');
  expect(queue.choose(songs, 'random', 'previous')).toEqual(last);
  expect(queue.choose(songs, 'random', 'failed')).toBeDefined();
  expect(queue.choose(songs, 'random', 'failed')).toBeDefined();
  expect(queue.choose(songs, 'random', 'failed')).toBeUndefined();
  expect(queue.choose(songs, 'random', 'start')).toBeDefined();
});

it('顺序播完即停，列表循环回首条，单曲循环保留选中项，单次播完退出', () => {
  const queue = new Playlist();
  expect(queue.choose(songs, 'sequence', 'start')).toEqual(songs[0]);
  expect(queue.choose(songs, 'sequence', 'ended')).toEqual(songs[1]);
  expect(queue.choose(songs, 'sequence', 'ended')).toEqual(songs[2]);
  expect(queue.choose(songs, 'sequence', 'ended')).toBeUndefined();
  expect(queue.choose(songs, 'loop', 'ended')).toEqual(songs[0]);
  expect(queue.choose(songs, 'repeat', 'select', 'B')).toEqual(songs[1]);
  expect(queue.choose(songs, 'repeat', 'ended')).toEqual(songs[1]);
  expect(queue.choose(songs, 'once', 'ended')).toBeUndefined();
  expect(queue.choose(songs, 'randomOnce', 'ended')).toBeUndefined();
});

function scenario() {
  const media = config();
  for (const key of Object.keys(media.playlists) as Array<keyof MediaConfig['playlists']>) {
    media.playlists[key] = songs;
  }
  media.videos = songs.map(item => ({ ...item, mimeType: 'video/mp4', sizeBytes: 10 }));
  const session = new MediaSession(media, 'stale');
  let n = 0;
  const send = (action: string, value?: string | number) => session.dispatch({ id: String(++n), action, value });
  const live = (kind: Channel) => session.runs().find(run => run.kind === kind && run.fadeOut === undefined)!;
  const output = (kind: Channel) => session.mix(true).find(entry => entry.run === live(kind))!;
  return { media, session, send, live, output };
}

it('冷启动、改配置、切画面与重连旧命令都不自动播放，显式重播与换歌才更换实例', () => {
  const { session, media, send, live } = scenario();
  session.configure(structuredClone(media));
  session.output(true, 'holding');
  session.dispatch({ id: 'stale', action: 'pause' });
  expect(session.status().muted).toBe(true);
  expect(session.runs()).toHaveLength(0);
  send('play:pause', 'A');
  const first = live('pause');
  send('pause');
  send('play:pause', 'A');
  send('seek:pause', 12);
  expect(live('pause')).toBe(first);
  expect(first.seek).toBe(12);
  send('next:pause');
  const second = live('pause');
  expect(second.item.id).not.toBe(first.item.id);
  session.dispatch({ id: '1', action: 'play:pause', value: 'A' });
  expect(live('pause')).toBe(second);
  send('restart:pause');
  expect(live('pause')).not.toBe(second);
  expect(live('pause').item.id).toBe(second.item.id);
});

it('暂停连续随机、胜利随机一首、音效单次，切换提示音乐交叉淡化，失效回调不抢播', () => {
  const { session, media, send, live } = scenario();
  send('pause');
  const first = live('pause');
  session.finish(first);
  const next = live('pause');
  expect(next.item.id).not.toBe(first.item.id);
  send('victory');
  const victory = live('victory');
  expect(next.fadeOut).toBe(media.fadeOutMs);
  expect(victory.fadeIn).toBe(media.fadeInMs);
  expect(session.runs()).toEqual([next, victory]);
  send('effect');
  expect(live('effect').fadeIn).toBe(0);
  session.finish(live('effect'));
  session.finish(next);
  session.finish(next, '旧回调');
  expect(session.runs()).toEqual([victory]);
  session.finish(victory);
  expect(session.runs()).toHaveLength(0);
});

it('BP 压低到原音量两成，停提示恢复最新音量，静音不被覆盖，进游戏渐退或自然终止', () => {
  const { session, media, send, live, output } = scenario();
  media.channels.bp.volume = 50;
  send('bp');
  const bp = live('bp');
  send('pause');
  const pause = live('pause');
  expect(output('bp').gain * output('bp').duck).toBeCloseTo(0.1);
  send('stop');
  expect(session.status().ducked).toBe(true);
  send('mute');
  media.channels.bp.volume = 65;
  session.configure(structuredClone(media));
  session.finish(pause);
  expect(output('bp').duck).toBe(1);
  expect(output('bp').gain).toBe(0);
  send('unmute');
  expect(output('bp').gain).toBe(0.65);
  expect(live('bp')).toBe(bp);
  send('game');
  expect(bp.fadeOut).toBe(media.fadeOutMs);
  session.finish(bp);
  expect(session.runs()).toHaveLength(0);
  send('bp');
  session.finish(live('bp'));
  expect(session.runs()).toHaveLength(0);
});

it('视频等待中场宿主，同轮隐藏重显保留实例，分组轮播、跳过坏片及新一轮从头播放', () => {
  const { session, media, send, live, output } = scenario();
  media.videos[0].group = media.videos[1].group = media.videoGroup = 'A 组';
  send('break', '上午');
  const first = live('video');
  expect(output('video').playing).toBe(false);
  session.output(true, 'holding');
  expect(session.mix(false)[0].playing).toBe(false);
  expect(output('video').playing).toBe(true);
  send('skip');
  const second = live('video');
  expect(second.item.id).toBe('B');
  send('hide');
  expect(output('video').playing).toBe(false);
  send('show');
  session.output(false, 'holding');
  session.output(true, 'holding');
  send('break', '上午');
  expect(live('video')).toBe(second);
  send('pause');
  expect(output('video').duck).toBe(0.2);
  session.finish(second, '解码失败');
  expect(live('video').item.id).toBe('A');
  expect(session.status().warning).toContain('已跳过');
  session.finish(live('video'), '读取失败');
  expect(live('video')).toBeUndefined();
  expect(session.status().warningId).toBe(2);
  send('dismiss');
  expect(session.status().warning).toBe('');
  send('break', '下午');
  expect(live('video')).not.toBe(first);
  expect(live('video').item.id).toBe('A');
  send('resume');
  expect(session.status().inBreak).toBe(false);
  expect(live('video')).toBeUndefined();
});

it('隐藏时视频随画面停，单独播放的中场音乐和混音设置保持，急停全部停止', () => {
  const { session, media, send, live, output } = scenario();
  media.holdingSource = 'music';
  media.channels.holding.volume = 57;
  media.channels.pause.muted = true;
  session.output(true, 'holding');
  send('break', 1);
  send('play:holding', 'B');
  const song = live('holding');
  send('hide');
  session.output(false, 'holding');
  expect(output('video').playing).toBe(false);
  expect(output('holding')).toMatchObject({ playing: true, gain: 0.57 });
  expect(live('holding')).toBe(song);
  expect(media.channels.pause.muted).toBe(true);
  send('emergency');
  expect(session.runs()).toEqual([]);
});

it('挂机音乐连播与原声互斥，手动静音始终生效，紧急停止清除淡出、续播和迟到事件', () => {
  const { session, media, send, live, output } = scenario();
  media.holdingSource = 'music';
  session.output(true, 'holding');
  send('break');
  expect(output('video').gain).toBe(0);
  expect(output('holding').gain).toBe(1);
  const first = live('holding');
  session.finish(first);
  expect(live('holding').item.id).not.toBe(first.item.id);
  media.channels.holding.muted = true;
  session.configure(media);
  send('pause');
  send('victory');
  expect(output('holding').gain).toBe(0);
  const pending = session.runs();
  send('emergency');
  pending.forEach(run => session.finish(run, '超时'));
  session.output(false, 'holding');
  session.output(true, 'holding');
  send('show');
  expect(session.runs()).toEqual([]);
  expect(session.status()).toMatchObject({ muted: true, inBreak: false, warning: '', ducked: false });
});

it('淡化按真实时钟到达目标，取消后无延迟音量写入', async () => {
  const fade = new Ramp();
  const levels: number[] = [];
  await new Promise<void>(resolve => fade.start(1, 0.2, 80, value => {
    levels.push(value);
    if (value === 0.2) resolve();
  }));
  expect(levels.at(-1)).toBe(0.2);
  expect(levels.every((v, i) => v <= (levels[i - 1] ?? 1))).toBe(true);
  fade.start(0.2, 1, 50, value => levels.push(value));
  fade.cancel();
  await new Promise(resolve => setTimeout(resolve, 100));
  expect(levels.at(-1)).toBe(0.2);
});

it('真实渲染控制面板与默认展开的混音器，无音视频元素与自动播放', () => {
  const { media, session } = scenario();
  const panel = {
    config: media, status: null, send: session.dispatch.bind(session), onChange: session.configure.bind(session),
    notify: console.info, upload: async (file: File) => URL.createObjectURL(file),
  };
  const lists = renderToStaticMarkup(createElement(MediaPanel, panel));
  const mixer = renderToStaticMarkup(createElement(Mixer, panel));
  expect(lists).toContain('播放 A');
  expect(mixer).not.toMatch(/急停|aria-expanded/);
  expect(mixer.match(/选播"/g)).toHaveLength(6);
  expect(mixer.match(/>播放<\/button>/g)).toHaveLength(5);
  const videos = renderToStaticMarkup(createElement(MediaPanel, { ...panel, selection: { kind: 'video', setKind() {} } }));
  expect(videos).not.toMatch(/播放 A|切下一条/);
  expect(mixer.match(/class="cspl-media-strip"/g)).toHaveLength(6);
  expect(lists).toContain('单条音量');
  expect(lists + mixer).not.toMatch(/<audio|<video|autoPlay/i);
  expect(session.runs()).toEqual([]);
});

it('混音选播在原生选框外保留可换行的完整素材名和末尾编号', () => {
  const { media, session } = scenario();
  const song = '暂停音乐 示例素材 01';
  const clip = '中场视频 示例素材 02';
  media.playlists.pause = [{ ...songs[0], name: song }];
  media.videos[1].name = clip;
  const mixer = renderToStaticMarkup(createElement(Mixer, {
    config: media, status: null, videoId: 'B',
    send: session.dispatch.bind(session), onChange: session.configure.bind(session),
    notify: console.info, upload: async (file: File) => URL.createObjectURL(file),
  }));
  for (const [channel, name] of [['暂停', song], ['中场视频', clip]]) {
    const strip = mixer.split('aria-label="' + channel + '"')[1].split('</section>')[0];
    expect(strip).toContain('aria-label="' + channel + '选播"');
    expect(strip).toContain('selected="">' + name + '</option>');
    expect(strip).toContain('aria-hidden="true">' + name + '</span>');
  }
});

type Studio = {
  config: MediaConfig;
  command: MediaCommand | null;
  status: MediaStatus | null;
  reports: (MediaStatus & { elapsed: number })[];
  visible: boolean;
  template: string;
  render: () => void;
  audio: (id: string, seconds: number) => Track;
  dispatch: (action: string, value?: string | number, id?: string) => void;
  messages: string[];
  video?: HTMLVideoElement;
};
declare const studio: Studio;
declare const bundle: typeof import('../src/media') & typeof import('react') & typeof import('react-dom/client') & typeof import('react-dom');

describe('离线 Chromium 真实解码与控制台交互', () => {
  let browser: Browser;
  let page: Page;
  let script: string;
  let css: string;
  async function prepare() {
    const buildResult = buildSync({
      stdin: {
        contents: `export * from './src/media'; export {createElement} from 'react'; export {createRoot} from 'react-dom/client'; export {flushSync} from 'react-dom';`,
        resolveDir: process.cwd(),
      },
      globalName: 'bundle', format: 'iife', bundle: true, write: false, jsx: 'automatic',
      outdir: 'src/media', define: { 'process.env.NODE_ENV': '"production"' },
    });
    script = buildResult.outputFiles.find(file => file.path.endsWith('.js'))!.text;
    css = buildResult.outputFiles.find(file => file.path.endsWith('.css'))!.text;
    browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio'] });
  }

  afterAll(async () => { await browser?.close(); });
  afterEach(async () => { await page?.close(); });
  beforeEach(async () => {
    if (!browser) await prepare();
    page = await browser.newPage({ offline: true });
    await page.setContent('<main></main>');
    await page.addScriptTag({ content: script });
    await page.addStyleTag({ content: css });
  }, 30000);

  async function mount(panel = false) {
    await page.evaluate(({ config, panel }) => {
      const root = bundle.createRoot(document.querySelector('main')!);
      const el = bundle.createElement;
      let counter = 0;
      let dispatched = performance.now();
      const state: Studio = {
        config, visible: false, template: 'holding', status: null, reports: [], messages: [],
        command: { id: 'old', action: 'pause' },
        audio(id, seconds) {
          const size = Math.round(8000 * seconds);
          const bytes = new Uint8Array(size + 44);
          const view = new DataView(bytes.buffer);
          const write = (at: number, text: string) => bytes.set(new TextEncoder().encode(text), at);
          write(0, 'RIFF');
          view.setUint32(4, 36 + size, true);
          write(8, 'WAVEfmt ');
          view.setUint32(16, 16, true);
          view.setUint16(20, 1, true);
          view.setUint16(22, 1, true);
          view.setUint32(24, 8000, true);
          view.setUint32(28, 8000, true);
          view.setUint16(32, 1, true);
          view.setUint16(34, 8, true);
          write(36, 'data');
          view.setUint32(40, size, true);
          for (let i = 44; i < bytes.length; i++) bytes[i] = 128 + Math.sin(i * 0.3) * 16;
          return { id, name: id, url: URL.createObjectURL(new Blob([bytes], { type: 'audio/wav' })) };
        },
        dispatch(action, value, id) {
          // 短暂状态可能在下一次跨进程读取前结束，只保留本次命令的回报。
          state.reports = [];
          state.command = { action, value, id: id ?? String(++counter) };
          dispatched = performance.now();
          bundle.flushSync(state.render);
        },
        render() {
          const { config, command, visible, template, status } = state;
          const props = {
            config, status,
            onChange(next: MediaConfig) { state.config = next; state.render(); },
            send(next: MediaCommand) { state.command = next; state.render(); },
            async upload(file: File) { return URL.createObjectURL(file); },
            notify(message: string) { state.messages.push(message); },
          };
          if (panel) root.render(el('div', {}, el(bundle.MediaPanel, props), el(bundle.Mixer, props)));
          else root.render(el(bundle.MediaPlayer, { config, command, visible, template,
            report(next) {
              state.status = next;
              state.reports.push({ ...next, elapsed: performance.now() - dispatched });
            },
          }));
        },
      };
      Object.assign(window, { studio: state });
      config.fadeInMs = 60;
      config.fadeOutMs = 300;
      config.playlists.pause = [state.audio('A', 8), state.audio('B', 8)];
      config.playlists.victory = [state.audio('V', 8)];
      config.playlists.bp = [state.audio('BP', 8)];
      config.playlists.holding = [state.audio('M', 8)];
      state.render();
    }, { config: config(), panel });
    if (panel) await page.locator('.cspl-media-panel').waitFor();
    else await page.waitForFunction(() => !!studio.status);
  }

  async function send(action: string, value?: string | number, id?: string) {
    await page.evaluate(args => studio.dispatch(...args), [action, value, id] as const);
  }

  async function playing(kind: Channel) {
    await page.waitForFunction(key => studio.status?.channels[key]?.state === 'playing', kind);
  }

  it('输出页只预备一次本地静音数据，解码后释放，不预播歌单或改变冷启动状态', async () => {
    const probe = await page.evaluateHandle(() => {
      const observations = { requests: [] as string[], play: 0, ready: 0, released: [] as string[] };
      const original = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'src')!;
      const play = HTMLMediaElement.prototype.play;
      const revoke = URL.revokeObjectURL;
      Object.defineProperty(HTMLMediaElement.prototype, 'src', {
        ...original,
        set(this: HTMLMediaElement, url: string) {
          observations.requests.push(url);
          this.addEventListener('canplay', () => { if (this.paused && this.muted) observations.ready++; }, { once: true });
          original.set!.call(this, url);
        },
      });
      HTMLMediaElement.prototype.play = function () { observations.play++; return play.call(this); };
      URL.revokeObjectURL = url => { observations.released.push(url); revoke.call(URL, url); };
      return observations;
    });
    await mount();
    await page.evaluate(() => studio.render());
    await page.waitForFunction(p => p.released.length > 0, probe, { timeout: 4000 });
    const result = await probe.jsonValue();
    expect(result.requests).toEqual([expect.stringMatching(/^blob:/)]);
    expect(result.released).toEqual(result.requests);
    expect(result).toMatchObject({ play: 0, ready: 1 });
    expect(await page.evaluate(() => studio.status)).toMatchObject({ muted: true, cold: true, channels: {} });
    await send('bp');
    await playing('bp');
  }, 15000);

  it('冷启动静音，旧命令和连按不重播，显式重播生效，紧急停止取消淡出与轮播', async () => {
    await mount();
    expect(await page.evaluate(() => studio.status)).toMatchObject({ muted: true, channels: {} });
    await send('pause', undefined, 'old');
    await send('play:pause', 'A', 'first');
    await playing('pause');
    await send('seek:pause', 3);
    await send('pause');
    await send('play:pause', 'A');
    expect(await page.evaluate(() => studio.status!.channels.pause!.position)).toBeGreaterThanOrEqual(3);
    await send('restart:pause');
    expect(await page.evaluate(() => studio.status!.channels.pause!.position)).toBeLessThan(1);
    await send('next:pause');
    await send('play:pause', 'A', 'first');
    expect(await page.evaluate(() => studio.status!.channels.pause!.id)).toBe('B');
    await playing('pause');
    await send('stop');
    await send('emergency');
    await send('show');
    await page.waitForTimeout(400);
    expect(await page.evaluate(() => studio.status)).toMatchObject({ muted: true, channels: {}, ducked: false });
  }, 15000);

  function observeAudio() {
    return page.evaluateHandle(() => {
      const players = new Map<string, HTMLAudioElement>();
      const observed = { overlap: false, earlyRecovery: false, endedAt: -1 };
      function checkMix() {
        const { pause, victory } = studio.status!.channels;
        if (victory && Math.round(players.get('bp')!.volume * 100) !== 20) observed.earlyRecovery = true;
        if (pause?.state !== 'fading' || victory?.state !== 'playing') return;
        const old = players.get('pause')!;
        const next = players.get('victory')!;
        if (!old.paused && !next.paused && !old.muted && !next.muted &&
            old.volume > 0 && old.volume < 1 && next.volume > 0) observed.overlap = true;
      }
      // 音频元素未挂入 DOM。仅在本页为它们注册原生事件，保留原始播放调用和返回值。
      const play = HTMLAudioElement.prototype.play;
      HTMLAudioElement.prototype.play = function () {
        const entry = Object.entries(studio.config.playlists).find(([, list]) => list.some(t => t.url === this.src));
        if (entry) players.set(entry[0], this);
        this.addEventListener('volumechange', checkMix);
        if (entry?.[0] === 'effect') {
          // 在播放器的 onended 清空 src 之前读取实际播到的位置。
          this.addEventListener('ended', event => {
            if (event.isTrusted && this.ended) observed.endedAt = this.currentTime;
          }, { capture: true, once: true });
        }
        return play.call(this);
      };
      return observed;
    });
  }

  it('WAV 播放时交叉淡化，压低 BP 后恢复，短音效自然停止', async () => {
    await mount();
    const audio = await observeAudio();
    await send('bp');
    await page.waitForFunction(() => studio.status?.channels.bp?.gain === 100);
    await send('pause');
    await page.waitForFunction(() => studio.status?.channels.bp?.gain === 20 &&
      studio.status.channels.pause?.state === 'playing' && studio.status.channels.pause.gain === 100);
    await send('victory');
    await playing('victory');
    await page.waitForFunction(() => !studio.status?.channels.pause && studio.status?.channels.victory?.gain === 100);
    const { reports, fadeOutMs } = await page.evaluate(() => {
      const reports = studio.reports;
      studio.dispatch('stop');
      return { reports, fadeOutMs: studio.config.fadeOutMs };
    });
    const outgoing = reports.find(s => s.channels.victory)?.channels.pause;
    expect(outgoing?.state).toBe('fading');
    expect(outgoing?.gain).toBeGreaterThan(0);
    // 命令开始与首次移除均在页面内打点，使用和 Ramp 相同的单调时钟。
    expect(reports.find(s => !s.channels.pause)?.elapsed).toBeGreaterThanOrEqual(fadeOutMs);
    expect(reports.at(-1)?.channels).toMatchObject({ victory: { state: 'playing', gain: 100 }, bp: { gain: 20 } });
    expect(reports.filter(s => !s.ducked || s.channels.bp?.gain !== 20)).toEqual([]);
    await page.waitForFunction(() => studio.status?.channels.bp?.gain === 100 && !studio.status.channels.victory);
    const stopping = await page.evaluate(() => studio.reports);
    expect(stopping.find(s => !s.channels.victory)?.elapsed).toBeGreaterThanOrEqual(fadeOutMs);
    expect(stopping.filter(s => s.channels.victory && (!s.ducked || s.channels.bp?.gain !== 20))).toEqual([]);
    expect(stopping.at(-1)).toMatchObject({ ducked: false, channels: { bp: { state: 'playing', gain: 100 } } });
    expect(await audio.jsonValue()).toMatchObject({ overlap: true, earlyRecovery: false });
    const seconds = 0.6;
    await page.evaluate(seconds => {
      studio.config = { ...studio.config, playlists: { ...studio.config.playlists, effect: [studio.audio('铃声', seconds)] } };
      studio.dispatch('effect');
    }, seconds);
    await page.waitForFunction(() => !studio.status?.channels.effect);
    const effects = await page.evaluate(() => studio.reports);
    const start = effects.findIndex(s => s.channels.effect?.state === 'playing');
    expect(start).toBeGreaterThanOrEqual(0);
    const end = effects.find((s, i) => i > start && !s.channels.effect);
    expect(end).toBeDefined();
    // 以首个 playing 的媒体位置扣除已播部分，按整毫秒向上取整消除时钟量化误差。
    const remaining = seconds - effects[start].channels.effect!.position;
    expect(Math.ceil(end!.elapsed - effects[start].elapsed)).toBeGreaterThanOrEqual(remaining * 1000);
    // 8 kHz PCM 的终点允许一个采样周期的误差。
    expect(Math.abs((await audio.jsonValue()).endedAt - seconds)).toBeLessThanOrEqual(1 / 8000);
    expect(await page.evaluate(() => studio.status?.warningId)).toBe(0);
    await send('game');
    await page.waitForFunction(() => !studio.status?.channels.bp);
  }, 15000);

  it('坏片跳过，WebM 通过 Portal 挂入后续播，重建宿主不更换播放器', async () => {
    await mount();
    const webm = 'GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwEAAAAAAAOVEU2bdLpNu4tTq4QVSalmU6yBoU27i1OrhBZUrmtTrIHGTbuMU6uEElTDZ1OsggETTbuMU6uEHFO7a1OsggN/7AEAAAAAAABZAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmoCrXsYMPQkBNgIRMYXZmV0GETGF2ZkSJiECvQAAAAAAAFlSua8iuAQAAAAAAAD/XgQFzxYgAAAAAAAAAAZyBACK1nIN1bmSIgQCGhVZfVlA4g4EBI+ODhAvrwgDgkLCBQLqBQJqBAlWwhFW5gQESVMNn0HNzzWPAi2PFiAAAAAAAAAABZ8iYRaOHRU5DT0RFUkSHi0xhdmMgbGlidnB4Z8ihRaOIRFVSQVRJT05Eh5MwMDowMDowNC4wMDAwMDAwMDAAH0O2dUIR54EAo8SBAACA0AMAnQEqQABAAABHCIWFiIWEiAICAnWqA/gD+gIHGkZGAXDHSEvEAP776P//6ffZgzjn/0/B/+tgNkAU3/WgAKOWgQDIANEBAAUQrAAYABhYL/QACI6AAKOWgQGQANEBAAUQrAAYABhYL/QACI6AAKOWgQJYANEBAAUQrAAYABhYL/QACI6AAKOWgQMgANEBAAUQrAAYABhYL/QACI6AAKOWgQPoANEBAAUQrAAYABhYL/QACI6AAKOWgQSwANEBAAUQrAAYABhYL/QACI6AAKOWgQV4ANEBAAUQEBRgAGFgv9AAIjoAAKOWgQZAANEBAAUQrAAYABhYL/QACI6AAKOWgQcIANEBAAUQrAAYABhYL/QACI6AAKOWgQfQANEBAAUQrAAYABhYL/QACI6AAKOWgQiYANEBAAUQrAAYABhYL/QACI6AAKOWgQlgANEBAAUQrAAYABhYL/QACI6AAKOWgQooANEBAAUQrAAYABhYL/QACI6AAKOWgQrwANEBAAUQrAAYABhYL/QACI6AAKOWgQu4ANEBAAUQrAAYABhYL/QACI6AAKOWgQyAANEBAAUQrAAYABhYL/QACI6AAKOWgQ1IANEBAAUQrAAYABhYL/QACI6AAKOWgQ4QANEBAAUQEBRgAGFgv9AAIjoAAKOWgQ7YANEBAAUQrAAYABhYL/QACI6AABxTu2uRu4+zgQC3iveBAfGCAWjwgQM='
    await page.evaluate(encoded => {
      const chunks = [Uint8Array.from(atob(encoded), c => c.charCodeAt(0))];
      const videos = [new Blob(['invalid']), new Blob(chunks, { type: 'video/webm' })].map((blob, i) => ({
        id: String(i), name: '视频' + i, url: URL.createObjectURL(blob), sizeBytes: blob.size, mimeType: 'video/webm' as const,
      }));
      studio.visible = true;
      studio.config = { ...studio.config, videos };
      studio.dispatch('break');
      document.body.appendChild(document.createElement('div')).id = 'holding-video-host';
    }, webm);
    await page.waitForFunction(() => studio.status?.channels.video?.id === '1' && document.querySelector('video')!.currentTime > 0.1);
    expect(await page.evaluate(() => studio.status?.warning)).toContain('视频0');
    const position = await page.evaluate(() => {
      studio.video = document.querySelector('video')!;
      studio.dispatch('hide');
      return studio.video.currentTime;
    });
    await page.evaluate(() => {
      const old = document.getElementById('holding-video-host')!;
      old.replaceWith(old.cloneNode(false));
      studio.dispatch('show');
    });
    await page.waitForFunction(t => document.querySelector('video') === studio.video && studio.video!.currentTime > t, position);
    await send('emergency');
    expect(await page.locator('video').count()).toBe(0);
  }, 15000);

  it('窄窗口编辑和混音器操作只发送指令，控制台不创建播放器', async () => {
    await page.setViewportSize({ width: 320, height: 768 });
    await mount(true);
    await page.getByRole('button', { name: '下移 A' }).click();
    expect(await page.evaluate(() => studio.config.playlists.pause[0].id)).toBe('B');
    await page.getByRole('button', { name: '播放 B' }).click();
    expect(await page.evaluate(() => studio.command)).toMatchObject({ action: 'play:pause', value: 'B' });
    expect(await page.locator('.cspl-media-strip').count()).toBe(6);
    await page.getByRole('button', { name: '软件静音', exact: true }).click();
    expect(await page.evaluate(() => studio.command?.action)).toBe('mute');
    expect(await page.locator('audio, video').count()).toBe(0);
    expect(await page.evaluate(() => document.body.scrollWidth <= innerWidth)).toBe(true);
  }, 15000);
});

it('素材库区分中场无声、通道静音与单条静音，主台保持短标签', () => {
  const { media, session } = scenario();
  media.holdingSource = 'silent';
  const panel = {
    config: media, status: null, send: session.dispatch.bind(session), onChange: session.configure.bind(session),
    notify: console.info, upload: async (file: File) => URL.createObjectURL(file),
  };
  const video = () => renderToStaticMarkup(createElement(MediaPanel, {
    ...panel, selection: { kind: 'video', setKind() {} },
  }));
  expect(video()).toContain('aria-pressed="true">中场无声');
  expect(video()).toContain('>通道静音</button>');
  media.channels.video.muted = true;
  expect(video()).toContain('>通道已静音</button>');
  expect(video()).toContain('>静音</button>');
  expect(renderToStaticMarkup(createElement(Mixer, panel))).not.toContain('通道已静音');
});

it('撤画后先收到可见画面时旧片仍无声暂停，收到选片命令才播新片', () => {
  const { session, media, send, live, output } = scenario();
  media.holdingSource = 'video';
  session.output(true, 'holding');
  send('break', 1);
  const old = live('video');
  expect(output('video')).toMatchObject({ playing: true, gain: 1 });
  send('hide');
  session.output(false, 'holding');
  expect(output('video')).toMatchObject({ playing: false, gain: 0 });
  session.configure(structuredClone(media));
  session.output(true, 'holding');
  expect(live('video')).toBe(old);
  expect(output('video')).toMatchObject({ playing: false, gain: 0 });
  session.dispatch({ id: 'take-B', action: 'break:video', value: 2, videoId: 'B' });
  expect(live('video').item.id).toBe('B');
  expect(output('video')).toMatchObject({ playing: true, gain: 1 });
  expect(session.runs()).not.toContain(old);
});
