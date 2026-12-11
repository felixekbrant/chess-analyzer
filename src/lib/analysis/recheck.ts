import { db } from '../../db/schema';
import { peakAdvantage } from '../games/thrown';
import { buildSummary } from '../insights/summary';
import { ensureOpenings } from '../openings/eco';
import { parsePgn } from '../pgn/parse';
import { upsertPuzzlesFromAnalysis } from '../training/puzzles';
import type { Color, GameAnalysis, PositionEval, Score } from '../types';
import { ANALYSIS_MODEL, rebuildAnalysis } from './analyzeGame';
import { playUci, terminalScore } from './board';
import { winPercentFor } from './winprob';

/**
 * Repairs games saved before the queue noticed interrupted searches (see wasInterrupted in queue.ts).
 * A phone that froze the app mid-search could leave the first guess of a few milliseconds as "the best
 * move". Nothing stored says which searches those were, so the searches behind each of your mistakes
 * are done once more, just as deep as before, and what they clearly contradict is replaced.
 *
 * Tried on 295 positions: of saved moves from searches cut off at depth 4, 21 lost a pawn or more
 * before the check and 2 after it; of moves from complete searches it changed 4 (3 better, 1 worse).
 */

/** kv key: set once every stored game has been checked. */
export const RECHECK_KEY = 'bestMovesChecked';

/** How much better (win-chance points) another move must be than the saved one to replace it. */
const CLEARLY_BETTER = 2;
/** A stored score this far off (win-chance points) didn't come from a complete search. */
const SCORE_OFF = 10;

const MISTAKES = new Set(['inaccuracy', 'mistake', 'blunder', 'miss']);

export type Analyse = (fen: string, opts: { depth: number; multiPv: number }) => Promise<PositionEval>;

const after = (fen: string, uci: string) => playUci(fen, [uci]).fens[0];

/**
 * Whether a search went (nearly) as deep as asked. Searches stop at the time limit, and in the odd
 * position that explodes they stop well short: such a search can't overrule anything.
 */
const complete = (e: PositionEval, depth: number) => e.depth >= depth - 2 || e.lines[0]?.score.kind === 'mate';

/** The win chance `color` gets by playing `uci` in `fen`. */
async function winAfter(fen: string, uci: string, color: Color, depth: number, analyse: Analyse): Promise<number | undefined> {
  const next = after(fen, uci);
  if (!next) return undefined;
  const over = terminalScore(next);
  if (over) return winPercentFor(over, color);
  const e = await analyse(next, { depth, multiPv: 1 });
  return complete(e, depth) && e.lines[0] ? winPercentFor(e.lines[0].score, color) : undefined;
}

/** Fresh searches for the positions (by index) where the stored one doesn't hold up. */
async function findWrong(a: GameAnalysis, userColor: Color, analyse: Analyse): Promise<Map<number, PositionEval>> {
  const fresh = new Map<number, PositionEval>();
  const search = async (i: number) => {
    const fen = a.moves[i]?.fenBefore ?? a.moves[i - 1].fenAfter;
    if (terminalScore(fen)) return undefined;
    const e = await analyse(fen, { depth: a.depth, multiPv: 2 });
    return complete(e, a.depth) ? e : undefined;
  };
  const off = (x: Score, y: Score) => Math.abs(winPercentFor(x, userColor) - winPercentFor(y, userColor)) >= SCORE_OFF;
  const done = new Set<number>();
  for (const [i, m] of a.moves.entries()) {
    if (m.color !== userColor || !MISTAKES.has(m.classification)) continue;
    // The position you were in: its best move and its score.
    const now = await search(i);
    const top = now?.lines[0];
    if (now && top?.pv.length) {
      let wrong = off(top.score, m.evalBefore) || !m.bestUci;
      if (!wrong && top.pv[0] !== m.bestUci) {
        // Both moves are judged the same way, each by the position it leads to.
        const a1 = await winAfter(m.fenBefore, top.pv[0], userColor, a.depth, analyse);
        const b1 = await winAfter(m.fenBefore, m.bestUci!, userColor, a.depth, analyse);
        wrong = a1 !== undefined && b1 !== undefined && a1 - b1 >= CLEARLY_BETTER;
      }
      if (wrong) fresh.set(i, now);
    }
    // The position after your move: a wrong score there can make a fine move look like a mistake.
    if (done.has(i + 1)) continue;
    done.add(i + 1);
    const next = await search(i + 1);
    if (next?.lines[0]?.pv.length && off(next.lines[0].score, m.evalAfter)) fresh.set(i + 1, next);
  }
  return fresh;
}

