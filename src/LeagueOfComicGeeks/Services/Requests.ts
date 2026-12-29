// SPDX-FileCopyrightText: 2026 Karrot
//
// SPDX-License-Identifier: MIT

import {
  CloudflareError,
  type Cookie,
  type CookieStorageInterceptor,
  type Request,
  type Response,
} from "@paperback/types";
import * as cheerio from "cheerio";

import type {
  LOFCGGetComicsParams,
  LOFCGSeriesStatus,
} from "../Implementations/Shared/models/main";
import { LIST_IDS } from "../Implementations/Shared/models/main";
import { parseSeriesIssues } from "../Implementations/Shared/parser/comic";
import { session } from "../Implementations/Shared/parser/main";
import type { Session } from "../Implementations/Shared/parser/session";

const BASE_URL = "https://leagueofcomicgeeks.com";
const GET_COMICS_URL = `${BASE_URL}/comic/get_comics`;
const SEARCH_AJAX_URL = `${BASE_URL}/search/ajax_issues`;
const MY_LIST_MOVE_URL = `${BASE_URL}/comic/my_list_move`;
const MY_LIST_BULK_URL = `${BASE_URL}/comic/my_list_bulk`;
const LOGIN_URL = `${BASE_URL}/login`;
const LOGOUT_URL = `${BASE_URL}/logout`;
const POST_RATING_URL = `${BASE_URL}/comic/post_rating`;

let activeCookieStore: CookieStorageInterceptor | undefined;
/** Set once a write is challenged, so later writes go straight to the web view. */
let preferWebViewForWrites = false;

/** Gives the request helpers access to the cookie store, so web-view requests can send it. */
export function setCookieStore(cookieStore: CookieStorageInterceptor): void {
  activeCookieStore = cookieStore;
}

function stringToArrayBuffer(value: string): ArrayBuffer {
  return new TextEncoder().encode(value).buffer as ArrayBuffer;
}

function buildQueryString(params: Record<string, string | number | undefined>): string {
  return Object.entries(params)
    .filter(([, v]) => v !== undefined && v !== "")
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
    .join("&");
}

function buildFormBody(params: Record<string, string | number>): string {
  return Object.entries(params)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
    .join("&");
}

function baseHeaders(): Record<string, string> {
  return {
    accept: "application/json, text/html, */*",
    "accept-language": "en-US,en;q=0.9",
    // No user-agent here: the header interceptor sends the device's real one.
    // A made-up bot user agent gets blocked by Cloudflare, and Cloudflare's
    // clearance cookie only works with the user agent that earned it.
  };
}

/** Headers the site's own AJAX calls send (get_comics and the list actions). */
function ajaxHeaders(): Record<string, string> {
  return {
    ...baseHeaders(),
    accept: "application/json, text/javascript, */*; q=0.01",
    "x-requested-with": "XMLHttpRequest",
    // The site's own XHRs carry these; Cloudflare scores requests without them
    // as script traffic, which challenges POSTs even with a valid cf_clearance.
    "sec-fetch-site": "same-origin",
    "sec-fetch-mode": "cors",
    "sec-fetch-dest": "empty",
  };
}

function responseSnippet(data: ArrayBuffer): string {
  const text = Application.arrayBufferToUTF8String(data).replace(/\s+/g, " ").trim();
  return text.length > 300 ? `${text.slice(0, 300)}…` : text;
}

interface ListActionResult {
  type?: string;
  status?: string;
  text?: string;
}

function listActionError(responseText: string, what: string): string | undefined {
  let parsed: ListActionResult;
  try {
    parsed = JSON.parse(responseText) as ListActionResult;
  } catch {
    return `${what} unexpected response: ${responseText.slice(0, 300)}`;
  }
  if (parsed.type === "success" || parsed.status === "ok") return undefined;
  return `${what} failed: ${parsed.text ?? parsed.status ?? responseText.slice(0, 300)}`;
}

