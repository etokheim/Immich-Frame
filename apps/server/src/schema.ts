import { z } from 'zod';
import { BUILT_IN_THEMES, EVENING_MODES, upgradeEvening } from '@frame/shared';
import type { CreateActivityRequest, ControlCommand, FrameSettings, FrameStatusReport, KioskControlRequest, MarkSeenRequest, ShownReport } from '@frame/shared';
const name = z.string().trim().min(1).max(120);
const id = z.string().min(1).max(120);
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
export const credentials = z.strictObject({username: z.string().trim().min(1).max(64), password: z.string().min(10).max(256)});
export const createUser = credentials.extend({role: z.enum(['admin','user']).default('user')});
export const profileEmail = z.email().max(254);
export const updateUser = z.strictObject({role:z.enum(['admin','user']).optional(),
  email:profileEmail.trim().toLowerCase().nullable().optional()}).refine(x => x.role !== undefined || x.email !== undefined);
export const changePassword = z.strictObject({currentPassword:credentials.shape.password, newPassword:credentials.shape.password});
export const birthday = z.strictObject({name, date:z.iso.date()});
export const birthdayPatch = birthday.partial().refine(b => b.name !== undefined || b.date !== undefined);
export const createFrame = z.strictObject({name, credentialId: id.optional()});
export const frameSettings = z.strictObject({themeId: id, tempo: z.enum(['roleg','normal','livleg']), motion: z.enum(['full','redusert','ingen']),
  captions: z.boolean(), matchContent: z.boolean(),
  // Older clients still send `enabled`; it maps to mode 'schedule' / 'never'.
  evening: z.preprocess(upgradeEvening, z.strictObject({mode: z.enum(['schedule','system','home_assistant','always','never']) satisfies z.ZodType<typeof EVENING_MODES[number]>,
    start: time, end: time, themeId: id, dim: z.number().min(0).max(1)})),
  timeZone: z.string().max(120).refine(zone => {
    try { new Intl.DateTimeFormat(undefined, {timeZone: zone}); return !/^[+-]/.test(zone); } catch { return false; }
  }),
  pauseMinutes: z.number().int().min(0).max(240).optional(),
}) satisfies z.ZodType<FrameSettings>;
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
  chapter: z.strictObject({kind:z.enum(['new','on_this_day','birthday','album_story','occasion','trip','vintage','mix']), title:z.string().max(1024).nullable()}).optional(),
}) satisfies z.ZodType<FrameStatusReport>;
export const shownReport = z.strictObject({assetIds: z.array(id).max(64), at: z.iso.datetime({offset: true})}) satisfies z.ZodType<ShownReport>;
export const command = z.discriminatedUnion('cmd', [
  z.strictObject({cmd: z.literal('pause')}),
  z.strictObject({cmd: z.literal('resume')}),
  z.strictObject({cmd: z.literal('next')}),
  z.strictObject({cmd: z.literal('show_new')}),
  z.strictObject({cmd: z.literal('reload')}),
  z.strictObject({cmd: z.literal('evening'), value: z.boolean().nullable()}),
  z.strictObject({cmd: z.literal('theme'), value: id.refine(v => BUILT_IN_THEMES.some(theme => theme.id === v)).nullable()}),
  z.strictObject({cmd: z.literal('dim'), value: z.number().min(0).max(1)}),
]) satisfies z.ZodType<ControlCommand>;
export const markSeen = z.strictObject({upTo: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER)}) satisfies z.ZodType<MarkSeenRequest>;
export const kioskControl = z.strictObject({cmd: z.enum(['pause','resume'])}) satisfies z.ZodType<KioskControlRequest>;
