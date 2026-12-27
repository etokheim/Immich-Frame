import { z } from 'zod';
import { APPEARANCE_MODES, BUILT_IN_THEMES, DEVICE_ID_RE, EVENING_MODES, upgradeEvening, upgradeSettings } from '@frame/shared';
import type { CreateActivityRequest, ControlCommand, FrameSettings, FrameStatusReport, MarkSeenRequest, ShownReport, UpdateDeviceRequest } from '@frame/shared';
const name = z.string().trim().min(1).max(120);
const id = z.string().min(1).max(120);
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
export const credentials = z.strictObject({username: z.string().trim().min(1).max(64), password: z.string().min(10).max(256)});
export const createUser = credentials.extend({role: z.enum(['admin','user']).default('user')});
export const profileEmail = z.email().max(254);
export const updateUser = z.strictObject({role:z.enum(['admin','user']).optional(),
  email:profileEmail.trim().toLowerCase().nullable().optional()}).refine(x => x.role !== undefined || x.email !== undefined);
export const changePassword = z.strictObject({currentPassword:credentials.shape.password, newPassword:credentials.shape.password});
export const removePassword = z.strictObject({currentPassword:credentials.shape.password});
export const updateAuth = z.strictObject({passwordLogin:z.enum(['all','admins','off']).nullable()});
export const birthday = z.strictObject({name, date:z.iso.date()});
export const birthdayPatch = birthday.partial().refine(b => b.name !== undefined || b.date !== undefined);
export const createFrame = z.strictObject({name, credentialId: id.optional()});
const timeZone = z.string().max(120).refine(zone => {
  try { new Intl.DateTimeFormat(undefined, {timeZone: zone}); return !/^[+-]/.test(zone); } catch { return false; }
});
const tempo = z.enum(['roleg','normal','livleg']), motion = z.enum(['full','redusert','ingen']);
const eveningMode = z.enum(['schedule','system','home_assistant','always','never']) satisfies z.ZodType<typeof EVENING_MODES[number]>;
const appearanceMode = z.enum(['system','home_assistant','schedule','light','dark']) satisfies z.ZodType<typeof APPEARANCE_MODES[number]>;
const themeRef = id.refine(v => BUILT_IN_THEMES.some(theme => theme.id === v));
// Older clients still send `evening.enabled` (→ mode) and no `appearance` (→ follows the evening mode).
export const frameSettings = z.preprocess(v => v && typeof v === 'object' ? upgradeSettings(v as Partial<FrameSettings>) : v, z.strictObject({
  themeId: id, tempo, motion, captions: z.boolean(), matchContent: z.boolean(),
  evening: z.preprocess(upgradeEvening, z.strictObject({mode: eveningMode, start: time, end: time, themeId: id.nullable(), dim: z.number().min(0).max(1)})),
  appearance: z.strictObject({mode: appearanceMode}),
  timeZone,
  pauseMinutes: z.number().int().min(0).max(240).optional(),
  livePhotos: z.boolean().optional(),
})) satisfies z.ZodType<FrameSettings>;
export const deviceId = z.string().regex(DEVICE_ID_RE);
export const deviceUpdate = z.strictObject({name: z.string().trim().min(1).max(60).optional(), overrides: z.strictObject({
  themeId: themeRef.nullable().optional(), appearance: appearanceMode.nullable().optional(), evening: eveningMode.nullable().optional(),
  dim: z.number().min(0.2).max(1).nullable().optional(), tempo: tempo.nullable().optional(), motion: motion.nullable().optional(), livePhotos: z.boolean().nullable().optional(),
  timeZone: timeZone.nullable().optional(),
}).optional()}) satisfies z.ZodType<UpdateDeviceRequest>;
export const framePatch = z.strictObject({name: name.optional(), settings: frameSettings.optional(), albumMode: z.enum(['all','selected']).optional()});
export const immichSettings = z.strictObject({url: z.url({protocol: /^https?$/}).max(2048).refine(raw => {
  const u = new URL(raw); return !u.username && !u.password && !u.search && !u.hash;
}).optional(), apiKey: z.string().trim().min(1).max(512)});
export const savedKey = z.strictObject({credentialId: id});
export const albumPatch = z.strictObject({excluded: z.boolean().optional(), selected: z.boolean().optional(), themeId: id.nullable().optional()});
export const hidePhoto = z.strictObject({assetId: id});
export const activityCreate = z.strictObject({assetId: id, type: z.enum(['comment','like']), comment: z.string().trim().min(1).max(2000).optional()})
  .refine(a => a.type !== 'comment' || !!a.comment) satisfies z.ZodType<CreateActivityRequest>;
export const statusReport = z.strictObject({viewport: z.strictObject({width: z.number().min(0), height: z.number().min(0), dpr: z.number().positive()}),
  themeId: id, chapterId: id.nullable(), visibleAssetIds: z.array(id).max(64), fps: z.number().min(0).nullable(), userAgent: z.string().max(1024), evening: z.boolean(),
  deviceId: deviceId.optional(), scheme: z.enum(['light','dark']).optional(),
  chapter: z.strictObject({kind:z.enum(['new','on_this_day','birthday','album_story','occasion','trip','vintage','mix']), title:z.string().max(1024).nullable()}).optional(),
}) satisfies z.ZodType<FrameStatusReport>;
export const shownReport = z.strictObject({assetIds: z.array(id).max(64), at: z.iso.datetime({offset: true})}) satisfies z.ZodType<ShownReport>;
export const command = z.discriminatedUnion('cmd', [
  z.strictObject({cmd: z.literal('next')}),
  z.strictObject({cmd: z.literal('show_new')}),
  z.strictObject({cmd: z.literal('reload')}),
  z.strictObject({cmd: z.literal('evening'), value: z.boolean().nullable()}),
  z.strictObject({cmd: z.literal('theme'), value: id.refine(v => BUILT_IN_THEMES.some(theme => theme.id === v)).nullable()}),
  z.strictObject({cmd: z.literal('dim'), value: z.number().min(0).max(1)}),
]) satisfies z.ZodType<ControlCommand>;
export const markSeen = z.strictObject({upTo: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER)}) satisfies z.ZodType<MarkSeenRequest>;
