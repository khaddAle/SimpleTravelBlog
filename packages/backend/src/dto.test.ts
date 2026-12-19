import { describe, it, expect } from 'vitest';
import type { Block } from '@stb/shared';
import {
  toPostDto,
  toEditorPostDto,
  toPublicPostHead,
  toPostSummary,
  toImageDto,
  toTripDto,
  toUserListItem,
  toSettingsDto,
  imageVariantUrl,
  imageIdsInBlocks,
  toTrackDto,
  DEFAULT_SETTINGS,
  type PostLike,
} from './dto.js';

const basePost: PostLike = {
  shortId: 'p1abcd',
  title: 'Berge',
  blocks: [{ type: 'paragraph', text: 'hallo' }],
  postDate: new Date('2026-05-01T00:00:00.000Z'),
  country: 'DE',
  placeName: 'Zugspitze',
  lat: 47.42,
  lng: 10.98,
  status: 'draft',
  createdAt: new Date('2026-05-02T00:00:00.000Z'),
  updatedAt: new Date('2026-05-03T00:00:00.000Z'),
};

describe('toPostDto', () => {
  it('maps a minimal draft, omitting optional fields', () => {
    const dto = toPostDto(basePost);
    expect(dto).toEqual({
      id: 'p1abcd',
      title: 'Berge',
      blocks: [{ type: 'paragraph', text: 'hallo' }],
      postDate: '2026-05-01T00:00:00.000Z',
      country: 'DE',
      placeName: 'Zugspitze',
      lat: 47.42,
      lng: 10.98,
      status: 'draft',
      createdAt: '2026-05-02T00:00:00.000Z',
      updatedAt: '2026-05-03T00:00:00.000Z',
    });
    expect(dto.subtitle).toBeUndefined();
    expect(dto.tripId).toBeUndefined();
    expect(dto.publishedAt).toBeUndefined();
  });

  it('includes subtitle, trip shortId and publishedAt when present', () => {
    const dto = toPostDto(
      {
        ...basePost,
        subtitle: 'Untertitel',
        status: 'published',
        publishedAt: new Date('2026-05-04T00:00:00.000Z'),
      },
      'trip01',
    );
    expect(dto.subtitle).toBe('Untertitel');
    expect(dto.tripId).toBe('trip01');
    expect(dto.publishedAt).toBe('2026-05-04T00:00:00.000Z');
  });

  it('includes coverImageId when present and omits it otherwise', () => {
    expect(toPostDto({ ...basePost, coverImageId: 'cov123' }).coverImageId).toBe(
      'cov123',
    );
    expect(toPostDto(basePost).coverImageId).toBeUndefined();
  });

  it('omits draft when the post has none', () => {
    expect(toEditorPostDto(basePost)).toEqual(toPostDto(basePost));
  });

  it('never carries a draft snapshot unless the editor mapper is used', () => {
    const post: PostLike = {
      ...basePost,
      status: 'published',
      draft: {
        title: 'Geheim',
        blocks: [],
        postDate: new Date('2026-05-06T00:00:00.000Z'),
        country: 'DE',
        placeName: 'Ort',
        lat: 1,
        lng: 2,
        savedAt: new Date('2026-05-07T08:30:00.000Z'),
      },
    };
    expect(toPostDto(post)).not.toHaveProperty('draft');
    expect(toEditorPostDto(post).draft?.title).toBe('Geheim');
  });

  it('maps an attached draft snapshot, ISO-stringifying its dates', () => {
    const dto = toEditorPostDto({
      ...basePost,
      status: 'published',
      publishedAt: new Date('2026-05-04T00:00:00.000Z'),
      draft: {
        title: 'Überarbeitet',
        subtitle: 'neu',
        blocks: [{ type: 'paragraph', text: 'entwurf' }],
        postDate: new Date('2026-05-06T00:00:00.000Z'),
        country: 'IT',
        placeName: 'Rom',
        lat: 41.9,
        lng: 12.5,
        tripId: 'trip01',
        coverImageId: 'covX',
        savedAt: new Date('2026-05-07T08:30:00.000Z'),
      },
    });
    expect(dto.draft).toEqual({
      title: 'Überarbeitet',
      subtitle: 'neu',
      blocks: [{ type: 'paragraph', text: 'entwurf' }],
      postDate: '2026-05-06T00:00:00.000Z',
      country: 'IT',
      placeName: 'Rom',
      lat: 41.9,
      lng: 12.5,
      tripId: 'trip01',
      coverImageId: 'covX',
      savedAt: '2026-05-07T08:30:00.000Z',
    });
  });

  it('omits optional draft fields that are absent', () => {
    const dto = toEditorPostDto({
      ...basePost,
      status: 'published',
      draft: {
        title: 'Nur Pflicht',
        blocks: [],
        postDate: new Date('2026-05-06T00:00:00.000Z'),
        country: 'DE',
        placeName: 'Zugspitze',
        lat: 47.42,
        lng: 10.98,
        savedAt: new Date('2026-05-07T08:30:00.000Z'),
      },
    });
    expect(dto.draft?.subtitle).toBeUndefined();
    expect(dto.draft?.tripId).toBeUndefined();
    expect(dto.draft?.coverImageId).toBeUndefined();
  });

  it('omits the images sidecar when no map is passed', () => {
    expect(toPostDto(basePost).images).toBeUndefined();
  });

  it('includes the images sidecar (dimension map) when passed', () => {
    const images = { img1: { width: 800, height: 1200 }, img2: { width: 1600, height: 900 } };
    const dto = toPostDto(basePost, undefined, images);
    expect(dto.images).toEqual(images);
  });
});

