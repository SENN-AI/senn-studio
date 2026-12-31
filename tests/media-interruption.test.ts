import { afterEach, expect, it, vi } from 'vitest';
import { MediaEngine } from '../src/media/engine';
import { createMediaConfig, type MediaStatus } from '../src/media/model';
import { createDefaultState } from '../src/shared/state';

class Player {
  paused = true;
  ended = false;
  muted = false;
  volume = 1;
  currentTime = 0;
  duration = 3;
  src = '';
  parentNode?: unknown;
  starts: number[] = [];
  onplaying?: () => void;
  onpause?: () => void;
  onended?: () => void;
  hasAttribute() { return !!this.src; }
  removeAttribute() { this.src = ''; }
  load() {}
  remove() { this.parentNode = undefined; }
  pause() { this.paused = true; }
  play() {
    this.starts.push(this.volume);
    this.paused = false;
    return Promise.resolve();
  }
}

function setup() {
  const players: Player[] = [];
  vi.stubGlobal('window', globalThis);
  vi.stubGlobal('HTMLVideoElement', Player);
  vi.stubGlobal('document', { createElement() {
    const player = new Player();
    players.push(player);
    return player;
  } });
  const { draft, audioCues } = createDefaultState();
  const config = createMediaConfig(draft, audioCues);
  const track = { id: 'a', name: 'A', url: '/assets/a.wav' };
  config.holdingSource = 'video';
  config.playlists.effect = [track];
  config.playlists.pause = [track];
  config.channels.effect.volume = 45;
  config.videos = ['red', 'blue'].map(id => ({ id, name: id, url: '/assets/' + id + '.webm',
    mimeType: 'video/webm', sizeBytes: 12 }));
  let status: MediaStatus;
  const engine = new MediaEngine(config, next => { status = next; });
  engine.attach({ replaceChildren(node: Player) { node.parentNode = this; } } as unknown as HTMLDivElement);
  engine.output(true, 'holding');
  let count = 0;
  const send = (action: string) => engine.dispatch({ action, id: String(++count) });
  return { engine, players, send, config, read: () => status };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('零淡入按设定音量起播，保留静音，正常结束不报中断', () => {
  const { engine, players, send, read, config } = setup();
  try {
    send('effect');
    const effect = players[0];
    expect(effect.starts).toEqual([0.45]);
    effect.onplaying!();
    effect.ended = effect.paused = true;
    effect.onpause!();
    effect.onended!();
    expect(read()).toMatchObject({ channels: {}, warningId: 0 });
    config.channels.effect.muted = true;
    engine.configure(config);
    send('effect');
    expect(players[1]).toMatchObject({ starts: [0], muted: true });
  } finally { engine.dispose(); }
});

it('淡入时浏览器暂停不能报在播或跳片，重试实际播放才解除，隐藏、迟到暂停与急停不误报', () => {
  const { engine, players, send, read, config } = setup();
  try {
    send('break');
    const video = players[0];
    expect(video.starts).toEqual([0]);
    video.onplaying!();
    video.pause();
    video.onpause!();
    expect(read().channels.video).toMatchObject({ state: 'paused', gain: 0, id: 'red' });
    expect(read().playbackError).toContain('red');
    engine.configure(config);
    expect(video.starts).toHaveLength(1);
    send('hide');
    expect(read().playbackError).toBeFalsy();
    send('retry:video');
    expect(video.starts).toHaveLength(1);
    engine.output(false, 'holding');
    engine.output(true, 'holding');
    send('break');
    expect(players).toHaveLength(1);
    expect(video.starts).toEqual([0, 0]);
    expect(read().playbackError).toContain('red');
    video.onpause!();
    video.onplaying!();
    expect(read().playbackError).toBeFalsy();
    expect(read().channels.video?.state).toBe('playing');
    send('retry:video');
    expect(video.starts).toHaveLength(2);
    send('hide');
    video.onpause!();
    expect(read().warningId).toBe(1);
    const late = video.onpause!;
    send('emergency');
    late();
    expect(read()).toMatchObject({ cold: true, muted: true, warning: '', warningId: 1 });
    expect(read().channels).toEqual({});
  } finally { engine.dispose(); }
});

it('拒播不压低其他声道，不自动跳曲，显式播放后清掉该路拒播提示', async () => {
  const { engine, players, send, read } = setup();
  try {
    vi.spyOn(Player.prototype, 'play').mockRejectedValueOnce(new DOMException('', 'NotAllowedError'));
    send('pause');
    await Promise.resolve();
    expect(read().playbackError).toContain('阻止自动播放');
    expect(read().ducked).toBe(false);
    send('dismiss');
    expect(read().warning).toBe('');
    expect(read().playbackError).toContain('阻止自动播放');
    send('effect');
    players[1].onplaying!();
    expect(read().playbackError).toContain('阻止自动播放');
    send('play:pause');
    players[0].onplaying!();
    expect(read()).toMatchObject({ ducked: true, warning: '' });
    expect(read().playbackError).toBeFalsy();
  } finally { engine.dispose(); }
});
