import type {
  Block,
  PostDto,
  PostDraft,
  PublicPostHead,
  PostSummary,
  TripDto,
  ImageDto,
  ImageVariant,
  SettingsDto,
  UserListItem,
  TrackDto,
  TrackStats,
  PostTrackRef,
} from '@stb/shared';

/**
 * Document → DTO mappers. The route layer stays thin by delegating all
 * shape/ISO-date conversion here. Inputs are structural (lean docs), so these
 * are pure and unit-testable without a live database.
 */

/** A stored draft snapshot (dates as Date) — the source shape for `toPostDraft`. */
export interface PostDraftLike {
  title: string;
  subtitle?: string | null;
  blocks: unknown;
  postDate: Date;
  country: string;
  placeName: string;
  lat: number;
  lng: number;
  // The draft stores the trip by its public shortId (the editor's reference),
  // so no ObjectId→shortId resolution is needed on output.
  tripId?: string | null;
  coverImageId?: string | null;
  tracks?: readonly TrackRefLike[] | null;
  utcOffsetMinutes?: number | null;
  savedAt: Date;
}

/** A stored track reference (Mongo may hold `prefix: null`). */
export interface TrackRefLike {
  trackId: string;
  label: string;
  prefix?: string | null;
}

export function toTrackRefs(ts: readonly TrackRefLike[]): PostTrackRef[] {
  return ts.map((t) => ({
    trackId: t.trackId,
    label: t.label,
    ...(t.prefix ? { prefix: t.prefix } : {}),
  }));
}

/** Track fields of a post or draft; both omitted when unset. */
function trackFields(p: {
  tracks?: readonly TrackRefLike[] | null;
  utcOffsetMinutes?: number | null;
}): { tracks?: PostTrackRef[]; utcOffsetMinutes?: number } {
  return {
    ...(p.tracks?.length ? { tracks: toTrackRefs(p.tracks) } : {}),
    ...(p.utcOffsetMinutes != null ? { utcOffsetMinutes: p.utcOffsetMinutes } : {}),
  };
}

export interface PostLike {
  shortId: string;
  title: string;
  subtitle?: string | null;
  blocks: unknown;
  postDate: Date;
  country: string;
  placeName: string;
  lat: number;
  lng: number;
  coverImageId?: string | null;
  tracks?: readonly TrackRefLike[] | null;
  utcOffsetMinutes?: number | null;
  status: 'draft' | 'published';
  publishedAt?: Date | null;
  draft?: PostDraftLike | null;
  createdAt: Date;
  updatedAt: Date;
}

/** Map a stored draft subdocument to its DTO (dates → ISO, empties omitted). */
export function toPostDraft(d: PostDraftLike): PostDraft {
  return {
    title: d.title,
    ...(d.subtitle ? { subtitle: d.subtitle } : {}),
    blocks: (d.blocks ?? []) as Block[],
    postDate: d.postDate.toISOString(),
    country: d.country,
    placeName: d.placeName,
    lat: d.lat,
    lng: d.lng,
    ...(d.tripId ? { tripId: d.tripId } : {}),
    ...(d.coverImageId ? { coverImageId: d.coverImageId } : {}),
    ...trackFields(d),
    savedAt: d.savedAt.toISOString(),
  };
}

/** Natural pixel dimensions of an image, keyed by imageId in the sidecar map. */
export type ImageDims = { width: number; height: number };

/**
 * Every imageId referenced by a block list (image → `imageId`, gallery →
 * `imageIds`), de-duplicated. Pure; used to collect the ids whose dimensions the
 * public single-post route ships in the `images` sidecar.
 */
export function imageIdsInBlocks(blocks: Block[]): string[] {
  const seen = new Set<string>();
  for (const b of blocks) {
    if (b.type === 'image') seen.add(b.imageId);
    else if (b.type === 'gallery') for (const id of b.imageIds) seen.add(id);
  }
  return [...seen];
}

/**
 * The published view of a post. Never carries the pending draft, so it is safe
 * for public routes; editor routes use {@link toEditorPostDto}.
 */
export function toPostDto(
  p: PostLike,
  tripShortId?: string,
  images?: Record<string, ImageDims>,
): PostDto {
  return {
    id: p.shortId,
    title: p.title,
    ...(p.subtitle ? { subtitle: p.subtitle } : {}),
    blocks: (p.blocks ?? []) as Block[],
    postDate: p.postDate.toISOString(),
    country: p.country,
    placeName: p.placeName,
    lat: p.lat,
    lng: p.lng,
    ...(tripShortId ? { tripId: tripShortId } : {}),
    ...(p.coverImageId ? { coverImageId: p.coverImageId } : {}),
    ...trackFields(p),
    ...(images ? { images } : {}),
    status: p.status,
    ...(p.publishedAt ? { publishedAt: p.publishedAt.toISOString() } : {}),
    createdAt: p.createdAt.toISOString(),
    updatedAt: p.updatedAt.toISOString(),
  };
}

