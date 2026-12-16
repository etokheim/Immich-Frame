-- SQLite schema at the last deployed version (4), before round 2.
CREATE TABLE users(id TEXT PRIMARY KEY, username TEXT NOT NULL COLLATE NOCASE UNIQUE, password TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN ('admin','user')));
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
       FOREIGN KEY(frame_id,album_id) REFERENCES frame_albums ON DELETE CASCADE);

ALTER TABLE users ADD COLUMN oidc_issuer TEXT;
   ALTER TABLE users ADD COLUMN oidc_subject TEXT;
   CREATE UNIQUE INDEX users_oidc_identity ON users(oidc_issuer,oidc_subject);
   CREATE TABLE birthdays(frame_id TEXT NOT NULL REFERENCES frames ON DELETE CASCADE, id TEXT NOT NULL, name TEXT NOT NULL,
       date TEXT NOT NULL, PRIMARY KEY(frame_id,id));
   ALTER TABLE frames ADD COLUMN sync_finished_at INTEGER;
   ALTER TABLE frames ADD COLUMN sync_result TEXT;

ALTER TABLE frame_albums ADD COLUMN description TEXT NOT NULL DEFAULT '';
   ALTER TABLE frame_albums ADD COLUMN updated_at INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE assets ADD COLUMN initial_import INTEGER NOT NULL DEFAULT 0;

ALTER TABLE frames ADD COLUMN control_overrides TEXT NOT NULL DEFAULT '{}';
PRAGMA user_version=4;
