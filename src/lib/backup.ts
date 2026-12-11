import { ANALYSIS_MODEL_KEY, backfillPeakEval, markAnalysesStale, upgradeStoredAnalyses } from './analysis/upgrade';
import { RECHECK_KEY } from './analysis/recheck';
import { analysisQueue } from './engine/queue';
import { backfillPuzzleStakes } from './training/puzzles';
import { db, withoutPgn } from '../db/schema';
import { buildSummary } from './insights/summary';
import type { GameAnalysis, NewGame, Puzzle, Settings, StoredGame } from './types';
import type { KV } from '../db/schema';
import type { Table } from 'dexie';

/** Per-device display preferences, never overwritten by restoring a backup. */
const DEVICE_PREFS: (keyof Settings)[] = ['theme', 'boardTheme', 'showCoordinates', 'sounds', 'showEvalBar', 'showSuggestions', 'showBestMoves', 'autoNextPuzzle', 'analysisSpeed'];

export async function exportBackup() {
  const data = {
    version: 1,
    exportedAt: new Date().toISOString(),
    // PGNs are stored separately but exported inside each game, so the file format stays the same.
    games: await gamesWithPgn(),
    analyses: await db.analyses.toArray(),
    summaries: await db.summaries.toArray(),
    puzzles: await db.puzzles.toArray(),
    extPuzzles: await db.extPuzzles.toArray(),
    sync: await db.sync.toArray(),
    kv: await db.kv.toArray(),
  };
  // Gzipped where the browser can (about 6× smaller); plain JSON otherwise. Import reads both.
  const json = new Blob([JSON.stringify(data)], { type: 'application/json' });
  const gz = typeof CompressionStream !== 'undefined';
  const blob = gz ? await new Response(json.stream().pipeThrough(new CompressionStream('gzip'))).blob() : json;
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `chess-analyzer-backup-${new Date().toISOString().slice(0, 10)}.json${gz ? '.gz' : ''}`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

export async function importBackup(file: File): Promise<number> {
  const data = JSON.parse(await readBackupText(file));
  if (data.version !== 1 || !Array.isArray(data.games)) throw new Error('Not a Chess Analyzer backup file');
  markAnalysesStale();
  await db.transaction('rw', [db.games, db.pgns, db.analyses, db.summaries, db.puzzles, db.extPuzzles, db.sync, db.kv], async () => {
    const games = data.games as NewGame[];
    // A game you've reviewed on this device stays reviewed.
    const here = await db.games.bulkGet(games.map((g) => g.id));
    await db.games.bulkPut(games.map((g, i) => ({ ...withoutPgn(g), ...(here[i]?.reviewedAt && !g.reviewedAt ? { reviewedAt: here[i]!.reviewedAt } : {}) })));
    await db.pgns.bulkPut(games.filter((g) => g.pgn).map((g) => ({ gameId: g.id, pgn: g.pgn })));
    await db.analyses.bulkPut(data.analyses ?? []);
    if (data.summaries) {
      await db.summaries.bulkPut(data.summaries);
    } else {
      // Backups made before summaries existed: derive them.
      const colors = new Map<string, StoredGame['userColor']>(data.games.map((g: StoredGame) => [g.id, g.userColor]));
      await db.summaries.bulkPut(
        (data.analyses ?? []).filter((a: GameAnalysis) => colors.get(a.gameId)).map((a: GameAnalysis) => buildSummary(a, colors.get(a.gameId)!)),
      );
    }
    await db.puzzles.bulkPut(await keepDone(db.puzzles, data.puzzles ?? []));
    await db.extPuzzles.bulkPut(await keepDone(db.extPuzzles, data.extPuzzles ?? []));
    await db.sync.bulkPut(data.sync ?? []);
    // How this device looks and behaves stays as it is: a backup (possibly old) brings the
    // account and analysis settings, not the display preferences chosen here.
    const current = (await db.kv.get('settings'))?.value as Partial<Settings> | undefined;
    const kv = ((data.kv ?? []) as KV[]).map((row) => {
      if (row.key !== 'settings' || !current) return row;
      const keep = Object.fromEntries(DEVICE_PREFS.filter((k) => k in current).map((k) => [k, current[k]]));
      return { ...row, value: { ...(row.value as object), ...keep } };
    });
    await db.kv.bulkPut(kv);
    // The backup may hold analyses from an older model: check them all again.
    await db.kv.delete(ANALYSIS_MODEL_KEY);
    await db.kv.delete(RECHECK_KEY);
  });
  void upgradeStoredAnalyses()
    .then(() => backfillPeakEval())
    .then(() => backfillPuzzleStakes())
    .then(() => analysisQueue.recheckStored());
  return data.games.length;
}

/**
 * Puzzles are done once: one you've done on this device stays done, even when the backup was made
 * before you did it.
 */
async function keepDone<P extends Puzzle>(table: Table<P, string>, rows: P[]): Promise<P[]> {
  const here = await table.bulkGet(rows.map((p) => p.id));
  return rows.map((p, i) => {
    const h = here[i];
    if (h?.doneAt === undefined || p.doneAt !== undefined) return p;
    return { ...p, doneAt: h.doneAt, due: h.due, lastResult: h.lastResult, seenAt: h.seenAt, ...(h.lichess ? { lichess: h.lichess } : {}) };
  });
}

/** The backup's JSON text, gunzipping it first if it is a .gz file. */
async function readBackupText(file: Blob): Promise<string> {
  const head = new Uint8Array(await file.slice(0, 2).arrayBuffer());
  if (head[0] === 0x1f && head[1] === 0x8b) {
    if (typeof DecompressionStream === 'undefined') throw new Error('This browser cannot open compressed backups');
    return new Response(file.stream().pipeThrough(new DecompressionStream('gzip'))).text();
  }
  return file.text();
}

async function gamesWithPgn(): Promise<NewGame[]> {
  const pgns = new Map((await db.pgns.toArray()).map((p) => [p.gameId, p.pgn]));
  return (await db.games.toArray()).map((g) => ({ ...g, pgn: pgns.get(g.id) ?? '' }));
}