/** Editor view: the post plus its pending draft. Only for routes behind a login. */
export function toEditorPostDto(p: PostLike, tripShortId?: string): PostDto {
  return {
    ...toPostDto(p, tripShortId),
    ...(p.draft ? { draft: toPostDraft(p.draft) } : {}),
  };
}

/** Subset of a post needed for the lightweight list projections (no blocks). */
export interface PostHeadLike {
  shortId: string;
  title: string;
  subtitle?: string | null;
  postDate: Date;
  country: string;
  placeName: string;
  coverImageId?: string | null;
}

/** Map a post to its public head — list views never carry block content. */
export function toPublicPostHead(p: PostHeadLike, tripShortId?: string): PublicPostHead {
  return {
    id: p.shortId,
    title: p.title,
    ...(p.subtitle ? { subtitle: p.subtitle } : {}),
    postDate: p.postDate.toISOString(),
    country: p.country,
    placeName: p.placeName,
    ...(tripShortId ? { tripId: tripShortId } : {}),
    ...(p.coverImageId ? { coverImageId: p.coverImageId } : {}),
  };
}

/** A post with the editorial state the admin list needs on top of the head. */
export interface PostSummaryLike extends PostHeadLike {
  status: 'draft' | 'published';
  // Present (non-null) once a published post carries an unpublished draft.
  draft?: unknown;
}

/** Map a post to its admin summary (head + status + pending-draft flag). */
export function toPostSummary(p: PostSummaryLike, tripShortId?: string): PostSummary {
  return {
    ...toPublicPostHead(p, tripShortId),
    status: p.status,
    hasPendingDraft: p.draft != null,
  };
}

export function imageVariantUrl(shortId: string, variant: ImageVariant): string {
  return `/api/public/images/${shortId}/${variant}`;
}

export interface ImageLike {
  shortId: string;
  originalFilename: string;
  mime: string;
  width: number;
  height: number;
  takenAt?: Date | null;
  createdAt: Date;
}

export function toImageDto(i: ImageLike): ImageDto {
  return {
    id: i.shortId,
    originalFilename: i.originalFilename,
    mime: i.mime,
    width: i.width,
    height: i.height,
    displayUrl: imageVariantUrl(i.shortId, 'display'),
    thumbUrl: imageVariantUrl(i.shortId, 'thumb'),
    ...(i.takenAt ? { takenAt: i.takenAt.toISOString() } : {}),
    createdAt: i.createdAt.toISOString(),
  };
}

export interface TrackLike {
  shortId: string;
  originalFilename: string;
  name: string;
  stats: TrackStats;
}

/** Exactly the stats fields (a Mongo subdoc may carry more). */
export function toTrackStats(s: TrackStats): TrackStats {
  const { distance, ascent, descent, movingMs, start, end, minEle, maxEle } = s;
  return { distance, ascent, descent, movingMs, start, end, minEle, maxEle };
}

/** Admin DTO of a track; points and the storage key stay server-side. */
export function toTrackDto(t: TrackLike): TrackDto {
  return {
    id: t.shortId,
    originalFilename: t.originalFilename,
    name: t.name,
    stats: toTrackStats(t.stats),
  };
}

export interface TripLike {
  shortId: string;
  name: string;
}

export function toTripDto(t: TripLike, postCount?: number): TripDto {
  return {
    id: t.shortId,
    name: t.name,
    ...(postCount === undefined ? {} : { postCount }),
  };
}

export interface UserLike {
  _id: unknown;
  username: string;
  role: 'admin' | 'editor';
  deactivatedAt?: Date | null;
  createdAt: Date;
}

export function toUserListItem(u: UserLike): UserListItem {
  return {
    id: String(u._id),
    username: u.username,
    role: u.role,
    deactivated: u.deactivatedAt != null,
    createdAt: u.createdAt.toISOString(),
  };
}

export interface SettingsLike {
  siteTitle: string;
  accentColor: string;
  logoKey?: string | null;
  backgroundImageIds?: string[] | null;
}

export function toSettingsDto(s: SettingsLike): SettingsDto {
  return {
    siteTitle: s.siteTitle,
    accentColor: s.accentColor,
    ...(s.logoKey ? { logoKey: s.logoKey } : {}),
    ...(s.backgroundImageIds?.length
      ? { backgroundImageIds: s.backgroundImageIds }
      : {}),
  };
}

/** Default branding returned before an admin has saved any settings. */
export const DEFAULT_SETTINGS: SettingsDto = {
  siteTitle: 'Reiseblog',
  accentColor: '#3f6699',
};
