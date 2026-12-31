import type { GraphicDraft, Match, TemplateName } from './state.js';
import type { Brand, Card } from '../director/model.js';
export function posterContent(draft: GraphicDraft): Partial<GraphicDraft['holding']>;
export function programStyle(style: Brand, template: TemplateName, card?: Card): Omit<Brand, Card | 'zero'>;
export function activeTodayMatches(draft: GraphicDraft): Match[];
export function draftContent(draft: GraphicDraft, template?: TemplateName): object;
export function contentFingerprint(draft: GraphicDraft, template?: TemplateName): string;
export function savedDraftFingerprint(draft: GraphicDraft): string;
