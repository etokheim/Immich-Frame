import { DEVICE_ID_RE, patchOverrides, type DeviceOverridesPatch, type KioskDevice } from "@frame/shared";

/**
 * Device identity (decision 0019). Several browsers can show the same display URL; each keeps its own
 * generated id in localStorage, so the server can keep per-device overrides. The last device record is
 * cached locally too, so overrides survive a reload while the server is unreachable.
 */
const ID_KEY = "immich-family-frame:device-id";
const recordKey = (frameId: string) => `immich-family-frame:device:${frameId}`;

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function storage(): Store | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null; // storage disabled
  }
}

function randomId(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** This browser's device id (created on first use). Null when localStorage is unavailable. */
export function deviceId(s: Store | null = storage()): string | null {
  if (!s) return null;
  try {
    const have = s.getItem(ID_KEY);
    if (have && DEVICE_ID_RE.test(have)) return have;
    const id = randomId();
    s.setItem(ID_KEY, id);
    return s.getItem(ID_KEY) === id ? id : null;
  } catch {
    return null;
  }
}

/** The cached device record, with a patch that has not reached the server yet (if any). */
export interface CachedDevice {
  device: KioskDevice;
  pending: DeviceOverridesPatch | null;
  pendingName?: string | null;
}

export function loadDevice(frameId: string, s: Store | null = storage()): CachedDevice | null {
  try {
    const raw = s?.getItem(recordKey(frameId));
    if (!raw) return null;
    const v = JSON.parse(raw) as CachedDevice;
    return v && v.device && typeof v.device.id === "string" && v.device.overrides && typeof v.device.overrides === "object" ? v : null;
  } catch {
    return null;
  }
}

export function saveDevice(frameId: string, v: CachedDevice, s: Store | null = storage()): void {
  try {
    s?.setItem(recordKey(frameId), JSON.stringify(v));
  } catch {
    /* quota: the server copy still holds */
  }
}

/**
 * The device record to run with: the server's, unless the local copy has changes the server has not seen
 * (saved offline) or is newer. Pending local changes are re-applied on top of the server's record.
 */
export function mergeDevice(server: KioskDevice | undefined, local: CachedDevice | null): CachedDevice | null {
  if (!server) return local;
  if (!local || local.device.id !== server.id) return { device: server, pending: null };
  if (local.pending || local.pendingName) {
    return {
      device: {
        ...server,
        name: local.pendingName ?? server.name,
        overrides: local.pending ? patchOverrides(server.overrides, local.pending) : server.overrides,
      },
      pending: local.pending,
      pendingName: local.pendingName ?? null,
    };
  }
  return Date.parse(local.device.updatedAt) > Date.parse(server.updatedAt) ? local : { device: server, pending: null };
}
