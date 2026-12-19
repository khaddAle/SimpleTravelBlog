import { z } from 'zod';
import { blockArraySchema } from './blocks.js';
import type { TrackStats } from './track/build.js';
import type { TrackRow } from './track/simplify.js';

/**
 * Request/response DTO schemas shared by backend (validation) and frontend
 * (typing + client-side pre-validation). The backend zod parse is authoritative.
 */

// --- shared scalars ---
export const isoCountrySchema = z
  .string()
  .length(2)
  .regex(/^[A-Z]{2}$/, 'ISO 3166-1 alpha-2, uppercase');

export const latSchema = z.number().min(-90).max(90);
export const lngSchema = z.number().min(-180).max(180);
export const postStatusSchema = z.enum(['draft', 'published']);
export const roleSchema = z.enum(['admin', 'editor']);

/**
 * Query-string boolean. `z.coerce.boolean()` maps any non-empty string (incl.
 * "false") to `true`, so parse truthy tokens explicitly. Absent → false.
 */
export const queryBooleanSchema = z
  .union([z.boolean(), z.string()])
  .optional()
  .transform((v) =>
    v === true || (typeof v === 'string' && /^(true|1|yes|on)$/i.test(v.trim())),
  );

// --- auth ---
export const loginRequestSchema = z.object({
  username: z.string().min(1).max(64),
  password: z.string().min(1).max(1024),
});
export type LoginRequest = z.infer<typeof loginRequestSchema>;

export const userDtoSchema = z.object({
  id: z.string(),
  username: z.string(),
  role: roleSchema,
});
export type UserDto = z.infer<typeof userDtoSchema>;

/** Self-service password change: current password + new password (twice). */
export const changePasswordRequestSchema = z
  .object({
    oldPassword: z.string().min(1).max(1024),
    newPassword: z.string().min(8).max(1024),
    newPasswordConfirm: z.string().min(1).max(1024),
  })
  .refine((v) => v.newPassword === v.newPasswordConfirm, {
    message: 'new passwords do not match',
    path: ['newPasswordConfirm'],
  })
  .refine((v) => v.oldPassword !== v.newPassword, {
    message: 'new password must differ from the old one',
    path: ['newPassword'],
  });
export type ChangePasswordRequest = z.infer<typeof changePasswordRequestSchema>;

// --- tracks ---
/** A post's UTC offset for photo times and the replay clock: −12 h…+14 h in 30 min steps. */
export const utcOffsetMinutesSchema = z.number().int().min(-720).max(840).multipleOf(30);

/** A GPX track attached to a post: display label, plus a photo filename prefix (with two tracks). */
export const postTrackRefSchema = z.object({
  trackId: z.string().min(1).max(64),
  label: z.string().trim().min(1).max(40),
  prefix: z.string().max(40).optional(),
});
export type PostTrackRef = z.infer<typeof postTrackRefSchema>;

/** 0–2 tracks per post, each at most once. */
export const postTracksSchema = z
  .array(postTrackRefSchema)
  .max(2)
  .refine((ts) => new Set(ts.map((t) => t.trackId)).size === ts.length, {
    message: 'track used twice',
  });

/** Stats of the full track, computed at upload. `start`/`end` are epoch ms (UTC). */
export const trackStatsSchema = z.object({
  distance: z.number().nonnegative(),
  ascent: z.number().nonnegative(),
  descent: z.number().nonnegative(),
  movingMs: z.number().nonnegative(),
  start: z.number(),
  end: z.number(),
  minEle: z.number(),
  maxEle: z.number(),
}) satisfies z.ZodType<TrackStats>;

/** Admin view of an uploaded track. */
export const trackDtoSchema = z.object({
  id: z.string(),
  originalFilename: z.string(),
  name: z.string(),
  stats: trackStatsSchema,
});
export type TrackDto = z.infer<typeof trackDtoSchema>;

const trackRowSchema = z.tuple([z.number(), z.number(), z.number(), z.number(), z.number()]);

/**
 * A photo's computed spot on a track, without its filename. For a photo placed
 * by time, `t` is its capture time: the replay shows it, so it is public.
 */
export const trackPhotoSchema = z.object({
  imageId: z.string(),
  track: z.number().int().min(0).max(1),
  t: z.number(),
  where: z.enum(['on', 'before', 'after', 'notime']),
});
export type TrackPhoto = z.infer<typeof trackPhotoSchema>;

