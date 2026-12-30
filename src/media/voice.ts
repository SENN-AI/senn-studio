import { isLocalMedia, type Channel, type Playback, type Track } from './model';
import { Ramp } from './ramp';

type Events = {
  update: (immediate: boolean) => void;
  playing: () => void;
  interrupted: (reason: string) => void;
  finish: (voice: Voice, failure?: string) => void;
};

export class Voice {
  readonly media: HTMLMediaElement;
  private stopped = false;
  private pending = false;
  private running = false;
  private started = false;
  private attempt = 0;
  private timeout?: number;
  private fade = new Ramp();
  private duckRamp = new Ramp();
  private gain = 0;
  private envelope: number;
  private duck = 1;
  private duckTarget = 1;
  fading = false;

  constructor(readonly kind: Channel, public item: Track, private fadeIn: number, private events: Events) {
    const media = document.createElement(kind === 'video' ? 'video' : 'audio');
    if (media instanceof HTMLVideoElement) media.playsInline = true;
    this.media = media;
    // A zero-volume start can discard the first decoded buffer before playing fires.
    this.envelope = fadeIn === 0 ? 1 : 0;
    media.muted = true;
    media.volume = 0;
    media.onplaying = () => {
      if (!this.running || this.stopped || media.paused) return;
      this.pending = false;
      window.clearTimeout(this.timeout);
      if (!this.started && !this.fading) {
        this.started = true;
        this.fadeTo(1, this.fadeIn);
      }
      events.playing();
    };
    media.onpause = () => {
      // Chromium can resolve play() and subsequently pause an audible fade-in.
      // Ignore a queued pause after reattachment and the pause preceding ended.
      if (!this.running || this.stopped || !media.paused || media.ended || media.error) return;
      this.fade.cancel();
      this.started = false;
      this.envelope = this.fadeIn === 0 ? 1 : 0;
      events.interrupted('播放失败');
    };
    media.onwaiting = () => {
      if (this.running && !this.pending) {
        this.watch();
        events.update(true);
      }
    };
    media.ontimeupdate = () => {
      if (this.running) events.update(false);
    };
    media.onerror = () => this.fail('无法读取或解码');
    media.onended = () => {
      if (!this.stopped && this.running) events.finish(this);
    };
  }

  private watch() {
    this.pending = true;
    window.clearTimeout(this.timeout);
    this.timeout = window.setTimeout(() => this.fail('加载超时'), 12000);
  }

  private fail(reason: string) {
    if (!this.stopped) this.events.finish(this, reason);
  }

  setRunning(run: boolean) {
    if (this.stopped || run === this.running) return;
    this.running = run;
    const attempt = ++this.attempt;
    if (!run) {
      window.clearTimeout(this.timeout);
      this.media.pause();
      return;
    }
    if (!isLocalMedia(this.item.url)) {
      queueMicrotask(() => this.fail('仅支持本机素材'));
      return;
    }
    this.watch();
    if (!this.media.hasAttribute('src')) this.media.src = this.item.url;
    void this.media.play().catch(error => {
      if (attempt !== this.attempt || this.stopped) return;
      if (error.name === 'NotAllowedError') this.events.interrupted('输出页阻止自动播放，请检查 OBS 浏览器来源音频设置');
      else this.fail('播放失败');
    });
  }

  private apply() {
    this.media.volume = Math.max(0, Math.min(1, this.gain * this.envelope * this.duck));
    this.media.muted = this.gain === 0;
  }

  mix(gain: number, target: number) {
    this.gain = gain;
    if (target !== this.duckTarget) {
      this.duckTarget = target;
      this.duckRamp.start(this.duck, target, this.started ? 240 : 0, value => {
        this.duck = value;
        this.apply();
      });
    }
    this.apply();
  }

  private fadeTo(target: number, ms: number) {
    this.fade.start(this.envelope, target, ms, value => {
      this.envelope = value;
      this.apply();
      if (value === 0 && this.fading) queueMicrotask(() => {
        if (!this.stopped) this.events.finish(this);
      });
    });
  }

  fadeOut(ms: number) {
    if (this.fading) return;
    this.fading = true;
    this.fadeTo(0, this.running ? ms : 0);
  }

  seek(seconds: number) {
    if (!Number.isFinite(seconds) || !Number.isFinite(this.media.duration)) return;
    this.media.currentTime = Math.min(this.media.duration, Math.max(0, seconds));
  }

  snapshot(): Playback {
    const { currentTime, duration, volume, paused } = this.media;
    return {
      id: this.item.id, name: this.item.name,
      state: this.fading ? 'fading' : !this.running ? 'paused' : this.pending ? 'loading' : paused ? 'paused' : 'playing',
      position: Number.isFinite(currentTime) ? currentTime : 0,
      duration: Number.isFinite(duration) ? duration : 0,
      gain: this.running && !paused ? Math.round(volume * 100) : 0,
    };
  }

  dispose() {
    this.stopped = true;
    this.running = false;
    this.fade.cancel();
    this.duckRamp.cancel();
    window.clearTimeout(this.timeout);
    const media = this.media;
    media.onpause = media.onplaying = media.onwaiting = media.ontimeupdate = media.onerror = media.onended = null;
    media.muted = true;
    media.pause();
    media.removeAttribute('src');
    media.load();
    media.remove();
  }
}
