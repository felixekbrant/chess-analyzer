import type { ParsedGame, ParsedPly } from '../pgn/parse';
import { isBookPosition } from '../openings/eco';
import type {
  Classification,
  Color,
  GameAnalysis,
  Motif,
  MoveAnalysis,
  Phase,
  PositionEval,
  Score,
} from '../types';
import { gameAccuracy, meanAccuracy, moveAccuracy } from './accuracy';
import {
  forkTargets,
  PIECE_NAME,
  PIECE_VALUE,
  attackersOf,
  isInCheck,
  legalMoveCount,
  materialBalance,
  nonPawnMaterial,
  nullMoveFen,
  other,
  pieceAt,
  piecesOf,
  playUci,
  winningCaptures,
} from './board';
import { winPercent, winPercentFor } from './winprob';
import { formatDuration } from '../pgn/parse';
import { materialWord, moveIdea } from './explain';

/** Win-% loss thresholds (mover POV) for each classification: chess.com's expected-points cutoffs. */
export const THRESHOLDS = { excellent: 2, good: 5, inaccuracy: 10, mistake: 20 } as const;

/** Bumped whenever classification or accuracy changes, so stored analyses get rebuilt. */
export const ANALYSIS_MODEL = 8;

export function phaseOf(fen: string, ply: number): Phase {
  if (nonPawnMaterial(fen) <= 26) return 'endgame';
  if (ply < 24) return 'opening';
  return 'middlegame';
}

export function bestScore(e: PositionEval): Score {
  return e.lines[0]?.score ?? { kind: 'cp', v: 0 };
}

/**
 * Builds the full move-by-move analysis from engine evaluations.
 * `evals[i]` is the evaluation of the position before ply i; `evals[plies.length]` is the final position.
 */
