// SPDX-FileCopyrightText: 2026 Inkdex
//
// SPDX-License-Identifier: GPL-3.0-or-later

import {
  CloudflareError,
  CookieStorageInterceptor,
  PaperbackInterceptor,
  type Cookie,
  type Request,
  type Response,
} from "@paperback/types";

import { DOMAIN, HOST } from "./models";
import { decryptImage, readEncHeaders } from "./utils/decryptImage";
import { descrambleImage, readScrambleHeaders } from "./utils/descramble";
import {
  debugLog,
  debugPreview,
  diag,
  errorText,
  httpErrorMessage,
  CLOUDFLARE_IP_BLOCK,
  UserFacingError,
} from "./utils/errors";
import {
  loadComixModuleClient,
  type ComixModuleFetch,
  type ComixModuleResponse,
} from "./utils/keyManager";
import { getUserAgentOverride, getWafAutoSolve } from "./utils/settings";
import { solveWafCaptcha, type WafFetch, type WafFetchRequest } from "./utils/waf";

export const cookieStorageInterceptor = new CookieStorageInterceptor({
  storage: "stateManager",
});

export async function getComixUserAgent(): Promise<string> {
  return getUserAgentOverride() || (await Application.getDefaultUserAgent());
}

function getHeader(headers: Record<string, string>, name: string): string | undefined {
  const target = name.toLowerCase();
  for (const [key, value] of Object.entries(headers ?? {})) {
    if (key.toLowerCase() === target) return value;
  }
  return undefined;
}

const IMAGE_URL_PATTERN = /\.(avif|gif|jpeg|jpg|jxl|png|webp)(\?|$)/i;
const retryingImageUrls = new Set<string>();

function isImageRequest(request: Request): boolean {
  return IMAGE_URL_PATTERN.test(request.url);
}

function isWafChallengeText(text: string): boolean {
  return text.includes("captcha_required") || text.includes("/@waf/challenge");
}

function challengePathFromText(text?: string): string | undefined {
  try {
    const parsed = JSON.parse(text ?? "{}") as { challenge?: unknown };
    return typeof parsed.challenge === "string" ? parsed.challenge : undefined;
  } catch {
    return undefined;
  }
}

async function cloudflareChallenge(challengePath?: string): Promise<CloudflareError> {
  const path = challengePath?.startsWith("/") ? challengePath : "/@waf/challenge?return=%2F";
  debugLog("CLOUDFLARE", `raising bypass request to ${DOMAIN}${path}`);
  return new CloudflareError({
    url: `${DOMAIN}${path}`,
    method: "GET",
    headers: {
      "user-agent": await getComixUserAgent(),
      referer: `${DOMAIN}/`,
    },
  });
}

function isHtmlSecurityCheckPage(data: string): boolean {
  return (
    /<title>\s*Security check\s*<\/title>/i.test(data) ||
    /challenges\.cloudflare\.com\/turnstile/i.test(data) ||
    /__cf_chl|cf-browser-verification/i.test(data)
  );
}

function isCloudflareIpBlockPage(status: number, data: string): boolean {
  return (
    status === 403 &&
    /<title>\s*Attention Required!\s*\|\s*Cloudflare\s*<\/title>/i.test(data) &&
    /Sorry,\s*you have been blocked/i.test(data)
  );
}

export class ComixInterceptor extends PaperbackInterceptor {
  override async interceptRequest(request: Request): Promise<Request> {
    const userAgent = await getComixUserAgent();
    const headers: Record<string, string> = {};
    for (const [key, value] of Object.entries(request.headers ?? {})) {
      const lower = key.toLowerCase();
      if (lower !== "user-agent" && lower !== "accept-encoding") headers[key] = value;
    }
    headers["user-agent"] = userAgent;
    headers["accept-encoding"] = "identity";
    return { ...request, headers };
  }

  override async interceptResponse(
    request: Request,
    response: Response,
    data: ArrayBuffer,
  ): Promise<ArrayBuffer> {
    if (getHeader(response.headers, "cf-mitigated") === "challenge") {
      throw await cloudflareChallenge();
    }

    if (isImageRequest(request) && !retryingImageUrls.has(request.url) && response.status === 403) {
      const text = Application.arrayBufferToUTF8String(data);
      if (isWafChallengeText(text)) {
        return await retryImageAfterWafSolve(request, text);
      }
    }

    const scrambleParams = readScrambleHeaders(response.headers);
    if (scrambleParams) {
      try {
        return await descrambleImage(data, scrambleParams, response.mimeType ?? "image/webp");
      } catch (error) {
        debugLog("IMAGE", `descramble failed url=${request.url} err=${errorText(error)}`);
        return data;
      }
    }

    const encParams = readEncHeaders(response.headers);
    if (encParams) {
      try {
        return decryptImage(data, encParams);
      } catch (error) {
        debugLog("IMAGE", `image decrypt failed url=${request.url} err=${errorText(error)}`);
        return data;
      }
    }

    return data;
  }
}