describe('imageIdsInBlocks', () => {
  it('collects image and gallery ids, de-duplicated', () => {
    const blocks: Block[] = [
      { type: 'paragraph', text: 'hallo' },
      { type: 'image', imageId: 'a' },
      { type: 'gallery', imageIds: ['b', 'c', 'a'] },
      { type: 'image', imageId: 'b' },
      { type: 'divider' },
    ];
    expect(imageIdsInBlocks(blocks).sort()).toEqual(['a', 'b', 'c']);
  });

  it('returns an empty array when there are no image-bearing blocks', () => {
    expect(imageIdsInBlocks([{ type: 'paragraph', text: 'x' }])).toEqual([]);
  });
});

describe('toPublicPostHead', () => {
  it('maps the head fields and never carries blocks', () => {
    const head = toPublicPostHead(basePost);
    expect(head).toEqual({
      id: 'p1abcd',
      title: 'Berge',
      postDate: '2026-05-01T00:00:00.000Z',
      country: 'DE',
      placeName: 'Zugspitze',
    });
    expect('blocks' in head).toBe(false);
  });

  it('includes subtitle, trip shortId and coverImageId when present', () => {
    const head = toPublicPostHead(
      { ...basePost, subtitle: 'Untertitel', coverImageId: 'cov1' },
      'trip01',
    );
    expect(head).toMatchObject({
      subtitle: 'Untertitel',
      coverImageId: 'cov1',
      tripId: 'trip01',
    });
  });
});

describe('toPostSummary', () => {
  it('adds status and hasPendingDraft (false without a draft)', () => {
    const summary = toPostSummary(basePost);
    expect(summary).toMatchObject({ id: 'p1abcd', status: 'draft', hasPendingDraft: false });
    expect('blocks' in summary).toBe(false);
  });

  it('reports hasPendingDraft when a draft is attached', () => {
    expect(toPostSummary({ ...basePost, draft: { savedAt: 'x' } }).hasPendingDraft).toBe(true);
  });
});

describe('toImageDto', () => {
  it('builds variant URLs from the shortId', () => {
    const dto = toImageDto({
      shortId: 'imgxyz',
      originalFilename: 'foto.jpg',
      mime: 'image/jpeg',
      width: 1600,
      height: 1066,
      createdAt: new Date('2026-05-01T00:00:00.000Z'),
    });
    expect(dto.displayUrl).toBe('/api/public/images/imgxyz/display');
    expect(dto.thumbUrl).toBe('/api/public/images/imgxyz/thumb');
    expect(dto.width).toBe(1600);
  });
});

describe('imageVariantUrl', () => {
  it('formats both variants', () => {
    expect(imageVariantUrl('a', 'display')).toBe('/api/public/images/a/display');
    expect(imageVariantUrl('a', 'thumb')).toBe('/api/public/images/a/thumb');
  });
});

describe('toTripDto', () => {
  it('omits postCount unless given', () => {
    expect(toTripDto({ shortId: 't1', name: 'Alpen' })).toEqual({
      id: 't1',
      name: 'Alpen',
    });
    expect(toTripDto({ shortId: 't1', name: 'Alpen' }, 3).postCount).toBe(3);
    expect(toTripDto({ shortId: 't1', name: 'Alpen' }, 0).postCount).toBe(0);
  });
});