export function buildAnalysis(gameId: string, parsed: ParsedGame, evals: PositionEval[], depth: number): GameAnalysis {
  const plies = parsed.plies;
  const scores = evals.map(bestScore);
  const whiteWin = scores.map(winPercent);
  const firstMover: Color = plies[0]?.color ?? 'w';

  const medianSpent = {
    w: median(plies.filter((p) => p.color === 'w' && p.timeSpent !== undefined).map((p) => p.timeSpent!)),
    b: median(plies.filter((p) => p.color === 'b' && p.timeSpent !== undefined).map((p) => p.timeSpent!)),
  };

  let stillBook = true;
  const moves: MoveAnalysis[] = [];
  for (let i = 0; i < plies.length; i++) {
    const p = plies[i];
    const before = evals[i];
    const after = evals[i + 1];
    const evalBefore = scores[i];
    const evalAfter = scores[i + 1];
    const winBefore = winPercentFor(evalBefore, p.color);
    const winAfter = winPercentFor(evalAfter, p.color);
    const winLoss = Math.max(0, winBefore - winAfter);
    const best = before.lines[0];
    // Converting lines to SAN is the most expensive step here, so full lines are only built for
    // inaccuracies and worse. The UI derives other lines on demand from bestLineUci.
    const lineLen = winLoss >= THRESHOLDS.good ? 8 : 1;
    const bestLine = best ? playUci(p.fenBefore, best.pv.slice(0, lineLen)) : { sans: [], fens: [], moves: [] };
    const replyLine = after.lines[0] ? playUci(p.fenAfter, after.lines[0].pv.slice(0, lineLen)) : { sans: [], fens: [], moves: [] };

    const isBook = stillBook && i < 30 && isBookPosition(p.fenAfter);
    if (!isBook) stillBook = false;

    const prev = moves[i - 1];
    const classification = classify({
      ply: p,
      before,
      winBefore,
      winAfter,
      winLoss,
      isBook,
      prevWinLoss: prev?.winLoss ?? 0,
      prevTo: prev?.uci.slice(2, 4),
    });
    const second = before.lines[1]?.score;

    const motifs: Motif[] = [];
    let explanation = '';
    const phase = phaseOf(p.fenBefore, i);
    if (['inaccuracy', 'mistake', 'blunder', 'miss'].includes(classification)) {
      const r = detectMotifs({ p, evalBefore, evalAfter, winBefore, winAfter, bestUci: best?.pv ?? [], replyUci: after.lines[0]?.pv ?? [], phase });
      motifs.push(...r.motifs);
      explanation = r.explanation;
    }
    motifs.push(...timeMotifs(p, parsed, medianSpent[p.color], classification));
    if (!explanation) {
      // What the best move (or your own great move) does, from the board.
      const idea = ['great', 'inaccuracy', 'mistake', 'blunder', 'miss'].includes(classification) && best ? moveIdea(p.fenBefore, best.pv, p.color, { phase }) : undefined;
      explanation = defaultExplanation(classification, bestLine.sans[0], idea);
    }
    const timeNote = timeExplanation(p, motifs, classification);
    if (timeNote) explanation = explanation ? `${explanation} ${timeNote}` : timeNote;

    moves.push({
      ply: i,
      moveNumber: p.moveNumber,
      color: p.color,
      san: p.san,
      uci: p.uci,
      fenBefore: p.fenBefore,
      fenAfter: p.fenAfter,
      evalBefore,
      evalAfter,
      bestUci: best?.pv[0],
      bestSan: bestLine.sans[0],
      bestLineSan: bestLine.sans,
      bestLineUci: best?.pv.slice(0, 10) ?? [],
      ...(before.depth !== depth ? { bestDepth: before.depth } : {}),
      ...(second ? { secondScore: second } : {}),
      replyLineSan: replyLine.sans,
      winBefore,
      winAfter,
      winLoss,
      accuracy: moveAccuracy(winBefore, winAfter),
      classification,
      motifs,
      explanation,
      phase,
      isBook,
      clock: p.clock,
      timeSpent: p.timeSpent,
    });
  }

  const phaseAccuracy: GameAnalysis['phaseAccuracy'] = { w: {}, b: {} };
  for (const c of ['w', 'b'] as Color[]) {
    for (const ph of ['opening', 'middlegame', 'endgame'] as Phase[]) {
      const acc = meanAccuracy(moves.filter((m) => m.color === c && m.phase === ph).map((m) => m.accuracy));
      if (acc !== undefined) phaseAccuracy[c][ph] = acc;
    }
  }

  return {
    gameId,
    model: ANALYSIS_MODEL,
    depth,
    createdAt: Date.now(),
    moves,
    accuracy: gameAccuracy(whiteWin, firstMover),
    phaseAccuracy,
    evals: scores,
  };
}

interface ClassifyInput {
  ply: ParsedPly;
  before: PositionEval;
  winBefore: number;
  winAfter: number;
  winLoss: number;
  isBook: boolean;
  prevWinLoss: number;
  prevTo?: string;
}

export function classify(c: ClassifyInput): Classification {
  const { ply, before, winBefore, winAfter, winLoss } = c;
  if (c.isBook) return 'book';
  if (legalMoveCount(ply.fenBefore) === 1) return 'forced';

  const isBest = before.lines[0]?.pv[0] === ply.uci;

  // chess.com: a Miss is failing to cash in on the opponent's mistake. It replaces mistake or
  // blunder as long as you are not worse off than before their error.
  const opponentJustErred = c.prevWinLoss >= THRESHOLDS.inaccuracy;
  // The engine's own first choice is never an error: a drop in the score after it is the next
  // search seeing further, not something you could have done better.
  if (!isBest) {
    if (winLoss >= THRESHOLDS.good && opponentJustErred && winBefore >= 60 && winAfter >= 35) return 'miss';
    if (winLoss >= THRESHOLDS.mistake) return 'blunder';
    if (winLoss >= THRESHOLDS.inaccuracy) return 'mistake';
    if (winLoss >= THRESHOLDS.good) return 'inaccuracy';
  }

  if (winLoss < THRESHOLDS.excellent && isSacrifice(ply) && winAfter >= 50 && winBefore < 97) return 'brilliant';

  if (isBest) {
    const second = before.lines[1];
    const isRecapture = c.prevTo === ply.uci.slice(2, 4);
    if (second && !isRecapture && !isInCheck(ply.fenBefore)) {
      const secondWin = winPercentFor(second.score, ply.color);
      // A critical move: every alternative is at least a mistake. Only in a real fight, since
      // finding the only move when already totally winning isn't special.
      if (winAfter - secondWin >= THRESHOLDS.inaccuracy && winAfter >= 30 && winBefore < 90) return 'great';
    }
    return 'best';
  }
  if (winLoss < THRESHOLDS.excellent) return 'excellent';
  return 'good';
}

