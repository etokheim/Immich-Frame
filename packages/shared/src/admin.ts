import type { DeviceOverrides, FrameSettings, Scheme } from './frame.js';
import type { FrameStatusReport } from './events.js';
import type { ChapterInfo } from './programme.js';

export type UserRole = 'admin' | 'user';
export type AuthMode = 'local' | 'oidc' | 'both';
export interface HealthResponse { ok: true; buildId: string }
/**
 * `authProvider` is `oidc` when the account has an SSO identity and no password (SSO only).
 * `password` / `sso` list the sign-in methods; an account can have both (linked from «Konto»).
 */
export interface AdminUser { id: string; username: string; role: UserRole; email?: string; displayName?: string; authProvider: 'local' | 'oidc'; password: boolean; sso: boolean }
/**
 * Password sign-in policy when SSO is configured: everyone, administrators only (break-glass), or nobody.
 * Set in «Instans» unless the AUTH_PASSWORD_LOGIN environment variable pins it (`source: 'env'`).
 */
export type PasswordLogin = 'all' | 'admins' | 'off';
export interface PasswordLoginPolicy { value: PasswordLogin; source: 'env' | 'setting' | 'default'; locked: boolean }
export interface UpdateAuthRequest { passwordLogin: PasswordLogin | null }
/** Pending «take over» of an unused SSO-created account after linking from «Konto». */
export interface LinkTakeover { username: string; displayName?: string }
export interface Credentials { username: string; password: string }
export interface OnboardingStatus {
  required: boolean;
  authMode: AuthMode;
  localLoginEnabled: boolean;
  /** `admins`: the password form is for administrators only (shown folded on the login page). */
  passwordLogin: PasswordLogin;
  localOnboardingEnabled: boolean;
  oidc: { buttonText: string; startUrl: string } | null;
}
export interface ChangePasswordRequest { currentPassword: string; newPassword: string }
export interface CreateUserRequest extends Credentials { role?: UserRole }
export interface UpdateUserRequest { role: UserRole }
/** `credentialId` connects the new frame to a saved Immich key right away (validated first). */
export interface CreateFrameRequest { name: string; credentialId?: string }
/**
 * Album selection: `all` shows every album the Immich frame user can see (owned and shared) except
 * excluded ones, and picks up new albums at the next sync; `selected` shows only the chosen albums.
 */
export type AlbumMode = "all" | "selected";
export interface UpdateFrameRequest { name?: string; settings?: FrameSettings; albumMode?: AlbumMode }
/** Either a new key (optionally with a URL override) or a saved key by id. Key secrets never leave the server. */
export type SetImmichRequest = { url?: string; apiKey: string } | { credentialId: string };
export interface NamedIdentity { id: string; name: string }
export interface AdminAlbum {
  id: string; name: string; assetCount: number; activityEnabled: boolean;
  sharedBy: NamedIdentity | null;
  /** Hidden in `all` mode. */
  excluded: boolean;
  /** Chosen in `selected` mode. */
  selected: boolean;
  /** Shown on the frame under the current album mode. */
  included: boolean;
  /** First seen by the frame (after its first sync) within the past seven days. */
  isNew: boolean;
  themeId: string | null;
}
export interface UpdateAlbumRequest { excluded?: boolean; selected?: boolean; themeId?: string | null }
/** A saved Immich API key, referenced by id. The secret is never sent to browsers. */
export interface ImmichKey {
  id: string; immichUrl: string; frameUser: NamedIdentity; createdAt: string;
  /** All frames using this key, including ones the caller cannot open. */
  frameCount: number;
  /** The frames using this key that the caller can open. */
  frames: { id: string; name: string }[];
}
/** A photo hidden from one frame. Immich is untouched. */
export interface HiddenPhoto {
  assetId: string; hiddenAt: string; source: "admin" | "display";
  takenAt: string | null; albumName: string | null;
  /** Admin-session thumbnail URL (the display proxy refuses hidden photos). */
  thumbUrl: string;
}
export interface HidePhotoRequest { assetId: string }
export interface BirthdayInput { name: string; date: string }
export type UpdateBirthdayRequest = Partial<BirthdayInput>;
export interface Birthday extends BirthdayInput { id: string }
/** GET /api/frames/{frameId}/programme-preview?at={ISO timestamp with zone}&count={1..100} */
export type ProgrammePreview = (Pick<ChapterInfo, 'kind' | 'title'> & { photoCount: number })[];
export interface LiveFrameStatus extends FrameStatusReport { receivedAt: string }
export interface SyncCounts { assets: number; added: number }
export type SyncResult = { at: string } & ({ result: SyncCounts; error: null } | { result: null; error: string });
export interface AdminFrame {
  id: string; ownerId: string; name: string; settings: FrameSettings;
  immichUrl: string | null; configured: boolean; frameUser: NamedIdentity | null;
  /** The saved Immich key this frame uses, or null. */
  credentialId: string | null;
  albumMode: AlbumMode;
  /** Album counts from the last sync (`total` = visible to the frame user). */
  albums: { total: number; included: number; excluded: number; selected: number };
  hiddenCount: number;
  displayToken: string; displayUrl: string; controlToken: string; controlYaml: string;
  syncedAt: string | null; syncError: string | null; lastSync: SyncResult | null;
  status: LiveFrameStatus | null;
  /** Display devices of this frame, most recently seen first (decision 0019). */
  devices: AdminDevice[];
}
export const REQUIRED_IMMICH_PERMISSIONS = [
  'user.read', 'album.read', 'asset.read', 'asset.view', 'activity.read', 'activity.create', 'activity.delete', 'person.read',
] as const;
export type ImmichPermission = typeof REQUIRED_IMMICH_PERMISSIONS[number];
export interface ImmichValidation { missingPermissions: ImmichPermission[] }
export type SetImmichResponse = AdminFrame & { validation: ImmichValidation };
export interface AdminApiError { error: string; detail?: string; missingPermissions?: ImmichPermission[] }

