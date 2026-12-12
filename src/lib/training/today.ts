import { db } from '../../db/schema';
import { areaOf, type SkillArea } from '../insights/skills';
import type { Puzzle, StoredGame } from '../types';
import type { AnalyzedGame } from '../insights/compute';
import { chooseFocus, type FocusStore } from './focus';
import { readyExt } from './lichess';
import { puzzlePriority, sortDuePuzzles } from './puzzles';

export type SessionMinutes = 10 | 15 | 25;

/** What fits in a session of each length (a review ~3 min, a puzzle ~30 s). */
export const SESSION_TARGETS: Record<SessionMinutes, { reviews: number; puzzles: number; drill: number }> = {
  10: { reviews: 1, puzzles: 5, drill: 5 },
  15: { reviews: 2, puzzles: 8, drill: 8 },
  25: { reviews: 3, puzzles: 12, drill: 12 },
};
const REVIEW_MIN = 3;
const PUZZLE_MIN = 0.5;
/** Unreviewed games older than this aren't offered for review. */
const REVIEW_WINDOW = 14 * 86400000;

/** Puzzles done today, per part of the plan. Stored in kv under PROGRESS_KEY. */
export interface TodayProgress {
  date: string;
  puzzles: number;
  drill: number;
  /** Keep drill credit with its theme, even if the focus changes mid-day. */
  drills?: Partial<Record<SkillArea, number>>;
}

export interface Streak {
  /** Last date the plan was completed. */
  last?: string;
  count: number;
}

export const PROGRESS_KEY = 'today';
export const STREAK_KEY = 'streak';
export const FOCUS_KEY = 'focus';

