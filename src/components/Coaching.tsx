import { useEffect, useId, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../db/schema';
import { SKILL_META, type SkillStat } from '../lib/insights/skills';
import { canCompare, focusDay, FOCUS_DAYS, MIN_FOCUS_GAMES, type AreaRank, type FocusResult, type FocusStore } from '../lib/training/focus';
import {
  pickFocus,
  STREAK_KEY,
  currentStreak,
  nextStreak,
  type Streak,
  type TodayPlan,
} from '../lib/training/today';
import type { AnalyzedGame } from '../lib/insights/compute';
import type { StoredGame } from '../lib/types';
import { itemLink, NextStep } from './NextStep';
import { Icon } from './Icon';
import { levelLabel } from '../lib/insights/baselines';
import { Sheet } from './Sheet';
import { useDrillStock } from '../hooks/useDrillStock';
import { useQueue } from '../hooks/useStores';

const fmt = (n: number) => (n >= 10 ? n.toFixed(0) : n.toFixed(1));
const tcName = (tc: string) => (tc === 'daily' || tc === 'classical' ? 'rapid' : tc);

/** Don't load charts, extra examples or their queries until requested. */
export function CoachingDetails({ children }: { children: ReactNode }) {
  // Keep an in-flight weekly note mounted if the player briefly closes the details.
  const [state, setState] = useState<'initial' | 'open' | 'closed'>('initial');
  const open = state === 'open';
  const id = useId();
  return (
    <div>
      <button
        className="muted hover:text-[var(--text)] flex items-center gap-2 mx-auto px-4 min-h-11 text-sm font-bold"
        onClick={() => setState(open ? 'closed' : 'open')}
        aria-expanded={open}
        aria-controls={id}
      >
        {open ? 'Hide details' : 'Show details'}
        <Icon name="chevronDown" size={16} className={open ? 'rotate-180' : ''} />
      </button>
      <div id={id} hidden={!open} className="space-y-4 mt-3">{state !== 'initial' && children}</div>
    </div>
  );
}

/** Recommendation and checklist share a single live plan, even when collapsed. */
export function HomePlan({ games, ag, children, details }: { games: StoredGame[]; ag: AnalyzedGame[]; children: ReactNode; details: ReactNode }) {
  const { plan, loading, general, drill, focus, puzzles } = useDrillStock(true, games);
  // null = no streak yet; undefined = still loading.
  const streak = useLiveQuery(async () => ((await db.kv.get(STREAK_KEY))?.value as Streak | undefined) ?? null, []);
  const pending = useQueue((s) => s.pending);

  // Finishing the plan extends the streak (once per day).
  useEffect(() => {
    if (loading || !plan.done || streak === undefined) return;
    const next = nextStreak(streak ?? undefined);
    if (next !== streak) void db.kv.put({ key: STREAK_KEY, value: next });
  }, [plan.done, streak, loading]);

  if (!puzzles) return <div className="skeleton h-40" />;
  const days = currentStreak(streak ?? undefined);
  const next = plan.items.find((i) => !i.done);

  return (
    <>
      {next ? (
        <NextStep
          item={next}
          review={next.game && ag.find((a) => a.game.id === next.game?.id)}
          puzzle={next.kind === 'drill' ? drill[0] : next.kind === 'puzzles' ? general[0] : undefined}
          focus={focus}
        />
      ) : loading ? (
        <div className="skeleton h-40" aria-busy="true" />
      ) : (
        <section className="panel p-6">
          <h2 className="font-extrabold text-2xl">{plan.done ? 'Done for today' : pending ? 'Preparing your plan' : 'You’re caught up'}</h2>
          <p className="muted mt-2">{plan.done ? 'Come back tomorrow for a fresh plan.' : pending ? 'Reviews and puzzles appear as your games are analysed.' : 'Play a new game to get another review.'}</p>
        </section>
      )}
      {children}
      <CoachingDetails>
        {loading ? <div className="skeleton h-40" /> : plan.items.length > 0 && <TodayChecklist plan={plan} days={days} />}
        {details}
      </CoachingDetails>
    </>
  );
}

function TodayChecklist({ plan, days }: { plan: TodayPlan; days: number }) {
  return (
    <section className="panel p-4 md:p-5">
      <div className="flex items-center gap-3 mb-3">
        <ProgressRing done={plan.items.filter((i) => i.done).length} total={plan.items.length} />
        <div className="flex-1 min-w-0">
          <h2 className="font-black text-2xl leading-none">Today</h2>
          <div className="muted text-sm font-semibold tabular-nums mt-1">
            {plan.done ? 'All done' : plan.items.length ? `~${Math.max(1, plan.minutesLeft)} min left` : 'Nothing yet'}
          </div>
        </div>
        {days > 0 && (
          <span
            title="Days in a row with the plan done"
            className="inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-sm font-black tabular-nums"
            style={{ color: 'var(--brass-ink)', background: 'color-mix(in srgb, var(--brass) 16%, transparent)' }}
          >
            <Icon name="flame" size={15} /> {days}
          </span>
        )}
      </div>

      <ul className="space-y-1.5">
        {plan.items.map((i) => (
          <li key={i.id}>
            <Link to={itemLink(i)} className="flex items-center gap-3 rounded-lg px-2 py-2 -mx-2 hover:bg-[var(--panel-2)]">
              <span
                className={`w-7 h-7 rounded-full shrink-0 flex items-center justify-center border-2 ${
                  i.done ? 'bg-[var(--felt)] border-transparent text-[var(--on-felt)]' : 'border-[var(--muted)]/40'
                }`}
                aria-label={i.done ? 'Done' : 'To do'}
              >
                {i.done && <Icon name="check" size={16} strokeWidth={3} />}
              </span>
              <span className="min-w-0 flex-1">
                <span className={`block font-semibold text-sm truncate ${i.done ? 'muted line-through' : ''}`}>{i.title}</span>
                <span className="block muted text-xs truncate">
                  {i.progress ? `${i.progress[0]}/${i.progress[1]} · ` : ''}
                  {i.detail}
                </span>
              </span>
              <Icon name="next" size={16} className="muted shrink-0" />
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** A ring that fills as today's items get done. */
function ProgressRing({ done, total }: { done: number; total: number }) {
  const r = 18;
  const c = 2 * Math.PI * r;
  const f = total ? done / total : 0;
  return (
    <svg width="46" height="46" viewBox="0 0 46 46" className="shrink-0" role="img" aria-label={`${done} of ${total} done`}>
      <circle cx="23" cy="23" r={r} fill="none" stroke="var(--panel-2)" strokeWidth="5" />
      <circle
        cx="23"
        cy="23"
        r={r}
        fill="none"
        stroke="var(--felt)"
        strokeWidth="5"
        strokeLinecap="round"
        strokeDasharray={`${c * f} ${c}`}
        transform="rotate(-90 23 23)"
        style={{ transition: 'stroke-dasharray var(--t-slow) var(--ease-out)' }}
      />
      <text x="23" y="27" textAnchor="middle" fontSize="12" fontWeight="900" fill="var(--text)">
        {done}/{total}
      </text>
    </svg>
  );
}

/** "You lose 9.1% win chance per game here; typical 1200 blitz players lose 5.4%: clearly more." */
/**
 * How an area compares with players at your rating, as the bar shows it: the colour follows the
 * numbers (15% either way), and "clearly" only when the difference is more than chance.
 */
export function compareCost(r: Pick<AreaRank, 'cost' | 'typical' | 'verdict'>): 'worse' | 'above' | 'typical' | 'below' | 'better' | undefined {
  if (r.typical === undefined) return undefined;
  if (r.verdict === 'worse') return 'worse';
  if (r.verdict === 'better') return 'better';
  return r.cost > r.typical * 1.15 ? 'above' : r.cost < r.typical * 0.85 ? 'below' : 'typical';
}

export function Comparison({ r, rating, timeClass }: { r: AreaRank; rating?: number; timeClass: string }) {
  return (
    <>
      You lose <b>{fmt(r.cost)}%</b> win chance per game here
      {r.typical !== undefined && rating ? (
        <>
          ; typical {Math.round(rating / 100) * 100} {tcName(timeClass)} players lose {fmt(r.typical)}%
          {
            {
              worse: ', so this clearly costs you more than most',
              above: ', so a bit more, though not clearly more than chance yet',
              typical: ', about the same',
              below: ', so a bit less, though not clearly more than chance yet',
              better: ', so you clearly do better than most',
            }[compareCost(r) ?? 'typical']
          }
        </>
      ) : null}
      .
    </>
  );
}

function FocusRecap({ result }: { result: FocusResult }) {
  const { baseline, sample, before, after } = result;
  const comparable = canCompare(result);
  return (
    <div className="rounded-lg bg-[var(--panel-2)] p-2.5 text-sm mb-3">
      <strong>Last focus: {SKILL_META[result.area].label}</strong>
      {baseline && sample && (
        <p>Games with mistakes in this area ({baseline.timeClass}): {baseline.mistakes} of {baseline.games} before, {sample.mistakes} of {sample.games} during the focus.</p>
      )}
      {comparable ? (
        <p>Win chance lost per relevant game: {fmt(before)}% → {fmt(after)}%{result.improved ? ' — lower in this sample.' : '.'}</p>
      ) : before === 0 && baseline && baseline.games >= MIN_FOCUS_GAMES ? (
        <p>No loss in the earlier games, so there’s no drop to measure.</p>
      ) : (
        <p>Not enough comparable games to measure a change.</p>
      )}
    </div>
  );
}

export function FocusHistory({ store, timeClass }: { store: FocusStore; timeClass: string }) {
  const { current, last } = store;
  const control = current?.baseline?.timeClass ?? timeClass;
  if (!current && !last) return null;
  return (
    <section className="panel p-5 space-y-2">
      {last && <FocusRecap result={last} />}
      {current && (
        <>
          <h2 className="font-bold">{SKILL_META[current.area].label} · day {focusDay(current)}/{FOCUS_DAYS}</h2>
          <p className="muted text-sm">This focus tracks your {control} games.</p>
          {current.checkedGames !== undefined && (
            <p className="muted text-sm">
              At the last check, {current.checkedGames} relevant {control} {current.checkedGames === 1 ? 'game' : 'games'}.
              {current.checkedGames < MIN_FOCUS_GAMES ? ` Need at least ${MIN_FOCUS_GAMES} to compare.` : ' Waiting for new games before checking again.'}
            </p>
          )}
          {current.area !== 'time' && <Link className="btn" to="/training?session=today&part=drill">Train</Link>}
        </>
      )}
    </section>
  );
}

export function FocusCard({ store, ranked, ag }: { store: FocusStore; ranked: AreaRank[]; ag: AnalyzedGame[] }) {
  const [picking, setPicking] = useState(false);
  const f = store.current;
  const meta = f && SKILL_META[f.area];
  return (
    <section className="panel p-5 sm:px-8 sm:py-6" aria-label="This week’s focus">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs font-extrabold uppercase tracking-widest muted">
          <Icon name="target" size={17} /> This week’s focus
        </div>
        <button className="muted text-sm font-semibold underline underline-offset-4 min-h-11 -my-3" onClick={() => setPicking(true)}>
          {f ? 'Change' : 'Choose'}
        </button>
      </div>
      <Link to="/weaknesses" className="flex items-center gap-1 font-extrabold text-xl hover:underline mt-3">
        {meta?.label ?? 'Choose a focus from your weaknesses'} <Icon name="next" className="muted shrink-0" size={17} />
      </Link>
      {meta && <p className="muted leading-relaxed mt-1.5 max-w-prose">{meta.habit}</p>}
      <Sheet open={picking} onClose={() => setPicking(false)} title="Choose your focus">
        <div className="grid gap-1">
          {ranked.map((x) => (
            <button
              key={x.area}
              className={`text-left rounded-lg px-3 py-2.5 hover:bg-[var(--panel-2)] ${x.area === f?.area ? 'bg-[var(--panel-2)]' : ''}`}
              onClick={async () => {
                await pickFocus(x.area, ag, store);
                setPicking(false);
              }}
            >
              <div className="flex items-center gap-2">
                <span className="font-semibold">{SKILL_META[x.area].label}</span>
                {x.area === f?.area && <span className="chip">current</span>}
                <span className="ml-auto muted text-sm tabular-nums">{fmt(x.cost)}% / game</span>
              </div>
              <div className="muted text-xs">{SKILL_META[x.area].about}</div>
            </button>
          ))}
        </div>
      </Sheet>
    </section>
  );
}

/**
 * What the skill bars' colours and tick mean, shown once wherever they're listed. The same colours
 * mean the same everywhere: amber = more than typical (look here), grey = about typical, mint = less.
 */
export function CostKey({ rating }: { rating?: number }) {
  const item = (mark: ReactNode, label: string) => (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
      {mark}
      {label}
    </span>
  );
  const dot = (color: string) => <span aria-hidden="true" className="inline-block w-2.5 h-2.5 rounded-full" style={{ background: color }} />;
  return (
    <p className="muted text-xs flex flex-wrap items-center gap-x-3 gap-y-1">
      {item(dot('var(--attention)'), 'More than typical')}
      {item(dot('var(--draw)'), 'About typical')}
      {item(dot('var(--win)'), 'Less than typical')}
      {item(
        <span aria-hidden="true" className="inline-block w-[3px] h-3 rounded-full bg-[var(--text)]" />,
        rating ? `Typical for ~${Math.round(rating / 100) * 100} players` : 'Typical at your rating',
      )}
    </p>
  );
}

/** Two bars: your cost and the typical cost at your rating, on a shared scale. */
export function CostBars({ cost, typical, max, verdict }: { cost: number; typical?: number; max: number; verdict?: AreaRank['verdict'] }) {
  const w = (v: number) => Math.max(2, Math.min(100, (100 * v) / Math.max(max, 0.01)));
  // The colour matches what the numbers say: more than typical is amber, less is green (see compareCost).
  const c = compareCost({ cost, typical, verdict });
  const worse = c === 'worse' || c === 'above';
  const better = c === 'better' || c === 'below';
  // One track: your bar, and a tick where players at your rating typically are.
  return (
    <div className="flex items-center gap-2 text-[11px] font-semibold tabular-nums">
      <span className="relative flex-1 h-2.5 rounded-full bg-[var(--panel-2)]">
        <span
          className="absolute left-0 top-0 bottom-0 rounded-full transition-[width] duration-(--t-slow)"
          style={{ width: `${w(cost)}%`, background: worse ? 'var(--attention)' : better ? 'var(--win)' : 'var(--draw)' }}
        />
        {typical !== undefined && (
          <span
            className="absolute -top-1 -bottom-1 w-[3px] -ml-px rounded-full bg-[var(--text)]"
            style={{ left: `${w(typical)}%` }}
            title={`Typical: ${fmt(typical)}%`}
          />
        )}
      </span>
      <span className="w-20 text-right">
        <b className="text-[var(--text)] text-xs">{fmt(cost)}%</b>
        {typical !== undefined && <span className="muted"> / {fmt(typical)}</span>}
      </span>
    </div>
  );
}

export function TrendChip({ trend }: { trend?: SkillStat['trend'] }) {
  if (trend === 'improving') return <span className="chip whitespace-nowrap" style={{ color: 'var(--felt-ink)' }}>↓ improving</span>;
  // "Slipping", not "worse": the bar colour already says how you compare with others; this is about you lately.
  if (trend === 'worsening') return <span className="chip whitespace-nowrap" style={{ color: 'var(--attention-ink)' }}>↑ slipping</span>;
  return null;
}

/** Home: the areas that cost you the most, compared with players at your rating. */
export function PointsCard({ ranked, stats, rating, timeClass, games }: { ranked: AreaRank[]; stats: SkillStat[]; rating?: number; timeClass: string; games: number }) {
  const top = ranked.filter((r) => r.score > 0).slice(0, 3);
  const max = Math.max(...top.map((r) => Math.max(r.cost, r.typical ?? 0)), 1);
  return (
    <section className="panel p-4">
      <div className="flex items-center justify-between gap-2 mb-1">
        <h2 className="font-bold">Where your points go</h2>
        <span className="muted text-xs">last {games} games</span>
      </div>
      <p className="muted text-xs mb-3">
        Win chance lost per game{top.some((r) => r.typical !== undefined) && rating ? `, compared with ${Math.round(rating / 100) * 100}-rated ${tcName(timeClass)} players` : ''}.
      </p>
      {!top.length ? (
        <p className="text-sm">No area stands out. Nice! Keep playing and check back.</p>
      ) : (
        <div className="space-y-3">
          {top.map((r) => (
            <div key={r.area}>
              <div className="flex items-center gap-2 mb-1">
                <span className="font-semibold text-sm">{SKILL_META[r.area].label}</span>
                <TrendChip trend={stats.find((s) => s.area === r.area)?.trend} />
                {r.level !== undefined && <span className="ml-auto muted text-xs">plays like {levelLabel(r.level.level)}</span>}
              </div>
              <CostBars cost={r.cost} typical={r.typical} max={max} verdict={r.verdict} />
            </div>
          ))}
          {top.some((r) => r.typical !== undefined) && <CostKey rating={rating} />}
        </div>
      )}
      <Link to="/insights?tab=skills" className="block text-center text-sm underline muted mt-3">
        Your full skill profile
      </Link>
    </section>
  );
}