describe('toUserListItem', () => {
  it('reflects deactivation state', () => {
    const active = toUserListItem({
      _id: 'u1',
      username: 'editor1',
      role: 'editor',
      createdAt: new Date('2026-05-01T00:00:00.000Z'),
    });
    expect(active.deactivated).toBe(false);
    const inactive = toUserListItem({
      _id: 'u2',
      username: 'old',
      role: 'editor',
      deactivatedAt: new Date('2026-05-02T00:00:00.000Z'),
      createdAt: new Date('2026-05-01T00:00:00.000Z'),
    });
    expect(inactive.deactivated).toBe(true);
  });
});

describe('toSettingsDto', () => {
  it('includes logoKey only when set', () => {
    expect(toSettingsDto({ siteTitle: 'S', accentColor: '#abcdef' }).logoKey).toBeUndefined();
    expect(
      toSettingsDto({ siteTitle: 'S', accentColor: '#abcdef', logoKey: 'logo/x.webp' }).logoKey,
    ).toBe('logo/x.webp');
  });

  it('includes backgroundImageIds only when non-empty', () => {
    expect(
      toSettingsDto({ siteTitle: 'S', accentColor: '#abcdef' }).backgroundImageIds,
    ).toBeUndefined();
    expect(
      toSettingsDto({ siteTitle: 'S', accentColor: '#abcdef', backgroundImageIds: [] })
        .backgroundImageIds,
    ).toBeUndefined();
    expect(
      toSettingsDto({
        siteTitle: 'S',
        accentColor: '#abcdef',
        backgroundImageIds: ['bg1', 'bg2'],
      }).backgroundImageIds,
    ).toEqual(['bg1', 'bg2']);
  });

  it('ships a sensible default branding', () => {
    expect(DEFAULT_SETTINGS.siteTitle).toBeTruthy();
    expect(DEFAULT_SETTINGS.accentColor).toMatch(/^#[0-9a-f]{6}$/i);
  });
});

describe('toTrackDto', () => {
  it('maps a stored track to the admin DTO without points or storage keys', () => {
    const stats = {
      distance: 1000,
      ascent: 50,
      descent: 40,
      movingMs: 600_000,
      start: 1,
      end: 2,
      minEle: 0,
      maxEle: 50,
    };
    expect(
      toTrackDto({
        shortId: 'trk001',
        originalFilename: 'lauf.gpx',
        name: 'Lauf',
        stats,
        gpxKey: 'tracks/trk001.gpx',
        points: [[1, 2, 3, 4, 5]],
      }),
    ).toEqual({ id: 'trk001', originalFilename: 'lauf.gpx', name: 'Lauf', stats });
  });
});

describe('track fields on posts', () => {
  const tracks = [
    { trackId: 'trk001', label: 'Anna', prefix: 'IMG_' },
    { trackId: 'trk002', label: 'Ben', prefix: null },
  ];

  it('maps tracks (dropping empty prefixes) and the UTC offset', () => {
    const dto = toPostDto({ ...basePost, tracks, utcOffsetMinutes: 120 });
    expect(dto.tracks).toEqual([
      { trackId: 'trk001', label: 'Anna', prefix: 'IMG_' },
      { trackId: 'trk002', label: 'Ben' },
    ]);
    expect(dto.utcOffsetMinutes).toBe(120);
  });

  it('omits both when unset, and keeps a zero offset', () => {
    const none = toPostDto({ ...basePost, tracks: [], utcOffsetMinutes: null });
    expect('tracks' in none).toBe(false);
    expect('utcOffsetMinutes' in none).toBe(false);
    expect(toPostDto({ ...basePost, utcOffsetMinutes: 0 }).utcOffsetMinutes).toBe(0);
  });

  it('maps them on the draft snapshot too', () => {
    const dto = toEditorPostDto({
      ...basePost,
      status: 'published',
      draft: {
        title: 'Neu',
        blocks: [],
        postDate: new Date('2026-05-01T00:00:00.000Z'),
        country: 'DE',
        placeName: 'Ort',
        lat: 1,
        lng: 2,
        tracks: [tracks[0]!],
        utcOffsetMinutes: -60,
        savedAt: new Date('2026-05-02T00:00:00.000Z'),
      },
    });
    expect(dto.draft?.tracks).toEqual([{ trackId: 'trk001', label: 'Anna', prefix: 'IMG_' }]);
    expect(dto.draft?.utcOffsetMinutes).toBe(-60);
  });
});
