import { useMemo } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { PLAYOUTS_KEY, conversionStats, playHref, type Playout } from '../lib/play/playouts';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../db/schema';
import { DEFAULT_FILTERS, useInsightData } from '../hooks/useInsightData';
import { MIN_PROFILE_GAMES, useSkills, type SkillsData } from '../hooks/useSkills';
import { useDrillStock } from '../hooks/useDrillStock';
import { CoachingDetails, Comparison, CostBars, CostKey, TrendChip } from '../components/Coaching';
import { Icon } from '../components/Icon';
import { MiniBoard } from '../components/MiniBoard';
import { EmptyState, EMPTY_FENS, PageHeader, Section } from '../components/ui';
import { areaOf, SKILL_META, type SkillStat } from '../lib/insights/skills';
import { moveLabel } from '../lib/insights/lastGame';
import { opponentName } from '../lib/games/build';
import { hideBestMove } from '../lib/review/hideBest';
import type { AreaRank } from '../lib/training/focus';
import { useLossVerdict } from '../hooks/useLossVerdict';
import { pickFocus, puzzleArea } from '../lib/training/today';
import { PUZZLE_LOG_KEY, areaTries, type PuzzleTry } from '../lib/training/puzzleLog';
import { backTo } from '../lib/backLink';
import type { Puzzle } from '../lib/types';

const fmt = (n: number) => (n >= 10 ? n.toFixed(0) : n.toFixed(1));

/** One habit, the same one as Home, even when the weekly choice isn't ranked first. */
export default function Weaknesses() {
  const data = useInsightData(DEFAULT_FILTERS);
  const { games, ag, loading } = data;
  const skills = useSkills(games, ag);
  if (loading) return <div className="skeleton h-64 max-w-3xl mx-auto" />;

  if (!skills.ready) {
    return (
      <div className="max-w-3xl mx-auto space-y-3">
        <PageHeader title="Weaknesses" desktopOnly />
        <Section>
          <EmptyState fen={EMPTY_FENS.mate} title="Not enough analysed games yet">
            Your weaknesses show once {MIN_PROFILE_GAMES} {skills.timeClass} games are analysed ({skills.ag.length} so far). It gets sharper with every game.
          </EmptyState>
        </Section>
      </div>
    );
  }

  return <WeeklyHabit skills={skills} data={data} />;
}

function WeeklyHabit({ skills, data }: { skills: SkillsData; data: ReturnType<typeof useInsightData> }) {
  const stock = useDrillStock(true, data.games);
  const ranked = skills.ranked.filter((r) => r.area !== 'time' || skills.timeClass !== 'daily');
  // The biggest leaks first: worse than typical (score > 0), then the largest costs.
  const worst = [...ranked.filter((r) => r.score > 0), ...ranked.filter((r) => r.score <= 0).sort((a, b) => b.cost - a.cost)];
  const focus = skills.focus.current?.area;
  const lead = worst.find((r) => r.area === focus) ?? worst[0];
  const stat = skills.profile.stats.find((s) => s.area === lead.area)!;
  return (
    <div className="max-w-3xl mx-auto space-y-4 md:pt-4">
      <PageHeader title="Weaknesses" desktopOnly />
      <HabitCard skills={skills} stat={stat} stock={stock} />
      <CoachingDetails key={lead.area}>
        <Breakdown skills={skills} data={data} lead={lead} stat={stat} ranked={worst} puzzles={stock.puzzles} />
      </CoachingDetails>
    </div>
  );
}

/** Prefer a recent mistake, but show a smaller slip if those are the only examples. */
function findExample(skills: SkillsData, stat: SkillStat) {
  const first = stat.examples.find((e) => e.fen);
  const recent = skills.ag.slice(-skills.profile.games).reverse();
  for (const a of recent) {
    const move = a.moves.find((m) => m.fenBefore && (first
      ? a.game.id === first.gameId && m.ply === first.ply
      : areaOf(m, a.game.timeClass !== 'daily') === stat.area));
    if (move) return { game: a.game, move };
  }
}

type DrillStock = ReturnType<typeof useDrillStock>;

