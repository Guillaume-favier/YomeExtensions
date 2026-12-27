// SPDX-FileCopyrightText: 2026 Inkdex
//
// SPDX-License-Identifier: GPL-3.0-or-later

import type { Chapter } from "@paperback/types";

export const DOMAIN = "https://coffeemanga.net";

export type PageMetadata = {
  page: number;
};

export type InertiaPage<T> = {
  component: string;
  props: T;
  url: string;
  version: string;
};

export type Pagination = {
  page: number;
  last: number;
  total: number;
  prev: string | null;
  next: string | null;
};

export type Genre = {
  slug: string;
  name: string;
  url: string;
};

export type ChapterListItem = {
  slug: string;
  label: string;
  url?: string;
  published_at?: string;
  published_label?: string;
  access?: string;
  locked?: boolean;
  number?: string;
  title?: string | null;
  pages?: number;
};

export type CompactChapter = {
  slug: string;
  label: string;
  locked?: boolean;
  access?: string;
  published_label?: string;
  number?: string;
};

export type SeriesListItem = {
  slug: string;
  url?: string;
  title: string;
  type?: string;
  status?: string;
  cover?: string;
  chapters?: ChapterListItem[];
  is_adult?: boolean;
};

export type SeriesDetail = SeriesListItem & {
  cover_lg?: string;
  alt_titles?: string[];
  synopsis?: string;
  release_year?: number;
  genres?: Genre[];
  tags?: Genre[];
  authors?: string[];
  artists?: string[];
  chapter_count?: number;
};

export type HomeSection = {
  code: string;
  items?: SeriesListItem[];
};

export type HomeProps = {
  heroes?: SeriesDetail[];
  sections?: HomeSection[];
  genres?: Genre[];
};

export type SearchProps = {
  q?: string;
  series?: SeriesListItem[];
  pagination?: Pagination;
};

export type SeriesProps = {
  series?: SeriesDetail;
  chapters?: ChapterListItem[];
  chapters_pagination?: Pagination & { per_page: number };
};

export type CompactChaptersResponse = {
  items: CompactChapter[];
};

export type ReaderPage = {
  n: number;
  src?: string | null;
  srcset?: string;
  width?: number;
  height?: number;
};

export type ReaderProps = {
  pages?: ReaderPage[];
  chapter?: ChapterListItem & { id: number; number?: string };
  series?: {
    slug: string;
    title?: string;
    url?: string;
    cover?: string;
    is_adult?: boolean;
  };
  total?: number;
  reader?: {
    x?: string;
  };
};

export type ReaderManifest = {
  e: string;
  p: [string, string, string];
  v: number;
  k: string;
  c: string;
  q: string;
  n?: string | null;
};

export type ParsedChapter = Omit<Chapter, "sourceManga" | "langCode">;

export type ParsedChapterDetails = {
  pages: string[];
  total: number;
  chapterId: number;
  seriesSlug: string;
  readerX?: string;
};
