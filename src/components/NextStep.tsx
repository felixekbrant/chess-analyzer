import { Link } from 'react-router-dom';
import { backTo } from '../lib/backLink';
import { opponentName } from '../lib/games/build';
import type { AnalyzedGame } from '../lib/insights/compute';
import { lastGameMoment, moveLabel } from '../lib/insights/lastGame';
import { SKILL_META, type SkillArea } from '../lib/insights/skills';
import type { TodayItem } from '../lib/training/today';
import type { Puzzle } from '../lib/types';
import { Icon } from './Icon';
import { MiniBoard } from './MiniBoard';

export function itemLink(i: TodayItem): string {
  if (i.kind === 'review' && i.game) return `/game/${encodeURIComponent(i.game.id)}?key=1`;
  if (i.kind === 'drill') return '/training?session=today&part=drill';
  return '/training?session=today';
}

export function NextStep({ item, review, puzzle, focus }: {
  item: TodayItem;
  review?: AnalyzedGame;
  puzzle?: Puzzle;
  focus?: SkillArea;
}) {
  const moment = review && lastGameMoment(review);
  const move = moment?.move;
  const fen = move?.fenBefore ?? puzzle?.fen;
  const drill = item.kind === 'drill';
  const resume = !!item.progress?.[0];
  const title = item.kind === 'review' ? 'Review your game' : drill && focus ? SKILL_META[focus].label : 'Find a better move';
  const reason = item.kind === 'review'
    ? move && review
      ? `See what changed after ${moveLabel(move)} against ${opponentName(review.game)}.`
      : `${item.game ? `Against ${opponentName(item.game)}. ` : ''}${moment?.headline ?? 'Look back at the key moments.'}`
    : drill ? 'Practise this week’s focus with fresh positions.' : 'Try positions where you lost ground in your own games.';
  const action = item.kind === 'review' ? 'Review key moments' : `${resume ? 'Continue' : 'Start'} ${drill ? 'focus drill' : 'puzzles'}`;
  return (
    <section
      aria-label="Your next step"
      className={`panel grid items-center gap-x-4 gap-y-5 p-5 sm:p-8 sm:gap-x-8 ${fen ? 'grid-cols-[minmax(0,1fr)_32%] sm:grid-cols-[minmax(0,1fr)_12rem]' : ''}`}
      style={{ background: 'color-mix(in srgb, var(--felt) 7%, var(--panel))' }}
    >
      <div className="min-w-0">
        <div className="flex items-center gap-2 text-xs font-extrabold uppercase tracking-widest text-accent">
          <Icon name="play" size={15} /> Up next
        </div>
        <h2 className="mt-3 text-2xl sm:text-3xl font-extrabold tracking-tight leading-tight [overflow-wrap:anywhere]">{title}</h2>
        <p className="muted mt-2 text-sm sm:text-base leading-relaxed max-w-md [overflow-wrap:anywhere]">{reason}</p>
      </div>
      {fen && (
        <div className="sm:row-span-2">
          <MiniBoard fen={fen} orientation={fen.split(' ')[1] === 'b' ? 'black' : 'white'} highlight={move?.uci ? [move.uci.slice(0, 2), move.uci.slice(2, 4)] : []} />
        </div>
      )}
      <Link className="btn btn-primary justify-center py-3 px-6 text-base col-span-full sm:col-span-1 sm:justify-self-start" to={itemLink(item)} state={backTo('Home')}>
        {action} <Icon name="next" size={17} />
      </Link>
    </section>
  );
}