function HabitCard({ skills, stat, stock }: { skills: SkillsData; stat: SkillStat; stock: DrillStock }) {
  const area = stat.area;
  const meta = SKILL_META[area];
  const active = area === skills.focus.current?.area;
  const example = findExample(skills, stat);
  const move = example?.move;
  const clock = area === 'time';
  const timeout = clock && !example && skills.ag.slice(-skills.profile.games).reverse().find((a) => a.game.endReason === 'timeout' && a.game.userResult === 'loss');
  const url = example ? `/game/${encodeURIComponent(example.game.id)}?ply=${example.move.ply + 1}`
    : timeout ? `/game/${encodeURIComponent(timeout.game.id)}` : undefined;
  const explain = move && hideBestMove(move.explanation ?? '', move.bestSan).split(/(?<=\.)\s/)[0];
  return (
    <section aria-label="One habit to practise" className="panel p-5 sm:p-8 space-y-5">
      <div>
        <div className="text-accent flex items-center gap-2 text-xs font-extrabold uppercase tracking-widest">
          <Icon name="target" size={17} /> {active ? 'This week’s focus' : 'A habit to try'}
        </div>
        <h2 className="mt-3 text-2xl sm:text-3xl font-extrabold tracking-tight">{meta.label}</h2>
        <p className="mt-2 leading-relaxed max-w-prose">{meta.habit}</p>
      </div>
      {example && move?.fenBefore && url ? (
        <Link className="flex items-center gap-4 sm:gap-6 group border-t border-[var(--border)] pt-5" to={url} state={backTo('Weaknesses')}>
          <div className="w-[34%] sm:w-44 shrink-0 group-hover:brightness-110">
            <MiniBoard fen={move.fenBefore} orientation={move.color === 'b' ? 'black' : 'white'} highlight={move.uci ? [move.uci.slice(0, 2), move.uci.slice(2, 4)] : []} />
          </div>
          <div className="min-w-0">
            <p className="text-sm muted truncate">Against {opponentName(example.game)}</p>
            <p className="font-bold text-lg sm:text-xl mt-1">You played {moveLabel(move)}</p>
            <p className="muted text-sm sm:text-base mt-1">
              {clock ? 'Was this a moment to slow down or to save time?' : explain && explain !== 'There was a better move.' ? explain : 'What would you play instead?'}
            </p>
            <span className={`inline-flex items-center gap-1 mt-3 text-sm font-bold ${clock && active ? 'btn btn-primary' : 'group-hover:underline'}`}>
              {clock && active ? 'Review clock' : 'See the move'} <Icon name="next" size={15} />
            </span>
          </div>
        </Link>
      ) : timeout ? (
        <p className="muted">You ran out of time against {opponentName(timeout.game)}. Look for where you spent the most time.</p>
      ) : (
        <p className="muted text-sm">No recent example in your {skills.timeClass} games yet.</p>
      )}
      {!active ? (
        <button className="btn btn-primary py-3" onClick={() => void pickFocus(area, skills.ag, skills.focus)}>Make it my focus</button>
      ) : !clock ? <DrillAction stock={stock} /> : timeout && url && (
        <Link className="btn btn-primary py-3" to={url} state={backTo('Weaknesses')}>Review your clock</Link>
      )}
    </section>
  );
}

function DrillAction({ stock }: { stock: DrillStock }) {
  const { loading, progress, targets } = stock;
  if (loading) return <div className="skeleton h-12 sm:w-48" aria-busy="true" />;
  if (!targets.drill) return <p className="muted">No focus puzzles available right now. Try this habit in your next game.</p>;
  if (progress.drill >= targets.drill) return <p className="text-accent font-bold">Focus drill complete for today.</p>;
  return (
    <Link className="btn btn-primary py-3 px-6 justify-center w-full sm:w-auto text-base" to="/training?session=today&part=drill">
      {progress.drill ? 'Continue' : 'Start'} focus drill <Icon name="next" size={17} />
    </Link>
  );
}

