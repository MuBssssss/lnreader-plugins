import { fetchApi } from '@libs/fetch';
import { Plugin } from '@/types/plugin';
import { Filters, FilterTypes } from '@libs/filterInputs';
import { NovelStatus } from '@libs/novelStatus';
import { storage } from '@libs/storage';

type ChikariNamedItem = {
  name?: string;
};

type ChikariTagItem = {
  name?: string;
  is_spoiler?: boolean;
};

type ChikariSeriesItem = {
  title: string;
  slug: string;
  cover_url: string;
  is_nsfw?: boolean;
};

type ChikariSeriesResponse = {
  items?: ChikariSeriesItem[];
};

type ChikariNovelDetail = {
  title?: string;
  cover_url?: string;
  description?: string;
  status?: string;
  authors?: ChikariNamedItem[];
  genres?: ChikariNamedItem[];
  tags?: ChikariTagItem[];
  rating?: number;
  rating_count?: number;
  views?: number;
  chapter_count?: number;
  year?: number;
};

type ChikariChapterItem = {
  title?: string;
  number: number;
  created_at?: string;
};

type ChikariChaptersResponse = {
  items?: ChikariChapterItem[];
};

type ChikariChapterReadResponse = {
  body?: string;
};

async function fetchJson<T = unknown>(
  url: string,
  context: string,
): Promise<T> {
  const response = await fetchApi(url);
  if (!response.ok) {
    const err = new Error(
      `Failed to fetch ${context}: ${response.status} ${response.statusText}`,
    ) as Error & { status?: number };
    err.status = response.status;
    throw err;
  }
  const text = await response.text();
  try {
    return JSON.parse(text) as T;
  } catch {
    const preview = text.slice(0, 80).replace(/\s+/g, ' ').trim();
    throw new Error(
      `Failed to parse ${context}: Expected JSON response but received unexpected content ("${preview}...")`,
    );
  }
}