/**
 * The moved piece (worth 3+) can be taken for free or by a cheaper piece, and it didn't just win more
 * material. A promotion never counts: the new piece can be taken, but what you risked was the pawn.
 */
export function isSacrifice(ply: ParsedPly): boolean {
  const to = ply.uci.slice(2, 4);
  if (pieceAt(ply.fenBefore, ply.uci.slice(0, 2))?.type === 'p') return false;
  const moved = pieceAt(ply.fenAfter, to);
  if (!moved || PIECE_VALUE[moved.type] < 3) return false;
  const captured = pieceAt(ply.fenBefore, to);
  const opp = other(ply.color);
  const attackers = attackersOf(ply.fenAfter, to, opp);
  if (!attackers.length) return false;
  const defended = attackersOf(ply.fenAfter, to, ply.color).length > 0;
  const cheapest = Math.min(...attackers.map((sq) => PIECE_VALUE[pieceAt(ply.fenAfter, sq)?.type ?? 'k'] || 100));
  const exposed = !defended || cheapest < PIECE_VALUE[moved.type];
  const gained = captured ? PIECE_VALUE[captured.type] : 0;
  return exposed && gained < PIECE_VALUE[moved.type] - 1;
}

interface MotifInput {
  p: ParsedPly;
  evalBefore: Score;
  evalAfter: Score;
  winBefore: number;
  winAfter: number;
  bestUci: string[];
  replyUci: string[];
  phase?: Phase;
}

/** Whether the move captured something (en passant included). */
const readonlyCapture = (p: ParsedPly) => p.san.includes('x');

const mateFor = (s: Score, c: Color) => s.kind === 'mate' && (c === 'w' ? s.v > 0 : s.v < 0);