const CHALLENGE_MARKERS = [
  "challenges.cloudflare.com",
  "cf-browser-verification",
  "cf_chl_",
  "cf-chl-",
  "Just a moment...",
  "Attention Required! | Cloudflare",
  "Checking your browser",
];

/**
 * Sends a write from inside a web view. Cloudflare rejects requests made from
 * outside a browser page for this site (even with a valid cf_clearance), and
 * the list/rating writes are always POSTs, so those run as fetch() in a page
 * that carries the user's cookies.
 */
async function webViewSend(request: Request): Promise<[Response, ArrayBuffer]> {
  const body = typeof request.body === "string" ? request.body : undefined;
  const headers = {
    accept: "application/json, text/javascript, */*; q=0.01",
    "content-type": "application/x-www-form-urlencoded; charset=UTF-8",
    "x-requested-with": "XMLHttpRequest",
  };
  const inject = `
    const res = await fetch(${JSON.stringify(request.url)}, {
      method: ${JSON.stringify(request.method)},
      headers: ${JSON.stringify(headers)},
      ${body === undefined ? "" : `body: ${JSON.stringify(body)},`}
      credentials: "include",
      redirect: "follow",
    });
    const text = await res.text();
    return JSON.stringify({ status: res.status, body: text });
  `;

  const { result, storage } = await Application.executeInWebView({
    source: {
      html: "<!doctype html><html><head></head><body></body></html>",
      baseUrl: SITE_URL,
      loadCSS: false,
      loadImages: false,
    },
    inject,
    storage: { cookies: [...(activeCookieStore?.cookies ?? [])] },
  });
  if (storage?.cookies?.length) storeBypassCookies(activeCookieStore, storage.cookies);

  let parsed: { status?: number; body?: string };
  try {
    parsed =
      typeof result === "string"
        ? (JSON.parse(result) as { status?: number; body?: string })
        : (result as { status?: number; body?: string });
  } catch {
    throw new Error(`The web view returned an unexpected response for ${request.url}`);
  }

  const status = parsed?.status ?? 0;
  const text = parsed?.body ?? "";
  console.log(`[lofcg:webview] ${request.method} ${request.url} status ${status}`);

  if (
    (status === 403 || status === 503 || status === 429) &&
    CHALLENGE_MARKERS.some((marker) => text.includes(marker))
  ) {
    throw await cloudflareError();
  }
  return [
    { url: request.url, status, headers: {}, cookies: [], mimeType: "application/json" },
    stringToArrayBuffer(text),
  ];
}

/**
 * Sends a request and turns a Cloudflare block into a CloudflareError, which
 * lets Paperback open the check in a web view instead of failing outright.
 * Other non-2xx responses are left to the caller, which reports the status
 * and a body snippet.
 */
async function send(request: Request): Promise<[Response, ArrayBuffer]> {
  if (request.method !== "GET" && preferWebViewForWrites) return await webViewSend(request);

  const [response, data] = await Application.scheduleRequest(request);
  const head = Application.arrayBufferToUTF8String(data).slice(0, 4000);
  const isChallenge = CHALLENGE_MARKERS.some((marker) => head.includes(marker));

  if (response.headers?.["cf-mitigated"] === "challenge" || isChallenge) {
    console.log(
      `[lofcg:http] ${request.method} ${request.url} blocked by a Cloudflare check (status ${response.status})`,
    );
    if (request.method !== "GET") {
      preferWebViewForWrites = true;
      return await webViewSend(request);
    }
    throw await cloudflareError();
  }
  if (response.status >= 400) {
    const snippet = head.replace(/\s+/g, " ").trim().slice(0, 300);
    console.log(
      `[lofcg:http] ${request.method} ${request.url} status ${response.status}: ${snippet}`,
    );
  }
  return [response, data];
}

