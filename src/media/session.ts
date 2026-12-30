import {
  available, channels, level, names,
  type Channel, type MediaCommand, type MediaConfig, type MediaStatus, type Track,
} from './model';
import { Playlist, type Selection } from './playlist';

export type Run = {
  kind: Channel;
  item: Track;
  fadeIn: number;
  fadeOut?: number;
  seek?: number;
  interruption?: { message: string; retrying: boolean; dismissed?: boolean };
};

function isCue(kind: Channel) {
  return kind === 'pause' || kind === 'victory';
}

function isBreak(kind: Channel) {
  return kind === 'holding' || kind === 'video';
}

export class MediaSession {
  private readonly queues = new Map(channels.map(kind => [kind, new Playlist()]));
  private readonly active = new Map<Channel, Run>();
  private readonly tails = new Set<Run>();
  private readonly seen = new Set<string>();
  private cold = true;
  private muted = false;
  private inBreak = false;
  private round?: string | number;
  private onAir = false;
  private hidden = false;
  private warning = '';
  private warningId = 0;
  private config: MediaConfig;

  constructor(config: MediaConfig, initialId?: string) {
    this.config = config;
    if (initialId) this.seen.add(initialId);
  }

  runs() {
    return [...this.tails, ...this.active.values()];
  }

  private warn(message: string) {
    this.warning = message;
    this.warningId++;
  }

  status(): MediaStatus {
    const interruption = [...this.active.values()].find(run =>
      run.interruption && (run.kind !== 'video' || (this.onAir && !this.hidden)))?.interruption;
    return {
      muted: this.cold || this.muted,
      cold: this.cold && !this.muted,
      inBreak: this.inBreak,
      ducked: this.runs().some(run => isCue(run.kind) && !run.interruption),
      channels: {},
      warning: interruption && !interruption.dismissed ? interruption.message : this.warning,
      playbackError: interruption?.message,
      warningId: this.warningId,
    };
  }

  mix(hasHost: boolean) {
    const { muted, ducked } = this.status();
    return this.runs().map(run => {
      const { kind, item } = run;
      const playing = (!run.interruption || run.interruption.retrying) &&
        (kind !== 'video' || (this.inBreak && this.onAir && !this.hidden && hasHost));
      const gain = muted || !playing ? 0 : level(this.config, kind, item);
      const duck = ducked && (kind === 'bp' || isBreak(kind)) ? 0.2 : 1;
      return { run, gain, duck, playing };
    });
  }

  configure(config: MediaConfig) {
    this.config = config;
    for (const voice of this.runs()) {
      const current = available(config, voice.kind).find(t => t.id === voice.item.id && t.url === voice.item.url);
      if (!current || (voice.kind === 'holding' && config.holdingSource !== 'music')) this.remove(voice);
      else voice.item = current;
    }
  }

  output(visible: boolean, template: string) {
    // The picture arrives before the take command. Only show/startBreak can
    // release an explicit hide, after the destination video is known.
    this.onAir = visible && template === 'holding';
  }

  private remove(voice: Run) {
    if (this.active.get(voice.kind) === voice) this.active.delete(voice.kind);
    this.tails.delete(voice);
  }

  private stop(kind: Channel, fade: boolean) {
    const voice = this.active.get(kind);
    for (const tail of this.tails) {
      if (tail.kind === kind && (!fade || voice)) this.remove(tail);
    }
    if (!voice) return;
    if (!fade || !this.config.fadeOutMs || voice.interruption) return this.remove(voice);
    this.active.delete(kind);
    this.tails.add(voice);
    voice.fadeOut = this.config.fadeOutMs;
  }

  interrupt(run: Run, reason: string) {
    if (this.active.get(run.kind) !== run) return this.remove(run);
    run.interruption = { message: `${names[run.kind]} · ${run.item.name} ${reason}`, retrying: false };
    this.warningId++;
  }

  finish(voice: Run, failure?: string) {
    const active = this.active.get(voice.kind) === voice;
    this.remove(voice);
    if (active) {
      if (failure) this.warn(`${names[voice.kind]} · ${voice.item.name} ${failure}，已跳过`);
      this.choose(voice.kind, failure ? 'failed' : 'ended');
    }
  }

  private play(kind: Channel, item: Track) {
    this.cold = false;
    if (kind === 'bp') this.endBreak();
    if (isBreak(kind)) {
      this.inBreak = true;
      this.stop('bp', true);
    }
    if (isCue(kind)) {
      this.stop('pause', true);
      this.stop('victory', true);
    } else {
      this.stop(kind, false);
    }
    this.active.set(kind, { kind, item, fadeIn: kind === 'effect' ? 0 : this.config.fadeInMs });
  }