function Breakdown({ skills, data, lead, stat, ranked, puzzles }: {
  skills: SkillsData;
  data: ReturnType<typeof useInsightData>;
  lead: AreaRank;
  stat: SkillStat;
  ranked: AreaRank[];
  puzzles?: Puzzle[];
}) {
  const lossVerdict = useLossVerdict(data.games, data.ag);
  const log = useLiveQuery(async () => ((await db.kv.get(PUZZLE_LOG_KEY))?.value as PuzzleTry[] | undefined) ?? [], []);
  const playouts = useLiveQuery(async () => ((await db.kv.get(PLAYOUTS_KEY))?.value as Playout[] | undefined) ?? [], []);
  const own = useMemo(() => (puzzles ?? []).filter((p) => puzzleArea(p) === lead.area), [puzzles, lead.area]);
  const max = Math.max(...ranked.map((r) => Math.max(r.cost, r.typical ?? 0)), 1);

  return (
    <>
      <WeaknessCard r={lead} s={stat} max={max} rating={skills.rating} timeClass={skills.timeClass} puzzles={own} log={log ?? []} playouts={playouts ?? []} />
      <Link to="/losses" state={backTo('Weaknesses')} className="panel p-3.5 flex items-center gap-3 hover:bg-[var(--panel-2)]">
        <span className="w-9 h-9 rounded-full bg-[var(--panel-2)] grid place-items-center shrink-0">
          <Icon name="target" size={18} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block font-bold">Your last losses</span>
          {/* What they have in common, when there is something; the page has each game. */}
          <span className="block muted text-sm">{lossVerdict?.headline ?? 'What decided each one, and what they have in common.'}</span>
        </span>
        <Icon name="next" size={18} className="muted shrink-0" />
      </Link>
      {ranked.some((r) => r.typical !== undefined) && (
        <div className="px-1">
          <CostKey rating={skills.rating} />
        </div>
      )}
      <Section title="The other areas">
        <ul className="divide-y divide-[var(--border)] -my-1">
          {ranked.filter((r) => r.area !== lead.area).map((r) => (
            <li key={r.area} className="py-2.5">
              <div className="flex flex-wrap items-center gap-x-2 mb-1.5">
                <span className="font-semibold">{SKILL_META[r.area].label}</span>
                <TrendChip trend={skills.profile.stats.find((x) => x.area === r.area)?.trend} />
                <button
                  className="ml-auto text-sm muted underline min-h-11 shrink-0"
                  aria-label={`Set focus: ${SKILL_META[r.area].label}`}
                  onClick={() => void pickFocus(r.area, skills.ag, skills.focus)}
                >Set focus</button>
              </div>
              <CostBars cost={r.cost} typical={r.typical} max={max} verdict={r.verdict} />
            </li>
          ))}
        </ul>
        <p className="muted text-xs mt-3">
          Win chance lost per game in each area, last {skills.profile.games} {skills.timeClass} games.{' '}
          <Link to="/insights" className="underline">
            All statistics in Insights
          </Link>
          .
        </p>
      </Section>
    </>
  );
}

