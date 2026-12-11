import type { SkillArea } from './insights/skills';
export type Color = 'w' | 'b';
export type TimeClass = 'bullet' | 'blitz' | 'rapid' | 'daily' | 'classical' | 'unknown';
export type UserResult = 'win' | 'loss' | 'draw';

/** A game as stored locally. Summary fields are denormalised so lists render without parsing PGN. */
export interface StoredGame {
  id: string;
  source: 'chesscom' | 'pgn';
  url?: string;
  white: string;
  black: string;
  whiteElo?: number;
  blackElo?: number;
  /** Which side the app user played, if known. */
  userColor: Color | null;
  result: string;
  userResult: UserResult | null;
  /** Human readable termination, e.g. "felix won on time". */
  termination: string;
  /** How the game ended from chess.com's result codes (timeout, resigned, checkmated, ...). */
  endReason: string;
  endTime: number;
  timeClass: TimeClass;
  timeControl: string;
  rated: boolean;
  eco?: string;
  openingName?: string;
  plyCount: number;
  analysisStatus: 'pending' | 'done' | 'error';
  analysisDepth?: number;
  /** The user's accuracy once analysed. */
  userAccuracy?: number;
  opponentAccuracy?: number;
  /** Your biggest advantage during the game, in centipawns from your side (see games/thrown.ts). */
  peakEval?: number;
  /** chess.com's own accuracy, present once someone has run Game Review on chess.com. */
  chesscomAccuracy?: { w: number; b: number };
  addedAt: number;
  /** When the user last opened this game's review (for "new games to review"). */
  reviewedAt?: number;
}

/** Engine score from White's point of view. `over` is a finished game: 1 white won, -1 black won, 0 draw. */
export type Score =
  | { kind: 'cp'; v: number }
  | { kind: 'mate'; v: number }
  | { kind: 'over'; v: 1 | 0 | -1 };

export type Classification =
  | 'brilliant'
  | 'great'
  | 'best'
  | 'excellent'
  | 'good'
  | 'book'
  | 'forced'
  | 'inaccuracy'
  | 'mistake'
  | 'miss'
  | 'blunder';

export type Phase = 'opening' | 'middlegame' | 'endgame';

export type Motif =
  | 'hung_piece'
  | 'allowed_mate'
  | 'back_rank'
  | 'allowed_fork'
  | 'allowed_tactic'
  | 'missed_mate'
  | 'missed_win'
  | 'ignored_threat'
  | 'threw_advantage'
  | 'king_safety'
  | 'positional'
  | 'time_trouble'
  | 'rushed'
  | 'long_think';

/**
 * A game as built from a PGN, before storing. The PGN itself lives in a separate table
 * (see db/schema.ts) so that lists of games stay small and fast to load.
 */
export type NewGame = StoredGame & { pgn: string };

export interface EngineLine {
  score: Score;
  pv: string[]; // uci moves
}

export interface PositionEval {
  fen: string;
  depth: number;
  lines: EngineLine[]; // best first; up to 2
  /** The move the engine chose. Usually lines[0]'s first move, but not when its strength is limited. */
  bestMove?: string;
}

export interface MoveAnalysis {
  ply: number;
  moveNumber: number;
  color: Color;
  san: string;
  uci: string;
  fenBefore: string;
  fenAfter: string;
  evalBefore: Score;
  evalAfter: Score;
  bestUci?: string;
  bestSan?: string;
  /** Best line from the position before the move, in SAN. */
  bestLineSan: string[];
  bestLineUci: string[];
  /** How deep the search behind the best move went, when that isn't the analysis depth. */
  bestDepth?: number;
  /** Score of the engine's second choice before the move, kept so analyses can be rebuilt offline. */
  secondScore?: Score;
  /** Opponent's best reply line after the move, in SAN. */
  replyLineSan: string[];
  /** Win % (0-100) from the mover's point of view. */
  winBefore: number;
  winAfter: number;
  winLoss: number;
  accuracy: number;
  classification: Classification;
  motifs: Motif[];
  explanation: string;
  phase: Phase;
  isBook: boolean;
  clock?: number;
  timeSpent?: number;
}

export interface GameAnalysis {
  gameId: string;
  /** ANALYSIS_MODEL this was built with; older analyses are rebuilt from their stored evals. */
  model?: number;
  depth: number;
  createdAt: number;
  moves: MoveAnalysis[];
  /** No search behind it was cut off by the phone, or the ones that matter were redone (recheck.ts). */
  checked?: boolean;
  accuracy: { w: number; b: number };
  /** Accuracy per phase for each side, undefined if the phase had no moves. */
  phaseAccuracy: Record<Color, Partial<Record<Phase, number>>>;
  /** White-POV evals for every position including the start. */
  evals: Score[];
}