export interface RawResponse {
  request: WafFetchRequest;
  status: number;
  headers: Record<string, string>;
  data: string;
  raw: ArrayBuffer;
  cookies: Cookie[];
  url: string;
}

async function scheduleRaw(request: WafFetchRequest): Promise<RawResponse> {
  const started = Date.now();
  let response: Response;
  let buffer: ArrayBuffer;
  try {
    [response, buffer] = await Application.scheduleRequest({
      url: request.url,
      method: request.method,
      headers: request.headers,
      body: request.body,
    });
  } catch (error) {
    debugLog(
      "HTTP",
      `FAILED ${request.method} ${request.url} after ${Date.now() - started}ms err=${errorText(error)}`,
    );
    throw error;
  }
  const text = Application.arrayBufferToUTF8String(buffer);
  return {
    request,
    status: response.status,
    headers: response.headers ?? {},
    data: text,
    raw: buffer,
    cookies: response.cookies ?? [],
    url: response.url,
  };
}

const wafFetch: WafFetch = async (request) => {
  const response = await scheduleRaw(request);
  return {
    status: response.status,
    headers: response.headers,
    data: response.data,
    cookies: response.cookies,
  };
};

function isSecurityCheck(response: RawResponse): boolean {
  return response.status === 403 && isWafChallengeText(response.data ?? "");
}

function challengePathOf(response: RawResponse): string | undefined {
  return challengePathFromText(response.data);
}

let lastWafSolve: { at: number; ok: boolean; reason: string } | null = null;
const SOLVE_RETRY_MS = 60 * 1000;

export function wafSolveStatus(): string {
  if (!lastWafSolve) return "Not needed yet";
  const mins = Math.round((Date.now() - lastWafSolve.at) / 60000);
  const when = mins < 1 ? "just now" : `${mins} min ago`;
  return lastWafSolve.ok ? `Solved ${when}` : `Failed ${when}: ${lastWafSolve.reason}`;
}

async function solveWaf(challengePath?: string): Promise<void> {
  debugLog("WAF", `solve start challengePath=${challengePath ?? "default"}`);
  try {
    await solveWafCaptcha(
      wafFetch,
      (cookie) => cookieStorageInterceptor.setCookie(cookie),
      challengePath,
    );
    lastWafSolve = { at: Date.now(), ok: true, reason: "" };
    debugLog("WAF", "solve succeeded");
  } catch (error) {
    if (error instanceof CloudflareError) throw error;
    const reason =
      error && typeof error === "object" && "reason" in error
        ? String((error as { reason?: unknown }).reason)
        : error instanceof Error
          ? error.message
          : String(error);
    lastWafSolve = { at: Date.now(), ok: false, reason };
    debugLog("WAF", `solve failed reason=${reason} err=${errorText(error)}`);
    throw error;
  }
}

let wafSolveInFlight: Promise<void> | undefined;

function solveWafShared(challengePath?: string): Promise<void> {
  if (!wafSolveInFlight) {
    wafSolveInFlight = enqueueComix(() => solveWaf(challengePath)).finally(() => {
      wafSolveInFlight = undefined;
    });
  }
  return wafSolveInFlight;
}

async function retryImageAfterWafSolve(request: Request, body: string): Promise<ArrayBuffer> {
  const challengePath = challengePathFromText(body);
  debugLog("WAF", `image security check url=${request.url} challenge=${challengePath ?? "?"}`);
  if (!getWafAutoSolve()) throw await cloudflareChallenge(challengePath);
  if (lastWafSolve && !lastWafSolve.ok && Date.now() - lastWafSolve.at < SOLVE_RETRY_MS) {
    debugLog("WAF", `skipping image auto-solve due to recent failure: ${lastWafSolve.reason}`);
    throw await cloudflareChallenge(challengePath);
  }
  try {
    await solveWafShared(challengePath);
  } catch (error) {
    if (error instanceof CloudflareError) throw error;
    throw await cloudflareChallenge(challengePath);
  }
  retryingImageUrls.add(request.url);
  let retryResponse: Response;
  let retryData: ArrayBuffer;
  try {
    [retryResponse, retryData] = await Application.scheduleRequest(request);
  } finally {
    retryingImageUrls.delete(request.url);
  }
  if (
    retryResponse.status === 403 &&
    isWafChallengeText(Application.arrayBufferToUTF8String(retryData))
  ) {
    throw await cloudflareChallenge(challengePath);
  }
  return retryData;
}

