import { describe, expect, it } from 'vitest';
import { asGoodAs, betterLine } from './refine';
import type { PositionEval } from '../types';

// The position from a real game: Black to move. Analysed at depth 14, Rh5 was "best"; the open
// engine at depth 22 found f5 clearly better (−4.7 against −3.9).
const FEN = '5rk1/p4p1p/1p1p2p1/2p1r3/2P1Pq2/1Q3P1P/PP3P2/2R3RK b - - 0 25';
const m = { fenBefore: FEN, bestUci: 'e5h5', color: 'b' as const };
const live = (depth: number, lines: [number, string][]): PositionEval => ({
  fen: FEN,
  depth,
  lines: lines.map(([cp, move]) => ({ score: { kind: 'cp', v: cp }, pv: [move, 'c1c3'] })),
});

describe('betterLine', () => {
  it('takes a clearly better move from a much deeper search', () => {
    expect(betterLine(m, 14, live(22, [[-470, 'f7f5'], [-390, 'e5h5'], [-390, 'f4h6']]))?.[0]).toBe('f7f5');
  });
  it('keeps the stored move when the search is not deep enough, agrees, or the difference is small', () => {
    expect(betterLine(m, 14, live(17, [[-470, 'f7f5'], [0, 'e5h5']]))).toBeUndefined();
    // Depth 18 is all a phone reaches: enough for a big difference, not for a small one.
    expect(betterLine(m, 14, live(18, [[-470, 'f7f5'], [-390, 'e5h5']]))).toBeUndefined();
    expect(betterLine(m, 14, live(22, [[-470, 'e5h5'], [-390, 'f7f5']]))).toBeUndefined();
    expect(betterLine(m, 14, live(22, [[-400, 'f7f5'], [-390, 'e5h5']]))).toBeUndefined();
  });
  it('corrects a bad saved move at the depth a phone reaches', () => {
    expect(betterLine(m, 14, live(18, [[-470, 'f7f5'], [-200, 'e5h5']]))?.[0]).toBe('f7f5');
    // A saved move known to come from a shallow search gives way sooner.
    expect(betterLine({ ...m, bestDepth: 10 }, 14, live(16, [[-470, 'f7f5'], [-390, 'e5h5']]))?.[0]).toBe('f7f5');
  });
  it('treats a stored move missing from the lines as no better than the last of them', () => {
    expect(betterLine(m, 14, live(22, [[-470, 'f7f5'], [-400, 'f4h6'], [-380, 'c5c4']]))?.[0]).toBe('f7f5');
  });
  it('only looks at the position the move was played from', () => {
    expect(betterLine({ ...m, fenBefore: '8/8/8/8/8/8/8/K6k w - - 0 1' }, 14, live(22, [[-470, 'f7f5'], [-390, 'e5h5']]))).toBeUndefined();
  });
});

describe('asGoodAs', () => {
  // White to move; the engine's answers by position, from White's side.
  const fen = 'rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2';
  const engine = (best: number, mine: number) => {
    let searches = 0;
    const evaluate = async (f: string): Promise<PositionEval> => {
      searches++;
      const knight = f.startsWith('rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/');
      return { fen: f, depth: 14, lines: [{ score: { kind: 'cp', v: knight ? best : mine }, pv: ['b8c6'] }] };
    };
    return { evaluate, count: () => searches };
  };
  const ask = { fen, uci: 'f1c4', bestUci: 'g1f3' };

  it('rechecks 25.dxe5 rather than accepting a 4.4 point drop in Retry', async () => {
    const position = '1k1r3r/1bpn1pb1/pp1p2p1/4p3/PP1PPN2/2P1BP2/3N3P/2K1R2R w - - 0 25';
    const scores = [-203, -108];
    const good = await asGoodAs({ fen: position, uci: 'd4e5', bestUci: 'f4d3', promised: 43.00444 }, async (f) => ({
      fen: f, depth: 14, lines: [{ score: { kind: 'cp', v: scores.shift()! }, pv: [] }],
    }));
    expect(scores).toHaveLength(0);
    expect(good).toBe(false);
  });

  it('allows three points from Black’s perspective and requires an actual forced mate for mate exercises', async () => {
    const black = { fen: fen.replace(' w ', ' b '), uci: 'f8c5', bestUci: 'g8f6', promised: 53 };
    const e = engine(0, 0);
    expect(await asGoodAs(black, e.evaluate)).toBe(true);
    expect(e.count()).toBe(1);
    const mate = { ...black, promised: 100, requireMate: true };
    expect(await asGoodAs(mate, engine(-2000, -2000).evaluate)).toBe(false);
    const check = (v: number) => asGoodAs(mate, async (f) => ({ fen: f, depth: 14, lines: [{ score: { kind: 'mate', v }, pv: [] }] }));
    expect(await check(-3)).toBe(true);
    expect(await check(3)).toBe(false);
  });

  it('accepts a move better than the stored best when the stored number was too high', async () => {
    // Stored: 62%. Both moves really give about half of that lead; yours is the better one.
    expect(await asGoodAs({ ...ask, promised: 62 }, engine(20, 45).evaluate)).toBe(true);
  });
  it('still turns down a move that is clearly worse than the best one', async () => {
    expect(await asGoodAs({ ...ask, promised: 62 }, engine(200, -100).evaluate)).toBe(false);
  });
  it('needs only one search when the move keeps what was promised', async () => {
    const e = engine(200, 200);
    expect(await asGoodAs({ ...ask, promised: 60 }, e.evaluate)).toBe(true);
    expect(e.count()).toBe(1);
  });
});