/** Tags an error with what went wrong, using the engine's best reply and simple board checks. */
export function detectMotifs(x: MotifInput): { motifs: Motif[]; explanation: string } {
  const { p } = x;
  const me = p.color;
  const opp = other(me);
  const motifs: Motif[] = [];
  const notes: string[] = [];
  const reply = playUci(p.fenAfter, x.replyUci.slice(0, 6));
  const r1 = reply.moves[0];

  // Mates
  if (mateFor(x.evalBefore, me) && !mateFor(x.evalAfter, me)) {
    motifs.push('missed_mate');
    const best = playUci(p.fenBefore, x.bestUci.slice(0, 1)).sans[0];
    notes.push(`You had a forced mate in ${Math.abs((x.evalBefore as { v: number }).v)}${best ? ` starting with ${best}` : ''}.`);
  }
  if (mateFor(x.evalAfter, opp) && !mateFor(x.evalBefore, opp)) {
    motifs.push('allowed_mate');
    const n = Math.abs((x.evalAfter as { v: number }).v);
    const full = playUci(p.fenAfter, x.replyUci);
    const last = full.moves[full.moves.length - 1];
    const backRank = me === 'w' ? '1' : '8';
    const king = piecesOf(p.fenAfter, me).find((pc) => pc.type === 'k');
    if (last && last.to[1] === backRank && king?.square[1] === backRank && (last.piece === 'r' || last.piece === 'q')) {
      motifs.push('back_rank');
      notes.push(`This allows a back-rank mate (${full.sans.join(' ')}). Give your king an escape square.`);
    } else {
      notes.push(`This allows mate in ${n}${r1 ? ` starting with ${r1.san}` : ''}.`);
    }
  }

  // Material lost along the opponent's best line, measured from before your move at each point where
  // you have just replied (so plain trades cancel out). The worst point counts.
  const checkpoints = [2, 4, 6].filter((k) => k <= reply.fens.length);
  if (!checkpoints.length && reply.fens.length) checkpoints.push(reply.fens.length);
  const balBefore = materialBalance(p.fenBefore, me);
  let lost = 0;
  let lostAt = 0;
  for (const k of checkpoints) {
    const l = balBefore - materialBalance(reply.fens[k - 1], me);
    if (l > lost) {
      lost = l;
      lostAt = k;
    }
  }
  const plies = lostAt || checkpoints[checkpoints.length - 1] || 0;

  if (!motifs.includes('allowed_mate') && r1 && lost >= 2) {
    const movedTo = p.uci.slice(2, 4);
    const threatsBefore = (() => {
      const nf = nullMoveFen(p.fenBefore);
      return nf ? winningCaptures(nf, opp) : [];
    })();
    if (r1.captured) {
      const alreadyThreatened = threatsBefore.some((t) => t.to === r1.to && t.to !== p.uci.slice(0, 2));
      const defended = attackersOf(p.fenAfter, r1.to, me).length > 0;
      const cheaper = PIECE_VALUE[r1.piece] < PIECE_VALUE[r1.captured];
      const name = PIECE_NAME[r1.captured];
      if (alreadyThreatened && r1.to !== movedTo) {
        motifs.push('ignored_threat');
        notes.push(`Your ${name} on ${r1.to} was already under attack and ${p.san} didn't deal with it: ${r1.san} wins it.`);
      } else if (!defended || cheaper) {
        motifs.push('hung_piece');
        notes.push(
          r1.to === movedTo
            ? `${p.san} puts your ${name} on a square where ${r1.san} simply takes it.`
            : `This leaves your ${name} on ${r1.to} ${defended ? 'attacked by a cheaper piece' : 'undefended'}: ${r1.san}.`,
        );
      }
    }
    if (!motifs.includes('hung_piece') && !motifs.includes('ignored_threat')) {
      // The king first, then the most valuable, as elsewhere ("forks your king and rook").
      const forked = forkTargets(reply.fens[0], r1.to, me).sort((a, b) => (b.type === 'k' ? 99 : PIECE_VALUE[b.type]) - (a.type === 'k' ? 99 : PIECE_VALUE[a.type]));
      const queens = reply.moves.slice(0, plies).findIndex((m) => m.color === opp && m.promotion);
      if (forked.length >= 2) {
        motifs.push('allowed_fork');
        notes.push(`${r1.san} forks your ${forked.map((f) => PIECE_NAME[f.type]).join(' and ')}.`);
      } else if (queens >= 0) {
        // The material is a new queen: say that, not a sum of points.
        motifs.push('allowed_tactic');
        notes.push(`This lets their ${reply.moves[queens].from[0]}-pawn queen: ${reply.sans.slice(0, queens + 1).join(' ')}.`);
      } else {
        motifs.push('allowed_tactic');
        const word = materialWord(lost);
        notes.push(`After ${reply.sans.slice(0, plies).join(' ')} you lose ${word.endsWith('points') ? `${word} of material` : word}.`);
      }
    }
  }

  // Missed chances
  if (!motifs.includes('missed_mate') && x.bestUci.length) {
    const best = playUci(p.fenBefore, x.bestUci.slice(0, 7));
    // Judge the gain where the line is quiet: an engine line often stops right after a capture
    // that would simply be taken back.
    let n = Math.min(5, best.fens.length);
    while (n > 0 && best.moves[n]?.captured) n--;
    if (n) {
      const gained = materialBalance(best.fens[n - 1], me) - balBefore;
      // Compared with what your own move already took (a recapture with another piece isn't a miss).
      const tookAnyway = Math.max(0, materialBalance(p.fenAfter, me) - balBefore);
      if (gained - tookAnyway >= 2 && lost < 2) {
        motifs.push('missed_win');
        // Won by queening a pawn: that is the idea, whatever the first move takes or attacks.
        const queens = best.moves.slice(0, n).findIndex((m) => m.color === me && m.promotion);
        if (queens >= 0) {
          notes.push(`${best.sans[0]} would have let your ${best.moves[queens].from[0]}-pawn queen (${best.sans.slice(0, queens + 1).join(' ')}).`);
        }
        const idea = queens >= 0 ? undefined : moveIdea(p.fenBefore, x.bestUci, me, { phase: x.phase, noGain: true });
        // "Bxg4 would have won their queen for free", not "would have won a queen: it wins their queen".
        const what = idea?.startsWith('wins ') && !idea.includes(' and ') ? idea.slice(5) : `${materialWord(gained - tookAnyway)}${idea ? `: it ${idea}` : ''}`;
        if (queens < 0) notes.push(`${best.sans[0]} would have won ${what} (${best.sans.slice(0, n).join(' ')}).`);
      }
    }
  }
  if (x.winBefore >= 75 && x.winAfter <= 55) {
    motifs.push('threw_advantage');
    if (!notes.length) notes.push('This throws away a winning advantage.');
  }

  // After what went wrong: what the better move would have done, unless a note already names it.
  const bestSan = playUci(p.fenBefore, x.bestUci.slice(0, 1)).sans[0];
  const tacticalNote = notes.length > 0 && !motifs.includes('missed_win') && !motifs.includes('missed_mate') && !motifs.includes('back_rank');
  if (tacticalNote && bestSan && !notes.some((n) => n.includes(bestSan))) {
    const idea = moveIdea(p.fenBefore, x.bestUci, me, { phase: x.phase });
    if (idea) notes.push(`Better was ${bestSan}, which ${idea}.`);
  }

  // No material or mate involved: either the king got exposed or it's a positional concession.
  const tactical = motifs.some((m) => m !== 'threw_advantage');
  if (!tactical && x.winBefore - x.winAfter >= THRESHOLDS.inaccuracy) {
    const checks = reply.moves.slice(0, 6).filter((m) => m.color === opp && m.san.includes('+')).length;
    if (checks >= 2) {
      motifs.push('king_safety');
      notes.push(`This exposes your king: ${reply.sans.slice(0, 4).join(' ')} and the checks keep coming.`);
    } else {
      motifs.push('positional');
      const best = playUci(p.fenBefore, x.bestUci.slice(0, 1)).sans[0];
      if (!notes.length) {
        // What their best reply does to you, then what the better move does ("Why it fails" shows the moves).
        // Taking back what your move took is said as such, and material is counted from before your move.
        const tookOn = readonlyCapture(p) ? p.uci.slice(2, 4) : undefined;
        const replyIdea = r1 ? moveIdea(p.fenAfter, x.replyUci, me, { phase: x.phase, forcing: true, recaptureOn: tookOn, gainFrom: p.fenBefore }) : undefined;
        // Without a concrete idea, say what the move did to the balance from where you stood.
        const plain = x.winBefore >= 60 ? 'This lets your advantage slip.' : x.winBefore <= 40 ? 'This makes a difficult position worse.' : 'Gives your opponent the better game.';
        notes.push(replyIdea ? `After this, ${r1!.san} ${replyIdea}.` : plain);
        if (best) {
          const idea = moveIdea(p.fenBefore, x.bestUci, me, { phase: x.phase });
          notes.push(idea ? `${best} was better: it ${idea}.` : `${best} was better.`);
        }
      }
    }
  }

  return { motifs, explanation: notes.join(' ') };
}