async function performComix(request: WafFetchRequest): Promise<RawResponse> {
  const response = await scheduleRaw(request);
  const securityCheck = isSecurityCheck(response);
  if (!securityCheck) return response;
  const autoSolve = getWafAutoSolve();
  debugLog(
    "WAF",
    `security check response status=${response.status} url=${response.request.url} challenge=${challengePathOf(response) ?? "?"} autoSolve=${autoSolve}`,
  );
  if (!autoSolve) return response;
  if (lastWafSolve && !lastWafSolve.ok && Date.now() - lastWafSolve.at < SOLVE_RETRY_MS) {
    debugLog("WAF", `skipping auto-solve due to recent failure: ${lastWafSolve.reason}`);
    return response;
  }
  try {
    await solveWafShared(challengePathOf(response));
  } catch (error) {
    if (error instanceof CloudflareError) throw error;
    return response;
  }
  const retry = await scheduleRaw(request);
  debugLog("WAF", `retry after solve status=${retry.status}`);
  return retry;
}

let comixQueue: Promise<unknown> = Promise.resolve();
function enqueueComix<T>(task: () => Promise<T>): Promise<T> {
  const run = comixQueue.then(task, task);
  comixQueue = run.catch(() => undefined);
  return run;
}

export function solveSecurityCheckNow(): Promise<void> {
  return solveWafShared();
}

function wafPassExpiry(cookie: Cookie): number | null {
  const fromValue = /^(\d{10})\./.exec(cookie.value);
  if (fromValue) return Number(fromValue[1]) * 1000;
  const expires = cookie.expires ? new Date(cookie.expires).getTime() : NaN;
  return isNaN(expires) ? null : expires;
}

async function throwIfSecurityCheck(response: RawResponse): Promise<void> {
  if (!isSecurityCheck(response)) return;
  let cookies: Cookie[] | null = null;
  try {
    cookies = cookieStorageInterceptor.cookiesForUrl(`${DOMAIN}/`);
  } catch {
    cookies = null;
  }
  const pass = cookies?.find(
    (c) => c.name === "waf_pass" && c.domain.replace(/^\./, "").endsWith(HOST),
  );
  const expiry = pass ? wafPassExpiry(pass) : null;
  const now = Date.now();
  const autoSolveFailure =
    lastWafSolve && !lastWafSolve.ok && now - lastWafSolve.at < SOLVE_RETRY_MS
      ? lastWafSolve.reason
      : null;
  const passState = !cookies
    ? "cookie store unavailable"
    : !pass
      ? "no waf_pass cookie"
      : expiry === null
        ? "waf_pass without expiry"
        : expiry <= now
          ? `waf_pass expired ${Math.max(1, Math.round((now - expiry) / 60000))} min ago`
          : `waf_pass valid ${Math.max(0, Math.round((expiry - now) / 1000))}s more`;
  diag(
    `security check: ${passState}; auto-solve=${autoSolveFailure ?? "not attempted"}; url=${response.request.url}`,
  );
  throw await cloudflareChallenge(challengePathOf(response));
}

class ModuleReloadError extends Error {}

let lastModuleError: unknown = null;

const moduleHttpFetch: ComixModuleFetch = async (
  url: string,
  method: string,
  headers: Record<string, string>,
): Promise<ComixModuleResponse> => {
  try {
    const response = await performComix({ url, method, headers });
    await throwIfSecurityCheck(response);
    if (isCloudflareIpBlockPage(response.status, response.data ?? "")) {
      debugLog(
        "MODULE_HTTP",
        `Cloudflare IP/network block page detected url=${url} status=${response.status}`,
      );
      throw new UserFacingError(CLOUDFLARE_IP_BLOCK);
    }
    if (isHtmlSecurityCheckPage(response.data ?? "")) {
      debugLog("MODULE_HTTP", `HTML security check page detected url=${url}`);
      throw await cloudflareChallenge();
    }
    if (response.status === 403) {
      const text = response.data ?? "";
      if (text.includes('"invalid_token"') || text.includes('"key_retired"')) {
        debugLog(
          "MODULE_HTTP",
          `retired token response url=${url} body=${debugPreview(text, 200)}`,
        );
        throw new ModuleReloadError("Comix access token changed");
      }
    }
    return {
      status: response.status,
      headers: response.headers,
      body: response.data,
      raw: response.raw,
    };
  } catch (error) {
    debugLog("MODULE_HTTP", `FAILED ${method} ${url} err=${errorText(error)}`);
    lastModuleError = error;
    throw error;
  }
};

