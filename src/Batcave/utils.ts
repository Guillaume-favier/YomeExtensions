// SPDX-FileCopyrightText: 2024 Paperback Community
// SPDX-FileCopyrightText: 2026 Inkdex
//
// SPDX-License-Identifier: GPL-3.0-or-later

import { DOMAIN } from "./models";

const SAFE_ID = /^[A-Za-z0-9-]+$/;
const ENCODED_ID = /^(\d*)-?hx-([0-9a-f]+)$/i;

function toHex(value: string): string {
  let hex = "";
  for (let i = 0; i < value.length; i++) {
    hex += value.charCodeAt(i).toString(16).padStart(4, "0");
  }
  return hex;
}

function fromHex(hex: string): string {
  let value = "";
  for (let i = 0; i + 4 <= hex.length; i += 4) {
    value += String.fromCharCode(parseInt(hex.slice(i, i + 4), 16));
  }
  return value;
}

function cleanMangaId(mangaId: string): string {
  return mangaId
    .trim()
    .replace(/^https?:/i, "")
    .replace(/^\/\/[^/]+/, "")
    .replace(/[?#].*$/, "")
    .replace(/^\/+/, "")
    .replace(/\.html?$/i, "")
    .replace(/\/+$/, "")
    .trim();
}

function toMangaId(slug: string): string {
  if (SAFE_ID.test(slug)) return slug;

  const newsId = /^(\d+)-/.exec(slug)?.[1] ?? "";
  const rest = newsId ? slug.slice(newsId.length + 1) : slug;
  return `${newsId}-hx-${toHex(rest)}`;
}

function toSlug(mangaId: string): string {
  const id = cleanMangaId(mangaId);
  const match = ENCODED_ID.exec(id);
  if (!match) return id;

  const rest = fromHex(match[2] ?? "");
  const newsId = match[1];
  return newsId ? `${newsId}-${rest}` : rest;
}

export function parseMangaId(href: string | undefined): string | undefined {
  if (!href) return undefined;
  const slug = cleanMangaId(href);
  return slug.length > 0 ? toMangaId(slug) : undefined;
}

export function mangaUrl(mangaId: string): string {
  const path = toSlug(mangaId).split("/").map(encodeURIComponent).join("/");
  return `${DOMAIN}/${path}.html`;
}

export function parseNewsId(mangaId: string): string | undefined {
  return /^(\d+)/.exec(toSlug(mangaId))?.[1];
}

export function searchUrl(title: string, page: number): string {
  const encoded = encodeURIComponent(title.replace(/^\/+|\/+$/g, ""));
  return `${DOMAIN}/search/${encoded}${page > 1 ? `/page/${page}` : ""}`;
}

export function catalogueUrl(page: number): string {
  return `${DOMAIN}/comix${page > 1 ? `/page/${page}` : ""}`;
}

export function relaxSearchTitle(title: string): string {
  return title
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}
