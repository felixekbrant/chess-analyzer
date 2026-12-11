import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import seedJson from '../../../e2e/fixtures/seed.json';
import { Chess } from 'chess.js';
import { db } from '../../db/schema';
import { saveBetterLine } from './refine';
import { puzzleId, upsertPuzzlesFromAnalysis } from '../training/puzzles';
import { rebuildAnalysis } from './analyzeGame';
import { ensureOpenings } from '../openings/eco';
import { parsePgn } from '../pgn/parse';
import type { GameAnalysis, StoredGame } from '../types';

describe('saveBetterLine', () => {
  it('makes a better line the recommendation, its puzzle included, and keeps the scores', async () => {
    const seed = seedJson as unknown as { games: (StoredGame & { pgn: string })[]; analyses: GameAnalysis[] };
    const a = seed.analyses.find((x) => seed.games.find((g) => g.id === x.gameId)?.userColor)!;
    const g = seed.games.find((x) => x.id === a.gameId)!;
    await db.games.put({ ...g, pgn: undefined } as unknown as StoredGame);
    await db.pgns.put({ gameId: g.id, pgn: g.pgn });
    await db.analyses.put(a);
    await upsertPuzzlesFromAnalysis(g, a);
    // One of your mistakes, and another legal move to stand in for "the deeper engine's choice".
    const ply = a.moves.findIndex((m) => m.color === g.userColor && ['mistake', 'blunder'].includes(m.classification) && m.bestUci);
    const m = a.moves[ply];
    const other = new Chess(m.fenBefore).moves({ verbose: true }).find((x) => x.from + x.to !== m.bestUci && x.from + x.to !== m.uci)!;
    const pv = [other.from + other.to + (other.promotion ?? '')];

    expect(await saveBetterLine(g.id, ply, pv, 18)).toBe(true);
    const next = (await db.analyses.get(g.id))!;
    expect(next.moves[ply].bestUci).toBe(pv[0]);
    expect(next.moves[ply].bestSan).toBe(other.san);
    // Scores, classifications and accuracy are those of the analysis (under the current rules: the
    // seed was graded by older ones); only the recommendation changes.
    await ensureOpenings();
    const base = rebuildAnalysis(a, parsePgn(g.pgn));
    expect(next.moves[ply].evalBefore).toEqual(m.evalBefore);
    expect(next.moves.map((x) => x.classification)).toEqual(base.moves.map((x) => x.classification));
    expect(next.accuracy).toEqual(base.accuracy);
    // The puzzle from that mistake now asks for the new move.
    const puzzle = (await db.puzzles.toArray()).find((p) => p.gameIds.includes(g.id) && p.plies.includes(ply));
    if (puzzle) expect(puzzle.solutionUci[0]).toBe(pv[0]);
    // Saving the same line again changes nothing.
    expect(await saveBetterLine(g.id, ply, pv, 18)).toBe(false);
  });

  it('two better lines found in the same game at once are both kept', async () => {
    const seed = seedJson as unknown as { games: (StoredGame & { pgn: string })[]; analyses: GameAnalysis[] };
    const a = seed.analyses.find((x) => seed.games.find((g) => g.id === x.gameId)?.userColor && x.moves.filter((m) => m.color === seed.games.find((g) => g.id === x.gameId)!.userColor && m.bestUci && ['mistake', 'blunder'].includes(m.classification)).length >= 2)!;
    const g = seed.games.find((x) => x.id === a.gameId)!;
    await db.games.put({ ...g, pgn: undefined } as unknown as StoredGame);
    await db.pgns.put({ gameId: g.id, pgn: g.pgn });
    await db.analyses.put(a);
    const plies = a.moves.flatMap((m, i) => (m.color === g.userColor && m.bestUci && ['mistake', 'blunder'].includes(m.classification) ? [i] : [])).slice(0, 2);
    const lines = plies.map((ply) => {
      const m = a.moves[ply];
      const other = new Chess(m.fenBefore).moves({ verbose: true }).find((x) => x.from + x.to !== m.bestUci && x.from + x.to !== m.uci)!;
      return [other.from + other.to + (other.promotion ?? '')];
    });

    expect(await Promise.all(plies.map((ply, i) => saveBetterLine(g.id, ply, lines[i], 18)))).toEqual([true, true]);
    const next = (await db.analyses.get(g.id))!;
    expect(plies.map((ply) => next.moves[ply].bestUci)).toEqual(lines.map((l) => l[0]));
  });

  it('remembers how deep the better line was searched, through a rebuild', async () => {
    const { a, g, ply } = await oneMistake();
    const m = a.moves[ply];
    const other = new Chess(m.fenBefore).moves({ verbose: true }).find((x) => x.from + x.to !== m.bestUci && x.from + x.to !== m.uci)!;
    await saveBetterLine(g.id, ply, [other.from + other.to + (other.promotion ?? '')], 18);
    const next = (await db.analyses.get(g.id))!;
    expect(next.moves[ply].bestDepth).toBe(18);
    expect(next.moves.filter((x) => x.bestDepth !== undefined)).toHaveLength(1);
    expect(rebuildAnalysis(next, parsePgn(g.pgn)).moves[ply].bestDepth).toBe(18);
  });

  it('takes out the puzzle when the move you played turns out to be best, unless you already did it', async () => {
    for (const done of [false, true]) {
      const { a, g, ply } = await oneMistake();
      const id = puzzleId(a.moves[ply]);
      expect(await db.puzzles.get(id)).toBeDefined();
      if (done) await db.puzzles.update(id, { lastResult: 'solved' });
      await saveBetterLine(g.id, ply, [a.moves[ply].uci], 18);
      expect((await db.analyses.get(g.id))!.moves[ply].classification).not.toMatch(/mistake|blunder|miss/);
      expect(!!(await db.puzzles.get(id))).toBe(done);
    }
  });
});

/** A seed game in a clean database, with the ply of one of your mistakes. */
async function oneMistake() {
  const seed = seedJson as unknown as { games: (StoredGame & { pgn: string })[]; analyses: GameAnalysis[] };
  const a = seed.analyses.find((x) => seed.games.find((g) => g.id === x.gameId)?.userColor)!;
  const g = seed.games.find((x) => x.id === a.gameId)!;
  await db.puzzles.clear();
  await db.games.put({ ...g, pgn: undefined } as unknown as StoredGame);
  await db.pgns.put({ gameId: g.id, pgn: g.pgn });
  await db.analyses.put(a);
  await upsertPuzzlesFromAnalysis(g, a);
  const ply = a.moves.findIndex((m) => m.color === g.userColor && ['mistake', 'blunder'].includes(m.classification) && m.bestUci && m.bestUci !== m.uci);
  return { a, g, ply };
}