export function timeMotifs(p: ParsedPly, parsed: ParsedGame, medianSpent: number, cls: Classification): Motif[] {
  const tc = parsed.timeControl;
  if (!tc || p.timeSpent === undefined) return [];
  const out: Motif[] = [];
  const clockBefore = (p.clock ?? 0) + p.timeSpent - tc.increment;
  const isError = cls === 'mistake' || cls === 'blunder' || cls === 'miss';
  if (clockBefore <= Math.max(0.1 * tc.base, 10)) out.push('time_trouble');
  // Rushed: fast for the time control, and faster than your own pace in this game (a move that took
  // longer than you usually take wasn't rushed, however quick it looks on the clock).
  else if (isError && p.timeSpent <= Math.max(1.5, 0.01 * tc.base) && (p.timeSpent <= 1.5 || p.timeSpent < medianSpent) && tc.base >= 180 && p.ply >= 16)
    out.push('rushed');
  if (p.timeSpent >= Math.max(3 * medianSpent, 0.1 * tc.base) && p.timeSpent >= 10) out.push('long_think');
  return out;
}

function timeExplanation(p: ParsedPly, motifs: Motif[], cls: Classification): string {
  const isError = cls === 'mistake' || cls === 'blunder' || cls === 'miss';
  if (!isError) return '';
  if (motifs.includes('long_think')) return `You spent ${formatDuration(p.timeSpent)} here and still went wrong.`;
  if (motifs.includes('rushed')) return `Played in ${formatDuration(p.timeSpent)}: slow down in sharp positions.`;
  if (motifs.includes('time_trouble')) return `You were low on time (${formatDuration((p.clock ?? 0) + (p.timeSpent ?? 0))} left).`;
  return '';
}

