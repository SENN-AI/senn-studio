// The broadcast comparison deliberately excludes runtime state and inactive templates.
export function activeTodayMatches(draft) {
  const count = [1, 2, 3, 4].includes(draft?.todayMatchCount) ? draft.todayMatchCount : 4;
  return (draft?.todayMatches || []).slice(0, count);
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().filter((key) => value[key] !== undefined).map((key) => [key, canonical(value[key])]));
  }
  return value;
}

// The output and the change indicator must agree on which artwork is on air.
export function programStyle(style, template, card) {
  if (style?.s16) {
    const { mark, sponsors, poster, breakArt, openingArt, endingArt } = style.print ?? {};
    const print = card === 'opening' ? { mark, sponsors, openingArt }
      : card === 'ending' ? { mark, sponsors, endingArt }
      : card || template === 'holding' ? { mark, sponsors, poster, breakArt } : { mark };
    return { s16: true, custom: false, accent: '#ff8000', logo: '', background: '', print };
  }
  return style && {
    custom: style.custom, accent: style.accent, logo: style.logo, background: style.background,
  };
}

export function posterContent(draft) {
  const { matches, matchCount, stageLabel, countdownLabel, headline, announcements, sponsorTitle, sponsors } = draft.holding;
  return {
    matches: matches.slice(0, matchCount), matchCount, stageLabel, sponsorTitle, sponsors,
    announcements: draft.card === 'announcement' ? [draft.brand.announcement] : announcements,
    ...(draft.card === 'opening' ? { countdownLabel } : {}),
    ...(draft.card === 'ending' ? { dayTotal: draft.holding.dayTotal, dayFinished: draft.holding.dayFinished } : {}),
    ...(draft.card ? {} : { countdownLabel, headline }),
  };
}

export function draftContent(draft, template = draft.template) {
  const style = draft.brand;
  const brand = style && {
    ...programStyle(style, template, draft.card),
    ...(draft.card ? { [draft.card]: style[draft.card] } : template === 'holding' ? { zero: style.zero } : {}),
  };
  const common = { template, season: draft.season, brand, card:draft.card, eventId:draft.eventId };
  if (draft.card && style?.s16) return { ...common, holding: posterContent(draft),
    zero: draft.card === 'ending' ? undefined : style.zero };
  if (draft.card) return {...common, dayLabel:draft.dayLabel};
  if (template === 'today') return { ...common, matches: activeTodayMatches(draft) };
  if (template === 'matchup') return { ...common, match: draft.match };
  if (template === 'bp') return { ...common, match: draft.match, bp: draft.bp };
  return { ...common, holding: { ...draft.holding, matches: draft.holding.matches.slice(0, draft.holding.matchCount) } };
}

export function contentFingerprint(draft, template = draft.template) {
  return JSON.stringify(canonical(draftContent(draft, template)));
}

export function savedDraftFingerprint(draft) {
  return JSON.stringify(canonical(draft));
}