async function cloudflareError(): Promise<CloudflareError> {
  return new CloudflareError(
    {
      // The check is cleared for the whole site, and the homepage is the page
      // the bypass web view loads most reliably. It must also use the same
      // user agent as every other request, or the clearance cookie won't match.
      url: SITE_URL,
      method: "GET",
      headers: {
        "user-agent": await Application.getDefaultUserAgent(),
        referer: SITE_URL,
      },
    },
    "League of Comic Geeks is showing a Cloudflare check. Complete it, then try again.",
  );
}

/**
 * Logs in by submitting the site's own login form: load /login, copy every
 * field the form carries (hidden security token included), fill in the
 * username and password, and post it back from the same cookie session.
 * Success is confirmed by asking the site who is logged in
 * (get_comics returns configurator.my_user_id, which is 0 when logged out).
 */
export async function login(
  username: string,
  password: string,
  cookieStore?: CookieStorageInterceptor,
): Promise<Session> {
  const logPrefix = "[lofcg:login]";
  console.log(`${logPrefix} starts`);

  // A stale session can make the site skip the login form, so start clean.
  // The Cloudflare cookies stay: they are what lets the login page load.
  clearSiteCookies(cookieStore, true);

  const [pageResponse, pageData] = await send({
    url: LOGIN_URL,
    method: "GET",
    headers: baseHeaders(),
  });
  if (pageResponse.status !== 200) {
    throw new Error(`Could not open the login page (status ${pageResponse.status}).`);
  }
  const loginPage = Application.arrayBufferToUTF8String(pageData);
  const form = readLoginForm(loginPage);
  form.fields[form.usernameField] = username;
  form.fields[form.passwordField] = password;

  const [response, data] = await send({
    url: form.action,
    method: "POST",
    headers: {
      ...baseHeaders(),
      "content-type": "application/x-www-form-urlencoded; charset=UTF-8",
      referer: LOGIN_URL,
      origin: BASE_URL,
    },
    body: buildFormBody(form.fields),
  });

  const replyText = Application.arrayBufferToUTF8String(data);
  const siteError = readLoginError(replyText);
  if (siteError) throw new Error(siteError);
  if (response.status >= 400) {
    throw new Error(`Login request failed with status ${response.status}.`);
  }

  // Ask the site whether we are logged in now.
  const check = await getComics({
    list: LIST_IDS.RELEASES,
    list_option: "thumbs",
    view: "list",
    per_page: 1,
  });
  if (!check.myUserId) {
    throw new Error("Invalid username or password.");
  }

  markServerSessionVerified(check.myUserId);
  keepLoginCookies(cookieStore);

  let resolvedUsername = username;
  const profileMatch = replyText.match(/href=["']\/profile\/([^/"'?#]+)/i);
  if (profileMatch?.[1] && !username.includes("@"))
    resolvedUsername = decodeURIComponent(profileMatch[1]);

  console.log(`${logPrefix} complete - user: ${resolvedUsername}`);
  return { username: resolvedUsername, userId: String(check.myUserId) };
}

interface LoginFormData {
  action: string;
  fields: Record<string, string>;
  usernameField: string;
  passwordField: string;
}

function readLoginForm(html: string): LoginFormData {
  const $ = cheerio.load(html);
  let $form = $("form")
    .filter((_i, el) => $(el).find("input[type='password']").length > 0)
    .first();
  if ($form.length === 0) $form = $("form[action*='login']").first();

  const fields: Record<string, string> = {};
  let usernameField = "username";
  let passwordField = "password";

  $form.find("input[name], select[name], textarea[name]").each((_i, el) => {
    const $el = $(el);
    const name = $el.attr("name") ?? "";
    const type = ($el.attr("type") ?? "text").toLowerCase();
    if (!name || type === "submit" || type === "button" || type === "image") return;

    if (type === "password") {
      passwordField = name;
      return;
    }
    if (type === "checkbox" || type === "radio") {
      // Tick "remember me" so the site issues a lasting login cookie.
      if (/remember|keep|persist/i.test(name)) fields[name] = $el.attr("value") ?? "1";
      else if ($el.is("[checked]")) fields[name] = $el.attr("value") ?? "on";
      return;
    }
    if (type !== "hidden" && /user|login|email|name/i.test(name)) {
      usernameField = name;
      return;
    }
    fields[name] = $el.attr("value") ?? $el.find("option[selected]").attr("value") ?? "";
  });

  // Some sites only put the security token in a meta tag.
  const metaToken = $("meta[name='csrf-token']").attr("content");
  if (metaToken && !Object.keys(fields).some((k) => /csrf|token/i.test(k))) {
    fields[$("meta[name='csrf-param']").attr("content") ?? "csrf_token"] = metaToken;
  }

  const rawAction = $form.attr("action")?.trim();
  const action = !rawAction
    ? LOGIN_URL
    : rawAction.startsWith("http")
      ? rawAction
      : `${BASE_URL}${rawAction.startsWith("/") ? "" : "/"}${rawAction}`;

  return { action, fields, usernameField, passwordField };
}

/** Reads an error the site put in its reply, as JSON ({type, text}) or an alert box. */
function readLoginError(reply: string): string | undefined {
  try {
    const json = JSON.parse(reply) as { type?: string; text?: string; message?: string };
    if (json.type === "error" || json.type === "danger") {
      return cheerio
        .load(`<p>${json.text ?? json.message ?? "Login failed."}</p>`)("p")
        .text()
        .trim();
    }
    return undefined;
  } catch {
    const $ = cheerio.load(reply);
    const alert = $(".alert-error, .alert-danger, .form-error, .error-message")
      .first()
      .text()
      .trim();
    return alert || undefined;
  }
}

const SITE_URL = `${BASE_URL}/`;
const SITE_HOST = "leagueofcomicgeeks.com";
const LOGIN_COOKIE_DAYS = 30;
const BYPASS_COOKIE_DAYS = 30;

/** Cloudflare's own cookies: cf_clearance, __cf_bm, cf_chl_* and friends. */
const CLOUDFLARE_COOKIE = /^(?:__cf|_cf|cf_)/i;

function parseCookieExpiry(expires: unknown): Date | undefined {
  if (!expires) return undefined;
  const date = expires instanceof Date ? expires : new Date(expires as string | number);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

function isSiteCookie(cookie: Cookie): boolean {
  const domain = cookie.domain?.replace(/^\./, "").toLowerCase() ?? "";
  return domain === "" || domain === SITE_HOST || domain.endsWith(`.${SITE_HOST}`);
}

/**
 * Stores the cookies handed over by the app after a Cloudflare check or a
 * web-view login. Copies that are already stored are replaced, because the
 * cookie store matches by name and path and an older cf_clearance would
 * otherwise keep being sent instead of the fresh one.
 *
 * With `cloudflareOnly` (the bypass web view) only Cloudflare's own cookies
 * are stored: that web view has its own anonymous session, and taking its
 * ci_session would replace the user's logged-in one and break writes.
 */
export function storeBypassCookies(
  cookieStore: CookieStorageInterceptor | undefined,
  cookies: Cookie[],
  cloudflareOnly = false,
): void {
  if (!cookieStore) return;
  const now = Date.now();
  const kept: Cookie[] = [];
  for (const cookie of cookies) {
    if (!isSiteCookie(cookie)) continue;
    if (cloudflareOnly && !CLOUDFLARE_COOKIE.test(cookie.name)) continue;
    const expires = parseCookieExpiry(cookie.expires);
    if (expires && expires.getTime() <= now) continue;
    kept.push({
      ...cookie,
      path: cookie.path ?? "/",
      // Paperback only saves cookies that have an expiry date, so keep even
      // the session ones around instead of losing them on the next restart.
      expires: expires ?? new Date(now + BYPASS_COOKIE_DAYS * 24 * 60 * 60 * 1000),
    });
  }
  if (kept.length === 0) {
    console.log(`[lofcg:cookies] no usable ${cloudflareOnly ? "Cloudflare " : ""}cookies returned`);
    return;
  }

  const incoming = new Set(kept.map((cookie) => cookie.name));
  for (const existing of cookieStore.cookies) {
    if (!isSiteCookie(existing)) continue;
    if (cloudflareOnly) {
      if (incoming.has(existing.name) && CLOUDFLARE_COOKIE.test(existing.name)) {
        cookieStore.deleteCookie(existing);
      }
      continue;
    }
    if (incoming.has(existing.name) || CLOUDFLARE_COOKIE.test(existing.name)) {
      cookieStore.deleteCookie(existing);
    }
  }
  for (const cookie of kept) cookieStore.setCookie(cookie);

  console.log(`[lofcg:cookies] stored ${kept.length}: ${kept.map((c) => c.name).join(", ")}`);
  const clearance = kept.find((cookie) => cookie.name === "cf_clearance");
  if (clearance?.expires) {
    const minutes = Math.max(0, Math.round((clearance.expires.getTime() - now) / 60000));
    console.log(`[lofcg:cookies] cf_clearance valid for ${minutes} min`);
  }
}

let serverSessionCheckedAt = 0;
let serverSessionUserId: number | undefined;

function markServerSessionVerified(userId: number): void {
  serverSessionUserId = userId;
  serverSessionCheckedAt = Date.now();
}

/**
 * The stored session only proves a login happened once. League of Comic Geeks
 * ends its own session separately (its ci_session cookie), and writes with a
 * dead session fail with a generic HTTP 500. Ask the site who is logged in
 * before writing, at most once per 5 minutes, and fail with a clear message.
 */
async function assertServerSession(): Promise<void> {
  if (!session.getSession()) {
    session.assertMustBeAuthenticated();
    return;
  }
  if (serverSessionUserId && Date.now() - serverSessionCheckedAt < 5 * 60 * 1000) return;

  const check = await getComics({
    list: LIST_IDS.RELEASES,
    list_option: "thumbs",
    view: "list",
    per_page: 1,
  });
  if (!check.myUserId) {
    serverSessionUserId = undefined;
    serverSessionCheckedAt = 0;
    session.clearSession();
    throw new Error(
      "Your League of Comic Geeks login has expired. Log in again in the extension settings.",
    );
  }
  console.log(`[lofcg:session] verified user ${check.myUserId}`);
  markServerSessionVerified(check.myUserId);
}

/**
 * Paperback only saves cookies that have an expiry date, so a login held in a
 * session cookie is lost when the app restarts while the plugin still thinks
 * it is logged in. Give the site's cookies an expiry so the login survives.
 */
function keepLoginCookies(cookieStore?: CookieStorageInterceptor): void {
  if (!cookieStore) return;
  const expires = new Date(Date.now() + LOGIN_COOKIE_DAYS * 24 * 60 * 60 * 1000);
  for (const cookie of cookieStore.cookiesForUrl(SITE_URL)) {
    if (!parseCookieExpiry(cookie.expires)) cookieStore.setCookie({ ...cookie, expires });
  }
}

function clearSiteCookies(cookieStore?: CookieStorageInterceptor, keepCloudflare = false): void {
  if (!cookieStore) return;
  const cookies = cookieStore.cookiesForUrl(SITE_URL);
  for (const cookie of cookies) {
    if (keepCloudflare && CLOUDFLARE_COOKIE.test(cookie.name)) continue;
    cookieStore.deleteCookie(cookie);
  }
}

export async function logout(cookieStore?: CookieStorageInterceptor): Promise<void> {
  const logPrefix = "[lofcg:logout]";
  console.log(`${logPrefix} starts`);
  try {
    await send({
      url: LOGOUT_URL,
      method: "GET",
      headers: baseHeaders(),
    });
  } catch (e) {
    console.log(`${logPrefix} request error (ignoring): ${String(e)}`);
  }
  clearSiteCookies(cookieStore);
  session.clearSession();
  serverSessionUserId = undefined;
  serverSessionCheckedAt = 0;
  console.log(`${logPrefix} complete`);
}

export async function getComics(
  params: LOFCGGetComicsParams,
): Promise<{ list: string; myUserId: number }> {
  const logPrefix = `[lofcg:getComics] list=${params.list}`;
  console.log(`${logPrefix} starts`);

  const query = buildQueryString({
    list: params.list,
    list_option: params.list_option ?? "series",
    view: params.view ?? (params.list_option === "issue" ? "list" : "thumbs"),
    order: params.order ?? "alpha-asc",
    user_id: params.user_id,
    title: params.title,
    date: params.date,
    date_type: params.date_type,
    page: params.page,
    per_page: params.per_page,
  });

  const url = `${GET_COMICS_URL}?${query}`;
  const [response, data] = await send({
    url,
    method: "GET",
    headers: ajaxHeaders(),
  });

  if (response.status !== 200) {
    throw new Error(`getComics failed with status ${response.status}: ${responseSnippet(data)}`);
  }

  const body = Application.arrayBufferToUTF8String(data);
  let parsed: { list?: string; configurator?: { my_user_id?: number } };
  try {
    parsed = JSON.parse(body) as { list?: string; configurator?: { my_user_id?: number } };
  } catch {
    throw new Error("getComics: unable to parse response JSON");
  }

  const myUserId = parsed.configurator?.my_user_id ?? 0;

  if (!parsed.list) {
    console.log(`${logPrefix} empty list`);
    return { list: "", myUserId };
  }

  console.log(`${logPrefix} complete`);
  return { list: parsed.list, myUserId };
}

export async function searchAjax(query: string): Promise<string> {
  const logPrefix = "[lofcg:searchAjax]";
  console.log(`${logPrefix} starts: ${query}`);

  const qs = buildQueryString({ query });
  const [response, data] = await send({
    url: `${SEARCH_AJAX_URL}?${qs}`,
    method: "GET",
    headers: ajaxHeaders(),
  });

  if (response.status !== 200) {
    throw new Error(`searchAjax failed with status ${response.status}: ${responseSnippet(data)}`);
  }

  console.log(`${logPrefix} complete`);
  return Application.arrayBufferToUTF8String(data);
}

export async function modifyList(comicId: string, listId: number, actionId: 0 | 1): Promise<void> {
  // comicId is a URL path like "comics/series/106930/slug" or "comic/2313016/slug"
  // The API expects only the numeric ID
  const numericIdMatch = comicId.match(/\/(\d+)(\/|$)/);
  const numericId = numericIdMatch?.[1] ?? comicId;
  const logPrefix = `[lofcg:modifyList] comicId=${numericId} listId=${listId} action=${actionId}`;
  console.log(`${logPrefix} starts`);

  session.assertMustBeAuthenticated();
  await assertServerSession();

  const body = buildFormBody({ comic_id: numericId, list_id: listId, action_id: actionId });

  const [response, data] = await send({
    url: MY_LIST_MOVE_URL,
    method: "POST",
    headers: {
      ...ajaxHeaders(),
      "content-type": "application/x-www-form-urlencoded; charset=UTF-8",
    },
    body,
  });

  if (response.status !== 200) {
    throw new Error(`modifyList failed with status ${response.status}: ${responseSnippet(data)}`);
  }

  const failed = listActionError(Application.arrayBufferToUTF8String(data), "modifyList");
  if (failed) throw new Error(failed);

  console.log(`${logPrefix} complete`);
}

export async function getSeriesPage(mangaId: string): Promise<string> {
  const logPrefix = `[lofcg:getSeriesPage] mangaId=${mangaId}`;
  console.log(`${logPrefix} starts`);

  // mangaId is a URL path like 'comics/series/193593/slug' or 'comic/2313016/slug'
  const url = `${BASE_URL}/${mangaId}`;
  const [response, data] = await send({
    url,
    method: "GET",
    headers: baseHeaders(),
  });

  if (response.status !== 200) {
    throw new Error(`getSeriesPage failed with status ${response.status}`);
  }

  console.log(`${logPrefix} complete`);
  return Application.arrayBufferToUTF8String(data);
}

export async function addToList(mangaId: string, listId: number): Promise<void> {
  const numericId = extractNumericId(mangaId);
  if (isSeries(mangaId)) {
    // Series: my_list_bulk with series_id
    // Pull List uses action=subscribe, all others use action=add
    const action = listId === LIST_IDS.PULL_LIST ? "subscribe" : "add";
    await seriesBulkAction(numericId, listId, action);
  } else {
    // Individual issue: my_list_move with comic_id
    await modifyList(mangaId, listId, 1);
  }
}

export async function removeFromList(mangaId: string, listId: number): Promise<void> {
  const numericId = extractNumericId(mangaId);
  if (isSeries(mangaId)) {
    const action = listId === LIST_IDS.PULL_LIST ? "unsubscribe" : "remove";
    await seriesBulkAction(numericId, listId, action);
  } else {
    await modifyList(mangaId, listId, 0);
  }
}

function isSeries(mangaId: string): boolean {
  return mangaId.startsWith("comics/series/");
}

function extractNumericId(mangaId: string): string {
  const m = mangaId.match(/\/(\d+)(\/|$)/);
  return m?.[1] ?? mangaId;
}

async function seriesBulkAction(
  seriesNumericId: string,
  listId: number,
  action: string,
): Promise<void> {
  const logPrefix = `[lofcg:seriesBulkAction] seriesId=${seriesNumericId} listId=${listId} action=${action}`;
  console.log(`${logPrefix} starts`);

  session.assertMustBeAuthenticated();
  await assertServerSession();

  // Pull List subscription doesn't need date fields; other lists optionally accept them
  const params: Record<string, string | number> = {
    series_id: seriesNumericId,
    list_id: listId,
    action,
  };
  if (action !== "subscribe" && action !== "unsubscribe") {
    params.date = "";
    params.date_type = "";
  }

  const body = buildFormBody(params);

  const [response, data] = await send({
    url: MY_LIST_BULK_URL,
    method: "POST",
    headers: {
      ...ajaxHeaders(),
      "content-type": "application/x-www-form-urlencoded; charset=UTF-8",
    },
    body,
  });

  if (response.status !== 200) {
    throw new Error(
      `seriesBulkAction failed with status ${response.status}: ${responseSnippet(data)}`,
    );
  }

  const failed = listActionError(Application.arrayBufferToUTF8String(data), "seriesBulkAction");
  if (failed) throw new Error(failed);

  console.log(`${logPrefix} complete`);
}

/** Numeric series id from "comics/series/106930/slug"; undefined for issue ids. */
export function seriesNumericId(mangaId: string): string | undefined {
  return mangaId.match(/^comics\/series\/(\d+)/)?.[1];
}

/** Numeric issue id from "comic/2313016/slug"; undefined for series ids. */
export function issueNumericId(mangaId: string): string | undefined {
  return mangaId.match(/^comic\/(\d+)/)?.[1];
}

/**
 * Every regular issue in a series, with the logged-in user's pull, collection,
 * read, wish list and rating state for each (the same request the series page makes).
 */
export async function getSeriesStatus(seriesId: string): Promise<LOFCGSeriesStatus> {
  const logPrefix = `[lofcg:getSeriesStatus] seriesId=${seriesId}`;
  console.log(`${logPrefix} starts`);

  const query = [
    "list=search",
    "view=thumbs",
    `format${encodeURIComponent("[]")}=1`,
    `series_id=${encodeURIComponent(seriesId)}`,
    "character=0",
    "order=date-desc",
  ].join("&");

  const [response, data] = await send({
    url: `${GET_COMICS_URL}?${query}`,
    method: "GET",
    headers: ajaxHeaders(),
  });
  if (response.status !== 200) {
    throw new Error(
      `Could not load the series issues (status ${response.status}): ${responseSnippet(data)}`,
    );
  }

  let json: { list?: string; statbar?: string; series?: { title?: string } };
  try {
    json = JSON.parse(Application.arrayBufferToUTF8String(data)) as typeof json;
  } catch {
    throw new Error("Could not read the series issues from League of Comic Geeks.");
  }

  const status = parseSeriesIssues(json, seriesId);
  console.log(`${logPrefix} complete: ${status.issues.length} issues, pulled=${status.pulled}`);
  return status;
}

/** Adds (add = true) or removes one issue from a list. */
export async function setIssueOnList(issueId: string, listId: number, add: boolean): Promise<void> {
  await modifyList(issueId, listId, add ? 1 : 0);
}

/** Rates one issue, 1 to 5; 0 clears the rating. */
export async function rateIssue(issueId: string, score: number): Promise<void> {
  const logPrefix = `[lofcg:rateIssue] issueId=${issueId} score=${score}`;
  console.log(`${logPrefix} starts`);
  session.assertMustBeAuthenticated();
  await assertServerSession();

  const [response, data] = await send({
    url: POST_RATING_URL,
    method: "POST",
    headers: {
      ...ajaxHeaders(),
      "content-type": "application/x-www-form-urlencoded; charset=UTF-8",
    },
    body: buildFormBody({ comic_id: issueId, score: Math.max(0, Math.min(5, Math.round(score))) }),
  });
  if (response.status !== 200) {
    throw new Error(`Rating failed with status ${response.status}: ${responseSnippet(data)}`);
  }
  assertSuccess(Application.arrayBufferToUTF8String(data), "Rating");
  console.log(`${logPrefix} complete`);
}

/**
 * Whole-series list actions (my_list_bulk):
 * subscribe/unsubscribe (pull list), add/remove (collection, wish list),
 * addall/remove (read list), addnotowned (wish list: issues you don't own).
 */
export async function seriesListAction(
  seriesId: string,
  listId: number,
  action: string,
): Promise<void> {
  await seriesBulkAction(seriesId, listId, action);
}

function assertSuccess(responseText: string, what: string): void {
  const failed = listActionError(responseText, what);
  if (failed) throw new Error(failed);
}

/**
 * Finishes a login done in the web view: store the cookies it returned, then
 * ask the site who is logged in.
 */
export async function completeWebLogin(
  cookies: Cookie[],
  cookieStore?: CookieStorageInterceptor,
): Promise<Session> {
  const logPrefix = "[lofcg:completeWebLogin]";
  console.log(`${logPrefix} starts - ${cookies.length} cookie(s)`);

  storeBypassCookies(cookieStore, cookies);

  const check = await getComics({
    list: LIST_IDS.RELEASES,
    list_option: "thumbs",
    view: "list",
    per_page: 1,
  });
  if (!check.myUserId) {
    throw new Error("You don't appear to be logged in. Log in on the page, then tap Done.");
  }
  markServerSessionVerified(check.myUserId);

  let username = "";
  try {
    const [, data] = await send({ url: `${BASE_URL}/`, method: "GET", headers: baseHeaders() });
    const match = Application.arrayBufferToUTF8String(data).match(
      /href=["'](?:https:\/\/leagueofcomicgeeks\.com)?\/profile\/([^/"'?#]+)/i,
    );
    if (match?.[1]) username = decodeURIComponent(match[1]);
  } catch {
    // The username is only for display.
  }

  console.log(`${logPrefix} complete - user: ${username || check.myUserId}`);
  return { username: username || `User ${check.myUserId}`, userId: String(check.myUserId) };
}
