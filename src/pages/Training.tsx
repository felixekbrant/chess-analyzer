import { backTo } from '../lib/backLink';
import { createPortal } from 'react-dom';
import { isThrown } from '../lib/games/thrown';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import { Chess } from 'chess.js';
import { db } from '../db/schema';
import { evaluateOnce, useLiveEngine, useWarmEngine } from '../hooks/useLiveEngine';
import { EngineControls } from '../components/EngineControls';
import { EngineLines } from '../components/EngineLines';
import { EngineShortcuts } from '../components/EngineShortcuts';
import { playMove, stepBack, stepForward, stepKey, toEnd, toStart, type MoveSteps } from '../lib/moveSteps';
import { EvalBar } from '../components/EvalBar';
import { usePgn, useSettings } from '../hooks/useStores';
import { useStableCallback } from '../hooks/useStableCallback';
import { retire, type Grade } from '../lib/training/srs';
import { asGoodAs, betterLine, saveBetterLine } from '../lib/analysis/refine';
import { PIECE_NAME, playUci, uciToSan } from '../lib/analysis/board';
import { explainLine } from '../lib/analysis/lines';
import { LineViewer } from '../components/LineViewer';
import { parsePgn } from '../lib/pgn/parse';
import { MOTIF_LABEL } from '../lib/insights/compute';
import { feel, feelTone, WRONG_TINT } from '../lib/feedback';
import { toast } from '../lib/toast';
import { analysisQueue } from '../lib/engine/queue';
import type { Color, Motif, Phase, Puzzle } from '../lib/types';
import { SKILL_AREAS, SKILL_META, type SkillArea } from '../lib/insights/skills';
import type { FocusStore } from '../lib/training/focus';
import {
  FOCUS_KEY,
  PROGRESS_KEY,
  SESSION_TARGETS,
  addProgress,
  drillCount,
  drillPuzzles,
  progressFor,
  puzzleArea,
  type SessionMinutes,
  type TodayProgress,
} from '../lib/training/today';
import { Board } from '../components/Board';
import { BoardScreen, BoardStage, HEADER_QUERY, useMedia } from '../components/BoardScreen';
import { ActionButton, CoachBubble, PlayerStrip } from './review/parts';
import { ClassificationBadge } from '../components/ClassificationBadge';
import { Icon } from '../components/Icon';
import { BrandMark } from '../components/BrandMark';
import { Sheet } from '../components/Sheet';
import { KeyboardShortcuts, PUZZLE_SHORTCUTS, ShortcutsButton, useShortcutsKey } from '../components/KeyboardShortcuts';
import { hintText, threatOf } from '../lib/training/hint';
import { isSmall, puzzlePriority, stakeLabel } from '../lib/training/puzzles';
import { logPuzzleTry } from '../lib/training/puzzleLog';
import { keyMotif, kindText } from '../lib/training/repeats';
import { playHref } from '../lib/play/playouts';
import { EMPTY_FENS, EmptyState, Section } from '../components/ui';
import { relativeDay } from '../lib/format';

type State = 'solving' | 'checking' | 'wrong' | 'solved' | 'revealed';

/** Positional/time-only puzzles have quiet answers; concrete tactics are shown first. */
const QUIET: Motif[] = ['positional', 'threw_advantage', 'time_trouble', 'rushed', 'long_think'];

/**
 * Where you were, kept while the app stays open: opening a puzzle's game and coming back carries on
 * with the same puzzle, in the same state (solved, hints used, line open), and the same session.
 */
const RESUME_MS = 30 * 60_000;
let pageMemo: { search: string; at: number; skipped: string[]; session: { solved: number; failed: number; streak: number; best: number; clean?: number }; pinned?: string; idea?: string } | null = null;
interface PuzzleMemo {
  id: string;
  at: number;
  fen: string;
  step: number;
  state: State;
  mistakes: number;
  hintLevel: number;
  lastMove?: { from: string; to: string };
  marker?: { square: string; kind: 'correct' | 'wrong' };
  note: string;
  peeked: boolean;
  lineView: { kind: 'best' | 'refute'; index: number } | null;
  startedAt: number;
  foundSan?: string;
}
let puzzleMemo: PuzzleMemo | null = null;

