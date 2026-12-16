import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, it } from 'vitest';
import { Store } from '../src/db.js';

it('migrates fresh and version-4 databases to the same version-10 schema', () => {
  const dir = mkdtempSync(join(tmpdir(), 'frame-migrations-'));
  try {
    const upgrade = join(dir, 'upgrade');
    mkdirSync(upgrade);
    const seed = new DatabaseSync(join(upgrade, 'frame.db'));
    try { seedV4(seed); } finally { seed.close(); }
    const fresh = new Store(join(dir, 'fresh'));
    const migrated = new Store(upgrade);
    try {
      for (const db of [fresh, migrated]) {
        expect(db.get('PRAGMA user_version')).toEqual({user_version: 10});
        expect(db.all('PRAGMA foreign_key_check')).toEqual([]);
        for (const name of ['notifications', 'immich_credentials', 'hidden_assets', 'likes']) {
          expect(db.get("SELECT name FROM sqlite_schema WHERE type='table' AND name=?", name)).toBeDefined();
        }
      }
      const schema = (db: Store) => db.all("SELECT type,name,sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY name");
      expect(schema(migrated)).toEqual(schema(fresh));
      expect(migrated.get('SELECT notifications_seen,credential_id,album_mode,settings FROM frames')).toEqual({
        notifications_seen:0, credential_id:null, album_mode:'all', settings:'{"evening":{"mode":"never"}}',
      });
      expect(migrated.get('SELECT selected,discovered_at,seeded_at FROM frame_albums')).toEqual({selected:1,discovered_at:0,seeded_at:123});
    } finally {
      migrated.db.close();
      fresh.db.close();
    }
    const reopened = new Store(upgrade);
    try { expect(reopened.get('PRAGMA user_version')).toEqual({user_version: 10}); }
    finally { reopened.db.close(); }
  } finally { rmSync(dir,{recursive:true,force:true}); }
});

function seedV4(db: DatabaseSync) {
  db.exec(readFileSync(new URL('./schema-v4.sql', import.meta.url), 'utf8'));
  db.exec(`INSERT INTO users(id,username,password,role) VALUES('u','kari','x','admin');
    INSERT INTO frames(id,owner_id,name,display_token,control_token,synced_at,settings)
      VALUES('f','u','Ramme','d','c',123,'{"evening":{"enabled":false}}');
    INSERT INTO frame_albums(frame_id,id,name,activity_enabled) VALUES('f','a','Familien',1);`);
}
