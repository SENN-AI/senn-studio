import type { MediaCommand, MediaConfig, MediaStatus } from './model';
import { MediaSession, type Run } from './session';
import { Voice } from './voice';

export class MediaEngine {
  private readonly session: MediaSession;
  private readonly voices = new Map<Run, Voice>();
  private host: HTMLDivElement | null = null;
  private lastReport = 0;
  private disposed = false;
  private lastSnapshot = '';

  constructor(config: MediaConfig, private report: (status: MediaStatus) => void, initialId?: string) {
    this.session = new MediaSession(config, initialId);
  }

  private publish() {
    if (this.disposed) return;
    const status = this.session.status();
    for (const run of this.session.runs()) {
      const voice = this.voices.get(run);
      if (voice) status.channels[run.kind] = voice.snapshot();
    }
    const snapshot = JSON.stringify(status);
    if (snapshot === this.lastSnapshot) return;
    this.lastReport = performance.now();
    this.lastSnapshot = snapshot;
    this.report(status);
  }

  private create(run: Run) {
    const voice = new Voice(run.kind, run.item, run.fadeIn, {
      interrupted: reason => {
        this.session.interrupt(run, reason);
        this.sync();
      },
      playing: () => {
        if (run.interruption) {
          delete run.interruption;
          this.sync();
        } else this.publish();
      },
      finish: (ended, reason) => {
        if (this.voices.get(run) !== ended) return;
        this.session.finish(run, reason);
        this.sync();
      },
      update: immediate => {
        if (immediate || performance.now() - this.lastReport >= 150) this.publish();
      },
    });
    this.voices.set(run, voice);
    return voice;
  }

  private sync() {
    if (this.disposed) return;
    const mix = this.session.mix(!!this.host);
    for (const [run, voice] of this.voices) {
      if (mix.some(entry => entry.run === run)) continue;
      this.voices.delete(run);
      voice.dispose();
    }
    for (const { run, playing, gain, duck } of mix) {
      const voice = this.voices.get(run) ?? this.create(run);
      voice.item = run.item;
      if (run.kind === 'video') {
        if (playing && this.host && voice.media.parentNode !== this.host) {
          voice.setRunning(false);
          this.host.replaceChildren(voice.media);
        }
        if (!playing) voice.media.remove();
      }
      voice.mix(gain, duck);
      voice.setRunning(playing);
      if (run.seek !== undefined) {
        voice.seek(run.seek);
        delete run.seek;
      }
      if (run.fadeOut !== undefined) voice.fadeOut(run.fadeOut);
    }
    this.publish();
  }

  configure(config: MediaConfig) {
    this.session.configure(config);
    this.sync();
  }

  output(visible: boolean, template: string) {
    this.session.output(visible, template);
    this.sync();
  }

  attach(host: HTMLDivElement | null) {
    if (this.host === host) return;
    this.host = host;
    this.sync();
  }

  dispatch(command: MediaCommand) {
    if (this.session.dispatch(command)) this.sync();
  }

  dispose() {
    this.disposed = true;
    for (const voice of this.voices.values()) voice.dispose();
    this.voices.clear();
    this.host = null;
  }
}
