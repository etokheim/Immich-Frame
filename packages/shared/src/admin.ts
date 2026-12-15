import type { FrameSettings } from './frame.js';
import type { FrameStatusReport } from './events.js';
import type { ChapterInfo } from './programme.js';

export type UserRole = 'admin' | 'user';
export type AuthMode = 'local' | 'oidc' | 'both';
export interface HealthResponse { ok: true; buildId: string }
export interface AdminUser { id: string; username: string; role: UserRole; authProvider: 'local' | 'oidc' }
export interface Credentials { username: string; password: string }
export interface OnboardingStatus {
  required: boolean;
  authMode: AuthMode;
  localLoginEnabled: boolean;
  localOnboardingEnabled: boolean;
  oidc: { buttonText: string; startUrl: string } | null;
}
export interface ChangePasswordRequest { currentPassword: string; newPassword: string }
export interface CreateUserRequest extends Credentials { role?: UserRole }
export interface UpdateUserRequest { role: UserRole }
export interface CreateFrameRequest { name: string }
export interface UpdateFrameRequest { name?: string; settings?: FrameSettings }
export interface SetImmichRequest { url?: string; apiKey: string }
export interface NamedIdentity { id: string; name: string }
export interface AdminAlbum {
  id: string; name: string; assetCount: number; activityEnabled: boolean;
  sharedBy: NamedIdentity | null; excluded: boolean; themeId: string | null;
}
export interface UpdateAlbumRequest { excluded?: boolean; themeId?: string | null }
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
  displayToken: string; displayUrl: string; controlToken: string; controlYaml: string;
  syncedAt: string | null; syncError: string | null; lastSync: SyncResult | null;
  status: LiveFrameStatus | null;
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
  frameAncestors: string; immichUrl: string | null; albumFilter: boolean; buildId: string;
}

export interface AdminTheme {
  id: string; name: string; role: 'main' | 'chapter'; tone: 'light' | 'dark';
}
export const BUILT_IN_THEMES: readonly AdminTheme[] = [
  { id: 'galleriveggen', name: 'Galleriveggen', role: 'main', tone: 'light' },
  { id: 'kino', name: 'Kino', role: 'main', tone: 'dark' },
];
