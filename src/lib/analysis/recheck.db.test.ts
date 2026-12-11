import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { Chess } from 'chess.js';
import seedJson from '../../../e2e/fixtures/seed.json';
import { db } from '../../db/schema';
import { ensureOpenings } from '../openings/eco';
import { parsePgn } from '../pgn/parse';
import { puzzleId, upsertPuzzlesFromAnalysis } from '../training/puzzles';
import type { GameAnalysis, PositionEval, StoredGame } from '../types';
import { rebuildAnalysis } from './analyzeGame';
import { RECHECK_KEY, RecheckList, recheckGame } from './recheck';

const seed = seedJson as unknown as { games: (StoredGame & { pgn: string })[]; analyses: GameAnalysis[] };
const game = seed.games.find((g) => g.userColor && seed.analyses.some((a) => a.gameId === g.id && a.moves.some((m) => m.color === g.userColor && m.classification === 'blunder')))!;
let good: GameAnalysis;

/** An engine that answers with the correct stored searches (and rates other positions as the move's own score). */
const engine = (a: GameAnalysis, bad?: string) => {
  const asked: string[] = [];
  const analyse = async (fen: string, o: { depth: number }): Promise<PositionEval> => {
    asked.push(fen);
    const m = a.moves.find((x) => x.fenBefore === fen);
    if (m) return { fen, depth: o.depth, lines: [{ score: m.evalBefore, pv: m.bestLineUci }, { score: m.secondScore ?? m.evalBefore, pv: [m.uci] }] };
    // After a recommended move: lost if it's the bad one.
    const lost = fen === bad;
    return { fen, depth: o.depth, lines: [{ score: { kind: 'cp', v: lost ? (game.userColor === 'w' ? -900 : 900) : 0 }, pv: ['a1a2'] }] };
  };
  return { analyse, asked };
};

async function store(a: GameAnalysis) {
  await Promise.all([db.puzzles.clear(), db.analyses.clear(), db.kv.delete(RECHECK_KEY)]);
  await db.games.put({ ...game, pgn: undefined } as unknown as StoredGame);
  await db.pgns.put({ gameId: game.id, pgn: game.pgn });
  await db.analyses.put(a);
  await upsertPuzzlesFromAnalysis(game, a);
}

beforeEach(async () => {
  await ensureOpenings();
  good = rebuildAnalysis(seed.analyses.find((a) => a.gameId === game.id)!, parsePgn(game.pgn));
  delete good.checked;
});

describe('recheckGame', () => {
  it('replaces a bad saved move, in the review and the puzzle', async () => {
    const ply = good.moves.findIndex((m) => m.color === game.userColor && m.classification === 'blunder');
    const m = good.moves[ply];
    const wrong = new Chess(m.fenBefore).moves({ verbose: true }).find((x) => x.lan !== m.bestUci && x.lan !== m.uci)!;
    const broken = { ...good, moves: good.moves.map((x, i) => (i === ply ? { ...x, bestUci: wrong.lan, bestSan: wrong.san, bestLineUci: [wrong.lan], bestLineSan: [wrong.san] } : x)) };
    await store(broken);
    expect((await db.puzzles.get(puzzleId(m)))!.solutionUci).toEqual([wrong.lan]);

    expect(await recheckGame(game.id, engine(good, wrong.after).analyse)).toBe('checked');
    const now = (await db.analyses.get(game.id))!;
    expect(now.checked).toBe(true);
    expect(now.moves[ply].bestUci).toBe(m.bestUci);
    expect(now.moves[ply].bestSan).toBe(m.bestSan);
    expect(now.accuracy).toEqual(good.accuracy);
    expect((await db.puzzles.get(puzzleId(m)))!.solutionUci[0]).toBe(m.bestUci);
  });

  it('puts right a wrong score that made a fine move look like a blunder, and drops its puzzle', async () => {
    const ply = good.moves.findIndex((m) => m.color === game.userColor && ['best', 'excellent'].includes(m.classification) && m.evalAfter.kind === 'cp' && Math.abs(m.evalAfter.v) < 150 && m.uci !== m.bestUci);
    const losing = { kind: 'cp' as const, v: game.userColor === 'w' ? -900 : 900 };
    const evals = good.evals.map((e, i) => (i === ply + 1 ? losing : e));
    const broken = rebuildAnalysis({ ...good, evals, moves: good.moves.map((m, i) => ({ ...m, evalBefore: evals[i], evalAfter: evals[i + 1] })) }, parsePgn(game.pgn));
    const id = puzzleId(good.moves[ply]);
    await store(broken);
    expect(await db.puzzles.get(id)).toBeDefined();

    await recheckGame(game.id, engine(good).analyse);
    const now = (await db.analyses.get(game.id))!;
    expect(now.moves[ply].classification).toBe(good.moves[ply].classification);
    expect(now.evals).toEqual(good.evals);
    expect(await db.puzzles.get(id)).toBeUndefined();
  });

  it('leaves a sound analysis as it is, and looks only once', async () => {
    await store(good);
    const e = engine(good);
    expect(await recheckGame(game.id, e.analyse)).toBe('checked');
    expect(await db.analyses.get(game.id)).toEqual({ ...good, checked: true });
    const n = e.asked.length;
    expect(await recheckGame(game.id, e.analyse)).toBe('skipped');
    expect(e.asked.length).toBe(n);
  });

  it('lets a search that stopped short of its depth overrule nothing', async () => {
    const ply = good.moves.findIndex((m) => m.color === game.userColor && m.classification === 'blunder');
    const m = good.moves[ply];
    const wrong = new Chess(m.fenBefore).moves({ verbose: true }).find((x) => x.lan !== m.bestUci && x.lan !== m.uci)!;
    const broken = { ...good, moves: good.moves.map((x, i) => (i === ply ? { ...x, bestUci: wrong.lan, bestSan: wrong.san, bestLineUci: [wrong.lan], bestLineSan: [wrong.san] } : x)) };
    await store(broken);
    const e = engine(good, wrong.after);
    await recheckGame(game.id, async (fen, o) => ({ ...(await e.analyse(fen, o)), depth: 6 }));
    expect((await db.analyses.get(game.id))!.moves[ply].bestUci).toBe(wrong.lan);
  });

  it('saves nothing when it is interrupted', async () => {
    await store(good);
    await expect(recheckGame(game.id, async () => Promise.reject(new Error('preempted')))).rejects.toThrow('preempted');
    expect((await db.analyses.get(game.id))!.checked).toBeUndefined();
  });
});

describe('RecheckList', () => {
  it('takes the game you are looking at first, then the newest, and remembers when all are done', async () => {
    await db.games.clear();
    await db.kv.delete(RECHECK_KEY);
    for (const [id, endTime] of [['old', 1], ['mid', 2], ['new', 3]] as const) await db.games.put({ ...game, id, endTime, analysisStatus: 'done' } as StoredGame);
    const list = new RecheckList();
    list.want('old');
    expect(await list.next()).toBe('old');
    expect(await list.next()).toBe('new');
    list.giveBack('new');
    expect(await list.next()).toBe('new');
    expect(await list.next()).toBe('mid');
    expect(await list.next()).toBeUndefined();
    expect((await db.kv.get(RECHECK_KEY))?.value).toBe(true);
  });
});
