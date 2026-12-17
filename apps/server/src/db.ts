import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { SQLInputValue } from 'node:sqlite';
import { DEFAULT_FRAME_OVERRIDES, upgradeSettings, type AlbumMode, type FrameOverrides, type FrameSettings } from '@frame/shared';
import type { components } from '@frame/immich-types';

type S = components['schemas'];
export interface User { id: string; username: string; password: string; role: 'admin' | 'user'; oidc_issuer: string | null; oidc_subject: string | null; email: string | null; display_name: string | null }
export interface Frame { id: string; owner_id: string; name: string; display_token: string; control_token: string; immich_url: string | null; api_key_enc: string | null;
  immich_user_id: string | null; immich_user_name: string | null; settings: string; control_overrides: string; synced_at: number | null; sync_error: string | null; sync_finished_at: number | null; sync_result: string | null; generation: number; notifications_seen: number;
  /** Saved key in immich_credentials (migration 6). `api_key_enc` is legacy and moved there at startup. */
  credential_id: string | null; album_mode: AlbumMode }
export interface Album { frame_id: string; id: string; name: string; description: string; updated_at: number; activity_enabled: number; excluded: number; theme: string | null; visible: number;
  /** Explicit choice for `selected` mode (migration 7). */
  selected: number;
  /** When the frame first saw the album; 0 for albums from the frame's first sync. */
  discovered_at: number | null;
  /** When the album's photos were first synced while included; null until then. */
  seeded_at: number | null }
export interface Credential { id: string; owner_id: string | null; immich_url: string; fingerprint: string; key_enc: string; immich_user_id: string; immich_user_name: string; created_at: number }
export interface Asset { id: string; frame_id: string; first_seen_at: number; initial_import: number; gone_at: number | null; data: string; uploader_name: string | null }
export type SyncAsset = {asset: S['AssetResponseDto']; uploaderName: string | null};
export const settingsOf = (f: Frame): FrameSettings => upgradeSettings(JSON.parse(f.settings) as FrameSettings);
/** A display device of a frame (migration 10, decision 0019). */
export interface Device { frame_id: string; id: string; name: string; overrides: string; created_at: number; updated_at: number;
  last_seen: number | null; report: string | null; report_at: number | null }
/** Is an album shown on the frame under its album mode? (SQL twin: `included()`.) */
export const albumIncluded = (mode: AlbumMode, a: Pick<Album, 'visible' | 'excluded' | 'selected'>) =>
  !!a.visible && (mode === 'selected' ? !!a.selected : !a.excluded);
/** SQL condition for an included frame_albums row aliased `fa`. */
export const included = (fa: string) =>
  `(${fa}.visible=1 AND CASE (SELECT album_mode FROM frames WHERE id=${fa}.frame_id) WHEN 'selected' THEN ${fa}.selected=1 ELSE ${fa}.excluded=0 END)`;
const notHidden = (a: string) => `NOT EXISTS (SELECT 1 FROM hidden_assets h WHERE h.frame_id=${a}.frame_id AND h.asset_id=${a}.id)`;
/** Stored overrides; a `paused` flag written before pause became per display (decision 0012) is dropped. */
export const overridesOf = (f: Frame): FrameOverrides => {
  const {evening,theme,dim} = {...DEFAULT_FRAME_OVERRIDES,...JSON.parse(f.control_overrides) as Partial<FrameOverrides>};
  return {evening,theme,dim};
};

