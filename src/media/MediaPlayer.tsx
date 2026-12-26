import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { MediaEngine } from './engine';
import type { MediaConfig, MediaCommand, MediaStatus } from './model';
import './media.css';

type PlayerProps = {
  config: MediaConfig;
  command: MediaCommand | null;
  visible: boolean;
  template: string;
  report: (status: MediaStatus) => void;
};

// Let Chromium initialise the first audio decoder before the first cue. One silent
// 48 kHz PCM sample, never played. No draft track is requested or selected here.
function prepareAudio() {
  const pcm = atob('UklGRiYAAABXQVZFZm10IBAAAAABAAEAgLsAAAB3AQACABAAZGF0YQIAAAAAAA==');
  const bytes = Uint8Array.from(pcm, c => c.charCodeAt(0));
  const probe = document.createElement('audio');
  const url = URL.createObjectURL(new Blob([bytes], { type: 'audio/wav' }));
  const timeout = window.setTimeout(release, 3000);
  function release() {
    if (!probe.hasAttribute('src')) return;
    window.clearTimeout(timeout);
    probe.oncanplay = probe.onerror = null;
    probe.removeAttribute('src');
    probe.load();
    URL.revokeObjectURL(url);
  }
  probe.muted = true;
  probe.preload = 'auto';
  probe.oncanplay = probe.onerror = release;
  probe.src = url;
  return release;
}

function useHoldingHost(enabled: boolean) {
  const [host, setHost] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (!enabled) {
      setHost(null);
      return;
    }
    let current: HTMLElement | null = null;
    const find = () => {
      const next = document.getElementById('holding-video-host');
      if (next === current) return;
      current = next;
      setHost(next);
    };
    const observer = new MutationObserver(find);
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['id'] });
    find();
    return () => observer.disconnect();
  }, [enabled]);
  return enabled ? host : null;
}

export function MediaPlayer({ config, command, visible, template, report }: PlayerProps) {
  const engine = useRef<MediaEngine | null>(null);
  const callback = useRef(report);
  const host = useHoldingHost(visible && template === 'holding');
  const attach = useCallback((node: HTMLDivElement | null) => engine.current?.attach(node), []);

  useEffect(prepareAudio, []);
  useLayoutEffect(() => { callback.current = report; }, [report]);
  useLayoutEffect(() => {
    const player = new MediaEngine(config, status => callback.current(status), command?.id);
    engine.current = player;
    return () => {
      player.dispose();
      engine.current = null;
    };
  }, []);
  useLayoutEffect(() => { engine.current?.configure(config); }, [config]);
  useLayoutEffect(() => { engine.current?.output(visible, template); }, [visible, template]);
  useLayoutEffect(() => {
    if (command) engine.current?.dispatch(command);
  }, [command]);

  return host ? createPortal(<div ref={attach} className="cspl-media-stage" aria-hidden="true" />, host) : null;
}
