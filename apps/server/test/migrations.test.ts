import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, it } from 'vitest';
import { Store } from '../src/db.js';

it('migrates fresh and version-4 databases to the same version-13 schema', () => {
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
        expect(db.get('PRAGMA user_version')).toEqual({user_version: 13});
        expect(db.all('PRAGMA foreign_key_check')).toEqual([]);
        for (const name of ['notifications', 'immich_credentials', 'hidden_assets', 'devices', 'likes']) {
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
    try { expect(reopened.get('PRAGMA user_version')).toEqual({user_version: 13}); }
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
    // Start with the actual deployed version-9 schema, before appearance and likes existed.
    const first = new DatabaseSync(join(dir, 'frame.db'));
    first.exec(readFileSync(new URL('./schema-v9.sql', import.meta.url), 'utf8'));
    first.exec(`INSERT INTO users(id,username,password,role) VALUES('u','kari','x','admin');`);
    const modes = ['schedule','system','home_assistant','always','never'];
    const insert = first.prepare('INSERT INTO frames(id,owner_id,name,display_token,control_token,settings) VALUES(?,?,?,?,?,?)');
    for (const [i, mode] of modes.entries()) {
      insert.run(`f${i}`, 'u', 'R', `d${i}`, `c${i}`,
        JSON.stringify({themeId:'galleriveggen', evening:{mode, start:'20:00', end:'07:00', themeId:'kino', dim:0.85}}));
    }
    insert.run('set', 'u', 'R', 'dx', 'cx', JSON.stringify({evening:{mode:'never'}, appearance:{mode:'dark'}}));
    expect(first.prepare('PRAGMA user_version').get()).toEqual({user_version: 9});
    first.close();
    const rows = (db: Store) => db.all('SELECT type,name,tbl_name,sql FROM sqlite_schema ORDER BY type,name');
    const check = (db: Store) => {
      expect(db.get('PRAGMA user_version')).toEqual({user_version: 13});
      expect(db.get('PRAGMA integrity_check')).toEqual({integrity_check:'ok'});
      expect(db.all('PRAGMA foreign_key_check')).toEqual([]);
    };
    const freshDir = join(dir, 'fresh');
    const fresh = new Store(freshDir);
    const schema = rows(fresh);
    try { check(fresh); } finally { fresh.db.close(); }
    const db = new Store(dir);
    try {
      check(db);
      expect(rows(db)).toEqual(schema);
      const got = db.all<{id: string; settings: string}>('SELECT id,settings FROM frames ORDER BY id').map(r => [r.id, JSON.parse(r.settings)]);
      expect(Object.fromEntries(got.map(([id, s]) => [id, s.appearance.mode]))).toEqual({f0:'schedule', f1:'system', f2:'home_assistant', f3:'dark', f4:'light', set:'dark'});
      // a deployed frame keeps its evening theme (Kino) and dim level
      expect(got.find(([id]) => id === 'f0')![1].evening).toEqual({mode:'schedule', start:'20:00', end:'07:00', themeId:'kino', dim:0.85});
      expect(db.all('PRAGMA table_info(devices)').map((c: unknown) => (c as {name: string}).name)).toEqual(
        ['frame_id','id','name','overrides','created_at','updated_at','last_seen','report','report_at']);
    } finally { db.db.close(); }
    for (const path of [freshDir, dir]) {
      const reopened = new Store(path);
      try { check(reopened); expect(rows(reopened)).toEqual(schema); }
      finally { reopened.db.close(); }
    }
  } finally { rmSync(dir,{recursive:true,force:true}); }
});