const migrations = [
  `CREATE TABLE users(id TEXT PRIMARY KEY, username TEXT NOT NULL COLLATE NOCASE UNIQUE, password TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN ('admin','user')));
   CREATE TABLE sessions(id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users ON DELETE CASCADE, expires_at INTEGER NOT NULL);
   CREATE TABLE oidc_pending(id TEXT PRIMARY KEY, data TEXT NOT NULL, expires_at INTEGER NOT NULL);
   CREATE TABLE frames(id TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES users ON DELETE CASCADE, name TEXT NOT NULL,
       display_token TEXT NOT NULL UNIQUE, control_token TEXT NOT NULL, immich_url TEXT, api_key_enc TEXT,
       immich_user_id TEXT, immich_user_name TEXT, settings TEXT NOT NULL, synced_at INTEGER, sync_error TEXT, generation INTEGER NOT NULL DEFAULT 0);
   CREATE TABLE frame_albums(frame_id TEXT NOT NULL REFERENCES frames ON DELETE CASCADE, id TEXT NOT NULL, name TEXT NOT NULL,
       activity_enabled INTEGER NOT NULL, excluded INTEGER NOT NULL DEFAULT 0, theme TEXT, visible INTEGER NOT NULL DEFAULT 1, PRIMARY KEY(frame_id,id));
   CREATE TABLE assets(frame_id TEXT NOT NULL REFERENCES frames ON DELETE CASCADE, id TEXT NOT NULL, first_seen_at INTEGER NOT NULL,
       gone_at INTEGER, data TEXT NOT NULL, uploader_name TEXT, PRIMARY KEY(frame_id,id));
   CREATE TABLE album_assets(frame_id TEXT NOT NULL, album_id TEXT NOT NULL, asset_id TEXT NOT NULL, PRIMARY KEY(frame_id,album_id,asset_id),
       FOREIGN KEY(frame_id,album_id) REFERENCES frame_albums ON DELETE CASCADE, FOREIGN KEY(frame_id,asset_id) REFERENCES assets ON DELETE CASCADE);
   CREATE INDEX album_assets_by_asset ON album_assets(frame_id,asset_id);
   CREATE TABLE people(frame_id TEXT NOT NULL REFERENCES frames ON DELETE CASCADE, id TEXT NOT NULL, name TEXT NOT NULL, birth_date TEXT, PRIMARY KEY(frame_id,id));
   CREATE TABLE shown(id INTEGER PRIMARY KEY, frame_id TEXT NOT NULL, asset_id TEXT NOT NULL, at INTEGER NOT NULL,
       FOREIGN KEY(frame_id,asset_id) REFERENCES assets ON DELETE CASCADE);
   CREATE INDEX shown_recent ON shown(frame_id,at DESC,id DESC);
   CREATE TABLE frame_status(frame_id TEXT PRIMARY KEY REFERENCES frames ON DELETE CASCADE, report TEXT NOT NULL, received_at INTEGER NOT NULL);
   CREATE TABLE activity_seen(frame_id TEXT NOT NULL, album_id TEXT NOT NULL, id TEXT NOT NULL, PRIMARY KEY(frame_id,album_id,id),
       FOREIGN KEY(frame_id,album_id) REFERENCES frame_albums ON DELETE CASCADE);`,
  `ALTER TABLE users ADD COLUMN oidc_issuer TEXT;
   ALTER TABLE users ADD COLUMN oidc_subject TEXT;
   CREATE UNIQUE INDEX users_oidc_identity ON users(oidc_issuer,oidc_subject);
   CREATE TABLE birthdays(frame_id TEXT NOT NULL REFERENCES frames ON DELETE CASCADE, id TEXT NOT NULL, name TEXT NOT NULL,
       date TEXT NOT NULL, PRIMARY KEY(frame_id,id));
   ALTER TABLE frames ADD COLUMN sync_finished_at INTEGER;
   ALTER TABLE frames ADD COLUMN sync_result TEXT;`,
  `ALTER TABLE frame_albums ADD COLUMN description TEXT NOT NULL DEFAULT '';
   ALTER TABLE frame_albums ADD COLUMN updated_at INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE assets ADD COLUMN initial_import INTEGER NOT NULL DEFAULT 0;`,
  `ALTER TABLE frames ADD COLUMN control_overrides TEXT NOT NULL DEFAULT '{}';`,
  // 5: frame notifications and shared seen cursor.
  `CREATE TABLE notifications(seq INTEGER PRIMARY KEY AUTOINCREMENT, frame_id TEXT NOT NULL, id TEXT NOT NULL, album_id TEXT NOT NULL,
       asset_id TEXT NOT NULL, type TEXT NOT NULL CHECK(type IN ('like','comment')), comment TEXT, user_id TEXT NOT NULL, user_name TEXT NOT NULL,
       created_at TEXT NOT NULL, initial INTEGER NOT NULL DEFAULT 0, UNIQUE(frame_id,id),
       FOREIGN KEY(frame_id,album_id) REFERENCES frame_albums ON DELETE CASCADE);
   CREATE INDEX notifications_recent ON notifications(frame_id,seq DESC);
   ALTER TABLE frames ADD COLUMN notifications_seen INTEGER NOT NULL DEFAULT 0;`,
  // 6: saved Immich keys shared by frames. Existing per-frame keys are moved and de-duplicated at
  // startup by credentials.migrateLegacyKeys (re-encryption needs APP_SECRET).
  `CREATE TABLE immich_credentials(id TEXT PRIMARY KEY, owner_id TEXT REFERENCES users ON DELETE SET NULL, immich_url TEXT NOT NULL,
       fingerprint TEXT NOT NULL, key_enc TEXT NOT NULL, immich_user_id TEXT NOT NULL, immich_user_name TEXT NOT NULL, created_at INTEGER NOT NULL,
       UNIQUE(immich_url,fingerprint));
   ALTER TABLE frames ADD COLUMN credential_id TEXT REFERENCES immich_credentials(id) ON DELETE RESTRICT;
   CREATE INDEX frames_by_credential ON frames(credential_id);`,
  // 7: album mode. Existing frames already showed every album minus exclusions, so they keep mode 'all';
  // the explicit selection is seeded with what they show today. Albums synced so far count as seeded.
  `ALTER TABLE frames ADD COLUMN album_mode TEXT NOT NULL DEFAULT 'all' CHECK(album_mode IN ('all','selected'));
   ALTER TABLE frame_albums ADD COLUMN selected INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE frame_albums ADD COLUMN discovered_at INTEGER;
   ALTER TABLE frame_albums ADD COLUMN seeded_at INTEGER;
   UPDATE frame_albums SET selected=(visible=1 AND excluded=0), discovered_at=0,
       seeded_at=CASE WHEN visible=1 AND excluded=0 THEN (SELECT synced_at FROM frames f WHERE f.id=frame_albums.frame_id) END;`,
  // 8: photos hidden from one frame (Immich untouched).
  `CREATE TABLE hidden_assets(frame_id TEXT NOT NULL REFERENCES frames ON DELETE CASCADE, asset_id TEXT NOT NULL, hidden_at INTEGER NOT NULL,
       source TEXT NOT NULL CHECK(source IN ('admin','display')), PRIMARY KEY(frame_id,asset_id));`,
  // 9: evening.enabled → evening.mode ('schedule' | 'never').
  `UPDATE frames SET settings=json_set(json_remove(settings,'$.evening.enabled'),'$.evening.mode',
       CASE json_extract(settings,'$.evening.enabled') WHEN 0 THEN 'never' ELSE 'schedule' END)
     WHERE json_type(settings,'$.evening.enabled') IS NOT NULL;`,
  // 10: appearance (light/dark) split from evening mode, and per-device records with overrides (decision 0019).
  // The appearance follows the old evening mode; the stored evening theme (Kino) is kept, so a deployed frame
  // looks the same until its owner changes it.
  `UPDATE frames SET settings=json_set(settings,'$.appearance',json_object('mode',
       CASE json_extract(settings,'$.evening.mode') WHEN 'always' THEN 'dark' WHEN 'never' THEN 'light'
         WHEN 'system' THEN 'system' WHEN 'home_assistant' THEN 'home_assistant' ELSE 'schedule' END))
     WHERE json_type(settings,'$.appearance') IS NULL;
   CREATE TABLE IF NOT EXISTS devices(frame_id TEXT NOT NULL REFERENCES frames ON DELETE CASCADE, id TEXT NOT NULL, name TEXT NOT NULL,
       overrides TEXT NOT NULL DEFAULT '{}', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
       last_seen INTEGER, report TEXT, report_at INTEGER, PRIMARY KEY(frame_id,id));`,
  // 11: mirror of asset likes on the frame's albums (everyone's, the frame user's too) for the overview's
  // «Likt» tab. Rebuilt per album by every activity poll; existing frames fill it on their next poll.
  // Idempotent (IF NOT EXISTS), so re-running it on a rewound user_version is harmless.
  `CREATE TABLE IF NOT EXISTS likes(frame_id TEXT NOT NULL, album_id TEXT NOT NULL, id TEXT NOT NULL, asset_id TEXT NOT NULL, user_id TEXT NOT NULL,
       user_name TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY(frame_id,id),
       FOREIGN KEY(frame_id,album_id) REFERENCES frame_albums ON DELETE CASCADE);
   CREATE INDEX IF NOT EXISTS likes_by_asset ON likes(frame_id,asset_id);`,
  // 12: profile + admin-assigned migration email; expire old, longer-lived OIDC sessions.
  `ALTER TABLE users ADD COLUMN email TEXT COLLATE NOCASE;
   ALTER TABLE users ADD COLUMN display_name TEXT;
   DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE oidc_subject IS NOT NULL);`,
  // 13: instance settings set in the admin (password sign-in policy); env variables can still pin them.
  `CREATE TABLE IF NOT EXISTS instance_settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);`,
];
export class Store {
  readonly db: DatabaseSync;
  constructor(dir: string) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(join(dir, 'frame.db'));
    this.db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');
    this.transaction(() => {
      const version = this.get<{user_version: number}>('PRAGMA user_version')!.user_version;
      if (version > migrations.length) throw new Error('Database is newer than the application');
      for (const [i, migration] of migrations.entries()) if (i >= version) this.db.exec(`${migration} PRAGMA user_version=${i + 1}`);
    });
  }
  run(q: string, ...v: SQLInputValue[]) { return this.db.prepare(q).run(...v); }
  get<T>(q: string, ...v: SQLInputValue[]) { return this.db.prepare(q).get(...v) as T | undefined; }
  all<T>(q: string, ...v: SQLInputValue[]) { return this.db.prepare(q).all(...v) as T[]; }
  transaction<T>(f: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try { const value = f(); this.db.exec('COMMIT'); return value; } catch (e) { this.db.exec('ROLLBACK'); throw e; }
  }
  frame(id: string) { return this.get<Frame>('SELECT * FROM frames WHERE id=?', id); }
  albums(id: string, includeHidden = false) { return this.all<Album>(`SELECT * FROM frame_albums WHERE frame_id=? ${includeHidden ? '' : 'AND visible=1'} ORDER BY id`, id); }
  /** Albums shown on the frame under its album mode. */
  includedAlbums(id: string) { return this.all<Album>(`SELECT * FROM frame_albums fa WHERE frame_id=? AND ${included('fa')} ORDER BY id`, id); }
  memberships(frameId: string) {
    return this.all<{asset_id: string; album_id: string}>(`SELECT m.asset_id,m.album_id FROM album_assets m
      JOIN frame_albums fa ON fa.frame_id=m.frame_id AND fa.id=m.album_id
      WHERE m.frame_id=? AND ${included('fa')} AND NOT EXISTS (SELECT 1 FROM hidden_assets h WHERE h.frame_id=m.frame_id AND h.asset_id=m.asset_id)
      ORDER BY m.album_id,m.asset_id`,frameId);
  }
  photoCounts(frameId: string, since: number, now: number) {
    return this.get<{photos_total: number; new_photos_24h: number}>(`SELECT count(*) AS photos_total,
      count(*) FILTER (WHERE a.initial_import=0 AND a.first_seen_at>? AND a.first_seen_at<=?) AS new_photos_24h
      FROM assets a WHERE a.frame_id=? AND a.gone_at IS NULL AND ${notHidden('a')} AND EXISTS (
        SELECT 1 FROM album_assets m JOIN frame_albums fa ON fa.frame_id=m.frame_id AND fa.id=m.album_id
        WHERE m.frame_id=a.frame_id AND m.asset_id=a.id AND ${included('fa')}
      )`, since,now,frameId)!;
  }
  /** SQL condition: notification `n` points at an asset that is still in the frame's eligible set. */
  static readonly eligibleNotification = `EXISTS (SELECT 1 FROM assets a JOIN album_assets m ON m.frame_id=a.frame_id AND m.asset_id=a.id
      JOIN frame_albums fa ON fa.frame_id=m.frame_id AND fa.id=m.album_id
      WHERE a.frame_id=n.frame_id AND a.id=n.asset_id AND a.gone_at IS NULL AND ${notHidden('a')} AND ${included('fa')})`;
  notificationCounts(frameId: string) {
    return this.get<{unread: number; latest: number}>(`SELECT
      (SELECT count(*) FROM notifications n, frames f WHERE n.frame_id=? AND f.id=n.frame_id AND n.initial=0 AND n.seq>f.notifications_seen AND ${Store.eligibleNotification}) AS unread,
      (SELECT coalesce(max(seq),0) FROM notifications n WHERE n.frame_id=? AND ${Store.eligibleNotification}) AS latest`, frameId, frameId)!;
  }
  photo(frameId: string, assetId: string) {
    return this.assets(frameId, assetId)[0];
  }
  assets(frameId: string, assetId?: string) {
    // Rank eligible memberships once, using an activity-enabled album whenever possible.
    return this.all<Asset & {album_id: string; album_name: string; activity_enabled: number; theme: string | null}>(`WITH ranked AS (
      SELECT a.*, fa.id AS album_id, fa.name AS album_name, fa.activity_enabled, fa.theme,
             row_number() OVER (PARTITION BY a.id ORDER BY fa.activity_enabled DESC, fa.id) AS n
      FROM assets a JOIN album_assets m ON m.frame_id=a.frame_id AND m.asset_id=a.id
      JOIN frame_albums fa ON fa.frame_id=m.frame_id AND fa.id=m.album_id
      WHERE a.frame_id=? AND a.gone_at IS NULL AND ${included('fa')} AND ${notHidden('a')} ${assetId === undefined ? '' : 'AND a.id=?'}
    ) SELECT * FROM ranked WHERE n=1 ORDER BY id`, frameId, ...(assetId === undefined ? [] : [assetId]));
  }
}
