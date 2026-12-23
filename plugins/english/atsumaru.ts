import { fetchApi } from '@libs/fetch';
import { Plugin } from '@/types/plugin';
import { Filters, FilterTypes } from '@libs/filterInputs';
import { NovelStatus } from '@libs/novelStatus';
import { storage } from '@libs/storage';

// Atsumaru — https://atsu.moe
// A manga/novel platform; this plugin covers its novel catalog
// (4,390+ titles). The catalog/search runs on a public Typesense
// collection; series details, chapter lists and chapter text come
// from the site's JSON API:
//   GET /collections/manga/documents/search?...&filter_by=medium:=Novel
//   GET /api/manga/page?id=<id>              details + scanlation groups
//   GET /api/manga/allChapters?mangaId=<id>  chapters across all groups
//   GET /api/read/novelChapter?mangaId=<id>&chapterId=<id>  text

const SITE = 'https://atsu.moe';
const CDN = 'https://cdn.atsu.moe/static/';
const QUERY_BY = 'title,englishTitle,otherNames,authors,acronyms';
const BASE_FILTER = 'medium:=Novel && hidden:!=true';
const PER_PAGE = 24;

/**
 * Upper bound on a response this plugin will parse. The chapter-list
 * payload is the big one (a 6,400-chapter novel across two groups is
 * ~1.2 MB); anything far above legitimate responses is a broken or
 * hostile payload, and parsing it would bill the reader's phone.
 */
const MAX_RESPONSE_CHARS = 8000000;

const GENRE_OPTIONS = [
  { label: 'Action', value: 'Action' },
  { label: 'Adventure', value: 'Adventure' },
  { label: 'Comedy', value: 'Comedy' },
  { label: 'Drama', value: 'Drama' },
  { label: 'Fantasy', value: 'Fantasy' },
  { label: 'Harem', value: 'Harem' },
  { label: 'Historical', value: 'Historical' },
  { label: 'Horror', value: 'Horror' },
  { label: 'Martial Arts', value: 'Martial Arts' },
  { label: 'Mature', value: 'Mature' },
  { label: 'Mystery', value: 'Mystery' },
  { label: 'Psychological', value: 'Psychological' },
  { label: 'Romance', value: 'Romance' },
  { label: 'School Life', value: 'School Life' },
  { label: 'Sci-Fi', value: 'Sci-Fi' },
  { label: 'Slice of Life', value: 'Slice of Life' },
  { label: 'Supernatural', value: 'Supernatural' },
  { label: 'Tragedy', value: 'Tragedy' },
  { label: 'Wuxia', value: 'Wuxia' },
  { label: 'Xianxia', value: 'Xianxia' },
  { label: 'Xuanhuan', value: 'Xuanhuan' },
];

/**
 * Error with the HTTP status attached. Tooling (e.g. the repo's live
 * check) reads `error.status` to tell a site block or outage (403/503)
 * apart from a plugin bug, so always throw fetch failures this way.
 */
function httpError(message: string, status: number): Error {
  const err = new Error(message) as Error & { status?: number };
  err.status = status;
  return err;
}

async function fetchJson(url: string, what: string): Promise<unknown> {
  const res = await fetchApi(url);
  if (!res.ok) {
    throw httpError(`${what}: HTTP ${res.status}`, res.status);
  }
  const text = await res.text();
  if (text.length > MAX_RESPONSE_CHARS) {
    throw new Error(`${what}: response too large (${text.length} chars)`);
  }
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error(`${what}: response was not valid JSON`);
  }
  if (!data || typeof data !== 'object') {
    throw new Error(`${what}: response had an unexpected shape`);
  }
  return data;
}

function readSwitch(key: string, defaultValue: boolean): boolean {
  const val = storage.get(key);
  if (val === undefined || val === null || val === '') return defaultValue;
  return Boolean(val);
}

function readSelect(key: string, defaultValue: string): string {
  const val = storage.get<string>(key);
  return typeof val === 'string' && val.trim() ? val.trim() : defaultValue;
}

function extractPicker(
  filters: unknown,
  key: string,
  fallback: string,
): string {
  if (!filters || typeof filters !== 'object') return fallback;
  const raw = (filters as Record<string, unknown>)[key];
  if (raw === null || raw === undefined) return fallback;
  const value =
    typeof raw === 'object' && 'value' in raw
      ? (raw as { value: unknown }).value
      : raw;
  return typeof value === 'string' && value.trim() ? value.trim() : fallback;
}