/** Reader payload of `GET /api/public/posts/:id/tracks`, loaded lazily. */
export const publicTrackDataSchema = z.object({
  utcOffsetMinutes: utcOffsetMinutesSchema,
  tracks: z
    .array(
      z.object({
        label: z.string(),
        stats: trackStatsSchema,
        moving: z.array(z.tuple([z.number(), z.number()])),
        points: z.array(trackRowSchema) satisfies z.ZodType<TrackRow[]>,
      }),
    )
    .max(2),
  photos: z.array(trackPhotoSchema),
});
export type PublicTrackData = z.infer<typeof publicTrackDataSchema>;

/** Editor preview: where the post's photos land for the given tracks and offset. */
export const trackPreviewRequestSchema = z.object({
  tracks: z.array(postTrackRefSchema).min(1).max(2),
  utcOffsetMinutes: utcOffsetMinutesSchema.optional(),
  imageIds: z.array(z.string()).max(1000),
});
export type TrackPreviewRequest = z.infer<typeof trackPreviewRequestSchema>;

export const trackPreviewResponseSchema = z.object({
  suggestion: z.object({ offset: utcOffsetMinutesSchema, reason: z.string() }),
  /** The offset the placement used: the requested one, else the suggestion. */
  utcOffsetMinutes: utcOffsetMinutesSchema,
  photos: z.array(trackPhotoSchema),
});
export type TrackPreviewResponse = z.infer<typeof trackPreviewResponseSchema>;

// --- posts ---
export const postMetadataSchema = z.object({
  title: z.string().min(1).max(200),
  subtitle: z.string().max(300).optional(),
  postDate: z.string().datetime(),
  country: isoCountrySchema,
  placeName: z.string().min(1).max(200),
  lat: latSchema,
  lng: lngSchema,
  tripId: z.string().optional(),
  tracks: postTracksSchema.optional(),
  utcOffsetMinutes: utcOffsetMinutesSchema.optional(),
});

export const createPostRequestSchema = postMetadataSchema.extend({
  blocks: blockArraySchema,
  // Optional lifecycle fields for the importer (publish-on-import). An
  // interactive create omits both and the post is created as a draft with
  // publishedAt stamped on first publish.
  status: postStatusSchema.optional(),
  publishedAt: z.string().datetime().optional(),
  // Optional per-post cover image (imported posts carry one). References an
  // image shortId; counts toward the image refcount / delete-guard.
  coverImageId: z.string().optional(),
});
export type CreatePostRequest = z.infer<typeof createPostRequestSchema>;

export const updatePostRequestSchema = createPostRequestSchema.partial().extend({
  status: postStatusSchema.optional(),
});
export type UpdatePostRequest = z.infer<typeof updatePostRequestSchema>;

/**
 * A draft snapshot: the editable post payload plus a save timestamp. A published
 * post carries one of these (in `PostDto.draft`) while it has unpublished edits —
 * autosave writes here so readers keep seeing the live article until the editor
 * promotes the draft via "Veröffentlichen".
 */
export const postDraftSchema = postMetadataSchema.extend({
  blocks: blockArraySchema,
  coverImageId: z.string().optional(),
  savedAt: z.string(),
});
export type PostDraft = z.infer<typeof postDraftSchema>;

/** Post as returned to clients. Ids are opaque shortIds, dates ISO strings. */
export const postDtoSchema = z.object({
  id: z.string(),
  title: z.string(),
  subtitle: z.string().optional(),
  blocks: blockArraySchema,
  postDate: z.string(),
  country: isoCountrySchema,
  placeName: z.string(),
  lat: latSchema,
  lng: lngSchema,
  tripId: z.string().optional(),
  coverImageId: z.string().optional(),
  tracks: postTracksSchema.optional(),
  utcOffsetMinutes: utcOffsetMinutesSchema.optional(),
  // Sidecar map of natural pixel dimensions keyed by imageId, for the image
  // shortIds this post references. Populated only by the public single-post
  // route so the reader can render natural ratios SSR/first-paint without layout
  // shift; admin responses omit it.
  images: z
    .record(
      z.string(),
      z.object({ width: z.number().int().positive(), height: z.number().int().positive() }),
    )
    .optional(),
  status: postStatusSchema,
  publishedAt: z.string().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
  // Present only on a published post that has unpublished autosaved edits. The
  // editor seeds from it to continue the in-progress draft. Only editor routes
  // set it (`toEditorPostDto`); public answers never carry it. Its presence is
  // the authoritative `hasPendingDraft` signal for the editor.
  draft: postDraftSchema.optional(),
});
export type PostDto = z.infer<typeof postDtoSchema>;

/** Light acknowledgement returned by the autosave (draft) endpoint. */
export const draftAckSchema = z.object({
  savedAt: z.string(),
  hasPendingDraft: z.boolean(),
});
export type DraftAck = z.infer<typeof draftAckSchema>;

