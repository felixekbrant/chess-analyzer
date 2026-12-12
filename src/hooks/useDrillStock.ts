import { useEffect, useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db, getSettings } from '../db/schema';
import { opponentName } from '../lib/games/build';
import type { FocusStore } from '../lib/training/focus';
import { playerRating, topUpDrill } from '../lib/training/lichess';
import { isSmall } from '../lib/training/puzzles';
import { RETIRED } from '../lib/training/srs';
import { buildToday, FOCUS_KEY, PROGRESS_KEY, sessionStock, type TodayProgress } from '../lib/training/today';
import type { StoredGame } from '../lib/types';

const NO_GAMES: StoredGame[] = [];

/** Home and Training must plan from the same snapshot, before the first board is pinned. */
export function useDrillStock(enabled: boolean, games = NO_GAMES) {
  const snapshot = useLiveQuery(() => db.transaction('r', db.puzzles, db.extPuzzles, db.kv, async () => {
    const [all, settings, [f, p]] = await Promise.all([
      db.puzzles.toArray(), getSettings(), enabled ? db.kv.bulkGet([FOCUS_KEY, PROGRESS_KEY]) : [],
    ]);
    const puzzles = settings.smallPuzzles ? all : all.filter((x) => !isSmall(x));
    const focus = (f?.value as FocusStore | undefined)?.current?.area;
    // Observe future inserts from a top-up too, without loading the growing retired history.
    const ext = focus && focus !== 'time' ? await db.extPuzzles.where('due').below(RETIRED).toArray() : [];
    return { all, puzzles, ext, focus, minutes: settings.sessionMinutes, stored: p?.value as TodayProgress | undefined };
  }), [enabled]);
  const session = useMemo(() => {
    const { minutes = 15, puzzles = [], ext = [], focus, stored } = snapshot ?? {};
    const stock = sessionStock(enabled ? puzzles : [], ext, minutes, focus, stored);
    const plan = buildToday({ ...stock, minutes, games, focus, due: stock.general.length, opponent: opponentName });
    return { ...stock, focus, plan, targets: plan.targets };
  }, [snapshot, games, enabled]);
  const { focus, missing } = session;
  const request = enabled && focus && missing ? `${focus}:${missing}` : '';
  const [unavailable, setUnavailable] = useState('');
  useEffect(() => {
    if (!request || !focus) {
      setUnavailable('');
      return;
    }
    let cancelled = false;
    void (async () => {
      const rating = playerRating(games.length ? games : await db.games.toArray());
      if (cancelled) return;
      const added = await topUpDrill(focus, rating, missing);
      if (!added && !cancelled) setUnavailable(request);
    })().catch(() => { if (!cancelled) setUnavailable(request); });
    return () => { cancelled = true; };
  }, [request, focus, missing, games]);
  return { ...session, allPuzzles: snapshot?.all, puzzles: snapshot?.puzzles, loading: !snapshot || (!!request && unavailable !== request) };
}
