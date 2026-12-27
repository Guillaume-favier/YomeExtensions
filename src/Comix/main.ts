// SPDX-FileCopyrightText: 2026 Inkdex
//
// SPDX-License-Identifier: GPL-3.0-or-later

import {
  BasicRateLimiter,
  ContentRating,
  DiscoverSectionType,
  type AdvancedSearchForm,
  type Chapter,
  type ChapterDetails,
  type Cookie,
  type DiscoverSection,
  type DiscoverSectionItem,
  type ExtensionImpl,
  type Form,
  type PagedResults,
  type Request,
  type SearchQuery,
  type SearchResultItem,
  type SortingOption,
  type SourceManga,
} from "@paperback/types";

import { ComixAdvancedSearchForm } from "./forms/search";
import { ComixSettingsForm, getDiscoverySectionsOrder } from "./forms/settings";
import {
  type ChapterItem,
  type ChapterListResult,
  type ChapterPages,
  type MangaItem,
  type Metadata,
  type ResultManga,
  type SearchMetadata,
} from "./models";
import { ComixInterceptor, comixApi, cookieStorageInterceptor } from "./network";
import { parseChapterDetails, parseChapters, parseMangaDetails, parseMangaList } from "./parsers";
import type ComixConfig from "./pbconfig";
import { debugLog, debugPreview } from "./utils/errors";
import {
  defaultSearchMetadata,
  ensureFilters,
  filters,
  getContentRating,
  getHiddenDemographics,
  getHiddenGenres,
  getShowOnlyTypes,
  getYear,
  horizontalChapterSections,
  horizontalRecentSection,
  horizontalTrendingSections,
  pickTags,
  useYearFilter,
} from "./utils/filters";

class ComixExtension implements ExtensionImpl<typeof ComixConfig> {
  private globalRateLimiter = new BasicRateLimiter("rateLimiter", {
    numberOfRequests: 5,
    bufferInterval: 1,
    ignoreImages: true,
  });
  private mainInterceptor = new ComixInterceptor("main");

  async initialise(): Promise<void> {
    this.globalRateLimiter.registerInterceptor();
    cookieStorageInterceptor.registerInterceptor();
    this.mainInterceptor.registerInterceptor();
  }

  async cloudflareBypassCompleted(
    _request: Request,
    cookies: Cookie[],
    _localStorage: Record<string, string>,
  ): Promise<void> {
    debugLog(
      "CLOUDFLARE",
      `bypass completed cookies=${cookies.map((c) => `${c.name}@${c.domain}`).join(",") || "none"}`,
    );
    for (const cookie of cookies) {
      const name = cookie.name.toLowerCase();
      if (
        name === "cf_clearance" ||
        name === "waf_pass" ||
        name.startsWith("cf") ||
        name.startsWith("__cf") ||
        name.startsWith("_cf")
      ) {
        debugLog(
          "CLOUDFLARE",
          `saving cookie ${cookie.name} domain=${cookie.domain} expires=${cookie.expires ? new Date(cookie.expires).toISOString() : "session"}`,
        );
        cookieStorageInterceptor.setCookie(cookie);
      }
    }
  }

