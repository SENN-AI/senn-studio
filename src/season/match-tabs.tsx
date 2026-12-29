import { useLayoutEffect, useRef, type KeyboardEvent } from 'react';
import { PanelsTopLeft, Plus, X } from 'lucide-react';
import { FixtureTeams } from '../director/FixtureTeams.js';
import { fixture, identity } from './match-editor.js';
import type { SeasonMatch } from './model.js';

export type TabSession = { eventId: string; ids: string[]; active?: string; paste?: Record<string, string>; labels?: Record<string, string> };

type Props = {
  tabs: SeasonMatch[];
  active?: string;
  current?: string;
  select: (id: string) => void;
  close: (id: string) => void;
  add?: () => void;
  popOut?: () => void;
};

export function MatchTabs({ tabs, active, current, select, close, add, popOut }: Props) {
  const strip = useRef<HTMLDivElement>(null);
  const plus = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const target = strip.current?.querySelector<HTMLButtonElement>('[aria-selected="true"]');
    target?.parentElement?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [active, tabs.length]);

  function dismiss(id: string) {
    close(id);
    requestAnimationFrame(() => {
      const next = strip.current?.querySelector<HTMLButtonElement>('[aria-selected="true"]');
      (next ?? plus.current)?.focus({ preventScroll: true });
    });
  }
  function navigate(event: KeyboardEvent, index: number) {
    if (event.key === 'Delete') {
      event.preventDefault();
      dismiss(tabs[index].id);
      return;
    }
    const positions: Record<string, number> = {
      ArrowLeft: (index + tabs.length - 1) % tabs.length, ArrowRight: (index + 1) % tabs.length,
      Home: 0, End: tabs.length - 1,
    };
    if (!Object.hasOwn(positions, event.key)) return;
    event.preventDefault();
    const next = positions[event.key];
    select(tabs[next].id);
    strip.current?.querySelectorAll<HTMLButtonElement>('[role=tab]')[next]?.focus();
  }
  if (!add && !popOut && !tabs.length) return null;
  return <div className="ss-tabbar">
    <div ref={strip} className="ss-tabs" role="tablist" aria-label="已打开的场次">
      {tabs.map((match, index) => <div key={match.id} className="ss-tab" role="presentation"
        onAuxClick={event => { if (event.button === 1) dismiss(match.id); }}>
        <button type="button" role="tab" title={identity(match)} id={'tab-' + match.id}
          aria-label={[match.id === current && '本场', match.time || '--:--', fixture(match)].filter(Boolean).join(' ')}
          aria-selected={active === match.id} aria-controls="match-editor" tabIndex={active === match.id ? 0 : -1}
          onClick={() => select(match.id)} onKeyDown={event => navigate(event, index)}>
          {match.id === current && <i aria-hidden="true" />}
          <time>{match.time || '--:--'}</time>
          <span className="fixture-heading"><FixtureTeams match={match} variant="target" /></span>
        </button>
        <button type="button" className="ss-close" title="关标签（保留场次）"
          aria-label={'关标签 ' + fixture(match)} onClick={() => dismiss(match.id)}><X size={15} /></button>
      </div>)}
    </div>
    {add && <button ref={plus} className="ss-new" aria-label="+ 新场次" title="新场次" onClick={add}><Plus size={18} /></button>}
    {popOut && <button className="ss-popout" onClick={popOut}><PanelsTopLeft size={16} />独立窗口</button>}
  </div>;
}