/**
 * Normalize CheckboxGroup payloads across LNReader and Kototoro 2.7.4
 * (which sends a single selected tag as a plain string).
 */
function extractCheckboxList(filters: unknown, key: string): string[] {
  if (!filters || typeof filters !== 'object') return [];
  const raw = (filters as Record<string, unknown>)[key];
  if (raw === null || raw === undefined) return [];
  const value =
    typeof raw === 'object' && 'value' in raw
      ? (raw as { value: unknown }).value
      : raw;
  if (typeof value === 'string' && value.trim()) return [value.trim()];
  if (Array.isArray(value)) {
    return value.filter(
      (v): v is string => typeof v === 'string' && !!v.trim(),
    );
  }
  return [];
}

function escapeFilterValue(value: string): string {
  return value.replace(/`/g, '');
}

function buildFilterBy(status?: string, genres: string[] = []): string {
  const clauses = [BASE_FILTER];
  if (!readSwitch('showAdult', false)) {
    clauses.push('isAdult:=false');
  }
  if (readSwitch('officialOnly', false)) {
    clauses.push('officialTranslation:=true');
  }
  const cleanStatus = (status || '').trim();
  if (cleanStatus) {
    clauses.push(`status:=\`${escapeFilterValue(cleanStatus)}\``);
  }
  for (const genre of genres) {
    const clean = escapeFilterValue(genre.trim());
    if (clean) clauses.push(`tags:=\`${clean}\``);
  }
  return clauses.join(' && ');
}

function searchUrl(
  query: string,
  sortBy: string,
  pageNo: number,
  filterBy: string,
): string {
  return (
    `${SITE}/collections/manga/documents/search` +
    `?q=${encodeURIComponent(query)}` +
    `&query_by=${encodeURIComponent(QUERY_BY)}` +
    `&page=${pageNo}&per_page=${PER_PAGE}` +
    `&filter_by=${encodeURIComponent(filterBy)}` +
    `&sort_by=${encodeURIComponent(sortBy)}`
  );
}

type SearchHit = {
  document?: {
    id?: string;
    title?: string;
    englishTitle?: string;
    poster?: string;
  };
};

type NovelCard = {
  name: string;
  /** The series id used by the /api endpoints (e.g. "8kL3"). */
  path: string;
  cover?: string;
};

/** One Typesense search response (catalog listing or search results). */
function parseNovelCards(data: unknown, preferEnglish: boolean): NovelCard[] {
  const res = data as { hits?: SearchHit[] };
  if (!Array.isArray(res.hits)) {
    // An error payload or a changed shape must surface as a failure,
    // not as an empty catalog page.
    throw new Error('Novel list response had an unexpected shape');
  }
  const cards: NovelCard[] = [];
  for (const hit of res.hits) {
    const doc = (hit && hit.document) || {};
    if (typeof doc.id !== 'string' || !doc.id) continue;
    const title = preferEnglish
      ? String(doc.englishTitle || doc.title || doc.id)
      : String(doc.title || doc.englishTitle || doc.id);
    cards.push({
      name: title,
      path: doc.id,
      cover:
        typeof doc.poster === 'string' && doc.poster
          ? 'https://cdn.atsu.moe' + doc.poster
          : undefined,
    });
  }
  return cards;
}

type ScanlatorInfo = {
  id: string;
  name: string;
  score: number;
};

type NovelDetails = {
  name: string;
  cover?: string;
  summary?: string;
  author?: string;
  genres: string[];
  tags: string[];
  /** Raw site status, e.g. "Ongoing" / "Completed". */
  statusRaw: string;
  /** Scanlation groups in the site's own preference order. */
  scanlators: ScanlatorInfo[];
  views?: number;
  totalChapterCount?: number;
  readTime?: string | number;
};

type PageResponse = {
  mangaPage?: {
    title?: string;
    englishTitle?: string;
    synopsis?: string;
    status?: string;
    authors?: (string | { name?: string })[];
    genres?: { name?: string }[];
    tags?: (string | { name?: string })[];
    scanlators?: { id?: string; name?: string; score?: number }[];
    poster?: { image?: string };
    views?: number;
    totalChapterCount?: number;
    distinctChapterCount?: number;
    readTime?: string | number;
  };
};

