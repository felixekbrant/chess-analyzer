import type { AnalyzedGame } from '../insights/compute';
import { SPREAD, skillEstimate, typicalCost, type LevelEstimate } from '../insights/baselines';
import { SKILL_META, areaSample, type SkillArea, type SkillProfile } from '../insights/skills';
import { ANALYSIS_MODEL } from '../analysis/analyzeGame';

const DAY = 86400000;
export const FOCUS_DAYS = 7;
/** Relevant games needed on each side before comparing the two samples. */
export const MIN_FOCUS_GAMES = 3;
/** Move to another area when the cost in this sample is at most 80% of its baseline. */
const IMPROVED = 0.8;

interface Baseline {
  timeClass: string;
  model: number;
  games: number;
  /** Games with at least one error in this area, not the number of moves. */
  mistakes: number;
}

export interface FocusState {
  area: SkillArea;
  startedAt: number;
  until: number;
  /** Cost per relevant game among the 20 games before the focus started. */
  before: number;
  /** Older backups lack the evidence needed for a comparison. */
  baseline?: Baseline;
  /** Number of eligible games at the last check, when waiting for more. */
  checkedGames?: number;
  /** Already given a second week. */
  extended: boolean;
  /** Picked by the user rather than the app. */
  manual: boolean;
}

export interface FocusResult {
  area: SkillArea;
  startedAt: number;
  endedAt: number;
  before: number;
  after: number;
  /** No verdict when the samples can't be compared. */
  improved?: boolean;
  baseline?: Baseline;
  sample?: Pick<Baseline, 'games' | 'mistakes'>;
  recordedAt?: number;
}

export interface FocusStore {
  current?: FocusState;
  /** The most recently finished focus, including its sample sizes. */
  last?: FocusResult;
  history: FocusResult[];
}

export const EMPTY_FOCUS: FocusStore = { history: [] };

export interface AreaRank {
  area: SkillArea;
  cost: number;
  typical?: number;
  /** Standard error of `cost`. */
  se: number;
  level?: LevelEstimate;
  /** Your cost minus the typical cost at your rating (or your cost, without reference data). */
  excess: number;
  /** Compared with the typical cost, allowing for chance: only "worse"/"better" when it's clear. */
  verdict?: 'worse' | 'typical' | 'better';
  score: number;
}

const shown = (n: number) => Number(n >= 10 ? n.toFixed(0) : n.toFixed(1));

/**
 * How much more win chance per game an area costs you than is typical, when that's clearly more.
 * From the rounded figures the bars show, so the numbers on screen add up.
 */
export function extraCost(r: Pick<AreaRank, 'cost' | 'typical' | 'verdict'>): number | undefined {
  return r.typical !== undefined && r.verdict === 'worse' ? Math.round((shown(r.cost) - shown(r.typical)) * 10) / 10 : undefined;
}

/** Areas ordered by how much they hold you back compared with players at your rating. */
export function rankAreas(profile: SkillProfile, timeClass: string, rating: number | undefined): AreaRank[] {
  return profile.stats
    .map((s) => {
      const typical = rating ? typicalCost(s.area, timeClass, rating) : undefined;
      const excess = typical === undefined ? s.cost : s.cost - typical;
      // As in skillEstimate: a few clean games don't prove much.
      const err = typical === undefined ? s.se : Math.max(s.se, (SPREAD * typical) / Math.sqrt(Math.max(1, profile.games)));
      // Needs a few real examples, or there is nothing to train.
      const enough = s.errorsPerGame * profile.games >= 3;
      return {
        area: s.area,
        cost: s.cost,
        typical,
        se: s.se,
        level: skillEstimate(s.area, timeClass, s.cost, s.se, profile.games, rating),
        excess,
        verdict: typical === undefined ? undefined : excess > err ? ('worse' as const) : excess < -err ? ('better' as const) : ('typical' as const),
        // Conservative: how far behind you are at least, allowing for chance in a small sample.
        score: enough ? (typical === undefined ? s.cost : excess - err) * SKILL_META[s.area].trainable : -Infinity,
      };
    })
    .sort((a, b) => b.score - a.score);
}