type ModuleClient = Awaited<ReturnType<typeof loadComixModuleClient>>;
let moduleClient: Promise<ModuleClient> | undefined;

function getModuleClient(): Promise<ModuleClient> {
  if (!moduleClient) {
    const started = Date.now();
    moduleClient = loadComixModuleClient(fetchComixText, moduleHttpFetch)
      .then((client) => {
        debugLog("MODULE", `module client ready in ${Date.now() - started}ms`);
        return client;
      })
      .catch((error) => {
        debugLog(
          "MODULE",
          `module client load FAILED in ${Date.now() - started}ms err=${errorText(error)}`,
        );
        moduleClient = undefined;
        throw error;
      });
  }
  return moduleClient;
}

export async function fetchComixText(url: string): Promise<string> {
  const response = await performComix({
    url,
    method: "GET",
    headers: { Referer: `${DOMAIN}/`, "Cache-Control": "no-cache" },
  });
  await throwIfSecurityCheck(response);
  if (isCloudflareIpBlockPage(response.status, response.data ?? "")) {
    debugLog(
      "TEXT",
      `Cloudflare IP/network block page detected url=${url} status=${response.status}`,
    );
    throw new UserFacingError(CLOUDFLARE_IP_BLOCK);
  }
  if (isHtmlSecurityCheckPage(response.data ?? "")) {
    debugLog("TEXT", `HTML security check page detected for ${url}`);
    throw await cloudflareChallenge();
  }
  if (response.status < 200 || response.status >= 300) {
    debugLog("TEXT", `bad status for ${url}: ${response.status}`);
    throw new UserFacingError(httpErrorMessage(response.status));
  }
  return response.data;
}

export async function comixApi<T = unknown>(
  path: string,
  params?: Record<string, unknown>,
): Promise<T> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const client = await getModuleClient();
    lastModuleError = null;
    try {
      return await client.request<T>(path, params);
    } catch (error) {
      const netError = lastModuleError;
      lastModuleError = null;
      const errorStatus = (error as { response?: { status?: number } })?.response?.status;
      const statusLabel = typeof errorStatus === "number" ? String(errorStatus) : "none";
      debugLog(
        "API",
        `FAILED path=${path} attempt=${attempt + 1} status=${statusLabel} error=${errorText(error)} lastNetError=${netError ? errorText(netError) : "none"}`,
      );
      if (netError instanceof CloudflareError || netError instanceof UserFacingError) {
        throw netError;
      }
      if (netError instanceof ModuleReloadError && attempt === 0) {
        debugLog("API", "reloading module client after retired token");
        moduleClient = undefined;
        continue;
      }
      if (error instanceof ModuleReloadError && attempt === 0) {
        debugLog("API", "reloading module client after ModuleReloadError");
        moduleClient = undefined;
        continue;
      }
      const status = (error as { response?: { status?: number } })?.response?.status;
      const responseData = (error as { response?: { data?: unknown } })?.response?.data;
      diag(`API request failed ${path}: ${error instanceof Error ? error.message : String(error)}`);
      const responseText =
        typeof responseData === "string"
          ? responseData
          : responseData === undefined
            ? ""
            : JSON.stringify(responseData);
      if (status === 403 && isCloudflareIpBlockPage(status, responseText ?? "")) {
        debugLog("API", `Cloudflare IP/network block page detected path=${path}`);
        throw new UserFacingError(CLOUDFLARE_IP_BLOCK);
      }
      if (
        status === 403 &&
        (String(responseData).includes("invalid_token") ||
          String(responseData).includes("key_retired")) &&
        attempt === 0
      ) {
        debugLog("API", "403 retired token detected in response, reloading module client");
        moduleClient = undefined;
        continue;
      }
      if (status) {
        throw new UserFacingError(httpErrorMessage(status));
      }
      if (attempt === 0 && error instanceof Error) {
        debugLog("API", "retrying after first attempt failure with fresh module client");
        moduleClient = undefined;
        continue;
      }
      throw new UserFacingError(
        `Comix request failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  throw new UserFacingError("Comix request failed");
}