  async getSettingsForm(): Promise<Form> {
    debugLog("UI", "getSettingsForm called");
    try {
      await ensureFilters();
      debugLog(
        "UI",
        `settings filters loaded genres=${filters.genres.length} demographics=${filters.demographic.length} formats=${filters.formats.length}`,
      );
    } catch (error) {
      debugLog(
        "UI",
        `Could not preload filters for settings: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    return new ComixSettingsForm();
  }

  async getDiscoverSections(): Promise<DiscoverSection[]> {
    const chapterType = (horizontal: boolean) =>
      horizontal ? DiscoverSectionType.simpleCarousel : DiscoverSectionType.chapterUpdates;
    const yearSuffix = useYearFilter() ? ` of ${getYear()}` : "";
    const sections: Record<string, DiscoverSection> = {
      popular: { id: "popular", title: "Popular", type: DiscoverSectionType.featured },
      follow: {
        id: "follow",
        title: "Most Follows New Comics",
        type: DiscoverSectionType.prominentCarousel,
      },
      recent: {
        id: "recent",
        title: "Recently Added",
        type: chapterType(horizontalRecentSection()),
      },
      trending_manga: {
        id: "trending_manga",
        title: `Trending Manga${yearSuffix}`,
        type: chapterType(horizontalTrendingSections()),
      },
      trending_wt: {
        id: "trending_wt",
        title: `Trending WebToons${yearSuffix}`,
        type: chapterType(horizontalTrendingSections()),
      },
      completed: { id: "completed", title: "Completed", type: DiscoverSectionType.simpleCarousel },
      updatesHot: {
        id: "updatesHot",
        title: "Latest Updates (HOT)",
        type: chapterType(horizontalChapterSections()),
      },
      updatesNew: {
        id: "updatesNew",
        title: "Latest Updates (NEW)",
        type: chapterType(horizontalChapterSections()),
      },
      genresSection: {
        id: "genresSection",
        title: "Best of genres",
        type: DiscoverSectionType.genres,
      },
    };
    const result = getDiscoverySectionsOrder()
      .map((section) => sections[section.id])
      .filter((section) => section !== undefined);
    debugLog("DISCOVER", `sections=${result.map((s) => `${s.id}:${s.type}`).join(",")}`);
    return result;
  }

  private browseQuery(sectionId: string, page: number): Record<string, unknown> | undefined {
    const hidden = [...getHiddenGenres(), ...getHiddenDemographics()];
    const types = getShowOnlyTypes();
    const resolveTypes = (base: string[]): string[] =>
      types.length > 0 ? base.filter((type) => types.includes(type)) : base;
    const common: Record<string, unknown> = {
      page,
      limit: 20,
      content_rating: getContentRating(),
      ...(hidden.length > 0 && { genres_ex: hidden }),
      ...(types.length > 0 && { types }),
    };
    const trending: Record<string, unknown> = {
      order: { views_30d: "desc" },
      ...(useYearFilter() && { release_year: { from: getYear().toString() } }),
    };
    const sections: Record<string, Record<string, unknown>> = {
      popular: { order: { score: "desc" } },
      follow: { order: { follows_total: "desc" } },
      recent: { order: { created_at: "desc" } },
      completed: { order: { chapter_updated_at: "desc" }, statuses: ["finished"] },
      updatesHot: { order: { chapter_updated_at: "desc" }, scope: "hot" },
      updatesNew: { order: { chapter_updated_at: "desc" } },
      trending_manga: { ...trending, types: resolveTypes(["manga"]) },
      trending_wt: { ...trending, types: resolveTypes(["manhwa", "manhua"]) },
    };
    const section = sections[sectionId];
    return section && { ...common, ...section };
  }

  async getDiscoverSectionItems(
    section: DiscoverSection,
    metadata: Metadata | undefined,
  ): Promise<PagedResults<DiscoverSectionItem>> {
    if (section.id === "genresSection") {
      await ensureFilters();
      const hidden = getHiddenGenres();
      const allowAdult = getContentRating().some(
        (rating) => rating === "erotica" || rating === "pornographic",
      );
      debugLog(
        "DISCOVER",
        `genresSection genres=${filters.genres.length} hidden=${hidden.join(",") || "none"} allowAdult=${allowAdult}`,
      );
      return {
        items: filters.genres
          .filter((genre) => !hidden.includes(genre.id))
          .filter((genre) => allowAdult || genre.title !== "Adult")
          .map((genre) => ({
            type: "genresCarouselItem",
            name: genre.title,
            searchQuery: { title: "", metadata: defaultSearchMetadata(genre.id) },
            contentRating: genre.title === "Adult" ? ContentRating.ADULT : ContentRating.EVERYONE,
          })),
      };
    }
    const page = metadata?.page ?? 1;
    const query = this.browseQuery(section.id, page);
    debugLog(
      "DISCOVER",
      `section=${section.id} page=${page} query=${JSON.stringify(query ?? null)}`,
    );
    if (!query) return { items: [] };
    if (Array.isArray(query.types) && query.types.length === 0) {
      debugLog(
        "DISCOVER",
        `section=${section.id} skipped: no matching content types after filtering`,
      );
      return { items: [] };
    }
    const result = await comixApi<ResultManga>("/manga", { ...query, includes: ["author"] });
    debugLog(
      "DISCOVER",
      `section=${section.id} page=${page} rawItems=${Array.isArray(result.items) ? result.items.length : "missing"} meta=${JSON.stringify(result.meta ?? null)} ratings=${Array.isArray(result.items) ? [...new Set(result.items.map((i) => i.contentRating))].join(",") : "?"}`,
    );
    const items = parseMangaList(result).map((item): DiscoverSectionItem => {
      const { publishDate, subtitle, supertitle, summary, infoItems, metadata: _, ...base } = item;
      switch (section.type) {
        case DiscoverSectionType.featured:
          return { type: "featuredCarouselItem", ...base, supertitle, summary, infoItems };
        case DiscoverSectionType.prominentCarousel:
          return { type: "prominentCarouselItem", ...base, subtitle };
        case DiscoverSectionType.chapterUpdates:
          return {
            type: "chapterUpdatesCarouselItem",
            ...base,
            chapterId: base.mangaId,
            subtitle,
            publishDate,
          };
        default:
          return { type: "simpleCarouselItem", ...base, subtitle };
      }
    });
    const hasNext =
      result.meta?.hasNext ??
      (result.meta?.lastPage !== undefined ? page < result.meta.lastPage : items.length > 0);
    debugLog(
      "DISCOVER",
      `section=${section.id} page=${page} parsedItems=${items.length} filteredOut=${(Array.isArray(result.items) ? result.items.length : 0) - items.length} hasNext=${hasNext}`,
    );
    return { items, metadata: hasNext ? { page: page + 1 } : undefined };
  }

  async getSearchResults(
    searchQuery: SearchQuery<SearchMetadata>,
    metadata: Metadata | undefined,
    sortingOption: SortingOption,
  ): Promise<PagedResults<SearchResultItem>> {
    const meta = searchQuery.metadata ?? defaultSearchMetadata();
    const page = metadata?.page ?? 1;
    const [sortBy, orderBy] = sortingOption.id.split("#")[0]!.split("$");
    const query: Record<string, unknown> = {
      page,
      limit: 20,
      order: { [sortBy ?? "chapter_updated_at"]: orderBy ?? "desc" },
      genres_mode: (meta.mode ?? ["and"])[0] ?? "and",
      content_rating: meta.contentRating ?? getContentRating(),
    };
    if (meta.minChap) {
      query.min_chap = meta.minChap;
    }
    if (searchQuery.title.length > 1) {
      query.keyword = searchQuery.title;
    }
    const tagQueries: Record<string, string[]> = {
      genres_in: pickTags("included", meta.genres, meta.formats),
      genres_ex: pickTags("excluded", meta.genres, meta.formats),
      types: pickTags("included", meta.types),
      demographics: pickTags("included", meta.demographic),
      statuses: pickTags("included", meta.status),
    };
    for (const [key, values] of Object.entries(tagQueries)) {
      if (values.length > 0) query[key] = values;
    }
    debugLog(
      "SEARCH",
      `title=${JSON.stringify(searchQuery.title)} sort=${sortingOption.id} page=${page} query=${JSON.stringify(query)} metadata=${JSON.stringify(meta)}`,
    );
    const result = await comixApi<ResultManga>("/manga", query);
    const rawCount = Array.isArray(result.items) ? result.items.length : 0;
    const items = parseMangaList(result).map(
      ({ mangaId, title, imageUrl, subtitle, contentRating }): SearchResultItem => ({
        mangaId,
        title,
        imageUrl,
        subtitle,
        contentRating,
      }),
    );
    const hasNext =
      result.meta?.hasNext ??
      (result.meta?.lastPage !== undefined ? page < result.meta.lastPage : items.length > 0);
    debugLog(
      "SEARCH",
      `page=${page} rawItems=${rawCount} parsedItems=${items.length} filteredOut=${rawCount - items.length} hasNext=${hasNext}`,
    );
    return { items, metadata: hasNext ? { page: page + 1 } : undefined };
  }

  async getAdvancedSearchForm(
    searchQuery: SearchQuery<SearchMetadata>,
  ): Promise<AdvancedSearchForm> {
    debugLog("UI", `getAdvancedSearchForm query=${JSON.stringify(searchQuery)}`);
    await ensureFilters();
    searchQuery.metadata ??= defaultSearchMetadata();
    return new ComixAdvancedSearchForm(searchQuery);
  }

  async getSortingOptions(query: SearchQuery<SearchMetadata>): Promise<SortingOption[]> {
    const idSuffix = query.title.length > 1 ? "#title" : "";
    const sortingOptions: SortingOption[] = [
      { id: "chapter_updated_at$asc" + idSuffix, label: "Update Date ↑" },
      { id: "chapter_updated_at$desc" + idSuffix, label: "Update Date ↓" },
      { id: "created_at$asc" + idSuffix, label: "Created Date ↑" },
      { id: "created_at$desc" + idSuffix, label: "Created Date ↓" },
      { id: "title$asc" + idSuffix, label: "Title ↑" },
      { id: "title$desc" + idSuffix, label: "Title ↓" },
      { id: "year$asc" + idSuffix, label: "Year ↑" },
      { id: "year$desc" + idSuffix, label: "Year ↓" },
      { id: "score$asc" + idSuffix, label: "Average Score ↑" },
      { id: "score$desc" + idSuffix, label: "Average Score ↓" },
      { id: "views_total$asc" + idSuffix, label: "Total Views ↑" },
      { id: "views_total$desc" + idSuffix, label: "Total Views ↓" },
      { id: "follows_total$asc" + idSuffix, label: "Most Follows ↑" },
      { id: "follows_total$desc" + idSuffix, label: "Most Follows ↓" },
      { id: "views_7d$asc" + idSuffix, label: "Most Views 7 Days ↑" },
      { id: "views_7d$desc" + idSuffix, label: "Most Views 7 Days ↓" },
      { id: "views_30d$asc" + idSuffix, label: "Most Views 1 Month ↑" },
      { id: "views_30d$desc" + idSuffix, label: "Most Views 1 Month ↓" },
      { id: "views_90d$asc" + idSuffix, label: "Most Views 3 Month ↑" },
      { id: "views_90d$desc" + idSuffix, label: "Most Views 3 Month ↓" },
    ];
    if (query.title.length > 1) {
      sortingOptions.unshift({ id: "relevance$desc" + idSuffix, label: "Best Match" });
    } else {
      sortingOptions.unshift({ id: "chapter_updated_at$desc#empty", label: "Any" });
    }
    return sortingOptions;
  }

  async getMangaDetails(mangaId: string): Promise<SourceManga> {
    debugLog("MANGA", `getMangaDetails id=${mangaId}`);
    const data = await comixApi<MangaItem>(`/manga/${mangaId}`, {
      includes: ["author", "artist"],
    });
    debugLog(
      "MANGA",
      `getMangaDetails id=${mangaId} type=${Object.prototype.toString.call(data)} keys=${data && typeof data === "object" ? Object.keys(data).slice(0, 20).join(",") : "n/a"} preview=${JSON.stringify(debugPreview(JSON.stringify(data), 160))}`,
    );
    return parseMangaDetails(mangaId, data);
  }

  async getChapters(sourceManga: SourceManga): Promise<Chapter[]> {
    debugLog(
      "CHAPTERS",
      `getChapters manga=${sourceManga.mangaId} title=${sourceManga.mangaInfo.primaryTitle}`,
    );
    const items: ChapterItem[] = [];
    let page = 1;
    let lastPage = 1;
    do {
      debugLog("CHAPTERS", `fetching chapter page=${page} limit=100`);
      const result = await comixApi<ChapterListResult>(`/manga/${sourceManga.mangaId}/chapters`, {
        page,
        limit: 100,
        order: { number: "desc" },
      });
      debugLog(
        "CHAPTERS",
        `chapter page=${page} type=${Object.prototype.toString.call(result)} items=${Array.isArray(result?.items) ? result.items.length : "missing"} meta=${JSON.stringify(result?.meta ?? null)}`,
      );
      items.push(...result.items);
      lastPage = result.meta?.lastPage ?? page;
      page++;
    } while (page <= lastPage && page <= 50);
    const parsed = parseChapters(sourceManga, items);
    debugLog("CHAPTERS", `totalRaw=${items.length} parsed=${parsed.length}`);
    return parsed;
  }

  async getChapterDetails(chapter: Chapter): Promise<ChapterDetails> {
    debugLog(
      "PAGES",
      `getChapterDetails chapter=${chapter.chapterId} manga=${chapter.sourceManga.mangaId}`,
    );
    const result = await comixApi<ChapterPages>(`/chapters/${chapter.chapterId}`);
    const details = parseChapterDetails(chapter.chapterId, result);
    const pages = "pages" in details && Array.isArray(details.pages) ? details.pages : [];
    debugLog(
      "PAGES",
      `getChapterDetails chapter=${chapter.chapterId} type=${Object.prototype.toString.call(result)} pageCount=${"pages" in details ? pages.length : "non-image"} firstPage=${JSON.stringify(debugPreview(JSON.stringify("pages" in details ? pages.slice(0, 2) : details), 180))}`,
    );
    return details;
  }
}

export const Comix = new ComixExtension();