/** The analysis with these positions' searches replaced (rebuild it to bring the rest in line). */
export function withSearches(a: GameAnalysis, fresh: Map<number, PositionEval>): GameAnalysis {
  const evals = a.evals.map((e, i) => fresh.get(i)?.lines[0].score ?? e);
  const moves = a.moves.map((m, i) => {
    const f = fresh.get(i);
    return {
      ...m,
      evalBefore: evals[i],
      evalAfter: evals[i + 1],
      ...(f ? { bestUci: f.lines[0].pv[0], bestLineUci: f.lines[0].pv.slice(0, 10), secondScore: f.lines[1]?.score, bestDepth: f.depth } : {}),
    };
  });
  return { ...a, evals, moves };
}

/**
 * Checks one stored game and saves what was wrong: its analysis, summary and puzzles follow.
 * `analyse` may throw to stop half-way; the game is then checked again later.
 */
export async function recheckGame(gameId: string, analyse: Analyse): Promise<'checked' | 'skipped' | 'later'> {
  const [a, game, pgn] = await Promise.all([db.analyses.get(gameId), db.games.get(gameId), db.pgns.get(gameId)]);
  if (!a || a.checked || !game?.userColor || !pgn) return 'skipped';
  // Still to be rebuilt with the current rules (upgrade.ts): check it after that.
  if (a.model !== ANALYSIS_MODEL) return 'later';
  const userColor = game.userColor;
  const fresh = await findWrong(a, userColor, analyse);
  await ensureOpenings();
  return db.transaction('rw', [db.analyses, db.summaries, db.games, db.puzzles], async () => {
    // Build on the game as it is now: a better line may have been saved, or the game analysed again.
    const now = await db.analyses.get(gameId);
    if (!now || now.createdAt !== a.createdAt || now.model !== a.model) return 'later';
    for (const i of fresh.keys()) if (now.moves[i]?.bestUci !== a.moves[i]?.bestUci) fresh.delete(i);
    if (!fresh.size) {
      await db.analyses.put({ ...now, checked: true });
      return 'checked';
    }
    const next = rebuildAnalysis({ ...withSearches(now, fresh), checked: true }, parsePgn(pgn.pgn));
    await db.analyses.put(next);
    await db.summaries.put(buildSummary(next, userColor));
    await db.games.update(gameId, {
      userAccuracy: next.accuracy[userColor],
      opponentAccuracy: next.accuracy[userColor === 'w' ? 'b' : 'w'],
      peakEval: peakAdvantage(next, userColor),
    });
    await upsertPuzzlesFromAnalysis(game, next);
    return 'checked';
  });
}

/** Hands out the stored games still to check: the one being looked at first, then the newest. */
export class RecheckList {
  private ids?: string[];
  private first?: string;
  private postponed = false;

  /** The user is looking at this game (or a puzzle from it): check it next. */
  want(gameId: string) {
    this.first = gameId;
  }

  /** Stored games changed (a restore, an upgrade): look through them again. */
  reset() {
    this.ids = undefined;
  }

  async next(): Promise<string | undefined> {
    if (!this.ids) {
      if ((await db.kv.get(RECHECK_KEY))?.value) return undefined;
      const games = await db.games.orderBy('endTime').reverse().filter((g) => g.analysisStatus === 'done' && !!g.userColor).primaryKeys();
      this.ids = games as string[];
      this.postponed = false;
    }
    const i = this.first ? this.ids.indexOf(this.first) : -1;
    if (i > 0) this.ids.unshift(...this.ids.splice(i, 1));
    this.first = undefined;
    const id = this.ids.shift();
    if (!id) {
      // All seen. Games that had to wait are looked at again at the next start.
      if (!this.postponed) await db.kv.put({ key: RECHECK_KEY, value: true });
    }
    return id;
  }

  /** Interrupted: it goes back to the front. */
  giveBack(id: string) {
    this.ids?.unshift(id);
  }

  /** This game can't be checked yet. */
  postpone() {
    this.postponed = true;
  }
}