/**
 * Lightweight public post projection for list views (archive, landing, search,
 * next-post lookup). Carries no `blocks`, so list endpoints never ship article bodies.
 */
export const publicPostHeadSchema = z.object({
  id: z.string(),
  title: z.string(),
  subtitle: z.string().optional(),
  postDate: z.string(),
  country: isoCountrySchema,
  placeName: z.string(),
  coverImageId: z.string().optional(),
  tripId: z.string().optional(),
});
export type PublicPostHead = z.infer<typeof publicPostHeadSchema>;

/**
 * Admin list projection: the public head fields plus the editorial state
 * (`status`) and whether a published post carries an unpublished draft.
 */
export const postSummarySchema = publicPostHeadSchema.extend({
  status: postStatusSchema,
  hasPendingDraft: z.boolean(),
});
export type PostSummary = z.infer<typeof postSummarySchema>;

// --- trips ---
export const createTripRequestSchema = z.object({
  name: z.string().min(1).max(120),
});
export type CreateTripRequest = z.infer<typeof createTripRequestSchema>;

/** Rename a trip — same payload as create; the shortId stays stable. */
export const updateTripRequestSchema = createTripRequestSchema;
export type UpdateTripRequest = z.infer<typeof updateTripRequestSchema>;

export const tripDtoSchema = z.object({
  id: z.string(),
  name: z.string(),
  postCount: z.number().int().nonnegative().optional(),
});
export type TripDto = z.infer<typeof tripDtoSchema>;

// --- images ---
export const imageDtoSchema = z.object({
  id: z.string(),
  originalFilename: z.string(),
  mime: z.string(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  displayUrl: z.string(),
  thumbUrl: z.string(),
  // EXIF capture date (ISO), when the upload carried one. Absent for images
  // uploaded before capture-date retention and for inputs with no EXIF.
  takenAt: z.string().optional(),
  createdAt: z.string(),
});
export type ImageDto = z.infer<typeof imageDtoSchema>;

export const imageVariantSchema = z.enum(['display', 'thumb']);
export type ImageVariant = z.infer<typeof imageVariantSchema>;

export const uploadAcceptedSchema = z.object({
  uploadId: z.string(),
  imageId: z.string(),
});
export type UploadAccepted = z.infer<typeof uploadAcceptedSchema>;

// --- pagination ---
export const paginationQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});
export type PaginationQuery = z.infer<typeof paginationQuerySchema>;

export const imageListQuerySchema = paginationQuerySchema.extend({
  q: z.string().max(200).optional(),
  orphansOnly: queryBooleanSchema,
  sort: z
    .enum(['newest', 'oldest', 'filename', 'taken-newest', 'taken-oldest'])
    .default('newest'),
  // When the orphan filter is on, discount this post's persisted image
  // references — so the editor's "Nur unbenutzte" picker frees images dropped
  // from the post being edited without exposing ones still used elsewhere.
  excludePostId: z.string().max(64).optional(),
});
export type ImageListQuery = z.infer<typeof imageListQuerySchema>;

// --- users ---
export const createUserRequestSchema = z.object({
  username: z.string().min(1).max(64),
  password: z.string().min(8).max(1024),
  role: roleSchema,
});
export type CreateUserRequest = z.infer<typeof createUserRequestSchema>;

export const updateUserRequestSchema = z
  .object({
    password: z.string().min(8).max(1024).optional(),
    role: roleSchema.optional(),
    deactivated: z.boolean().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, { message: 'no fields to update' });
export type UpdateUserRequest = z.infer<typeof updateUserRequestSchema>;

export const userListItemSchema = userDtoSchema.extend({
  deactivated: z.boolean(),
  createdAt: z.string(),
});
export type UserListItem = z.infer<typeof userListItemSchema>;

// --- search ---
export const searchQuerySchema = z.object({
  q: z.string().max(200).optional(),
  country: isoCountrySchema.optional(),
  tripId: z.string().optional(),
  from: z.string().datetime().optional(),
  to: z.string().datetime().optional(),
});
export type SearchQuery = z.infer<typeof searchQuerySchema>;

// --- settings ---
export const settingsDtoSchema = z.object({
  siteTitle: z.string().min(1).max(120),
  accentColor: z.string().regex(/^#[0-9a-fA-F]{6}$/),
  logoKey: z.string().optional(),
  // Optional blog background images (image shortIds). Stored + editable now;
  // rendering on the public blog is deferred. Counts toward the image refcount.
  backgroundImageIds: z.array(z.string()).optional(),
});
export type SettingsDto = z.infer<typeof settingsDtoSchema>;

export const updateSettingsRequestSchema = settingsDtoSchema;
export type UpdateSettingsRequest = z.infer<typeof updateSettingsRequestSchema>;