function WeaknessCard({
  r,
  s,
  max,
  rating,
  timeClass,
  puzzles,
  log,
  playouts,
}: {
  r: AreaRank;
  s: SkillStat;
  max: number;
  rating?: number;
  timeClass: string;
  puzzles: Puzzle[];
  log: PuzzleTry[];
  playouts: Playout[];
}) {
  const navigate = useNavigate();
  const conv = conversionStats(playouts);
  // Converting: play one of your won positions out against the engine.
  const playItOut = async () => {
    for (const ex of s.examples) {
      const m = (await db.analyses.get(ex.gameId))?.moves[ex.ply];
      if (m) return navigate(playHref(m.fenBefore, m.color, `game:${ex.gameId}:${ex.ply}`), { state: backTo('Weaknesses') });
    }
  };
  const meta = SKILL_META[r.area];
  const tries = areaTries(log, r.area);
  const left = puzzles.filter((p) => !p.doneAt).length;

  return (
    <section className="panel p-5 space-y-4">
      <div className="flex items-center gap-3">
        <h2 className="font-bold text-lg">Your progress in {meta.label.toLowerCase()}</h2>
        <TrendChip trend={s.trend} />
      </div>

      <div>
        <CostBars cost={r.cost} typical={r.typical} max={max} verdict={r.verdict} />
        <p className="text-sm mt-2">
          <Comparison r={r} rating={rating} timeClass={timeClass} />
        </p>
      </div>

      {s.examples.length > 1 && (
        <div>
          <div className="muted text-xs font-extrabold uppercase tracking-wider mb-2">More examples</div>
          {/* The moments themselves: the position, with the move you played marked. Tap one to open it. */}
          <ul className="grid grid-cols-3 gap-2.5 max-w-md">
            {s.examples.slice(1, 4).map((ex) => (
              <li key={ex.gameId + ex.ply}>
                <Link to={`/game/${encodeURIComponent(ex.gameId)}?ply=${ex.ply + 1}`} state={backTo('Weaknesses')} className="block group" title={ex.label || undefined} aria-label={`${ex.san}: open the moment`}>
                  {ex.fen ? (
                    <span className="block rounded-xl overflow-hidden group-hover:brightness-110">
                      <MiniBoard fen={ex.fen} orientation={ex.color === 'b' ? 'black' : 'white'} highlight={ex.uci ? [ex.uci.slice(0, 2), ex.uci.slice(2, 4)] : []} />
                    </span>
                  ) : (
                    <span className="block aspect-square rounded-xl bg-[var(--panel-2)]" />
                  )}
                  <span className="block font-bold text-sm tabular-nums mt-1.5 truncate">{ex.san}</span>
                </Link>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Progress as figures: your games, and your training. */}
      <div className="grid grid-cols-2 gap-2.5">
        <div className="rounded-2xl bg-[var(--panel-2)] p-3">
          <div className="muted text-[11px] font-extrabold uppercase tracking-wider">In your games</div>
          {s.recent !== undefined && s.earlier !== undefined ? (
            <>
              <div className="font-extrabold text-2xl tabular-nums tracking-tight mt-0.5" style={{ color: s.recent > s.earlier * 1.1 ? 'var(--attention-ink)' : s.recent < s.earlier * 0.9 ? 'var(--felt-ink)' : undefined }}>
                {fmt(s.recent)}%
              </div>
              <div className="muted text-xs font-semibold">
                per game in your last 10 · was {fmt(s.earlier)}%
              </div>
            </>
          ) : (
            <div className="muted text-sm mt-1">Shows once you have 20 analysed games.</div>
          )}
        </div>
        <div className="rounded-2xl bg-[var(--panel-2)] p-3">
          <div className="muted text-[11px] font-extrabold uppercase tracking-wider">In training</div>
          {r.area === 'time' ? (
            <div className="muted text-sm mt-1">Puzzles don't train the clock. The tip below is the exercise.</div>
          ) : tries.recent.tries >= 3 ? (
            // Every puzzle is new (none are repeated), so this measures applying the idea, not memory.
            <>
              <div className="font-extrabold text-2xl tabular-nums tracking-tight mt-0.5">
                {tries.recent.clean} of {tries.recent.tries}
              </div>
              <div className="muted text-xs font-semibold">
                new puzzles solved first time in 2 weeks{tries.before.tries >= 3 ? ` · before: ${tries.before.clean} of ${tries.before.tries}` : ''}
                {left > 0 ? ` · ${left} to do` : ''}
              </div>
            </>
          ) : puzzles.length ? (
            <>
              <div className="font-extrabold text-2xl tabular-nums tracking-tight mt-0.5">{left}</div>
              <div className="muted text-xs font-semibold">
                new puzzle{left === 1 ? '' : 's'} from your games to do{puzzles.length > left ? ` · ${puzzles.length - left} done` : ''}
              </div>
            </>
          ) : (
            <div className="muted text-sm mt-1">No puzzles from your games yet.</div>
          )}
        </div>
        {r.area === 'converting' && (
          <div className="rounded-2xl bg-[var(--panel-2)] p-3 col-span-2">
            <div className="muted text-[11px] font-extrabold uppercase tracking-wider">Playing it out</div>
            <div className="text-sm mt-1">{conv.tried ? `${conv.converted} of ${conv.tried} won positions converted against the engine.` : 'Play a won position from your games against the engine.'}</div>
          </div>
        )}
      </div>

      <div className="flex flex-wrap gap-2">
        {r.area === 'time' && (
          <p className="text-sm flex gap-1.5 w-full">
            <Icon name="bulb" size={16} className="text-accent shrink-0 mt-0.5" /> {meta.tip}
          </p>
        )}
        {r.area === 'converting' && s.examples.length > 0 && (
          <button className="btn !py-2 !text-sm" onClick={() => void playItOut()}>
            <Icon name="engine" size={16} /> Play it out
          </button>
        )}
      </div>
    </section>
  );
}
