import { peakAdvantage } from '../games/thrown';
import { db, getSettings, saveSettings } from '../../db/schema';
import { buildAnalysis } from '../analysis/analyzeGame';
import { RecheckList, recheckGame } from '../analysis/recheck';
import { legalMoveCount, terminalScore } from '../analysis/board';
import { buildSummary } from '../insights/summary';
import { ensureOpenings, isBookPosition } from '../openings/eco';
import { parsePgn } from '../pgn/parse';
import { upsertPuzzlesFromAnalysis } from '../training/puzzles';
import type { PositionEval, Settings, StoredGame } from '../types';
import { Engine } from './engine';
import { isMobile } from '../device';

export interface QueueStatus {
  running: boolean;
  paused: boolean;
  /** Games being analysed right now, with 0-1 progress. */
  active: Record<string, number>;
  pending: number;
  workers: number;
  /** Rolling average engine time per game, in seconds (per worker; waiting not counted). */
  avgSeconds?: number;
  /** Estimated seconds until the queue is empty. */
  etaSeconds?: number;
  /** Estimated seconds left for each game being analysed (once there is enough to go on). */
  activeEta?: Record<string, number>;
  error?: string;
}

type Listener = (s: QueueStatus) => void;

/** The longest a game position is searched, in ms. */
const MOVETIME = 4000;

/**
 * Engine workers for each speed setting. Each worker is a single-threaded Stockfish on its own core.
 * Phones get at most two, since several engines at once make them hot and the UI laggy.
 */
/** Choices for "keep your latest N games analysed" (100000 = all), shared by Settings and the sync sheet. */
export const ANALYSE_LIMITS = [50, 100, 150, 300, 100000];
export const limitLabel = (n: number) => (n >= 100000 ? 'All' : String(n));

/** Speed choices worth showing on this device (on phones Light and Balanced both use one engine). */
export function speedChoices(): Settings['analysisSpeed'][] {
  return workerCount('balanced') === workerCount('light') ? ['light', 'max'] : ['light', 'balanced', 'max'];
}

/** The choice to show as selected: on phones "balanced" is the same as "light", which is shown instead. */
export function shownSpeed(speed: Settings['analysisSpeed']): Settings['analysisSpeed'] {
  return speedChoices().includes(speed) ? speed : 'light';
}

export function workerCount(speed: Settings['analysisSpeed']): number {
  const cores = typeof navigator !== 'undefined' ? navigator.hardwareConcurrency || 2 : 2;
  if (speed === 'light') return 1;
  if (isMobile()) return speed === 'max' ? 2 : 1;
  if (speed === 'max') return Math.max(1, cores - 1);
  return Math.max(1, Math.min(3, cores - 2));
}

/**
 * Background analysis queue. A pool of engine workers analyses pending games newest first;
 * games the user asks for jump the line. The review page's live engine is a separate instance.
 */
class AnalysisQueue {
  private engines: Engine[] = [];
  private status: QueueStatus = { running: false, paused: false, active: {}, pending: 0, workers: 1 };
  private listeners = new Set<Listener>();
  private priority: string[] = [];
  private pauseLoaded = false;
  private claimed = new Set<string>();
  private loops = 0;
  private depthOverride = new Map<string, number>();
  private durations: number[] = [];
  /** The status last sent to listeners. Progress ticks are batched, so this lags `status` slightly. */
  private published: QueueStatus = this.status;
  private emitTimer?: ReturnType<typeof setTimeout>;
  private interactive = 0;
  private yieldWaiters: (() => void)[] = [];
  /** Games saved by earlier versions, whose best moves are checked once when there's nothing else to do. */
  private rechecks = new RecheckList();
  private rechecking = false;
  /** When the app last went to the background. */
  private hiddenAt = -1;
  /** The game the user is waiting for, shared by every worker (positions are handed out one by one). */
  private urgent?: Job;

