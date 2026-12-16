import type { Hono } from 'hono';
import { patchOverrides, DEVICE_ID_RE } from '@frame/shared';
import type { AdminDevice, DeviceOverrides, KioskDevice, LiveFrameStatus, UpdateDeviceRequest } from '@frame/shared';
import { t } from '@frame/shared/i18n';
import type { Device, Frame, Store } from './db.js';
import { body, type AppEnv } from './http.js';
import * as schema from './schema.js';
import { ApiError, type FrameService } from './service.js';

/** Most devices a frame keeps; the least recently seen one goes when a new one appears (display tokens are shared). */
export const MAX_DEVICES = 24;

const iso = (ms: number) => new Date(ms).toISOString();
export const kioskDevice = (d: Device): KioskDevice => ({id:d.id, name:d.name, overrides:JSON.parse(d.overrides) as DeviceOverrides, updatedAt:iso(d.updated_at)});
export const adminDevice = (d: Device): AdminDevice => ({...kioskDevice(d), createdAt:iso(d.created_at),
  lastSeen:d.last_seen === null ? null : iso(d.last_seen),
  status:d.report && d.report_at !== null ? {...JSON.parse(d.report) as Omit<LiveFrameStatus,'receivedAt'>, receivedAt:iso(d.report_at)} : null});

export function listDevices(db: Store, frameId: string): Device[] {
  return db.all<Device>('SELECT * FROM devices WHERE frame_id=? ORDER BY coalesce(last_seen,created_at) DESC, id', frameId);
}

/** The device's row, created (named «Eining N») when it is new. Marks it seen. */
export function touchDevice(db: Store, frameId: string, id: string, when: number): Device {
  if (!DEVICE_ID_RE.test(id)) throw new ApiError(400,'invalid_device');
  return db.transaction(() => {
    const row = db.get<Device>('SELECT * FROM devices WHERE frame_id=? AND id=?', frameId, id);
    if (row) {
      db.run('UPDATE devices SET last_seen=? WHERE frame_id=? AND id=?', when, frameId, id);
      return {...row, last_seen:when};
    }
    const old = db.all<{id: string}>('SELECT id FROM devices WHERE frame_id=? ORDER BY coalesce(last_seen,created_at) DESC, id', frameId);
    for (const d of old.slice(MAX_DEVICES - 1)) db.run('DELETE FROM devices WHERE frame_id=? AND id=?', frameId, d.id);
    // the lowest free number, so names stay short after a device is forgotten
    const names = new Set(db.all<{name: string}>('SELECT name FROM devices WHERE frame_id=?', frameId).map(r => r.name));
    let n = 1;
    while (names.has(t('device.defaultName', {n}))) n++;
    const name = t('device.defaultName', {n});
    db.run('INSERT INTO devices(frame_id,id,name,overrides,created_at,updated_at,last_seen) VALUES(?,?,?,?,?,?,?)', frameId, id, name, '{}', when, when, when);
    return db.get<Device>('SELECT * FROM devices WHERE frame_id=? AND id=?', frameId, id)!;
  });
}

function updateDevice(db: Store, frameId: string, row: Device, input: UpdateDeviceRequest, when: number): Device {
  const overrides = input.overrides ? patchOverrides(JSON.parse(row.overrides) as DeviceOverrides, input.overrides) : JSON.parse(row.overrides) as DeviceOverrides;
  db.run('UPDATE devices SET name=?, overrides=?, updated_at=? WHERE frame_id=? AND id=?', input.name ?? row.name, JSON.stringify(overrides), when, frameId, row.id);
  return db.get<Device>('SELECT * FROM devices WHERE frame_id=? AND id=?', frameId, row.id)!;
}

/** Status report from a device: kept per device beside the frame's latest report. */
export function recordDeviceStatus(db: Store, frameId: string, id: string, report: unknown, when: number): void {
  touchDevice(db, frameId, id, when);
  db.run('UPDATE devices SET report=?, report_at=? WHERE frame_id=? AND id=?', JSON.stringify(report), when, frameId, id);
}

/** Display-token routes: a kiosk edits its own device on its Settings page. */
export function mountDeviceDisplay(app: Hono<AppEnv>, service: FrameService, now: () => number, limited: (c: never, next: () => Promise<void>) => Promise<void>) {
  const db = service.store;
  app.put('/api/f/:token/devices/:deviceId', limited as never, async c => {
    const f = c.get('frame'), id = c.req.param('deviceId');
    // the admin preview is not a device
    if (c.req.header('X-Frame-Preview') === '1') throw new ApiError(403,'preview');
    if (!schema.deviceId.safeParse(id).success) throw new ApiError(400,'invalid_device');
    const input = await body(c, schema.deviceUpdate);
    const current = db.frame(f.id);
    if (current?.display_token !== f.display_token) throw new ApiError(404,'unknown_frame');
    const row = updateDevice(db, f.id, touchDevice(db, f.id, id, now()), input, now());
    const device = kioskDevice(row);
    service.publish(f.id, {type:'device', device});
    return c.json(device);
  });
}

/** Admin routes under /api/frames/:frameId (authenticated, frame ownership checked by the caller's middleware). */
export function mountDeviceAdmin(app: Hono<AppEnv>, service: FrameService, now: () => number) {
  const db = service.store;
  const find = (f: Frame, id: string) => {
    const row = db.get<Device>('SELECT * FROM devices WHERE frame_id=? AND id=?', f.id, id);
    if (!row) throw new ApiError(404,'unknown_device');
    return row;
  };
  app.get('/api/frames/:frameId/devices', c => c.json(listDevices(db, c.get('frame').id).map(adminDevice)));
  app.patch('/api/frames/:frameId/devices/:deviceId', async c => {
    const f = c.get('frame'), input = await body(c, schema.deviceUpdate);
    const row = updateDevice(db, f.id, find(f, c.req.param('deviceId')), input, now());
    service.publish(f.id, {type:'device', device:kioskDevice(row)});
    return c.json(adminDevice(row));
  });
  app.delete('/api/frames/:frameId/devices/:deviceId', c => {
    const f = c.get('frame'), row = find(f, c.req.param('deviceId'));
    db.run('DELETE FROM devices WHERE frame_id=? AND id=?', f.id, row.id);
    // the device itself falls back to the frame's defaults; it re-registers on its next config fetch
    service.publish(f.id, {type:'device', device:{...kioskDevice(row), overrides:{}, updatedAt:iso(now())}});
    return c.body(null, 204);
  });
}