  private choose(kind: Channel, how: Selection, id?: string) {
    if (kind === 'holding' && this.config.holdingSource !== 'music') {
      this.warn('请先将中场声源切换为「中场音乐」');
      return;
    }
    const current = this.active.get(kind);
    if (current && (how === 'start' || (how === 'select' && id === current.item.id))) {
      if (current.interruption) current.interruption.retrying = true;
      return;
    }
    const mode = kind === 'effect' ? 'once' : this.config.channels[kind].mode;
    const item = this.queues.get(kind)?.choose(available(this.config, kind), mode, how, id);
    if (!item) {
      if (how !== 'ended' && how !== 'failed') this.warn(`${names[kind]}没有可播放的素材`);
      return;
    }
    if (current?.item.id === item.id && (how === 'previous' || how === 'next')) return;
    this.play(kind, item);
  }

  private endBreak() {
    this.inBreak = false;
    this.round = undefined;
    this.stop('video', false);
    this.stop('holding', false);
  }

  private startBreak({ action, value: round, videoId }: MediaCommand) {
    if (action === 'break:video' && this.inBreak && videoId) {
      // A video take within a break must not seek, restart or unpause the music.
      this.hidden = false;
      this.round = round;
      this.choose('video', 'select', videoId);
      return;
    }
    const restart = action === 'restart:break';
    const fresh = restart || !this.inBreak || (round !== undefined && round !== this.round);
    this.hidden = false;
    if (fresh) {
      this.endBreak();
      this.inBreak = true;
      this.round = round;
      this.queues.get('video')?.reset();
      this.stop('bp', true);
    }
    if (available(this.config, 'video').length) this.choose('video', videoId ? 'select' : 'start', videoId);
    if (this.config.holdingSource === 'music') this.choose('holding', 'start');
  }

  private operate(kind: Channel, action: string, value: MediaCommand['value']) {
    if (action === 'seek') {
      const run = this.active.get(kind);
      if (run && typeof value === 'number' && Number.isFinite(value)) run.seek = Math.max(0, value);
      return;
    }
    if (action === 'stop' || action === 'fade') return this.stop(kind, action === 'fade');
    if (action === 'play' || action === 'select') {
      if (typeof value === 'string') this.choose(kind, 'select', value);
      else this.choose(kind, 'start');
      return;
    }
    if (action === 'restart' || action === 'next' || action === 'previous') this.choose(kind, action);
  }

  dispatch(command: MediaCommand) {
    const { id, action, value } = command;
    if (!id || this.seen.has(id)) return false;
    this.seen.add(id);
    if(this.seen.size > 512)this.seen.delete(this.seen.values().next().value!);
    switch (action) {
      case 'emergency':
        this.clear();
        this.cold = true;
        break;
      case 'mute':
      case 'unmute':
        this.muted = action === 'mute';
        this.cold = false;
        break;
      case 'stop':
        this.stop('pause', true);
        this.stop('victory', true);
        break;
      case 'hide':
      case 'show':
        this.hidden = action === 'hide';
        break;
      case 'resume':
      case 'game':
        this.stop('pause', true);
        this.stop('victory', true);
        this.endBreak();
        this.stop('bp', true);
        break;
      case 'bp':
        this.endBreak();
        this.operate('bp', 'play', value);
        break;
      case 'break':
      case 'break:video':
      case 'restart:break':
        this.startBreak(command);
        break;
      case 'start:video':
        if (this.onAir && !this.hidden && !this.active.has('video') && typeof value === 'string')
          this.choose('video', 'select', value);
        break;
      case 'skip':
        this.choose('video', 'next');
        break;
      case 'retry:video': {
        const video = this.active.get('video');
        if (video?.interruption && this.onAir && !this.hidden) video.interruption.retrying = true;
        break;
      }
      case 'dismiss':
        this.warning = '';
        for (const run of this.active.values()) {
          if (run.interruption) run.interruption.dismissed = true;
        }
        break;
      default: {
        const direct = channels.find(kind => kind === action);
        if (direct) {
          this.operate(direct, 'play', value);
          break;
        }
        const [op, target] = action.split(':');
        const kind = channels.find(key => key === (target ?? value));
        if (kind) this.operate(kind, op, target ? value : undefined);
        else if (action === 'restart' && value === undefined) {
          const latest = [...this.active.keys()].at(-1);
          if (latest) this.choose(latest, 'restart');
        }
      }
    }
    return true;
  }

  private clear() {
    this.active.clear();
    this.tails.clear();
    for (const queue of this.queues.values()) queue.reset();
    this.inBreak = false;
    this.round = undefined;
    this.hidden = false;
  }
}