export default function Training() {
  const [params, setParams] = useSearchParams();
  const motif = params.get('motif') as Motif | null;
  const phase = params.get('phase') as Phase | null;
  const opening = params.get('opening');
  const repeated = params.get('repeated') === '1';
  const thrownOnly = params.get('thrown') === '1';
  const smallOnly = params.get('small') === '1';
  const threatOnly = params.get('threat') === '1';
  // A set of games, e.g. "Puzzles from these losses".
  const gamesParam = params.get('games');
  const fromGames = useMemo(() => (gamesParam ? new Set(gamesParam.split(',')) : null), [gamesParam]);
  // One game's puzzles (from Home), rather than those of your last losses.
  const oneGame = params.get('from') === 'game';
  const area = params.get('area') as SkillArea | null;
  const inSession = params.get('session') === 'today';
  const [memo] = useState(() => (pageMemo && pageMemo.search === params.toString() && Date.now() - pageMemo.at < RESUME_MS ? pageMemo : null));
  // After a miss: the idea to practise next, in a new position (never the same puzzle again).
  const [idea, setIdea] = useState<string | undefined>(memo?.idea);
  const [session, setSession] = useState(memo?.session ?? { solved: 0, failed: 0, streak: 0, best: 0, clean: 0 });
  const [skipped, setSkipped] = useState<string[]>(memo?.skipped ?? []);
  const [focusOpen, setFocusOpen] = useState(false);
  const settings = useSettings();
  // Where the puzzle puts its Engine switch: in the filter row (a callback ref, as the row moves
  // into the phone's top bar once that is found).
  const [toolsEl, setToolsEl] = useState<HTMLElement | null>(null);
  const [topbarEl, setTopbarEl] = useState<HTMLElement | null>(null);
  useEffect(() => setTopbarEl(document.getElementById('topbar-tools')), []);
  const headerRow = useMedia(HEADER_QUERY);
  const portalOnPhone = (row: ReactNode) => (topbarEl && !headerRow ? createPortal(row, topbarEl) : row);

  const allPuzzles = useLiveQuery(() => db.puzzles.toArray(), []);
  // Small positional puzzles stay out of practice unless you turn them on (or pick that set).
  const puzzles = useMemo(() => (settings.smallPuzzles ? allPuzzles : allPuzzles?.filter((p) => !isSmall(p))), [allPuzzles, settings.smallPuzzles]);
  const smallCount = useMemo(() => allPuzzles?.filter(isSmall).length ?? 0, [allPuzzles]);
  // Games lost after being +3 or better: their mistakes can be drilled on their own.
  const thrownIds = useLiveQuery(async () => new Set(await db.games.filter(isThrown).primaryKeys()), []);
  // Lichess puzzles that top up the focus drill (added from Home's Today plan).
  const ext = useLiveQuery(() => db.extPuzzles.toArray(), []);
  const now = Date.now();
  const sess = useTodaySession(puzzles, ext, settings.sessionMinutes);

  const filtered = useMemo(
    () =>
      ((smallOnly ? allPuzzles?.filter(isSmall) : puzzles) ?? []).filter(
        (p) =>
          (!motif || p.motifs.includes(motif)) &&
          (!phase || p.phase === phase) &&
          (!opening || (p.opening ?? '').startsWith(opening)) &&
          (!repeated || p.occurrences >= 2) &&
          (!thrownOnly || p.gameIds.some((id) => thrownIds?.has(id))) &&
          (!threatOnly || hasThreat(p)) &&
          (!fromGames || p.gameIds.some((id) => fromGames.has(id))) &&
          (!area || puzzleArea(p) === area),
      ),
    [puzzles, allPuzzles, smallOnly, threatOnly, fromGames, motif, phase, opening, repeated, area, thrownOnly, thrownIds],
  );
  const due = filtered.filter((p) => p.due <= now);
  const queue = useMemo(() => {
    if (inSession) {
      // Due puzzles first; if you skip past them all, carry on with the drill.
      if (sess.stage === 'due') {
        const due = sortQueue((puzzles ?? []).filter((p) => p.due <= now && !skipped.includes(p.id)));
        if (due.length) return due;
      }
      if (sess.stage !== 'done' && sess.focus && sess.progress.drill < sess.targets.drill) {
        return drillPuzzles(puzzles ?? [], sess.focus, ext ?? []).filter((p) => !skipped.includes(p.id));
      }
      return [];
    }
    // Puzzles from your last losses: each once, whether due or not, newest loss first and in
    // move order, so you go through each game's mistakes like a review. No repeats in this set.
    if (fromGames)
      return filtered
        .filter((p) => !p.doneAt && !skipped.includes(p.id))
        .sort((a, b) => (b.playedAt ?? b.createdAt) - (a.playedAt ?? a.createdAt) || a.plies[0] - b.plies[0]);
    const pool = due.filter((p) => !skipped.includes(p.id));
    // Repeated mistakes first, then the ones with most at stake.
    return sortQueue(pool);
    // `due` is derived from `filtered` and the clock; recomputing on puzzle changes is enough.
  }, [filtered, skipped, puzzles, ext, inSession, sess, fromGames]);
  // After a miss, a new position with the same idea comes next, if there is one.
  const ordered = useMemo(() => (idea ? [...queue].sort((a, b) => Number(ideaOf(b) === idea) - Number(ideaOf(a) === idea)) : queue), [queue, idea]);

  // The shown puzzle stays until it's finished or skipped, even if the order changes meanwhile
  // (new puzzles from a game just analysed, or stakes being measured).
  const pinned = useRef<string | undefined>(memo?.pinned);
  // The one on screen stays until you finish or skip it, even if it leaves the queue meanwhile
  // (e.g. a background update marks an old, already-tried puzzle done while you're on it).
  const current =
    ordered.find((p) => p.id === pinned.current) ??
    (pinned.current && !skipped.includes(pinned.current)
      ? (allPuzzles ?? []).find((p) => p.id === pinned.current) ?? ext?.find((p) => p.id === pinned.current)
      : undefined) ??
    ordered[0];
  // Whether another position with this one's idea is waiting (said after a miss).
  const currentIdea = current && ideaOf(current);
  const nextIdea = currentIdea && ordered.some((p) => p.id !== current.id && ideaOf(p) === currentIdea) ? ideaText(current) : undefined;
  // Not while the puzzles are still loading (an empty queue), or the remembered one is lost.
  if (current) pinned.current = current.id;
  // Remembered for coming back (e.g. from the puzzle's game).
  useEffect(() => {
    if (puzzles) pageMemo = { search: params.toString(), at: Date.now(), skipped, session, pinned: pinned.current, idea };
  });
  // In today's session the counter shows progress through the current part of the plan.
  const inDuePart = sess.stage === 'due' && !!current && !current.lichess && current.due <= now;
  const sessionPart = inDuePart ? { done: sess.progress.puzzles, target: sess.targets.puzzles } : { done: sess.progress.drill, target: sess.targets.drill };
  const focusLabel = area
    ? SKILL_META[area].label
    : motif
      ? `${MOTIF_LABEL[motif]}${phase ? ` · ${phase}` : ''}`
      : phase
        ? phase[0].toUpperCase() + phase.slice(1)
        : opening
          ? opening
          : repeated
            ? 'Repeated mistakes'
            : thrownOnly
              ? 'Thrown games'
              : smallOnly
                ? 'Small positional ones'
                : threatOnly
                  ? 'Spot the threat'
                  : fromGames
                    ? oneGame
                      ? 'From your last game'
                      : 'From your last losses'
                    : 'All puzzles';
  const threatCount = useMemo(() => (puzzles ?? []).filter(hasThreat).length, [puzzles]);
  const thrownCount = useMemo(() => (puzzles ?? []).filter((p) => p.gameIds.some((id) => thrownIds?.has(id))).length, [puzzles, thrownIds]);

  const motifCounts = useMemo(() => {
    const m = new Map<Motif, number>();
    for (const p of puzzles ?? []) for (const x of p.motifs) if (x !== 'long_think') m.set(x, (m.get(x) ?? 0) + 1);
    return [...m.entries()].sort((a, b) => b[1] - a[1]);
  }, [puzzles]);

  // Per skill area: how many of your puzzles, and how many of those are still new (each is done once).
  const areaCounts = useMemo(() => {
    const m = new Map<SkillArea, Puzzle[]>();
    for (const p of puzzles ?? []) {
      const a = puzzleArea(p);
      if (a) m.set(a, [...(m.get(a) ?? []), p]);
    }
    return SKILL_AREAS.filter((a) => m.get(a)?.length).map((a) => [a, countNew(m.get(a)!)] as const);
  }, [puzzles]);

  const setFocus = (p: Record<string, string>) => {
    setParams(p);
    setIdea(undefined);
    setSkipped([]);
    setFocusOpen(false);
  };

  return (
    <div className="max-w-[1300px] mx-auto space-y-3">

      {/* One compact row instead of a wall of filter chips. On a phone it sits in the top bar, so the
          board starts right under it, as in a review. */}
      {portalOnPhone(
      // On a tablet or laptop: the board screen's one-line header, like a review's.
      <div className="flex items-center gap-2 flex-1 min-w-0 md:gap-3 md:mb-1 md:h-9 md:max-w-[1300px] md:mx-auto">
        <h1 className="hidden md:block font-extrabold text-base shrink-0" title="Puzzles made from your own mistakes, recent games first. Each is done once; after a miss, the next one has the same idea.">
          Training
        </h1>
        {inSession ? (
          <div className="min-w-0">
            <div className="font-bold truncate">Today's session</div>
            <div className="muted text-xs">
              {inDuePart
                ? `Puzzles from your mistakes · ${sess.progress.puzzles}/${sess.targets.puzzles}`
                : current && sess.focus
                  ? `Focus drill: ${SKILL_META[sess.focus].label} · ${sess.progress.drill}/${sess.targets.drill}`
                  : 'Done'}
            </div>
          </div>
        ) : (
        // The same pill as the filters on Insights and Openings.
        <button
          className="inline-flex items-center gap-2 rounded-full px-3.5 py-2 text-sm font-bold bg-[var(--panel-2)] hover:brightness-110 min-w-0"
          onClick={() => setFocusOpen(true)}
          aria-haspopup="dialog"
        >
          <Icon name="filter" size={14} className="shrink-0" />
          <span className="truncate">{focusLabel}</span>
          <Icon name="chevronDown" size={14} className="muted shrink-0" />
        </button>
        )}
        <div className="ml-auto flex items-center gap-3 text-sm tabular-nums">
          {/* The puzzle puts its Engine switch here (where the filter's tools live). */}
          <div ref={setToolsEl} className="contents" />
          {session.streak > 1 && (
            <span title="Solved in a row" className="inline-flex items-center gap-0.5 font-bold" style={{ color: 'var(--brass-ink)' }}>
              <Icon name="flame" size={14} /> {session.streak}
            </span>
          )}
        </div>
      </div>,
      )}
      <Sheet open={focusOpen} onClose={() => setFocusOpen(false)} title="What to practise">
        <div className="grid gap-1">
          <FocusItem
            active={!motif && !phase && !opening && !repeated && !area && !thrownOnly && !smallOnly && !threatOnly && !fromGames}
            onClick={() => setFocus({})}
            label="All puzzles"
            sub={!settings.smallPuzzles && smallCount ? 'The ones with something at stake: material, mate or a big swing' : undefined}
            count={puzzles?.length}
          />
          {threatCount > 0 && (
            <FocusItem active={threatOnly} onClick={() => setFocus({ threat: '1' })} label="Spot the threat" sub="Say what your opponent threatens, then find your move" count={threatCount} />
          )}
          {thrownCount > 0 && (
            <FocusItem active={thrownOnly} onClick={() => setFocus({ thrown: '1' })} label="Thrown games" sub="Lost from +3 or better" count={thrownCount} />
          )}
          {!!puzzles?.some((p) => p.occurrences >= 2) && (
            <FocusItem active={repeated} onClick={() => setFocus({ repeated: '1' })} label="Repeated mistakes" count={puzzles.filter((p) => p.occurrences >= 2).length} />
          )}
          <div className="muted text-xs font-semibold uppercase tracking-wide mt-3 mb-1 px-3">Skill area</div>
          {areaCounts.map(([a, c]) => (
            <FocusItem
              key={a}
              active={area === a}
              onClick={() => setFocus({ area: a })}
              label={SKILL_META[a].label}
              count={c.total}
              sub={c.left < c.total ? `${c.left} new · ${c.total - c.left} done` : undefined}
            />
          ))}
          <div className="muted text-xs font-semibold uppercase tracking-wide mt-3 mb-1 px-3">Mistake type</div>
          {motifCounts.map(([m, n]) => (
            <FocusItem key={m} active={motif === m} onClick={() => setFocus({ motif: m })} label={MOTIF_LABEL[m]} count={n} />
          ))}
          {!settings.smallPuzzles && smallCount > 0 && (
            <>
              <div className="muted text-xs font-semibold uppercase tracking-wide mt-3 mb-1 px-3">Left out</div>
              <FocusItem
                active={smallOnly}
                onClick={() => setFocus({ small: '1' })}
                label="Small positional ones"
                sub="Little at stake, so not in daily practice. Settings can add them back."
                count={smallCount}
              />
            </>
          )}
        </div>
      </Sheet>

      {puzzles && !puzzles.length ? (
        <Section>
          <EmptyState fen={EMPTY_FENS.mate} title="No puzzles yet">
            They're made from your mistakes as your games are analysed.
            <Link className="btn btn-primary" to="/games">
              Your games
            </Link>
          </EmptyState>
        </Section>
      ) : !puzzles ? (
        <div className="skeleton aspect-square max-w-[560px]" />
      ) : inSession && !current ? (
        session.solved + session.failed > 0 ? (
          <SessionFinish title={sess.stage === 'done' ? "Today's puzzles are done" : 'Nothing left in this part'} session={session} />
        ) : (
          <Section>
            <EmptyState fen={EMPTY_FENS.mate} title={sess.stage === 'done' ? "Today's puzzles are done" : 'Nothing left in this part'}>
              <Link className="btn btn-primary" to="/">
                Back to Home
              </Link>
            </EmptyState>
          </Section>
        )
      ) : !current && fromGames ? (
        // Done once each: nothing to repeat here; new losses bring new ones.
        <Section>
          <EmptyState fen={EMPTY_FENS.mate} title={oneGame ? 'All done for this game' : 'All done for these losses'}>
            {filtered.length
              ? `You've been through all ${filtered.length} puzzle${filtered.length === 1 ? '' : 's'} from ${oneGame ? 'this game' : 'these games'}. New ones come from your next ${oneGame ? 'games' : 'losses'}.`
              : oneGame
                ? 'This game has no puzzles: its mistakes were small positional ones.'
                : 'These losses have no puzzles: their mistakes were small positional ones.'}
            <Link className="btn btn-primary" to={oneGame ? '/' : '/losses'}>
              {oneGame ? 'Back to Home' : 'Back to your losses'}
            </Link>
          </EmptyState>
        </Section>
      ) : !current && session.solved + session.failed > 0 ? (
        <SessionFinish title={`All done${focusLabel !== 'All puzzles' ? ` for ${focusLabel}` : ''}`} session={session} />
      ) : !current ? (
        <Section>
          <EmptyState fen={EMPTY_FENS.mate} title={`All done${focusLabel !== 'All puzzles' ? ` for ${focusLabel}` : ''}`}>
            <span>
              Every puzzle is done once, so there's nothing to repeat. New ones come from your next games, and Today's focus drill adds
              new positions on your weak spots.
            </span>
            <Link className="btn btn-primary" to="/">
              Back to Today
            </Link>
          </EmptyState>
        </Section>
      ) : (
        <PuzzleView
          // A puzzle starts fresh in each mode (e.g. one already revealed on the Train tab, then met in today's session).
          key={current.id + (inSession ? '-s' : '')}
          puzzle={current}
          remaining={inSession ? Math.max(1, sessionPart.target - sessionPart.done) : queue.length}
          done={inSession ? sessionPart.done : session.solved + session.failed}
          autoNext={settings.autoNextPuzzle}
          showProgress={inSession}
          nextIdea={nextIdea}
          toolsEl={toolsEl}
          onDone={async (grade) => {
            pinned.current = undefined;
            // Set aside at once, so it isn't picked again before its "done" is saved.
            setSkipped((s) => [...s, current.id]);
            // Done once: solved or missed, it's retired, and never shown again.
            const done = retire(grade);
            if (current.lichess) await db.extPuzzles.update(current.id, { ...done, lichess: { ...current.lichess, seenAt: done.seenAt } });
            else await db.puzzles.update(current.id, done);
            // Missed: the same idea next, in a new position.
            setIdea(grade === 'again' ? ideaOf(current) : undefined);
            // For the Weaknesses page: is training an area paying off?
            void logPuzzleTry({ at: Date.now(), area: current.lichess?.area ?? puzzleArea(current), clean: grade === 'good' || grade === 'easy', own: !current.lichess });
            if (inSession && sess.stage !== 'done') {
              await addProgress(inDuePart ? 'puzzles' : 'drill');
            }
            const clean = grade === 'good' || grade === 'easy';
            setSession((s) => {
              const streak = clean ? s.streak + 1 : 0;
              return {
                solved: s.solved + (grade === 'again' ? 0 : 1),
                failed: s.failed + (grade === 'again' ? 1 : 0),
                streak,
                best: Math.max(s.best, streak),
                // Solved first time: no wrong move, no hint.
                clean: (s.clean ?? 0) + (clean ? 1 : 0),
              };
            });
          }}
          onSkip={() => {
            pinned.current = undefined;
            puzzleMemo = null;
            setSkipped((s) => [...s, current.id]);
          }}
        />
      )}
    </div>
  );
}