export interface Puzzle {
  /** positionKey + '|' + played uci, so the same repeated error collapses into one puzzle. */
  id: string;
  fen: string;
  gameIds: string[];
  plies: number[];
  playedUci: string;
  playedSan: string;
  /** Why the game move was wrong (from the analysis). */
  explanation?: string;
  solutionUci: string[];
  classification: Classification;
  motifs: Motif[];
  phase: Phase;
  opening?: string;
  winLoss: number;
  /** Mover's win % with the best move, used to accept equally good alternatives. */
  bestWin: number;
  occurrences: number;
  createdAt: number;
  // SM-2 scheduling
  due: number;
  interval: number; // days
  ease: number;
  reps: number;
  lapses: number;
  lastResult?: 'solved' | 'failed';
  /** Set for puzzles from the Lichess database (focus drills), which come from no game of yours. */
  lichess?: LichessInfo;
  /** What was at stake (see stakeOf); missing on puzzles made before it existed, until backfilled. */
  stake?: PuzzleStake;
  /** When the (latest) game it comes from was played, so recent games can come first. */
  playedAt?: number;
  /** When it was last done, for today's plan. */
  seenAt?: number;
  /** The solutionFor version its solution was built with (see SOLUTION_VERSION). */
  solutionV?: number;
  /** How many earlier games (in the 60 days before) had a mistake of the same kind (see repeats.ts). */
  repeats?: number;
  /** When it was done. Puzzles are done once and never repeated (see srs.ts). */
  doneAt?: number;
}

export interface PuzzleStake {
  /**
   * Material the best line gains over your move's line, in pawns (a piece is 3): what you won by
   * finding it, or lost by missing it. Never below 0.
   */
  material: number;
  /** A mate was there for you, or your move allowed one. */
  mate?: 'missed' | 'allowed';
}

export interface LichessInfo {
  id: string;
  rating: number;
  themes: string[];
  area: SkillArea;
  /** The opponent's move that led to the puzzle position. */
  lastMove: string;
  /** When it was last played, so puzzles done today still count towards today's drill. */
  seenAt?: number;
}

/** A Lichess puzzle as stored, indexed by the skill area it trains. */
export type ExtPuzzle = Puzzle & { area: SkillArea };

export interface Settings {
  username: string;
  depth: number;
  autoAnalyze: boolean;
  /** How many of the most recent games the background queue analyses automatically. */
  autoAnalyzeLimit: number;
  /** Months of history to import on the first sync (0 = everything). */
  historyMonths: number;
  theme: 'system' | 'light' | 'dark';
  /** How many engine workers analyse in parallel (see workerCount). */
  analysisSpeed: 'light' | 'balanced' | 'max';
  /** Move to the next puzzle automatically after solving one. */
  autoNextPuzzle: boolean;
  sounds: boolean;
  boardTheme: BoardTheme;
  /** Piece artwork: the board library's own, or one of the open-licence sets in public/pieces. */
  pieceSet: PieceSet;
  showCoordinates: boolean;
  /** Fetch new games from chess.com automatically (on open and every 10 minutes). */
  autoSync: boolean;
  /** The background analysis was paused by the user (kept across restarts). */
  analysisPaused: boolean;
  /** Length of the daily Today plan, in minutes. */
  sessionMinutes: 10 | 15 | 25;
  /** Engine display, shared by every review and puzzle: the eval bar beside the board. */
  showEvalBar: boolean;
  /** Engine display: best-move arrows and the engine's top lines. */
  showSuggestions: boolean;
  /** Game review: show the best move (arrow and coach text) for each move, or hide it to look for it yourself. */
  showBestMoves: boolean;
  /** Include small positional puzzles (no material or mate at stake) in daily practice. */
  smallPuzzles: boolean;
  /** "Play from here": how strong the engine opponent is. */
  playLevel: PlayLevel;
}

export type PlayLevel = 'club' | 'strong' | 'full';

export type BoardTheme = 'green' | 'brown' | 'blue' | 'gray';
export type PieceSet = 'classic' | 'merida' | 'chessnut';

export const DEFAULT_SETTINGS: Settings = {
  username: '',
  depth: 14,
  autoAnalyze: true,
  autoAnalyzeLimit: 150,
  historyMonths: 6,
  theme: 'dark',
  analysisSpeed: 'balanced',
  autoNextPuzzle: false,
  sounds: true,
  boardTheme: 'green',
  pieceSet: 'classic',
  showCoordinates: true,
  sessionMinutes: 15,
  autoSync: true,
  analysisPaused: false,
  showEvalBar: true,
  showSuggestions: true,
  showBestMoves: true,
  smallPuzzles: false,
  playLevel: 'club',
};