function readSwitch(key: string, defaultValue: boolean): boolean {
  const val = storage.get(key);
  if (val === undefined || val === null || val === '') return defaultValue;
  return Boolean(val);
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
  return typeof value === 'string' ? value.trim() : fallback;
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function formatCompactNumber(n: number): string {
  if (n >= 1000000) return (n / 1000000).toFixed(1).replace(/\.0$/, '') + 'M';
  if (n >= 1000) return (n / 1000).toFixed(1).replace(/\.0$/, '') + 'K';
  return String(n);
}

function mapStatus(raw: string): string {
  const s = (raw || '').toLowerCase();
  if (s === 'releasing' || s === 'ongoing') return NovelStatus.Ongoing;
  if (s === 'completed' || s === 'finished') return NovelStatus.Completed;
  if (s === 'hiatus' || s === 'on_hiatus') return NovelStatus.OnHiatus;
  if (s === 'cancelled' || s === 'canceled' || s === 'dropped')
    return NovelStatus.Cancelled;
  return NovelStatus.Unknown;
}

class ChikariPlugin implements Plugin.PluginBase {
  id = 'chikari';
  name = 'Chikari';
  icon = 'src/en/chikari/icon.png';
  site = 'https://chikari.moe';
  version = '1.1.0';
  imageRequestInit?: Plugin.ImageRequestInit | undefined = undefined;

  pluginSettings = {
    showAdult: {
      value: false,
      label: 'Show NSFW / 18+ novels',
      type: 'Switch',
    },
    showSpoilerTags: {
      value: false,
      label: 'Show spoiler tags in genres',
      type: 'Switch',
    },
    showStats: {
      value: true,
      label: 'Show novel statistics (rating, views, chapters)',
      type: 'Switch',
    },
  };

  // Define the filters for the app's filter menu
  filters = {
    sort: {
      type: FilterTypes.Picker,
      label: 'Sort By',
      value: 'popular',
      options: [
        { label: 'Popular', value: 'popular' },
        { label: 'Trending', value: 'trending' },
        { label: 'Top Rated', value: 'top_rated' },
        { label: 'Recently Updated', value: 'updated' },
        { label: 'Recently Added', value: 'added' },
        { label: 'Most Bookmarked', value: 'most_bookmarked' },
      ],
    },
    status: {
      type: FilterTypes.Picker,
      label: 'Status',
      value: '',
      options: [
        { label: 'All', value: '' },
        { label: 'Releasing', value: 'releasing' },
        { label: 'Completed', value: 'completed' },
        { label: 'Hiatus', value: 'hiatus' },
        { label: 'Cancelled', value: 'cancelled' },
      ],
    },
    genres: {
      type: FilterTypes.ExcludableCheckboxGroup,
      label: 'Genres',
      value: {
        include: [],
        exclude: [],
      },
      options: [
        { label: 'Action', value: 'action' },
        { label: 'Adventure', value: 'adventure' },
        { label: 'Comedy', value: 'comedy' },
        { label: 'Drama', value: 'drama' },
        { label: 'Ecchi', value: 'ecchi' },
        { label: 'Fantasy', value: 'fantasy' },
        { label: 'Gender Bender', value: 'gender_bender' },
        { label: 'Harem', value: 'harem' },
        { label: 'Historical', value: 'historical' },
        { label: 'Horror', value: 'horror' },
        { label: 'Josei', value: 'josei' },
        { label: 'Martial Arts', value: 'martial_arts' },
        { label: 'Mature', value: 'mature' },
        { label: 'Mecha', value: 'mecha' },
        { label: 'Mystery', value: 'mystery' },
        { label: 'Psychological', value: 'psychological' },
        { label: 'Romance', value: 'romance' },
        { label: 'School Life', value: 'school_life' },
        { label: 'Sci-Fi', value: 'sci-fi' },
        { label: 'Seinen', value: 'seinen' },
        { label: 'Shoujo', value: 'shoujo' },
        { label: 'Shoujo Ai', value: 'shoujo_ai' },
        { label: 'Shounen', value: 'shounen' },
        { label: 'Shounen Ai', value: 'shounen_ai' },
        { label: 'Slice of Life', value: 'slice_of_life' },
        { label: 'Sports', value: 'sports' },
        { label: 'Supernatural', value: 'supernatural' },
        { label: 'Tragedy', value: 'tragedy' },
        { label: 'Yaoi', value: 'yaoi' },
        { label: 'Yuri', value: 'yuri' },
      ],
    },
  } satisfies Filters;

  async popularNovels(
    pageNo: number,
    {
      showLatestNovels,
      filters,
    }: Plugin.PopularNovelsOptions<typeof this.filters>,
  ): Promise<Plugin.NovelItem[]> {
    const limit = 60;
    const offset = (pageNo - 1) * limit;
    const showAdult = readSwitch('showAdult', false);

    const sort = showLatestNovels
      ? 'updated'
      : extractPicker(filters, 'sort', 'popular') || 'popular';
    const status = extractPicker(filters, 'status', '');

    const include: string[] = [];
    const exclude: string[] = [];

    // Safely extract the genres payload (supports LNReader object/array and
    // Kototoro 2.7.4 plain string payloads).
    const genresFilter = filters?.genres;
    const genreValues =
      genresFilter &&
      typeof genresFilter === 'object' &&
      'value' in genresFilter
        ? genresFilter.value
        : genresFilter;

    if (typeof genreValues === 'string' && genreValues.trim()) {
      const g = genreValues.trim();
      if (g.startsWith('-')) exclude.push(g.substring(1));
      else include.push(g);
    } else if (Array.isArray(genreValues)) {
      genreValues.forEach((genre: string) => {
        if (genre.startsWith('-')) exclude.push(genre.substring(1));
        else include.push(genre);
      });
    } else if (genreValues && typeof genreValues === 'object') {
      if (Array.isArray(genreValues.include)) {
        include.push(...genreValues.include);
      }
      if (Array.isArray(genreValues.exclude)) {
        exclude.push(...genreValues.exclude);
      }
    }

    if (!showAdult) {
      for (const adultGenre of ['ecchi', 'mature']) {
        if (!include.includes(adultGenre) && !exclude.includes(adultGenre)) {
          exclude.push(adultGenre);
        }
      }
    }

    let genreQuery = '';
    include.forEach(g => {
      genreQuery += `&genre=${encodeURIComponent(g)}`;
    });
    exclude.forEach(g => {
      genreQuery += `&genre_exclude=${encodeURIComponent(g)}`;
    });

    const statusQuery = status ? `&status=${encodeURIComponent(status)}` : '';
    const url = `${this.site}/api/series?type=novel&sort=${encodeURIComponent(sort)}${statusQuery}${genreQuery}&limit=${limit}&offset=${offset}`;

    const json = await fetchJson<ChikariSeriesResponse>(url, 'popular novels');

    const items = (json.items || []).filter(
      item => showAdult || item.is_nsfw !== true,
    );

    return items.map(item => ({
      name: item.title,
      path: item.slug,
      cover: item.cover_url,
    }));
  }

  async searchNovels(
    searchTerm: string,
    pageNo: number,
  ): Promise<Plugin.NovelItem[]> {
    const limit = 36;
    const offset = (pageNo - 1) * limit;
    const showAdult = readSwitch('showAdult', false);
    const url = `${this.site}/api/series?type=novel&sort=popular&q=${encodeURIComponent(searchTerm)}&limit=${limit}&offset=${offset}`;

    const json = await fetchJson<ChikariSeriesResponse>(url, 'search novels');

    const items = (json.items || []).filter(
      item => showAdult || item.is_nsfw !== true,
    );

    return items.map(item => ({
      name: item.title,
      path: item.slug,
      cover: item.cover_url,
    }));
  }

  async parseNovel(novelPath: string): Promise<Plugin.SourceNovel> {
    const detailUrl = `${this.site}/api/novels/${novelPath}`;
    const detailJson = await fetchJson<ChikariNovelDetail>(
      detailUrl,
      'novel details',
    );

    const authorName =
      detailJson.authors && detailJson.authors.length > 0
        ? detailJson.authors.map(a => a.name).join(', ')
        : 'Unknown';

    const showSpoilerTags = readSwitch('showSpoilerTags', false);
    const combinedGenres: string[] = [];
    const seen = new Set<string>();
    const addUnique = (name: unknown) => {
      if (typeof name !== 'string') return;
      const trimmed = name.trim();
      if (!trimmed) return;
      const key = trimmed.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        combinedGenres.push(trimmed);
      }
    };

    if (Array.isArray(detailJson.genres)) {
      detailJson.genres.forEach(g => addUnique(g?.name));
    }
    if (Array.isArray(detailJson.tags)) {
      detailJson.tags.forEach(t => {
        if (!showSpoilerTags && t?.is_spoiler === true) return;
        addUnique(t?.name);
      });
    }

    const novel: Plugin.SourceNovel = {
      path: novelPath,
      name: detailJson.title || 'Untitled',
      cover: detailJson.cover_url,
      author: authorName,
      summary: detailJson.description || '',
      genres: combinedGenres.join(', '),
      status: mapStatus(detailJson.status || ''),
    };

    if (readSwitch('showStats', true)) {
      if (typeof detailJson.rating === 'number' && detailJson.rating > 0) {
        // Chikari ratings are out of 10 or 5; normalize cleanly if > 5.
        novel.rating =
          detailJson.rating > 5
            ? Math.round((detailJson.rating / 2) * 100) / 100
            : detailJson.rating;
      }
      if (
        typeof detailJson.rating_count === 'number' &&
        detailJson.rating_count > 0
      ) {
        novel.ratingCount = detailJson.rating_count;
      }
      const info: { label: string; value: string }[] = [];
      if (typeof detailJson.views === 'number' && detailJson.views > 0) {
        info.push({
          label: 'Views',
          value: formatCompactNumber(detailJson.views),
        });
      }
      if (
        typeof detailJson.chapter_count === 'number' &&
        detailJson.chapter_count > 0
      ) {
        info.push({
          label: 'Chapters',
          value: String(detailJson.chapter_count),
        });
      }
      if (typeof detailJson.year === 'number' && detailJson.year > 0) {
        info.push({ label: 'Year', value: String(detailJson.year) });
      }
      if (info.length) novel.info = info;
    }

    const chapters: Plugin.ChapterItem[] = [];

    let offset = 0;
    const limit = 500;
    let hasMoreChapters = true;

    while (hasMoreChapters) {
      const chaptersUrl = `${this.site}/api/novels/${novelPath}/chapters?order=asc&limit=${limit}&offset=${offset}`;
      const chaptersJson = await fetchJson<ChikariChaptersResponse>(
        chaptersUrl,
        'chapters',
      );

      const fetchedChapters = chaptersJson.items;

      if (!fetchedChapters || fetchedChapters.length === 0) {
        hasMoreChapters = false;
        break;
      }

      fetchedChapters.forEach(ch => {
        chapters.push({
          name: ch.title || `Chapter ${ch.number}`,
          path: `api/novels/${novelPath}/chapters/${ch.number}/read`,
          releaseTime: ch.created_at || '',
          chapterNumber: ch.number,
        });
      });

      if (fetchedChapters.length === limit) {
        offset += limit;
      } else {
        hasMoreChapters = false;
      }
    }

    novel.chapters = chapters;
    return novel;
  }

  async parseChapter(chapterPath: string): Promise<string> {
    const url = `${this.site}/${chapterPath}`;

    const json = await fetchJson<ChikariChapterReadResponse>(url, 'chapter');

    const rawText = String(json.body || '');

    return rawText
      .split('\n')
      .map((paragraph: string) => paragraph.trim())
      .filter((paragraph: string) => paragraph.length > 0)
      .map((paragraph: string) => `<p>${escapeHtml(paragraph)}</p>`)
      .join('');
  }

  resolveUrl = (path: string, isNovel?: boolean) => {
    if (isNovel) return `${this.site}/novels/${path}`;
    return `${this.site}/${path}`;
  };
}

export default new ChikariPlugin();