/**
 * The end of a session: the coach, how many you solved first time out of how many you did, and the
 * way back to Home.
 */
function SessionFinish({ title, session }: { title: string; session: { solved: number; failed: number; best: number; clean?: number } }) {
  const done = session.solved + session.failed;
  const clean = session.clean ?? 0;
  const says =
    clean === done
      ? 'Every one first time. Well played.'
      : clean * 2 > done
        ? 'Most of them first time. Good session.'
        : 'The ones you missed are done too. Look for their ideas in the next puzzles.';
  return (
    <section className="max-w-md mx-auto bg-[var(--panel)] rounded-[24px] p-5 space-y-4" aria-label="Session finished">
      <div className="flex items-center gap-2.5">
        <BrandMark size={40} shape="disc" />
        <p className="bg-[var(--panel-2)] rounded-2xl rounded-bl-[4px] px-3 py-2 text-sm font-semibold leading-snug">{says}</p>
      </div>
      <div>
        <h2 className="font-extrabold text-lg">{title}</h2>
        {/* The headline is the number itself. */}
        <div className="font-extrabold text-[44px] leading-none tracking-tight tabular-nums mt-2" style={{ color: clean ? 'var(--felt)' : undefined }}>
          {clean} of {done}
        </div>
        <div className="muted text-sm font-semibold mt-1">
          solved first time{session.best > 1 ? ` · best streak ${session.best}` : ''}
        </div>
      </div>
      <Link className="btn btn-primary w-full justify-center !py-3.5 !text-base" to="/">
        Back to Home
      </Link>
    </section>
  );
}

/** How many puzzles, and how many are still to do (each is done once). */
const countNew = (ps: Puzzle[]) => ({ total: ps.length, left: ps.filter((p) => !p.doneAt).length });

/** The idea a puzzle trains: its kind of tactic, or for a Lichess puzzle without one, its area. */
function ideaOf(p: Puzzle): string | undefined {
  const m = keyMotif(p.motifs);
  return m ?? (p.lichess ? `area:${p.lichess.area}` : undefined);
}
function ideaText(p: Puzzle): string | undefined {
  const m = keyMotif(p.motifs);
  return m ? kindText(m) : p.lichess ? SKILL_META[p.lichess.area].label.toLowerCase() : undefined;
}

/** A puzzle that starts with "what does your opponent threaten?" (your game move ignored a threat). */
const hasThreat = (p: Puzzle) => !p.lichess && p.motifs.includes('ignored_threat') && !!threatOf(p.fen, p.fen.split(' ')[1] as Color);