/** Local calendar date, e.g. 2026-10-24. */
export function dateKey(t = Date.now()): string {
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function startOfDay(t = Date.now()): number {
  const d = new Date(t);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

export function progressFor(stored: TodayProgress | undefined, now = Date.now(), focus?: SkillArea): TodayProgress {
  const date = dateKey(now);
  if (stored?.date !== date) return { date, puzzles: 0, drill: 0 };
  if (!stored.drills || !focus) return stored;
  return { ...stored, drill: stored.drills[focus] ?? 0 };
}

/** Save in the caller's transaction. Older backups have a single, unlabelled drill count. */
export async function saveFocus(previous: FocusStore, next: FocusStore) {
  const area = previous.current?.area;
  if (area && area !== next.current?.area) {
    const progress = (await db.kv.get(PROGRESS_KEY))?.value as TodayProgress | undefined;
    if (progress?.drill && !progress.drills) {
      await db.kv.put({ key: PROGRESS_KEY, value: { ...progress, drills: { [area]: progress.drill } } });
    }
  }
  await db.kv.put({ key: FOCUS_KEY, value: next });
}

/**
 * You pick the focus yourself. Applied to the focus stored now, in one go: the automatic weekly
 * update (useSkills) may be writing it at the same moment, and neither may undo the other.
 */
export function pickFocus(area: SkillArea, ag: AnalyzedGame[], fallback: FocusStore) {
  return db.transaction('rw', db.kv, async () => {
    const latest = ((await db.kv.get(FOCUS_KEY))?.value as FocusStore | undefined) ?? fallback;
    await saveFocus(latest, chooseFocus(latest, area, ag));
  });
}

/** Records a finished puzzle in today's plan. */
export async function addProgress(part: 'puzzles' | SkillArea, now = Date.now()) {
  await db.transaction('rw', db.kv, async () => {
    const cur = progressFor((await db.kv.get(PROGRESS_KEY))?.value as TodayProgress | undefined, now, part === 'puzzles' ? undefined : part);
    const value = part === 'puzzles'
      ? { ...cur, puzzles: cur.puzzles + 1 }
      : { ...cur, drill: cur.drill + 1, drills: { ...cur.drills, [part]: cur.drill + 1 } };
    await db.kv.put({ key: PROGRESS_KEY, value });
  });
}

/** Counts the plan as completed today, extending the streak if yesterday was completed too. */
export function nextStreak(s: Streak | undefined, now = Date.now()): Streak {
  const today = dateKey(now);
  if (s?.last === today) return s;
  const yesterday = dateKey(startOfDay(now) - 12 * 3600000);
  return { last: today, count: s?.last === yesterday ? s.count + 1 : 1 };
}

/** The streak as it should be displayed: it lapses after a day without the plan. */
export function currentStreak(s: Streak | undefined, now = Date.now()): number {
  if (!s?.last) return 0;
  const yesterday = dateKey(startOfDay(now) - 12 * 3600000);
  return s.last === dateKey(now) || s.last === yesterday ? s.count : 0;
}

/** The skill area a puzzle trains. Clock motifs are ignored: the position itself is what you train. */
export const puzzleArea = (p: Puzzle): SkillArea | null =>
  areaOf({ classification: p.classification, motifs: p.motifs, phase: p.phase, winBefore: p.bestWin, winLoss: p.winLoss }, false);

/**
 * Puzzles for a focus drill: your own positions that are due (most important and most recent
 * first), then new Lichess puzzles on the same theme.
 */
export function drillPuzzles(puzzles: Puzzle[], area: SkillArea, ext: Puzzle[] = [], now = Date.now()): Puzzle[] {
  const own = puzzles.filter((p) => puzzleArea(p) === area && p.due <= now).sort((a, b) => puzzlePriority(b, now) - puzzlePriority(a, now));
  return [...own, ...readyExt(ext, area, now)];
}

/** Reserve personal positions for the drill first. Only actual drill attempts count as completed slots. */
export function sessionStock(own: Puzzle[], ext: Puzzle[], minutes: SessionMinutes, focus: SkillArea | undefined, stored?: TodayProgress, now = Date.now()) {
  const progress = progressFor(stored, now, focus);
  const need = focus && focus !== 'time' ? Math.max(0, SESSION_TARGETS[minutes].drill - progress.drill) : 0;
  const candidates = focus && need ? drillPuzzles(own, focus, ext, now) : [];
  // Extra personal positions belong to general practice; extra pack positions can replace skips.
  const drill = candidates.filter((p, index) => index < need || p.lichess);
  const reserved = new Set(drill.filter((p) => !p.lichess).map((p) => p.id));
  const general = sortDuePuzzles(own.filter((p) => p.due <= now && !reserved.has(p.id)), now);
  const missing = Math.max(0, need - drill.length);
  const drillAvailable = progress.drill + Math.min(need, drill.length);
  return { general, drill, missing, progress, drillAvailable, drillOwn: reserved.size };
}

export interface TodayItem {
  id: string;
  kind: 'review' | 'puzzles' | 'drill';
  title: string;
  detail: string;
  minutes: number;
  done: boolean;
  /** Puzzles done / target. */
  progress?: [number, number];
  game?: StoredGame;
}

export interface TodayPlan {
  items: TodayItem[];
  done: boolean;
  minutesLeft: number;
  /** Targets for the puzzle parts, shared with the training session. */
  targets: { puzzles: number; drill: number };
}

export interface TodayInput {
  now?: number;
  minutes: SessionMinutes;
  games: StoredGame[];
  progress: TodayProgress;
  /** Puzzles due right now. */
  due: number;
  focus?: SkillArea;
  /** Completed drill slots plus positions still available. */
  drillAvailable: number;
  /** How many of those are from your own games (the rest are Lichess puzzles on the theme). */
  drillOwn?: number;
  opponent: (g: StoredGame) => string;
}

/**
 * Today's plan: review new games, the puzzles due, then a drill on this week's focus. Built from
 * live data, so it stays right as games arrive and puzzles get done; finished items stay listed.
 */
export function buildToday(x: TodayInput): TodayPlan {
  const now = x.now ?? Date.now();
  const t = SESSION_TARGETS[x.minutes];
  const dayStart = startOfDay(now);
  const items: TodayItem[] = [];

  const analysed = x.games.filter((g) => g.analysisStatus === 'done' && g.userColor);
  const reviewedToday = analysed.filter((g) => (g.reviewedAt ?? 0) >= dayStart);
  const toReview = analysed.filter((g) => !g.reviewedAt && g.endTime > now - REVIEW_WINDOW).sort((a, b) => b.endTime - a.endTime);
  for (const g of [...reviewedToday, ...toReview].slice(0, t.reviews)) {
    const done = (g.reviewedAt ?? 0) >= dayStart;
    items.push({
      id: `review:${g.id}`,
      kind: 'review',
      title: `Review your game vs ${x.opponent(g)}`,
      detail: g.userResult === 'win' ? 'Won' : g.userResult === 'loss' ? 'Lost' : g.userResult === 'draw' ? 'Draw' : '',
      minutes: REVIEW_MIN,
      done,
      game: g,
    });
  }

  const puzzles = Math.min(t.puzzles, x.progress.puzzles + x.due);
  if (puzzles > 0) {
    items.push({
      id: 'puzzles',
      kind: 'puzzles',
      title: 'Puzzles from your mistakes',
      detail: 'From your recent games',
      minutes: puzzles * PUZZLE_MIN,
      done: x.progress.puzzles >= puzzles,
      progress: [Math.min(x.progress.puzzles, puzzles), puzzles],
    });
  }

  const drill = x.focus && x.focus !== 'time' ? Math.min(t.drill, x.drillAvailable) : 0;
  if (drill > 0) {
    items.push({
      id: 'drill',
      kind: 'drill',
      title: 'Focus drill',
      detail:
        x.progress.drill >= drill
          ? 'Completed today'
          : (x.drillOwn ?? drill) >= drill - x.progress.drill
            ? 'Your positions'
            : x.drillOwn
              ? 'Your positions + Lichess puzzles'
              : 'Lichess puzzles',
      minutes: drill * PUZZLE_MIN,
      done: x.progress.drill >= drill,
      progress: [Math.min(x.progress.drill, drill), drill],
    });
  }

  const left = items.filter((i) => !i.done);
  return {
    items,
    done: items.length > 0 && !left.length,
    minutesLeft: Math.round(left.reduce((s, i) => s + (i.progress ? (i.progress[1] - i.progress[0]) * PUZZLE_MIN : i.minutes), 0)),
    targets: { puzzles, drill },
  };
}