  /** For useSyncExternalStore: `subscribe` returns an unsubscribe function, `getSnapshot` the published status. */
  subscribe = (fn: Listener) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };

  getSnapshot = () => this.published;

  private emit() {
    clearTimeout(this.emitTimer);
    this.emitTimer = undefined;
    this.published = this.status;
    for (const l of this.listeners) l(this.published);
  }

  /**
   * Updates the status. Structural changes (start/stop, pause, counts) are sent right away;
   * progress ticks are batched to at most one update every 400 ms, which keeps pages from
   * re-rendering many times a second while games are analysed.
   */
  private set(patch: Partial<QueueStatus>, urgent = true) {
    this.status = { ...this.status, ...patch };
    const avg = this.durations.length ? this.durations.reduce((a, b) => a + b, 0) / this.durations.length : undefined;
    this.status.avgSeconds = avg;
    this.status.etaSeconds = queueEta(this.durations, this.status.pending, this.status.workers);
    if (urgent) this.emit();
    else this.emitTimer ??= setTimeout(() => this.emit(), 400);
  }

  private setProgress(gameId: string, p: number | undefined, eta?: number) {
    const active = { ...this.status.active };
    const activeEta = { ...this.status.activeEta };
    const started = !(gameId in active);
    if (p === undefined) delete active[gameId];
    else active[gameId] = p;
    if (eta === undefined) delete activeEta[gameId];
    else activeEta[gameId] = eta;
    this.set({ active, activeEta, running: Object.keys(active).length > 0 }, started || p === undefined);
  }

  /**
   * Interactive engine use (exploring, puzzles) registers here. On phones the background analysis
   * waits while it's active, and while the app is in the background, so the device stays responsive
   * and doesn't drain the battery.
   */
  setInteractive(on: boolean) {
    this.interactive = Math.max(0, this.interactive + (on ? 1 : -1));
    this.wakeIfFree();
  }

  /** The app went to the background, where phones freeze it. */
  wentHidden() {
    this.hiddenAt = performance.now();
  }

  /** The user is looking at this analysed game (or a puzzle from it): if it's still to be checked, do it now. */
  checkSoon(gameId: string) {
    this.rechecks.want(gameId);
  }

  /** Stored analyses were replaced or rebuilt: look for ones still to check. */
  recheckStored() {
    this.rechecks.reset();
    // (No engines outside the browser, as in unit tests.)
    if (typeof Worker !== 'undefined') void this.kick();
  }

  /** Checks the best moves of one stored game; false when there is none left to do. */
  private async recheckNext(idx: number): Promise<boolean> {
    if (this.rechecking) return false;
    this.rechecking = true;
    let id: string | undefined;
    try {
      id = await this.rechecks.next();
      if (!id) return false;
      let engine: Engine | undefined;
      const done = await recheckGame(id, async (fen, opts) => {
        // Only now: no engine is started for games already checked.
        if (!engine) {
          engine = this.getEngine(idx);
          engine.newGame();
        }
        await this.yieldPoint();
        // Analysing a game, or a pause, comes first; this one is picked up again later.
        if (this.status.paused) throw new Error('paused');
        if (this.priority.some((x) => !this.claimed.has(x))) throw new Error('preempted');
        return this.search(engine, fen, { ...opts, movetime: MOVETIME });
      });
      if (done === 'later') this.rechecks.postpone();
    } catch (e) {
      if (id && ['paused', 'preempted'].includes((e as Error).message)) this.rechecks.giveBack(id);
      else console.error('could not check best moves', id, e);
    } finally {
      this.rechecking = false;
    }
    return true;
  }

  /** While the live engine searches (any device), and on phones while the app is in the background. */
  private shouldYield() {
    return this.interactive > 0 || (isMobile() && typeof document !== 'undefined' && document.hidden);
  }

  /** Resumes waiting workers if nothing requires them to yield any more. */
  wakeIfFree() {
    if (this.shouldYield()) return;
    const waiters = this.yieldWaiters;
    this.yieldWaiters = [];
    for (const w of waiters) w();
  }

  private yieldPoint(): Promise<void> {
    if (!this.shouldYield()) return Promise.resolve();
    return new Promise((resolve) => this.yieldWaiters.push(resolve));
  }

  /** Pauses background analysis until resumed, also across restarts. */
  pause() {
    this.pauseLoaded = true;
    this.set({ paused: true });
    void saveSettings({ analysisPaused: true });
  }

  resume() {
    this.pauseLoaded = true;
    this.set({ paused: false });
    void saveSettings({ analysisPaused: false }).then(() => this.kick());
  }

  dispose() {
    this.priority = [];
    this.set({ paused: true });
    for (const e of this.engines) e.terminate();
    this.engines = [];
  }

  /** Puts a game at the front of the queue (e.g. when the user opens it). */
  prioritize(gameId: string) {
    this.priority = [gameId, ...this.priority.filter((id) => id !== gameId)];
    // The user is waiting: extra engines (up to the Max setting) help with this game only.
    void this.kick(true);
  }

  async refreshCount() {
    const settings = await getSettings();
    // The saved pause state only seeds the queue once (at start). After that the queue is the
    // authority: re-reading it here raced with pause()/resume(), whose save may not have landed yet,
    // and could flip a fresh "Pause" straight back.
    if (!this.pauseLoaded) {
      this.pauseLoaded = true;
      if (settings.analysisPaused !== this.status.paused) this.set({ paused: settings.analysisPaused });
    }
    const pending = await this.pendingGames(settings.autoAnalyze ? settings.autoAnalyzeLimit : 0);
    this.set({ pending: pending.length + this.priority.filter((id) => !pending.some((g) => g.id === id)).length });
  }

  private async pendingGames(limit: number): Promise<StoredGame[]> {
    if (!limit) return [];
    const recent = await db.games.orderBy('endTime').reverse().limit(limit).toArray();
    return recent.filter((g) => g.analysisStatus === 'pending' && g.userColor !== null);
  }

  /** Picks the next game nobody is working on: user requests first, then the newest pending game. */
  private async claimNext(settings: Settings): Promise<StoredGame | undefined> {
    for (const id of [...this.priority]) {
      if (this.claimed.has(id)) continue;
      const g = await db.games.get(id);
      if (!g || g.analysisStatus === 'done') {
        this.priority = this.priority.filter((x) => x !== id);
        continue;
      }
      this.claimed.add(id);
      return g;
    }
    if (this.status.paused) return undefined;
    const pending = await this.pendingGames(settings.autoAnalyze ? settings.autoAnalyzeLimit : 0);
    this.set({ pending: pending.length });
    const g = pending.find((x) => !this.claimed.has(x.id));
    if (g) this.claimed.add(g.id);
    return g;
  }

  /** Starts worker loops up to the configured pool size. Safe to call repeatedly. */
  async kick(helpers = false) {
    const settings = await getSettings();
    const n = workerCount(settings.analysisSpeed);
    this.set({ workers: n });
    const target = helpers ? Math.max(n, workerCount('max')) : n;
    while (this.loops < target) {
      const idx = this.loops++;
      void this.workerLoop(idx);
    }
  }

  private async workerLoop(idx: number) {
    let waited = 0;
    try {
      for (;;) {
        const settings = await getSettings();
        // Shrink the pool if the speed setting was lowered.
        // Help with the game the user is waiting for before taking anything else.
        const help = this.urgent;
        if (help && help.next < help.total) {
          await this.work(help, this.getEngine(idx)).catch(() => {});
          continue;
        }
        // Engines beyond the speed setting only help with an opened game: they wait for it to start
        // (it may still be loading), then stop.
        if (idx >= workerCount(settings.analysisSpeed)) {
          if (this.priority.length && waited++ < 40) {
            await new Promise((r) => setTimeout(r, 250));
            continue;
          }
          break;
        }
        const game = await this.claimNext(settings);
        if (!game) {
          if (!this.status.paused && (await this.recheckNext(idx))) continue;
          break;
        }
        try {
          const depth = this.depthOverride.get(game.id) ?? settings.depth;
          this.depthOverride.delete(game.id);
          const busy = await this.analyzeGame(game, depth, idx);
          this.durations = [...this.durations.slice(-9), busy];
        } catch (e) {
          // A game the user opened took this worker; this one stays pending and is picked up again later.
          if ((e as Error).message !== 'paused' && (e as Error).message !== 'preempted') {
            console.error('analysis failed', game.id, e);
            await db.games.update(game.id, { analysisStatus: 'error' });
            this.set({ error: (e as Error).message });
          }
        } finally {
          this.claimed.delete(game.id);
          this.priority = this.priority.filter((id) => id !== game.id);
          this.setProgress(game.id, undefined);
        }
        if (this.status.paused && !this.priority.length) break;
      }
    } finally {
      this.loops--;
      if (this.loops === 0) void this.refreshCount();
    }
  }

  private getEngine(idx: number) {
    if (!this.engines[idx]) this.engines[idx] = new Engine(isMobile() ? 16 : 32);
    return this.engines[idx];
  }

  /** Analyses one game and saves it. Returns the engine time it took, in seconds (see Job.busy). */
  async analyzeGame(game: StoredGame, depth: number, workerIdx = 0): Promise<number> {
    await ensureOpenings();
    const pgn = (await db.pgns.get(game.id))?.pgn;
    if (!pgn) throw new Error('This game has no moves stored.');
    const parsed = parsePgn(pgn);
    const engine = this.getEngine(workerIdx);
    engine.newGame();
    this.setProgress(game.id, 0);
    const fens = [parsed.startFen, ...parsed.plies.map((p) => p.fenAfter)];
    // What each position needs, decided up front. The move played from a book position is
    // classified "book" and a forced move "forced" regardless of the engine, so a shallow
    // single-line search is enough for those.
    let inBook = true;
    const searches = fens.map((fen, i) => {
      if (terminalScore(fen)) return undefined;
      const next = parsed.plies[i];
      inBook = inBook && !!next && isBookPosition(next.fenAfter);
      const cheap = inBook || legalMoveCount(fen) === 1;
      return cheap ? { depth: Math.min(10, depth), multiPv: 1 } : { depth, multiPv: 2, movetime: MOVETIME };
    });
    let finish!: () => void;
    const job: Job = { gameId: game.id, fens, searches, evals: [], next: 0, filled: 0, total: fens.length, busy: 0, workers: 0, done: new Promise((r) => (finish = r)), finish: () => finish(), retry: [] };
    // The game the user opened: every worker helps (the others pause their games for it).
    const shared = this.priority.includes(game.id) && workerCount('max') > 1;
    if (shared) this.urgent = job;
    try {
      await this.work(job, engine);
      // Helpers may still be on their last positions; pick up any a helper had to give back.
      while (job.filled < job.total) {
        if (job.retry.length) await this.work(job, engine);
        else await Promise.race([job.done, new Promise((r) => setTimeout(r, 250))]);
      }
    } finally {
      if (this.urgent === job) this.urgent = undefined;
    }
    const evals = job.evals as PositionEval[];
    const analysis = { ...buildAnalysis(game.id, parsed, evals, depth), checked: true };
    const userColor = game.userColor ?? 'w';
    await db.transaction('rw', [db.analyses, db.summaries, db.games, db.puzzles], async () => {
      await db.analyses.put(analysis);
      if (game.userColor) await db.summaries.put(buildSummary(analysis, game.userColor));
      await db.games.update(game.id, {
        analysisStatus: 'done',
        analysisDepth: depth,
        userAccuracy: analysis.accuracy[userColor],
        opponentAccuracy: analysis.accuracy[userColor === 'w' ? 'b' : 'w'],
        peakEval: game.userColor ? peakAdvantage(analysis, game.userColor) : undefined,
      });
      if (game.userColor) await upsertPuzzlesFromAnalysis(game, analysis);
    });
    return job.busy / 1000;
  }

  /**
   * Analyses positions of `job` until none are left to hand out. Several workers can work on the
   * same job at once (the game the user is waiting for); each takes the next position in turn.
   */
  private async work(job: Job, engine: Engine) {
    job.workers++;
    try {
      await this.workOn(job, engine);
    } finally {
      job.workers--;
    }
  }

  private async workOn(job: Job, engine: Engine) {
    while (job.retry.length || job.next < job.total) {
      const mine = this.priority.includes(job.gameId);
      // Opened while it was already being analysed in the background: share it from here on.
      if (mine && !this.urgent && workerCount('max') > 1) {
        this.urgent = job;
        void this.kick(true);
      }
      if (!mine) {
        if (this.status.paused) throw new Error('paused');
        if (this.shouldMakeWay(job.gameId, job.filled / job.total)) throw new Error('preempted');
      }
      await this.yieldPoint();
      const i = job.retry.length ? job.retry.shift()! : job.next++;
      const t = performance.now();
      try {
        const over = terminalScore(job.fens[i]);
        job.evals[i] = over ? { fen: job.fens[i], depth: 0, lines: [{ score: over, pv: [] }] } : await this.search(engine, job.fens[i], job.searches[i]!);
      } catch (e) {
        // Someone else picks this position up.
        job.retry.push(i);
        throw e;
      }
      job.filled++;
      job.busy += searchTime(performance.now() - t);
      const eta = job.filled >= 6 ? gameEta(job) : undefined;
      this.setProgress(job.gameId, job.filled / job.total, eta);
      if (job.filled === job.total) job.finish();
    }
  }

  /**
   * One position's search, done again if the phone froze the app part-way through it. Always with
   * the time limit: a few positions make the search tree explode (one took 16 minutes to reach
   * depth 14 on a laptop), and the limit is what keeps those from holding up everything.
   */
  private async search(engine: Engine, fen: string, opts: Search): Promise<PositionEval> {
    for (let tries = 1; ; tries++) {
      const t = performance.now();
      const result = await engine.analyze(fen, opts);
      if (tries === 4 || !wasInterrupted(result, opts, performance.now() - t, this.hiddenAt >= t)) return result;
      await this.yieldPoint();
    }
  }

  /**
   * A background game makes way when the user is waiting for a game nobody has started (every
   * worker is busy), or for help with the game they opened, unless it is nearly done anyway.
   */
  private shouldMakeWay(gameId: string, progress: number): boolean {
    if (progress > 0.75 || this.priority.includes(gameId)) return false;
    if (this.urgent && this.urgent.gameId !== gameId && this.urgent.next < this.urgent.total) return true;
    if (this.claimed.size < (this.status.workers || 1)) return false; // a free worker will take it
    return this.priority.some((id) => !this.claimed.has(id));
  }

  /** Marks a game for re-analysis at a new depth and puts it first in line. */
  async reanalyze(gameId: string, depth: number) {
    await db.games.update(gameId, { analysisStatus: 'pending' });
    const settings = await getSettings();
    if (depth !== settings.depth) this.depthOverride.set(gameId, depth);
    this.prioritize(gameId);
  }
}