function extractNameList(list: unknown): string[] {
  if (!Array.isArray(list)) return [];
  const out: string[] = [];
  for (const item of list) {
    if (typeof item === 'string' && item.trim()) {
      out.push(item.trim());
    } else if (
      item &&
      typeof item === 'object' &&
      typeof (item as { name?: unknown }).name === 'string'
    ) {
      const name = (item as { name: string }).name.trim();
      if (name) out.push(name);
    }
  }
  return out;
}

/** GET /api/manga/page — series details. */
function parseNovelDetails(
  data: unknown,
  preferEnglish: boolean,
): NovelDetails {
  const page = (data as PageResponse).mangaPage;
  if (!page || typeof page !== 'object') {
    throw new Error('Novel response had an unexpected shape');
  }
  const genres = extractNameList(page.genres);
  const tags = extractNameList(page.tags);
  const authors = extractNameList(page.authors);
  const scanlators: ScanlatorInfo[] = [];
  if (Array.isArray(page.scanlators)) {
    for (const s of page.scanlators) {
      if (s && typeof s.id === 'string' && s.id) {
        scanlators.push({
          id: s.id,
          name:
            typeof s.name === 'string' && s.name.trim() ? s.name.trim() : '',
          score: typeof s.score === 'number' ? s.score : 0,
        });
      }
    }
  }
  const poster = page.poster || {};
  const name = preferEnglish
    ? String(page.englishTitle || page.title || '')
    : String(page.title || page.englishTitle || '');
  return {
    name,
    cover:
      typeof poster.image === 'string' && poster.image
        ? CDN + poster.image
        : undefined,
    summary:
      typeof page.synopsis === 'string' && page.synopsis
        ? page.synopsis
        : undefined,
    author: authors.length ? authors.join(', ') : undefined,
    genres,
    tags,
    statusRaw: typeof page.status === 'string' ? page.status : '',
    scanlators,
    views: typeof page.views === 'number' ? page.views : undefined,
    totalChapterCount:
      typeof page.distinctChapterCount === 'number'
        ? page.distinctChapterCount
        : typeof page.totalChapterCount === 'number'
          ? page.totalChapterCount
          : undefined,
    readTime:
      typeof page.readTime === 'string' || typeof page.readTime === 'number'
        ? page.readTime
        : undefined,
  };
}

type ChapterEntry = {
  id: string;
  scanId: string;
  number: number;
  title: string;
};

type ChaptersResponse = {
  chapters?: {
    id?: string;
    scanlationMangaId?: string;
    number?: number | string;
    title?: string;
  }[];
};

/** GET /api/manga/allChapters — raw entries across all groups. */
function parseAllChapters(data: unknown): ChapterEntry[] {
  const res = data as ChaptersResponse;
  if (!Array.isArray(res.chapters)) {
    throw new Error('Chapter list response had an unexpected shape');
  }
  const entries: ChapterEntry[] = [];
  for (const c of res.chapters) {
    if (!c || typeof c.id !== 'string' || !c.id) continue;
    const num =
      typeof c.number === 'number' ? c.number : parseFloat(String(c.number));
    if (!isFinite(num)) continue;
    entries.push({
      id: c.id,
      scanId:
        typeof c.scanlationMangaId === 'string' ? c.scanlationMangaId : '',
      number: num,
      title: String(c.title || 'Chapter ' + num),
    });
  }
  return entries;
}

/**
 * Select chapters according to the user's `groupSelection` setting:
 * - `largest`: group with the most chapters (ties broken by site order)
 * - `highest_score`: group with the highest site vote score
 * - `all`: keep chapters from all groups combined (sorted ascending)
 */