function defaultExplanation(cls: Classification, bestSan?: string, idea?: string): string {
  switch (cls) {
    case 'brilliant':
      return 'A strong sacrifice!';
    case 'great':
      return idea ? `The only good move here: it ${idea}.` : 'The only good move here.';
    case 'best':
      return 'The best move.';
    case 'book':
      return 'An opening book move.';
    case 'forced':
      return 'The only legal move.';
    case 'excellent':
    case 'good':
      return bestSan ? `Fine. The engine slightly preferred ${bestSan}.` : '';
    default:
      return bestSan ? `Better was ${bestSan}${idea ? `, which ${idea}` : ''}.` : '';
  }
}

function median(xs: number[]): number {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/**
 * Rebuilds an analysis made with an older ANALYSIS_MODEL from what it stored, without the engine.
 * Each position's best line is stored with the move played from it, and the reply line after a move
 * is the next move's best line. Analyses from before `secondScore` was stored can't re-check Great
 * moves, so a Great move that is still the best move stays Great.
 */
export function rebuildAnalysis(old: GameAnalysis, parsed: ParsedGame): GameAnalysis {
  const n = parsed.plies.length;
  if (old.moves.length !== n) throw new Error('stored analysis does not match the game');
  const evals: PositionEval[] = [];
  for (let i = 0; i <= n; i++) {
    const m = old.moves[i];
    const fen = i < n ? parsed.plies[i].fenBefore : parsed.plies[n - 1]?.fenAfter ?? parsed.startFen;
    const lines = m ? [{ score: m.evalBefore, pv: m.bestLineUci }] : [{ score: old.evals[n], pv: [] }];
    if (m?.secondScore) lines.push({ score: m.secondScore, pv: [] });
    evals.push({ fen, depth: m?.bestDepth ?? old.depth, lines });
  }
  const next = buildAnalysis(old.gameId, parsed, evals, old.depth);
  next.createdAt = old.createdAt;
  if (old.checked) next.checked = true;
  next.moves.forEach((m, i) => {
    const was = old.moves[i];
    if (was.classification === 'great' && !was.secondScore && m.classification === 'best') {
      m.classification = 'great';
      m.explanation = was.explanation;
    }
  });
  return next;
}