function start(area: SkillArea, now: number, ag: AnalyzedGame[], manual: boolean): FocusState {
  const timeClass = ag.at(-1)?.game.timeClass;
  const prior = ag.filter((a) => a.game.timeClass === timeClass && a.game.endTime < now).slice(-20);
  const { cost, games, mistakes } = areaSample(prior, area);
  const baseline = timeClass ? { timeClass, model: ANALYSIS_MODEL, games, mistakes } : undefined;
  return { area, startedAt: now, until: now + FOCUS_DAYS * DAY, before: cost, baseline, extended: false, manual };
}

export function canCompare(result: FocusResult): boolean {
  return result.baseline?.model === ANALYSIS_MODEL && result.baseline.games >= MIN_FOCUS_GAMES &&
    (result.sample?.games ?? 0) >= MIN_FOCUS_GAMES && result.before > 0;
}

/**
 * Keeps the weekly focus up to date. A focus lasts a week. Then it's judged on the games played
 * during it: clearly better, or already extended once, and the next area is picked; otherwise
 * it gets one more week. Returns the same object when nothing changed.
 */
export function updateFocus(store: FocusStore, ranked: AreaRank[], ag: AnalyzedGame[], now = Date.now(), allGames = ag): FocusStore {
  const pick = (exclude?: SkillArea) => ranked.find((r) => r.score > 0 && r.area !== exclude)?.area;
  const cur = store.current;
  if (!cur) {
    // Do not immediately pick the just-completed focus again on the next live-query update.
    const last = store.last;
    const hasNewGames = last && (ag.at(-1)?.game.endTime ?? 0) > (last.recordedAt ?? last.endedAt);
    const area = pick(hasNewGames ? undefined : last?.area);
    return area ? { ...store, current: start(area, now, ag, false) } : store;
  }
  if (now < cur.until) return store;

  // The most-played time control may have changed. A late visit must not move the cutoff.
  const timeClass = cur.baseline?.timeClass ?? ag.at(-1)?.game.timeClass;
  const during = allGames.filter(({ game }) => game.timeClass === timeClass && game.endTime >= cur.startedAt && game.endTime < cur.until);
  const sample = areaSample(during, cur.area);
  const extend = (extended: boolean) => ({
    ...store,
    current: { ...cur, checkedGames: sample.games, extended, until: now + FOCUS_DAYS * DAY },
  });
  // Don't judge the same games again just because another week has passed.
  if (sample.games < MIN_FOCUS_GAMES || sample.games <= (cur.checkedGames ?? 0)) return extend(cur.extended);

  const result: FocusResult = {
    area: cur.area, startedAt: cur.startedAt, endedAt: cur.until, recordedAt: now,
    before: cur.before, baseline: cur.baseline, after: sample.cost,
    sample: { games: sample.games, mistakes: sample.mistakes },
  };
  if (canCompare(result)) {
    result.improved = sample.cost <= cur.before * IMPROVED;
    if (!result.improved && !cur.extended) return extend(true);
  }
  const area = pick(cur.area);
  return { current: area ? start(area, now, ag, false) : undefined, last: result, history: [...store.history, result].slice(-20) };
}

/** The user picks the focus themselves. */
export function chooseFocus(store: FocusStore, area: SkillArea, ag: AnalyzedGame[], now = Date.now()): FocusStore {
  return { ...store, current: start(area, now, ag, true) };
}

/** Day number (1-based) of the current focus week. */
export function focusDay(f: FocusState, now = Date.now()): number {
  return Math.max(1, Math.min(FOCUS_DAYS, Math.floor((now - (f.until - FOCUS_DAYS * DAY)) / DAY) + 1));
}