function FocusItem({ active, onClick, label, count, sub }: { active: boolean; onClick: () => void; label: string; count?: number; sub?: string }) {
  return (
    <button
      className={`flex items-center justify-between gap-3 px-3 py-2.5 rounded-lg text-left font-semibold ${active ? 'bg-[var(--text)] text-[var(--bg)]' : 'hover:bg-[var(--panel-2)]'}`}
      onClick={onClick}
    >
      <span>
        {label}
        {sub && <span className={`block text-xs font-semibold ${active ? 'opacity-80' : 'muted'}`}>{sub}</span>}
      </span>
      {count !== undefined && <span className={`text-sm ${active ? '' : 'muted'}`}>{count}</span>}
    </button>
  );
}

function PuzzleView({
  puzzle,
  remaining,
  done: doneCount,
  onDone,
  onSkip,
  autoNext,
  showProgress,
  nextIdea,
  toolsEl,
}: {
  /** The idea of this puzzle in words, when a new position with it is next (shown after a miss). */
  nextIdea?: string;
  /** Where the Engine switch goes (the filter row). */
  toolsEl: HTMLElement | null;
  puzzle: Puzzle;
  remaining: number;
  done: number;
  onDone: (g: Grade) => Promise<void>;
  onSkip: () => void;
  autoNext: boolean;
  showProgress: boolean;
}) {
  const navigate = useNavigate();
  // Coming back to this puzzle (from its game): carry on where you were.
  const [resume] = useState(() => (puzzleMemo?.id === puzzle.id && Date.now() - puzzleMemo.at < RESUME_MS ? puzzleMemo : null));
  const [fen, setFenState] = useState(resume?.fen ?? puzzle.fen);
  // The opponent's reply is played from a timeout, so the current position must be read from a ref.
  const fenRef = useRef(resume?.fen ?? puzzle.fen);
  const setFen = (f: string) => {
    fenRef.current = f;
    setFenState(f);
  };
  const [step, setStep] = useState(resume?.step ?? 0);
  // A move still being checked when you left is simply tried again.
  const [state, setState] = useState<State>(resume && resume.state !== 'checking' ? resume.state : 'solving');
  const [mistakes, setMistakes] = useState(resume?.mistakes ?? 0);
  // Hints in two steps: what to look for (in words), then the piece is highlighted.
  const [hintLevel, setHintLevel] = useState(resume?.hintLevel ?? 0);
  const hint = hintLevel > 0;
  const moreHint = () => setHintLevel((h) => Math.min(2, h + 1));
  // A Lichess puzzle starts right after the opponent's move: show it.
  const setupMove = puzzle.lichess ? { from: puzzle.lichess.lastMove.slice(0, 2), to: puzzle.lichess.lastMove.slice(2, 4) } : undefined;
  const [lastMove, setLastMove] = useState<{ from: string; to: string } | undefined>(resume ? resume.lastMove : setupMove);
  const [marker, setMarker] = useState<{ square: string; kind: 'correct' | 'wrong' } | undefined>(resume?.marker?.kind === 'correct' ? resume.marker : undefined);
  // A try that isn't the answer: shown on the board (red, with a ✗) for a moment, then taken back.
  const [attempt, setAttempt] = useState<{ fen: string; uci: string; failed?: boolean } | null>(null);
  const takeBack = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(takeBack.current), []);
  const [note, setNote] = useState(resume?.note ?? '');
  // The first move you found, when it isn't the stored one ("Also good!", or another mate): the solved card's headline.
  const [foundSan, setFoundSan] = useState<string | undefined>(resume?.foundSan);
  const started = useRef(resume?.startedAt ?? Date.now());
  const settings = useSettings();
  // The engine: free moves from the position on the board, with live analysis. Opening it before the
  // puzzle is solved gives the answer away, so the puzzle then counts as missed.
  const [engine, setEngine] = useState<({ base: string } & MoveSteps) | null>(null);
  const [peeked, setPeeked] = useState(resume?.peeked ?? false);
  const engineFen = useMemo(() => (engine ? (playUci(engine.base, engine.moves).fens.at(-1) ?? engine.base) : undefined), [engine]);
  const live = useLiveEngine(engineFen, !!engine);
  useWarmEngine();
  // As in a review: when the open engine, searching deeper than the game's analysis did, clearly finds
  // a better move than the puzzle's answer, the answer is corrected (in the game's review too).
  useEffect(() => {
    const deeper = live.settled && live.result?.fen === puzzle.fen ? live.result : null;
    const gameId = puzzle.gameIds.at(-1);
    const ply = puzzle.plies.at(-1);
    if (!deeper || !gameId || ply === undefined) return;
    void (async () => {
      const a = await db.analyses.get(gameId);
      const m = a?.moves[ply];
      const pv = a && m && m.uci === puzzle.playedUci ? betterLine(m, a.depth, deeper) : undefined;
      if (!m || !pv || !(await saveBetterLine(gameId, ply, pv, deeper.depth))) return;
      const now = uciToSan(m.fenBefore, pv[0]);
      toast(
        pv[0] === m.uci
          ? `A deeper look (depth ${deeper.depth}) found that ${now}, your move in the game, was best after all. This puzzle is taken out.`
          : `A deeper look (depth ${deeper.depth}) found ${now} better than ${m.bestSan}. The puzzle and the review now use it.`,
        'success',
      );
    })();
  }, [live.settled, live.result, puzzle.fen, puzzle.gameIds, puzzle.plies, puzzle.playedUci]);
  // A puzzle from a game saved by an earlier version: its answer is checked first of all.
  useEffect(() => {
    const gameId = puzzle.gameIds.at(-1);
    if (gameId) analysisQueue.checkSoon(gameId);
  }, [puzzle.gameIds]);
  // A corrected answer starts the puzzle from its first move again.
  const answer = useRef(puzzle.solutionUci[0]);
  useEffect(() => {
    if (answer.current === puzzle.solutionUci[0]) return;
    answer.current = puzzle.solutionUci[0];
    if (state === 'solved' || state === 'revealed') return;
    setFen(puzzle.fen);
    setLastMove(setupMove);
    setMarker(undefined);
    setStep(0);
    setState('solving');
    setNote('');
  }, [puzzle.solutionUci]);
  const game = useLiveQuery(async () => (puzzle.gameIds.length ? db.games.get(puzzle.gameIds[puzzle.gameIds.length - 1]) : undefined), [puzzle.id]);
  // The game's moves: for the opening's lead-up, and the moves before the position on large screens.
  const pgn = usePgn(game?.id);
  const leadUp = useMemo(() => {
    if (!pgn || puzzle.phase !== 'opening') return [];
    try {
      const parsed = parsePgn(pgn);
      const ply = puzzle.plies[puzzle.plies.length - 1];
      return parsed.plies.slice(0, ply).map((p) => (p.color === 'w' ? `${p.moveNumber}. ${p.san}` : p.san));
    } catch {
      return [];
    }
  }, [pgn, puzzle]);

  // The few moves that led to the position (shown beside the board on large screens).
  const lastMoves = useMemo(() => {
    if (!pgn) return [];
    try {
      const parsed = parsePgn(pgn);
      const ply = puzzle.plies[puzzle.plies.length - 1];
      return parsed.plies.slice(Math.max(0, ply - 6), ply).map((p, i) => (p.color === 'w' ? `${p.moveNumber}. ${p.san}` : i === 0 ? `${p.moveNumber}… ${p.san}` : p.san));
    } catch {
      return [];
    }
  }, [pgn, puzzle]);

  const toMove = puzzle.fen.split(' ')[1] === 'w' ? 'white' : 'black';
  const expected = puzzle.solutionUci[step];

  // Full engine lines from the game's analysis: the best line, and how the game move was punished.
  const lines = useLiveQuery(async () => {
    if (!puzzle.gameIds.length) return null;
    const gameId = puzzle.gameIds[puzzle.gameIds.length - 1];
    const a = await db.analyses.get(gameId);
    const m = a?.moves[puzzle.plies[puzzle.plies.length - 1]];
    if (!a || !m || m.uci !== puzzle.playedUci) return null;
    const color = m.color;
    const names = { w: color === 'w' ? 'You' : 'Your opponent', b: color === 'b' ? 'You' : 'Your opponent' };
    const refute = a.moves[m.ply + 1]?.bestLineUci ?? [];
    return {
      best: m.bestLineUci.length ? { start: m.fenBefore, uci: m.bestLineUci, line: explainLine(m.fenBefore, m.bestLineUci, color, names) } : undefined,
      refute: refute.length ? { start: m.fenAfter, uci: refute, line: explainLine(m.fenAfter, refute, color, names) } : undefined,
    };
  }, [puzzle.id]);
  const [lineView, setLineView] = useState<{ kind: 'best' | 'refute'; index: number } | null>(resume?.lineView ?? null);
  useEffect(() => {
    if (!finished.current)
      puzzleMemo = { id: puzzle.id, at: Date.now(), fen, step, state, mistakes, hintLevel, lastMove, marker, note, peeked, lineView, startedAt: started.current, foundSan };
  }, [puzzle.id, fen, step, state, mistakes, hintLevel, lastMove, marker, note, peeked, lineView, foundSan]);
  const shownLine = lineView && lines ? lines[lineView.kind] : undefined;
  const lineFen = useMemo(
    () => (shownLine && lineView ? (lineView.index ? playUci(shownLine.start, shownLine.uci.slice(0, lineView.index)).fens.at(-1) : shownLine.start) : undefined),
    [shownLine, lineView],
  );
  // At the start of "why it failed" the board shows your game move.
  const lineLast = shownLine && lineView ? (lineView.index ? shownLine.uci[lineView.index - 1] : lineView.kind === 'refute' ? puzzle.playedUci : undefined) : undefined;

  // Opening a line (from further down the page) brings the board back into view.
  const lineOpen = !!lineView;
  useEffect(() => {
    if (lineOpen) requestAnimationFrame(() => scrollBoardIntoView(document.getElementById('puzzle-board')));
  }, [lineOpen]);

  const finished = useRef(false);
  async function finish(grade: Grade) {
    // Auto-next and a key press can both fire; only grade once.
    if (finished.current) return;
    finished.current = true;
    puzzleMemo = null;
    await onDone(grade);
  }

  function apply(uci: string) {
    const c = new Chess(fenRef.current);
    const m = c.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
    setFen(c.fen());
    setLastMove({ from: m.from, to: m.to });
    return c.fen();
  }

  const wrong = (uci: string, text: string) => {
    setMistakes((x) => x + 1);
    setState('wrong');
    setNote(text);
    // The move stays on the board in red for a moment, then glides back by itself.
    const c = new Chess(fenRef.current);
    c.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
    setAttempt({ fen: c.fen(), uci, failed: true });
    setMarker({ square: uci.slice(2, 4), kind: 'wrong' });
    feel('wrong');
    clearTimeout(takeBack.current);
    takeBack.current = setTimeout(() => {
      setAttempt(null);
      setMarker(undefined);
    }, 900);
  };

  const onMove = useStableCallback((uci: string): boolean => {
    if (state !== 'solving' && state !== 'wrong') return false;
    const c = new Chess(fenRef.current);
    try {
      c.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
    } catch {
      return false;
    }
    setMarker(undefined);
    // Any mate is as good as the stored one.
    if (c.isCheckmate()) {
      if (step === 0) setFoundSan(c.history()[0]);
      apply(uci);
      solved(uci, mistakes || hint ? 'Solved.' : 'Correct!');
      return true;
    }
    const correct = uci === expected || (expected && uci.slice(0, 4) === expected.slice(0, 4) && !expected[4]);
    if (correct) {
      apply(uci);
      advance(step + 1, uci);
      return true;
    }
    if (uci === puzzle.playedUci && step === 0) {
      wrong(uci, `That's the move you played in the game (${puzzle.playedSan}). Look again!`);
      return true;
    }
    // A different move may be just as good: it stays on the board while the engine checks it.
    const after = c.fen();
    setAttempt({ fen: after, uci });
    setState('checking');
    setNote('');
    // Another move that keeps the win is fine too, at any step of a longer puzzle (it then ends
    // there), except in a mating puzzle, where the point is the mate.
    const othersCount = puzzle.solutionUci.length === 1 || puzzle.stake?.mate !== 'missed';
    (othersCount
      ? asGoodAs({ fen: fenRef.current, uci, bestUci: expected, promised: puzzle.bestWin, tolerance: 3 }, (f) => evaluateOnce(f, 14))
      : Promise.resolve(false)
    )
      .then((good) => {
        if (good) {
          setAttempt(null);
          if (step === 0) setFoundSan(c.history()[0]);
          apply(uci);
          solved(uci, step > 0 ? 'Also good! That keeps the win just as well.' : 'Also good! The engine rates this about as highly as its own choice.');
        } else {
          wrong(uci, 'Not the best move here. Try again.');
        }
      })
      .catch(() => {
        setAttempt(null);
        setState('solving');
      });
    return true;
  });

  function solved(uci: string, text: string) {
    setState('solved');
    setNote(text);
    setMarker({ square: uci.slice(2, 4), kind: 'correct' });
    feel('solved');
  }

  function advance(nextStep: number, uci: string) {
    if (nextStep >= puzzle.solutionUci.length) return solved(uci, mistakes || hint ? 'Solved.' : 'Correct!');
    setState('solving');
    setStep(nextStep);
    // A right move on the way: the same tick and ✓ as everywhere else.
    setMarker({ square: uci.slice(2, 4), kind: 'correct' });
    feel('right');
    // The opponent's reply.
    setTimeout(() => {
      setMarker(undefined);
      apply(puzzle.solutionUci[nextStep]);
      setStep(nextStep + 1);
    }, 450);
  }

  const solutionSan = useMemo(() => playUci(puzzle.fen, puzzle.solutionUci).sans, [puzzle]);
  const gradeFor = (): Grade => {
    if (state === 'revealed' || peeked) return 'again';
    if (mistakes || hint) return 'hard';
    return Date.now() - started.current < 8000 ? 'easy' : 'good';
  };
  const done = state === 'solved' || state === 'revealed';

  // "Spot the threat": when your game move ignored a threat, first say what they threaten, then find
  // your move. Trains the habit of checking the opponent's last move before looking for your own.
  const threat = useMemo(
    () => (!puzzle.lichess && puzzle.motifs.includes('ignored_threat') ? threatOf(puzzle.fen, puzzle.fen.split(' ')[1] as Color) : undefined),
    [puzzle],
  );
  const [threatAsk, setThreatAsk] = useState<'ask' | 'right' | 'wrong' | 'shown' | null>(() => (threat && !resume ? 'ask' : null));
  const onThreatTap = useStableCallback((sq: string) => {
    if (threatAsk !== 'ask' || !threat) return;
    const ok = threat.squares.includes(sq);
    setThreatAsk(ok ? 'right' : 'wrong');
    feel(ok ? 'right' : 'wrong');
  });
  const threatText = threat
    ? threat.kind === 'mate'
      ? `your opponent threatens mate with ${threat.san}.`
      : `your opponent threatens ${threat.san}, winning your ${PIECE_NAME[threat.target!.type]} on ${threat.target!.square}.`
    : '';
  const clean = state === 'solved' && !mistakes && !hint && !peeked;

  // The Engine switch sits in the page's top row, beside the filter.
  // The keyboard shortcuts, listed: from a small button beside the Engine switch, or with "?".
  const [keysOpen, setKeysOpen] = useState(false);
  const openKeys = useStableCallback(() => setKeysOpen(true));
  const closeKeys = useStableCallback(() => setKeysOpen(false));
  useShortcutsKey(openKeys);

  const toggleEngine = () => {
    if (engine) return setEngine(null);
    if (!done) setPeeked(true);
    setLineView(null);
    // Always from the puzzle's starting position, so any move can be tried there, including your game move.
    setEngine({ base: puzzle.fen, moves: [] });
  };
  const onEngineMove = (uci: string): boolean => {
    if (!engine || !engineFen) return false;
    try {
      new Chess(engineFen).move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
    } catch {
      return false;
    }
    setEngine(playMove(engine, uci));
    return true;
  };
  const engineArrows = useMemo(() => {
    const u = engine && settings.showSuggestions && live.settled ? live.result?.lines[0]?.pv[0] : undefined;
    return u ? [{ from: u.slice(0, 2), to: u.slice(2, 4), color: 'rgba(92,139,176,0.85)' }] : undefined;
  }, [engine, settings.showSuggestions, live.settled, live.result]);
  const engineLast = engine?.moves.at(-1);

  // A clean solve moves on by itself; otherwise stay so the explanation can be read.
  useEffect(() => {
    if (!clean || !autoNext) return;
    const t = setTimeout(() => void finish(gradeFor()), 1200);
    return () => clearTimeout(t);
  }, [clean, autoNext]);

  // "Show solution" plays the line out on the board.
  useEffect(() => {
    if (state !== 'revealed') return;
    setFen(puzzle.fen);
    setLastMove(setupMove);
    setMarker(undefined);
    let i = 0;
    const t = setInterval(() => {
      if (i >= puzzle.solutionUci.length) return clearInterval(t);
      apply(puzzle.solutionUci[i++]);
    }, 700);
    return () => clearInterval(t);
  }, [state, puzzle]);

  const onKey = useStableCallback((e: KeyboardEvent) => {
    if ((e.target as HTMLElement).tagName === 'INPUT') return;
    if (threatAsk) {
      if (threatAsk !== 'ask' && (e.key === 'Enter' || e.key.toLowerCase() === 'n')) {
        setThreatAsk(null);
        e.preventDefault();
      }
      return;
    }
    const step = stepKey(e);
    if (engine) {
      // The engine board steps like an analysis board; Esc goes back to the puzzle.
      if (step) setEngine(step === 'back' ? stepBack(engine) : step === 'forward' ? stepForward(engine) : step === 'start' ? toStart(engine) : toEnd(engine));
      else if (e.key === 'Escape') setEngine(null);
      else return;
      e.preventDefault();
      return;
    }
    // After the puzzle, → starts stepping through the full line (the line viewer then takes the keys).
    if (step === 'forward' && done && !lineView && lines?.best) {
      setLineView({ kind: 'best', index: 1 });
      e.preventDefault();
      return;
    }
    const k = e.key.toLowerCase();
    if (!done && k === 'h') moreHint();
    else if (!done && k === 's') setState('revealed');
    else if (!done && k === 'k') onSkip();
    else if (done && (k === 'enter' || k === 'n')) void finish(gradeFor());
    else return;
    e.preventDefault();
  });
  useEffect(() => {
    const h = (e: KeyboardEvent) => onKey(e);
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [onKey]);

  const highlight = useMemo(() => (hintLevel >= 2 && expected ? { [expected.slice(0, 2)]: 'rgba(247,198,49,0.9)' } : undefined), [hintLevel, expected]);
  const hintWords = useMemo(() => (hint && expected ? hintText(fen, uciToSan(fen, expected), fen.split(' ')[1] as 'w' | 'b') : undefined), [hint, expected, fen]);
  const total = doneCount + remaining;

  // A longer puzzle, part-way: the moves so far were right.
  const rightOnTheWay = state === 'solving' && step > 0;
  const status =
    state === 'checking' ? (
      <span className="muted">Checking your move…</span>
    ) : state === 'wrong' ? (
      <span style={{ color: 'var(--loss-ink)' }}>✗ {note}</span>
    ) : state === 'solved' ? (
      <span style={{ color: 'var(--felt-ink)' }}>✓ {note}</span>
    ) : (
      <span className="inline-flex items-center gap-2 flex-wrap">
        {rightOnTheWay && <span style={{ color: 'var(--felt-ink)' }}>✓ Right.</span>}
        <KingIcon white={toMove === 'white'} />
        <span>{toMove === 'white' ? 'White' : 'Black'} to move</span>
        <span className="muted font-normal">· {puzzle.solutionUci.length > 1 ? 'find the winning line' : 'find the best move'}</span>
      </span>
    );
  // Missed: not shown again; a new position with the same idea comes next, to apply it.
  const missedNote = done && gradeFor() === 'again' ? (nextIdea ? `Next: a new position with the same idea (${nextIdea}).` : undefined) : undefined;

  // The players, as in a review: your opponent in that game above the board, you below.
  const meSide: Color = toMove === 'white' ? 'w' : 'b';
  const oppSide: Color = meSide === 'w' ? 'b' : 'w';
  const nameOf = (c: Color) => (game ? (c === 'w' ? game.white : game.black) : c === meSide ? 'You' : puzzle.lichess ? 'Lichess puzzle' : 'Opponent');
  const eloOf = (c: Color) => (game ? (c === 'w' ? game.whiteElo : game.blackElo) : undefined);
  const moveNo = Number(puzzle.fen.split(' ')[5]) || undefined;
  const shownFen = (engine && engineFen) || lineFen || fen;
  const playOutHref = playHref(playUci(puzzle.fen, puzzle.solutionUci).fens.at(-1) ?? puzzle.fen, puzzle.fen.split(' ')[1] as Color, `puzzle:${puzzle.id}`);
  const moveCard = (label: string, san: string, body: ReactNode, extra?: ReactNode) => (
    <div className="flex flex-col gap-1">
      <div className="text-[12px] font-extrabold uppercase tracking-wider" style={{ color: state === 'solved' ? 'var(--felt-ink)' : 'var(--muted)' }}>
        {label}
      </div>
      <div className="font-extrabold text-[36px] leading-none tracking-tight" style={{ color: state === 'solved' ? 'var(--felt-ink)' : undefined }}>
        {san}
      </div>
      {extra}
      <p className="text-[15px] font-semibold leading-snug mt-0.5">{body}</p>
    </div>
  );
  const gameNote = [stakeLabel(puzzle) && `${stakeLabel(puzzle)}.`, puzzle.playedSan && !puzzle.lichess && `In your game you played ${puzzle.playedSan}.`].filter(Boolean).join(' ');

  // The coach says what to do, how it went, and what comes next: the same bubble as in a review.
  const coach = engine ? null : threatAsk ? (
    // Before the puzzle itself: what is your opponent threatening?
    <CoachBubble
      tone={threatAsk === 'right' || threatAsk === 'wrong' ? feelTone(threatAsk) : 'neutral'}
      moment={threatAsk === 'right' || threatAsk === 'wrong' ? threatAsk : undefined}
    >
      <div role="status" className="space-y-2.5">
        {threatAsk === 'ask' ? (
          <>
            <p className="font-semibold">First: what does your opponent threaten?</p>
            <p className="muted text-sm">Tap the piece of yours they're after, or say they threaten mate.</p>
            <div className="flex flex-wrap gap-2">
              <button
                className="btn !py-2 !text-sm"
                onClick={() => {
                  const ok = threat?.kind === 'mate';
                  setThreatAsk(ok ? 'right' : 'wrong');
                  feel(ok ? 'right' : 'wrong');
                }}
              >
                They threaten mate
              </button>
              <button className="btn !py-2 !text-sm" onClick={() => setThreatAsk('shown')}>
                <Icon name="eye" size={14} /> Show me
              </button>
            </div>
          </>
        ) : (
          <>
            <p className="font-semibold" style={{ color: threatAsk === 'right' ? 'var(--felt-ink)' : threatAsk === 'wrong' ? 'var(--loss-ink)' : undefined }}>
              {threatAsk === 'right' ? '✓ Right: ' : threatAsk === 'wrong' ? '✗ Not quite: ' : 'The threat: '}
              {threatText}
            </p>
            <button className="btn btn-primary w-full justify-center !py-3" onClick={() => setThreatAsk(null)}>
              Now find your move <Icon name="next" size={18} />
            </button>
          </>
        )}
      </div>
    </CoachBubble>
  ) : state === 'solved' ? (
    // Solved: the move is the headline.
    <CoachBubble tone={feelTone('solved')} moment="solved">
      <div role="status">
        {moveCard(
          clean ? 'Solved first try' : 'Solved',
          `${foundSan ?? solutionSan[0]}!`,
          // A note about the move you found ("Also good!"), else what it was worth and what you played in the game.
          note && note !== 'Solved.' && note !== 'Correct!' ? note : gameNote || 'Correct!',
        )}
      </div>
    </CoachBubble>
  ) : state === 'revealed' ? (
    // Missed ("Solution"): the same shape on a calm surface. Not a punishment: the move, and what comes next.
    <div key="missed" className="pop-wide">
      <CoachBubble>
        <div role="status">
          {moveCard(
            'The move was',
            solutionSan[0],
            missedNote ?? (gameNote || 'Every puzzle is done once: the next one is a new position.'),
            solutionSan.length > 1 ? <div className="muted text-sm font-semibold">The line: {solutionSan.join(' ')}</div> : undefined,
          )}
        </div>
      </CoachBubble>
    </div>
  ) : (
    // What to do, or how the last try went: a red shake when wrong, a green pop for a right move on the way.
    <CoachBubble
      tone={state === 'wrong' ? feelTone('wrong') : rightOnTheWay ? feelTone('right') : 'neutral'}
      moment={state === 'wrong' ? `wrong-${mistakes}` : rightOnTheWay ? `right-${Math.floor((step + 1) / 2)}` : undefined}
    >
      <div role="status" className="font-bold">
        {status}
        {missedNote && <p className="mt-1 text-sm font-normal muted">{missedNote}</p>}
        {hintWords && !done && (
          <p className="mt-1.5 font-normal flex gap-1.5" style={{ color: 'var(--attention-ink)' }}>
            <Icon name="bulb" size={16} /> {hintWords}
          </p>
        )}
      </div>
    </CoachBubble>
  );

  // The buttons, in the same places as in a review: the next step is always the fourth, orange once
  // it's ready.
  const actions = engine ? (
    <>
      <ActionButton icon={<Icon name="prev" />} label="Back" title="Back (←)" onClick={() => setEngine(stepBack(engine))} disabled={!engine.moves.length} />
      <ActionButton icon={<Icon name="close" />} label="Back to puzzle" onClick={() => setEngine(null)} />
      <ActionButton icon={<Icon name="next" />} label="Forward" title="Forward (→)" onClick={() => setEngine(stepForward(engine))} disabled={!engine.future?.length} />
    </>
  ) : !done ? (
    <>
      {!threatAsk && (
        <>
          <ActionButton icon={<Icon name="bulb" />} label={hint ? 'More hint' : 'Hint'} title={hint ? 'Show the piece (h)' : 'Hint (h)'} onClick={moreHint} disabled={hintLevel >= 2} />
          <ActionButton icon={<Icon name="eye" />} label="Solution" title="Show solution (s)" onClick={() => setState('revealed')} />
        </>
      )}
      <ActionButton icon={<Icon name="next" />} label="Skip" title="Skip (k)" onClick={onSkip} />
      <ActionButton icon={<Icon name="next" />} label="Next puzzle" onClick={() => {}} disabled />
    </>
  ) : (
    <>
      {/* Once it's done: the lines and playing on, beside "Next puzzle". */}
      {lines?.best && <ActionButton icon={<Icon name="play" />} label="Full line" title="See the full line" onClick={() => setLineView({ kind: 'best', index: 1 })} />}
      {lines?.refute && <ActionButton icon={<Icon name="play" />} label="Why it fails" title={`What ${puzzle.playedSan} allowed`} onClick={() => setLineView({ kind: 'refute', index: 0 })} />}
      {/* Solving it is the start: play on until the win is in the bag. */}
      <ActionButton icon={<Icon name="engine" />} label="Play it out" title="Play on against the engine from the end of the solution" onClick={() => navigate(playOutHref, { state: backTo('puzzle') })} />
      <ActionButton icon={<Icon name="next" />} label={clean && autoNext ? 'Next puzzle…' : 'Next puzzle'} title="Next (Enter)" onClick={() => void finish(gradeFor())} primary />
    </>
  );

  return (
    <BoardScreen
      stage={
        <BoardStage
          id="puzzle-board"
          evalBar={engine && settings.showEvalBar ? <EvalBar score={live.result?.lines[0]?.score} orientation={toMove} thinking={!live.settled} /> : undefined}
          top={<PlayerStrip name={nameOf(oppSide)} elo={eloOf(oppSide)} side={oppSide} fen={shownFen} note={game && moveNo ? `${relativeDay(game.endTime)} · move ${moveNo}` : undefined} />}
          bottom={<PlayerStrip name={nameOf(meSide)} elo={eloOf(meSide)} side={meSide} fen={shownFen} isUser />}
        >
          {engine && engineFen ? (
            <Board
              id="puzzle"
              fen={engineFen}
              orientation={toMove}
              onMove={onEngineMove}
              arrows={engineArrows}
              lastMove={engineLast ? { from: engineLast.slice(0, 2), to: engineLast.slice(2, 4) } : undefined}
            />
          ) : (
            <Board
              id="puzzle"
              fen={lineFen ?? attempt?.fen ?? fen}
              orientation={toMove}
              onMove={!threatAsk && !lineFen && !attempt && (state === 'solving' || state === 'wrong') ? onMove : undefined}
              onSquareTap={threatAsk === 'ask' ? onThreatTap : undefined}
              lastMove={
                lineFen
                  ? lineLast
                    ? { from: lineLast.slice(0, 2), to: lineLast.slice(2, 4) }
                    : undefined
                  : attempt
                    ? { from: attempt.uci.slice(0, 2), to: attempt.uci.slice(2, 4) }
                    : lastMove
              }
              lastMoveTint={attempt?.failed && !lineFen ? WRONG_TINT : undefined}
              marker={lineFen ? undefined : marker}
              highlight={highlight}
              // After "what do they threaten?": their threat as a red arrow.
              arrows={threat && threatAsk && threatAsk !== 'ask' ? [{ from: threat.uci.slice(0, 2), to: threat.uci.slice(2, 4), color: 'rgba(229,83,61,0.9)' }] : undefined}
            />
          )}
        </BoardStage>
      }
      coach={coach}
      actions={actions}
    >
      {/* Progress only means something in today's session (a fixed number of puzzles). */}
      {showProgress && (
        <div className="flex items-center gap-3 px-1" title={`${doneCount + 1} of ${total}`}>
          <span className="text-xs font-bold muted shrink-0 tabular-nums">
            Puzzle {Math.min(total, doneCount + 1)} of {total}
          </span>
          <div className="h-1.5 flex-1 rounded-full bg-[var(--panel-2)]">
            <div className="h-1.5 rounded-full bg-accent transition-[width] duration-(--t-slow)" style={{ width: `${(100 * doneCount) / Math.max(1, total)}%` }} />
          </div>
        </div>
      )}
      {/* An open line, its buttons first, so the board stays in view while stepping. */}
      {!engine && shownLine && lineView && (
        <div className="panel p-3 text-sm" id="puzzle-line">
          <LineViewer
            title={lineView.kind === 'best' ? `The full line after ${solutionSan[0]}` : `What ${puzzle.playedSan} allowed`}
            line={shownLine.line}
            index={lineView.index}
            onIndex={(i) => setLineView({ ...lineView, index: i })}
            onClose={() => setLineView(null)}
            controlsFirst
          />
        </div>
      )}
      {toolsEl &&
        createPortal(
          <>
            <ShortcutsButton onClick={openKeys} />
            <EngineControls open={!!engine} onToggle={toggleEngine} show="toggle" compact />
          </>,
          toolsEl,
        )}
      <KeyboardShortcuts open={keysOpen} onClose={closeKeys} groups={PUZZLE_SHORTCUTS} />
      {/* The engine's display options and its lines in one card. */}
      {engine && (
        <div className="panel p-3 space-y-2.5">
          <EngineControls open onToggle={toggleEngine} show="options" />
          {settings.showSuggestions && <EngineLines result={live.settled ? live.result : null} fen={engineFen!} onPlayLine={onEngineMove} />}
        </div>
      )}
      {engine && (
        <EngineShortcuts
          played={puzzle.playedUci ? { uci: puzzle.playedUci, san: puzzle.playedSan, classification: puzzle.classification, mine: true } : undefined}
          bestUci={puzzle.solutionUci[0]}
          atStart={!engine.moves.length}
          onPlay={(moves) => setEngine({ ...engine, moves })}
        />
      )}
      {/* One card: what happened in your game, then (once done) what it cost and the links. */}
      {puzzle.lichess ? (
        <LichessInfoPanel info={puzzle.lichess} done={done} />
      ) : (
        <div className="panel p-3 text-sm space-y-2.5">
          <p className="flex items-center gap-1.5 flex-wrap">
            <span className="muted">You played</span>
            <span className="inline-flex items-center gap-1 font-bold">
              <ClassificationBadge c={puzzle.classification} size={16} /> {puzzle.playedSan}
            </span>
            {/* What it cost and what kind of mistake it was would give the answer away: shown once it's done. */}
            {done && (
              <span className="muted tabular-nums" title="Win chance your move lost">
                −{puzzle.winLoss.toFixed(0)}%
              </span>
            )}
            {done && stakeLabel(puzzle) && (
              <span className="chip font-bold" title="What the best move wins or saves compared with yours">
                {stakeLabel(puzzle)}
              </span>
            )}
            {puzzle.occurrences > 1 && (
              <span className="chip" style={{ color: 'var(--attention-ink)' }}>
                ×{puzzle.occurrences} games
              </span>
            )}
            {puzzle.occurrences === 1 && (puzzle.repeats ?? 0) > 0 && (
              <span className="chip" style={{ color: 'var(--attention-ink)' }} title="The same kind of mistake in your games in the 2 months before this one">
                Also in {puzzle.repeats} earlier game{puzzle.repeats === 1 ? '' : 's'}
              </span>
            )}
            {(done ? puzzle.motifs : [])
              .filter((m) => m !== 'long_think')
              .slice(0, 2)
              .map((m) => (
                <span key={m} className="chip">
                  {MOTIF_LABEL[m]}
                </span>
              ))}
          </p>
          {done && puzzle.explanation && <p>{puzzle.explanation}</p>}
          {/* Large screens have room for the moves that led here (the opening shows all of them below). */}
          {lastMoves.length > 0 && !leadUp.length && (
            <p className="hidden lg:block text-xs">
              <span className="muted">Before this: </span>
              <span className="font-mono">{lastMoves.join(' ')}</span>
            </p>
          )}
          {(game || leadUp.length > 0) && (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
              {game && (
                <Link className="underline muted inline-flex items-center gap-1 py-2.5 -my-2" to={`/game/${encodeURIComponent(game.id)}?ply=${puzzle.plies[puzzle.plies.length - 1] + 1}`} state={backTo('puzzle')}>
                  Open game <Icon name="next" size={12} />
                </Link>
              )}
              {leadUp.length > 0 && (
                // Open from the start on large screens, where there's room beside the board.
                <details className="w-full" open={typeof matchMedia !== 'undefined' && matchMedia('(min-width: 1024px)').matches}>
                  <summary className="cursor-pointer muted underline py-1">How the game got here</summary>
                  <p className="font-mono leading-relaxed mt-1.5">{leadUp.join(' ')}</p>
                </details>
              )}
            </div>
          )}
        </div>
      )}
    </BoardScreen>
  );
}