/** GET /api/instance (admin): read-only instance configuration from the environment. No secrets. */
export interface InstanceInfo {
  appUrl: string; authMode: AuthMode; localLoginEnabled: boolean; breakGlass: boolean;
  oidc: { issuer: string; buttonText: string; adminGroups: boolean } | null;
  passwordLogin: PasswordLoginPolicy;
  /** Users who could not sign in under each stricter policy (no SSO identity linked). */
  passwordOnly: { admins: number; users: number };
  frameAncestors: string; immichUrl: string | null; albumFilter: boolean; buildId: string;
}

export interface AdminTheme {
  id: string; name: string; role: 'main' | 'chapter';
  /** Default scheme (the first of `schemes`). */
  tone: Scheme;
  /** Appearances the theme has (decision 0019); a theme with one keeps it whatever the device asks for. */
  schemes: readonly Scheme[];
}
/** Mirrors the kiosk theme manifests (apps/kiosk test checks they agree). */
export const BUILT_IN_THEMES: readonly AdminTheme[] = [
  { id: 'galleriveggen', name: 'Galleriveggen', role: 'main', tone: 'light', schemes: ['light', 'dark'] },
  { id: 'kino', name: 'Kino', role: 'main', tone: 'dark', schemes: ['dark'] },
  { id: 'jul', name: 'Jul', role: 'main', tone: 'dark', schemes: ['dark'] },
  { id: 'nyttar', name: 'Nyttår', role: 'main', tone: 'dark', schemes: ['dark'] },
  { id: 'bursdag', name: 'Bursdag', role: 'main', tone: 'light', schemes: ['light'] },
  { id: 'kjokkenbordet', name: 'Kjøkkenbordet', role: 'main', tone: 'light', schemes: ['light', 'dark'] },
  { id: 'stille', name: 'Stille', role: 'main', tone: 'light', schemes: ['light', 'dark'] },
  { id: 'lysbilete', name: 'Lysbilete', role: 'chapter', tone: 'dark', schemes: ['dark'] },
];

/** A display device of a frame as the admin sees it (decision 0019). */
export interface AdminDevice {
  id: string; name: string; overrides: DeviceOverrides;
  createdAt: string; updatedAt: string;
  /** Last config fetch or status report; null if never. */
  lastSeen: string | null;
  /** The device's last status report (viewport, theme, evening, scheme), or null. */
  status: LiveFrameStatus | null;
}