interface Search {
  depth: number;
  multiPv: number;
  movetime?: number;
}

/** One game's analysis: positions are handed out one by one, so several workers can share it. */
interface Job {
  gameId: string;
  fens: string[];
  searches: (Search | undefined)[];
  evals: (PositionEval | undefined)[];
  /** Next position to hand out. */
  next: number;
  filled: number;
  total: number;
  /**
   * Engine time spent on this game's positions so far, in ms (summed over workers). Time spent
   * waiting (the live engine is searching, the app is in the background) doesn't count, so the
   * "time left" estimates built on it don't grow while analysis waits.
   */
  busy: number;
  /** Workers on this game right now. */
  workers: number;
  done: Promise<void>;
  finish: () => void;
  /** Positions a worker gave up on (it was stopped), for another to take. */
  retry: number[];
}

/**
 * The time one position's search counts for. A search is capped at 4 s (MOVETIME), so anything
 * much longer is the app having been frozen in the background mid-search (phones do that); that
 * time isn't analysis.
 */
export function searchTime(ms: number): number {
  return Math.min(ms, MOVETIME + 1000);
}

/**
 * Whether a search was cut off by the app being frozen rather than finished. The 4 s cap is clock
 * time, so it runs on while the app is frozen: on waking, the engine stops at once and answers with
 * whatever it had, sometimes after a few milliseconds of thinking. That isn't a best move to save.
 * A short freeze fits inside the cap, so a search during which the app was `hidden` counts too.
 */
export function wasInterrupted(result: Pick<PositionEval, 'depth' | 'lines'>, opts: Search, ms: number, hidden = false): boolean {
  return !!opts.movetime && (hidden || ms > opts.movetime + 1000) && result.depth < opts.depth && result.lines[0]?.score.kind !== 'mate';
}

/** Seconds left for a game being analysed: its remaining positions at its pace so far, shared by the workers on it. */
export function gameEta(job: Pick<Job, 'busy' | 'filled' | 'total' | 'workers'>): number {
  return ((job.total - job.filled) * job.busy) / job.filled / 1000 / Math.max(1, job.workers);
}

/** Seconds until the queue is empty: the average engine time per game, shared by the workers. */
export function queueEta(durations: number[], pending: number, workers: number): number | undefined {
  // One game is too few to estimate from.
  if (durations.length < 2) return undefined;
  return ((durations.reduce((a, b) => a + b, 0) / durations.length) * pending) / Math.max(1, workers);
}

export const analysisQueue = new AnalysisQueue();

if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) analysisQueue.wentHidden();
    else analysisQueue.wakeIfFree();
  });
}

// During development, hot-reloading this module must not leave the old queue running.
import.meta.hot?.dispose(() => analysisQueue.dispose());