/** A small king in the colour to move (a plain square looked like a checkbox). */
function KingIcon({ white }: { white: boolean }) {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" className="shrink-0">
      <path
        d="M11 2h2v2h2v2h-2v2.2a4 4 0 012.9 6.3L18 19H6l2.1-4.5A4 4 0 0111 8.2V6H9V4h2zM5 20h14v2H5z"
        fill={white ? '#f1f7f3' : '#1a3530'}
        stroke={white ? '#0a1714' : '#a9c4ba'}
        strokeWidth="1"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** Lichess themes worth naming on a puzzle (the rest, like "short" or "advantage", say little). */
const THEME_LABEL: Record<string, string> = {
  fork: 'Fork',
  pin: 'Pin',
  skewer: 'Skewer',
  discoveredAttack: 'Discovered attack',
  doubleCheck: 'Double check',
  backRankMate: 'Back-rank mate',
  hangingPiece: 'Hanging piece',
  trappedPiece: 'Trapped piece',
  sacrifice: 'Sacrifice',
  deflection: 'Deflection',
  attraction: 'Attraction',
  xRayAttack: 'X-ray',
  defensiveMove: 'Defensive move',
  equality: 'Save the game',
  quietMove: 'Quiet move',
  intermezzo: 'In-between move',
  zugzwang: 'Zugzwang',
  advancedPawn: 'Advanced pawn',
  mateIn1: 'Mate in 1',
  mateIn2: 'Mate in 2',
  mateIn3: 'Mate in 3',
  exposedKing: 'Exposed king',
  attackingF2F7: 'Attack on f2/f7',
  rookEndgame: 'Rook endgame',
  pawnEndgame: 'Pawn endgame',
  promotion: 'Promotion',
};

/** Where a drill puzzle from the Lichess database comes from and what it is about. */
function LichessInfoPanel({ info, done }: { info: NonNullable<Puzzle['lichess']>; done: boolean }) {
  // The themes name the tactic, so they wait until the puzzle is done.
  const themes = done ? info.themes.filter((t) => THEME_LABEL[t]) : [];
  return (
    <div className="panel p-3 text-sm space-y-2">
      {/* The same one-row shape as "You played …" on your own puzzles. */}
      <p className="flex items-center gap-1.5 flex-wrap">
        <span className="muted">Lichess</span>
        <span className="font-bold">{SKILL_META[info.area].label}</span>
        <span className="chip tabular-nums" title="Lichess puzzle rating">
          {info.rating}
        </span>
        {themes.slice(0, 2).map((t) => (
          <span key={t} className="chip">
            {THEME_LABEL[t]}
          </span>
        ))}
      </p>
      <a className="text-sm underline muted inline-flex items-center gap-1" href={`https://lichess.org/training/${info.id}`} target="_blank" rel="noopener noreferrer">
        Open on lichess.org <Icon name="external" size={14} />
      </a>
    </div>
  );
}

/**
 * Due puzzles first, the most important and most recent games first (see puzzlePriority). When
 * practising beyond what's due, the ones you did longest ago come next, so recently solved ones
 * come last instead of first.
 */
function sortQueue(pool: Puzzle[], now = Date.now()): Puzzle[] {
  const quiet = (p: Puzzle) => (p.motifs.every((m) => QUIET.includes(m)) ? 1 : 0);
  return [...pool].sort((a, b) => {
    const ad = a.due <= now, bd = b.due <= now;
    if (ad !== bd) return ad ? -1 : 1;
    if (!ad) return a.due - b.due;
    return puzzlePriority(b, now) - puzzlePriority(a, now) || quiet(a) - quiet(b) || a.due - b.due;
  });
}

/** Where today's plan stands: due puzzles first, then the focus drill. */
function useTodaySession(puzzles: Puzzle[] | undefined, ext: Puzzle[] | undefined, minutes: SessionMinutes) {
  const stored = useLiveQuery(async () => (await db.kv.get(PROGRESS_KEY))?.value as TodayProgress | undefined, []);
  const focusStore = useLiveQuery(async () => (await db.kv.get(FOCUS_KEY))?.value as FocusStore | undefined, []);
  return useMemo(() => {
    const now = Date.now();
    const progress = progressFor(stored, now);
    const focus = focusStore?.current?.area;
    const t = SESSION_TARGETS[minutes];
    const due = (puzzles ?? []).filter((p) => p.due <= now).length;
    const targets = {
      puzzles: Math.min(t.puzzles, progress.puzzles + due),
      drill: focus && focus !== 'time' ? Math.min(t.drill, drillCount(puzzles ?? [], focus, ext ?? [], now)) : 0,
    };
    const stage: 'due' | 'drill' | 'done' = progress.puzzles < targets.puzzles ? 'due' : progress.drill < targets.drill ? 'drill' : 'done';
    return { progress, targets, focus, stage };
  }, [stored, focusStore, puzzles, ext, minutes]);
}

/** A slim row with one side's captured pieces and material lead (kept the same height when empty). */
/** Scrolls up just enough that the whole board (with its material rows) sits below the top bar. */
function scrollBoardIntoView(el: HTMLElement | null) {
  if (!el) return;
  const header = document.querySelector('header');
  const below = header && getComputedStyle(header).display !== 'none' ? header.getBoundingClientRect().bottom : 0;
  const top = el.getBoundingClientRect().top - below - 8;
  if (top < 0) window.scrollBy({ top, behavior: 'smooth' });
}