function chooseChapterSet(
  entries: ChapterEntry[],
  scanlators: ScanlatorInfo[],
  mode: string,
): ChapterEntry[] {
  if (mode === 'all') {
    return entries.slice().sort((a, b) => a.number - b.number);
  }
  const byGroup = new Map<string, ChapterEntry[]>();
  for (const e of entries) {
    const list = byGroup.get(e.scanId);
    if (list) list.push(e);
    else byGroup.set(e.scanId, [e]);
  }
  const preferredOrder = scanlators.map(s => s.id);
  const scoreById: Record<string, number> = {};
  for (const s of scanlators) scoreById[s.id] = s.score;

  let best: ChapterEntry[] = [];
  let bestRank = Infinity;
  let bestScore = -Infinity;
  byGroup.forEach((list, scanId) => {
    const idx = preferredOrder.indexOf(scanId);
    const rank = idx < 0 ? preferredOrder.length : idx;
    const score = scoreById[scanId] ?? -Infinity;
    const isBetter =
      mode === 'highest_score'
        ? score > bestScore ||
          (score === bestScore && list.length > best.length)
        : list.length > best.length ||
          (list.length === best.length && rank < bestRank);
    if (isBetter) {
      best = list;
      bestRank = rank;
      bestScore = score;
    }
  });
  const sorted = best.slice().sort((a, b) => a.number - b.number);
  const seen = new Set<number>();
  const out: ChapterEntry[] = [];
  for (const e of sorted) {
    if (seen.has(e.number)) continue;
    seen.add(e.number);
    out.push(e);
  }
  return out;
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function formatCompactNumber(n: number): string {
  if (n >= 1000000) return (n / 1000000).toFixed(1).replace(/\.0$/, '') + 'M';
  if (n >= 1000) return (n / 1000).toFixed(1).replace(/\.0$/, '') + 'K';
  return String(n);
}

/**
 * Chapter body from GET /api/read/novelChapter: the text arrives as an
 * array of plain-text paragraphs, wrapped into <p> HTML (escaped — the
 * paragraphs are raw text, not HTML).
 */
function parseChapterBody(data: unknown): string {
  const res = data as { readNovelChapter?: { paragraphs?: string[] } };
  const rc = res.readNovelChapter;
  if (!rc || !Array.isArray(rc.paragraphs)) {
    throw new Error('Chapter response had an unexpected shape');
  }
  const parts: string[] = [];
  for (const p of rc.paragraphs) {
    if (typeof p !== 'string') continue;
    const trimmed = p.trim();
    if (trimmed) parts.push('<p>' + escapeHtml(trimmed) + '</p>');
  }
  return parts.join('\n');
}

class Atsumaru implements Plugin.PluginBase {
  id = 'atsumaru';
  name = 'Atsumaru';
  icon = 'src/en/atsumaru/icon.png';
  site = 'https://atsu.moe';
  version = '1.1.0';

  pluginSettings = {
    showAdult: {
      value: false,
      label: 'Show adult (18+) novels',
      type: 'Switch',
    },
    officialOnly: {
      value: false,
      label: 'Show official translations only',
      type: 'Switch',
    },
    preferEnglishTitle: {
      value: false,
      label: 'Prefer English title',
      type: 'Switch',
    },
    groupSelection: {
      value: 'largest',
      label: 'Chapter scanlation group',
      type: 'Select',
      options: [
        { label: 'Most chapters', value: 'largest' },
        { label: 'Highest voted', value: 'highest_score' },
        { label: 'All groups combined', value: 'all' },
      ],
    },
    includeTags: {
      value: true,
      label: 'Include detailed tags in genres',
      type: 'Switch',
    },
    showStats: {
      value: true,
      label: 'Show novel statistics (views, chapters, read time)',
      type: 'Switch',
    },
  };

  filters = {
    sort: {
      type: FilterTypes.Picker,
      label: 'Sort By',
      value: 'views:desc',
      options: [
        { label: 'Most Viewed', value: 'views:desc' },
        { label: 'Recently Added', value: 'dateAdded:desc' },
        { label: 'Most Chapters', value: 'chapterCount:desc' },
        { label: 'Release Year', value: 'year:desc' },
        { label: 'Title (A-Z)', value: 'title:asc' },
      ],
    },
    status: {
      type: FilterTypes.Picker,
      label: 'Status',
      value: '',
      options: [
        { label: 'All', value: '' },
        { label: 'Ongoing', value: 'Ongoing' },
        { label: 'Completed', value: 'Completed' },
        { label: 'Hiatus', value: 'Hiatus' },
        { label: 'Cancelled', value: 'Cancelled' },
      ],
    },
    genres: {
      type: FilterTypes.CheckboxGroup,
      label: 'Genres',
      value: [],
      options: GENRE_OPTIONS,
    },
  } satisfies Filters;

  async popularNovels(
    pageNo: number,
    options: Plugin.PopularNovelsOptions<typeof this.filters>,
  ): Promise<Plugin.NovelItem[]> {
    const sortBy =
      options && options.showLatestNovels
        ? 'dateAdded:desc'
        : extractPicker(options?.filters, 'sort', 'views:desc');
    const status = extractPicker(options?.filters, 'status', '');
    const genres = extractCheckboxList(options?.filters, 'genres');
    const data = await fetchJson(
      searchUrl('*', sortBy, pageNo, buildFilterBy(status, genres)),
      'Failed to load popular novels',
    );
    return parseNovelCards(data, readSwitch('preferEnglishTitle', false));
  }

  async parseNovel(novelPath: string): Promise<Plugin.SourceNovel> {
    const id = novelPath.replace(/^\/+|\/+$/g, '');
    const preferEnglish = readSwitch('preferEnglishTitle', false);
    const details = parseNovelDetails(
      await fetchJson(
        `${SITE}/api/manga/page?id=${encodeURIComponent(id)}`,
        'Failed to load novel',
      ),
      preferEnglish,
    );
    if (!details.name) {
      throw new Error('Could not load the novel ' + novelPath);
    }
    const all = parseAllChapters(
      await fetchJson(
        `${SITE}/api/manga/allChapters?mangaId=${encodeURIComponent(id)}`,
        'Failed to load chapter list',
      ),
    );
    const groupMode = readSelect('groupSelection', 'largest');
    const scanNameById: Record<string, string> = {};
    for (const s of details.scanlators) {
      if (s.name) scanNameById[s.id] = s.name;
    }
    const set = chooseChapterSet(all, details.scanlators, groupMode);
    const chapters: Plugin.ChapterItem[] = set.map(e => {
      const scanlator = scanNameById[e.scanId];
      const item: Plugin.ChapterItem = {
        name: e.title,
        path: `${id}/${e.id}`,
        chapterNumber: e.number,
      };
      if (scanlator) item.scanlator = scanlator;
      return item;
    });

    const raw = details.statusRaw.toLowerCase();
    const status =
      details.statusRaw === 'Completed'
        ? NovelStatus.Completed
        : details.statusRaw === 'Ongoing'
          ? NovelStatus.Ongoing
          : raw.indexOf('hiatus') >= 0
            ? NovelStatus.OnHiatus
            : raw.indexOf('cancel') >= 0
              ? NovelStatus.Cancelled
              : NovelStatus.Unknown;

    const combinedGenres: string[] = [];
    const seenGenres = new Set<string>();
    const pushUnique = (g: string) => {
      const key = g.toLowerCase();
      if (!seenGenres.has(key)) {
        seenGenres.add(key);
        combinedGenres.push(g);
      }
    };
    details.genres.forEach(pushUnique);
    if (readSwitch('includeTags', true)) {
      details.tags.forEach(pushUnique);
    }

    const novel: Plugin.SourceNovel = {
      path: novelPath,
      name: details.name,
      cover: details.cover,
      author: details.author,
      summary: details.summary,
      genres: combinedGenres.length ? combinedGenres.join(', ') : undefined,
      status,
      chapters,
    };

    if (readSwitch('showStats', true)) {
      const info: { label: string; value: string }[] = [];
      if (typeof details.views === 'number' && details.views > 0) {
        info.push({
          label: 'Views',
          value: formatCompactNumber(details.views),
        });
      }
      if (
        typeof details.totalChapterCount === 'number' &&
        details.totalChapterCount > 0
      ) {
        info.push({
          label: 'Chapters',
          value: String(details.totalChapterCount),
        });
      }
      if (details.readTime !== undefined && String(details.readTime).trim()) {
        info.push({ label: 'Read Time', value: String(details.readTime) });
      }
      if (info.length) novel.info = info;
    }

    return novel;
  }

  async parseChapter(chapterPath: string): Promise<string> {
    const parts = chapterPath.replace(/^\/+|\/+$/g, '').split('/');
    if (parts.length !== 2) {
      throw new Error('Unexpected chapter path: ' + chapterPath);
    }
    const url =
      `${SITE}/api/read/novelChapter?mangaId=${encodeURIComponent(parts[0])}` +
      `&chapterId=${encodeURIComponent(parts[1])}`;
    const content = parseChapterBody(
      await fetchJson(url, 'Failed to load chapter'),
    );
    if (!content) {
      throw new Error('Chapter content not found');
    }
    return content;
  }

  async searchNovels(
    searchTerm: string,
    pageNo: number,
  ): Promise<Plugin.NovelItem[]> {
    const data = await fetchJson(
      searchUrl(searchTerm, 'views:desc', pageNo, buildFilterBy()),
      'Failed to search novels',
    );
    return parseNovelCards(data, readSwitch('preferEnglishTitle', false));
  }

  resolveUrl = (path: string) => {
    if (/^https?:\/\//i.test(path)) return path;
    if (path.indexOf('//') === 0) return 'https:' + path;
    return `${this.site}/title/${path}`;
  };
}

export default new Atsumaru();
