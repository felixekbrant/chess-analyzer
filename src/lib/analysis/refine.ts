import { db } from '../../db/schema';
import { parsePgn } from '../pgn/parse';
import { ensureOpenings } from '../openings/eco';
import { buildSummary } from '../insights/summary';
import { upsertPuzzlesFromAnalysis } from '../training/puzzles';
import { rebuildAnalysis } from './analyzeGame';
import { winPercentFor } from './winprob';
import { playUci } from './board';
import type { Color, MoveAnalysis, PositionEval } from '../types';

/**
 * Deeper looks improve the stored analysis. Games are analysed at a modest depth (14) so phones keep
 * up; now and then a better move only shows deeper (in a test of 60 positions before mistakes, 1 was
 * off by half a pawn or more). The live engine in reviews and puzzles searches deeper whenever it's
 * open, so when it clearly finds a better move than the stored one, that move becomes the
 * recommendation: the explanation, the "Best move" and the puzzle follow, and it's saved for next time.
 */

/**
 * How much deeper than the stored search the live one must be to overrule it. Phones' live engine
 * goes to depth 18 (see useLiveEngine), so more than 4 would mean a phone never corrects anything.
 */
const DEEPER_BY = 4;
/**
 * How much better (win chance, percentage points) its move must be than the stored best. A search
 * only a little deeper is right about as often as it's wrong when the difference is small (295
 * positions, depth 18 against 14: 3 better, 2 worse), so it must be a big one.
 */
const CLEARLY_BETTER = 2;
const FAR_BETTER = 5;
const MUCH_DEEPER_BY = 6;

/**
 * The better line from a deeper live search of the position before `m`, or undefined when the
 * stored best move stands: the search isn't deeper enough, agrees, or the difference is small.
 * When the stored move isn't among the live lines, it's at most as good as the last of them.
 */
export function betterLine(m: Pick<MoveAnalysis, 'fenBefore' | 'bestUci' | 'bestDepth' | 'color'>, storedDepth: number, live: PositionEval | null): string[] | undefined {
  if (!live || live.fen !== m.fenBefore) return undefined;
  const deeper = live.depth - (m.bestDepth ?? storedDepth);
  if (deeper < DEEPER_BY) return undefined;
  const top = live.lines[0];
  if (!top?.pv.length || top.pv[0] === m.bestUci) return undefined;
  const win = (l: (typeof live.lines)[number]) => winPercentFor(l.score, m.color as Color);
  const stored = live.lines.find((l) => l.pv[0] === m.bestUci) ?? live.lines[live.lines.length - 1];
  if (stored === top) return undefined;
  return win(top) - win(stored) >= (deeper >= MUCH_DEEPER_BY ? CLEARLY_BETTER : FAR_BETTER) ? top.pv.slice(0, 10) : undefined;
}

/**
 * Saves a better line for the move at `ply` and rebuilds the game's analysis from it, offline:
 * the best move, its explanation, the opponent's reply line and the puzzle all follow. Scores
 * stay as they were (accuracy is calibrated at the analysis depth), only the recommended line changes.
 */
export async function saveBetterLine(gameId: string, ply: number, pv: string[], depth: number): Promise<boolean> {
  // Book moves are recognised from the opening table, which must be loaded before rebuilding.
  await ensureOpenings();
  // Read and write in one go: another better line in the same game, or a re-analysis, may be
  // saved at the same time, and this one must build on it rather than undo it.
  return db.transaction('rw', [db.analyses, db.summaries, db.puzzles, db.pgns, db.games], async () => {
    const [old, pgn, game] = await Promise.all([db.analyses.get(gameId), db.pgns.get(gameId), db.games.get(gameId)]);
    if (!old || !pgn || !game || !old.moves[ply]) return false;
    if (old.moves[ply].bestLineUci[0] === pv[0]) return false;
    const patched = { ...old, moves: old.moves.map((m, i) => (i === ply ? { ...m, bestUci: pv[0], bestLineUci: pv, bestDepth: depth } : m)) };
    const next = rebuildAnalysis(patched, parsePgn(pgn.pgn));
    await db.analyses.put(next);
    if (game.userColor) {
      await db.summaries.put(buildSummary(next, game.userColor));
      await upsertPuzzlesFromAnalysis(game, next);
    }
    return true;
  });
}

/** Retry and Training use the same allowance, measured from the mover's side. */
const WIN_POINTS = 3;

/**
 * Whether `uci` is about as good as the stored best move `bestUci` from `fen`: at most `WIN_POINTS`
 * win-chance points worse. `promised` is the win chance stored with the best move. That number comes
 * from another search and is often a little too high, so a move that falls short of it is compared
 * again with what the best move itself gets from the same kind of search before it's called wrong.
 */
export async function asGoodAs(
  x: { fen: string; uci: string; bestUci?: string; promised: number; requireMate?: boolean },
  evaluate: (fen: string) => Promise<PositionEval>,
): Promise<boolean> {
  const color = x.fen.split(' ')[1] as Color;
  const scoreAfter = async (uci: string) => {
    const after = playUci(x.fen, [uci]).fens[0];
    return after ? (await evaluate(after)).lines[0]?.score : undefined;
  };
  const score = await scoreAfter(x.uci);
  if (!score) return false;
  const win = winPercentFor(score, color);
  // A different forced mate counts, but a large material advantage isn't a mate.
  if (x.requireMate) return (score.kind === 'mate' || score.kind === 'over') && win === 100;
  if (win >= x.promised - WIN_POINTS) return true;
  const best = x.bestUci ? await scoreAfter(x.bestUci) : undefined;
  return !!best && win >= winPercentFor(best, color) - WIN_POINTS;
}
