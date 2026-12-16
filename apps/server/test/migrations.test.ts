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
        for (const name of ['notifications', 'immich_credentials', 'hidden_assets', 'devices']) {
          expect(db.get("SELECT name FROM sqlite_schema WHERE type='table' AND name=?", name)).toBeDefined();
        }
      }
      const schema = (db: Store) => db.all("SELECT type,name,sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY name");
      expect(schema(migrated)).toEqual(schema(fresh));
      expect(migrated.get('SELECT notifications_seen,credential_id,album_mode,settings FROM frames')).toEqual({
        notifications_seen:0, credential_id:null, album_mode:'all', settings:'{"evening":{"mode":"never"},"appearance":{"mode":"light"}}',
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

it('migration 10 derives the appearance from the evening mode and keeps the stored evening theme', () => {
  const dir = mkdtempSync(join(tmpdir(), 'frame-migration10-'));
  try {
    const first = new Store(dir);
    // back to version 9 with frames stored before the appearance split
    first.db.exec(`DROP TABLE devices; PRAGMA user_version=9;
      INSERT INTO users(id,username,password,role) VALUES('u','kari','x','admin');`);
    const modes = ['schedule','system','home_assistant','always','never'];
    for (const [i, mode] of modes.entries()) {
      first.run('INSERT INTO frames(id,owner_id,name,display_token,control_token,settings) VALUES(?,?,?,?,?,?)', `f${i}`, 'u', 'R', `d${i}`, `c${i}`,
        JSON.stringify({themeId:'galleriveggen', evening:{mode, start:'20:00', end:'07:00', themeId:'kino', dim:0.85}}));
    }
    first.run('INSERT INTO frames(id,owner_id,name,display_token,control_token,settings) VALUES(?,?,?,?,?,?)', 'set', 'u', 'R', 'dx', 'cx',
      JSON.stringify({evening:{mode:'never'}, appearance:{mode:'dark'}}));
    first.db.close();
    const db = new Store(dir);
    try {
      expect(db.get('PRAGMA user_version')).toEqual({user_version: 10});
      const got = db.all<{id: string; settings: string}>('SELECT id,settings FROM frames ORDER BY id').map(r => [r.id, JSON.parse(r.settings)]);
      expect(Object.fromEntries(got.map(([id, s]) => [id, s.appearance.mode]))).toEqual({f0:'schedule', f1:'system', f2:'home_assistant', f3:'dark', f4:'light', set:'dark'});
      // a deployed frame keeps its evening theme (Kino) and dim level
      expect(got.find(([id]) => id === 'f0')![1].evening).toEqual({mode:'schedule', start:'20:00', end:'07:00', themeId:'kino', dim:0.85});
      expect(db.all('PRAGMA table_info(devices)').map((c: unknown) => (c as {name: string}).name)).toEqual(
        ['frame_id','id','name','overrides','created_at','updated_at','last_seen','report','report_at']);
    } finally { db.db.close(); }
  } finally { rmSync(dir,{recursive:true,force:true}); }
});
