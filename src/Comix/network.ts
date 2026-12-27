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
  SOLVE_SECURITY_CHECK,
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

function loggableHeaders(headers: Record<string, string> | undefined): string {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers ?? {})) {
    if (/^(cookie|set-cookie|authorization)$/i.test(key)) out[key] = "<redacted>";
    else if (/^(nel|report-to|alt-svc)$/i.test(key)) continue;
    else out[key] = String(value);
  }
  return JSON.stringify(out);
}

async function cloudflareChallenge(): Promise<CloudflareError> {
  debugLog("CLOUDFLARE", `raising bypass request to ${DOMAIN}/@waf/challenge?return=%2F`);
  return new CloudflareError({
    url: `${DOMAIN}/@waf/challenge?return=%2F`,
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
    debugLog(
      "NET",
      `request ${request.method} ${request.url} headers=${loggableHeaders(headers)} cookieNames=${Object.keys(request.cookies ?? {}).join(",") || "none"}`,
    );
    return { ...request, headers };
  }

  override async interceptResponse(
    request: Request,
    response: Response,
    data: ArrayBuffer,
  ): Promise<ArrayBuffer> {
    debugLog(
      "NET",
      `response ${request.url} status=${response.status} mime=${response.mimeType ?? "?"} bytes=${data.byteLength} headers=${loggableHeaders(response.headers)} cookies=${(response.cookies ?? []).map((c) => c.name).join(",") || "none"}`,
    );
    if (getHeader(response.headers, "cf-mitigated") === "challenge") {
      debugLog("NET", `cf-mitigated challenge on ${request.url}`);
      throw await cloudflareChallenge();
    }

    const scrambleParams = readScrambleHeaders(response.headers);
    if (scrambleParams) {
      debugLog("IMAGE", `descramble params=${JSON.stringify(scrambleParams)} url=${request.url}`);
      try {
        const result = await descrambleImage(
          data,
          scrambleParams,
          response.mimeType ?? "image/webp",
        );
        debugLog("IMAGE", `descramble ok bytes=${result.byteLength}`);
        return result;
      } catch (error) {
        debugLog("IMAGE", `descramble failed url=${request.url} err=${errorText(error)}`);
        return data;
      }
    }

    const encParams = readEncHeaders(response.headers);
    if (encParams) {
      debugLog("IMAGE", `decrypt params=${JSON.stringify(encParams)} url=${request.url}`);
      try {
        const result = decryptImage(data, encParams);
        debugLog("IMAGE", `decrypt ok bytes=${result.byteLength}`);
        return result;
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
  debugLog(
    "HTTP",
    `send ${request.method} ${request.url} headers=${loggableHeaders(request.headers)} body=${request.body ? `${String(request.body).length}chars` : "none"}`,
  );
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
  debugLog(
    "HTTP",
    `done ${request.method} ${request.url} status=${response.status} bytes=${buffer.byteLength} in ${Date.now() - started}ms headers=${loggableHeaders(response.headers)} bodyPreview=${JSON.stringify(debugPreview(text, 260))}`,
  );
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
  const data = response.data ?? "";
  return (
    response.status === 403 &&
    (data.includes("captcha_required") || data.includes("/@waf/challenge"))
  );
}

function challengePathOf(response: RawResponse): string | undefined {
  try {
    const parsed = JSON.parse(response.data ?? "{}") as { challenge?: unknown };
    return typeof parsed.challenge === "string" ? parsed.challenge : undefined;
  } catch {
    return undefined;
  }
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
      (cookie) => {
        debugLog(
          "WAF",
          `storing waf_pass cookie expires=${cookie.expires ? new Date(cookie.expires).toISOString() : "session"}`,
        );
        cookieStorageInterceptor.setCookie(cookie);
      },
      challengePath,
    );
    lastWafSolve = { at: Date.now(), ok: true, reason: "" };
    debugLog("WAF", "solve succeeded");
  } catch (error) {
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
    await solveWaf(challengePathOf(response));
  } catch {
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
  return enqueueComix(() => solveWaf());
}

function wafPassExpiry(cookie: Cookie): number | null {
  const fromValue = /^(\d{10})\./.exec(cookie.value);
  if (fromValue) return Number(fromValue[1]) * 1000;
  const expires = cookie.expires ? new Date(cookie.expires).getTime() : NaN;
  return isNaN(expires) ? null : expires;
}

function throwIfSecurityCheck(response: RawResponse): void {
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
  let what: string;
  if (autoSolveFailure) {
    what = `Comix wants to check that you're human, and auto-solve couldn't pass it (${autoSolveFailure}).`;
  } else if (!pass) {
    what = "Comix wants to check that you're human.";
  } else if (expiry !== null && expiry <= now) {
    what = "Your Comix security pass expired (they last about 5 minutes).";
  } else {
    what =
      "Comix rejected your security pass, usually because the User-Agent setting changed after you passed the check.";
  }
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
  debugLog(
    "WAF",
    `throwing security error what=${what} cookies=${(cookies ?? []).map((c) => `${c.name}@${c.domain}`).join(",") || "none"} lastSolve=${JSON.stringify(lastWafSolve)} body=${JSON.stringify(debugPreview(response.data, 200))}`,
  );
  throw new UserFacingError(`${what} ${SOLVE_SECURITY_CHECK}`);
}

class ModuleReloadError extends Error {}

let lastModuleError: unknown = null;

const moduleHttpFetch: ComixModuleFetch = async (
  url: string,
  method: string,
  headers: Record<string, string>,
): Promise<ComixModuleResponse> => {
  try {
    debugLog("MODULE_HTTP", `request ${method} ${url} headers=${loggableHeaders(headers)}`);
    const response = await performComix({ url, method, headers });
    debugLog(
      "MODULE_HTTP",
      `response ${method} ${url} status=${response.status} xenc=${getHeader(response.headers, "x-enc") ?? "none"} ct=${getHeader(response.headers, "content-type") ?? "?"} bytes=${response.raw.byteLength} bodyTypePreview=${JSON.stringify(debugPreview(response.data, 200))}`,
    );
    throwIfSecurityCheck(response);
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
    debugLog("MODULE", "loading Comix module client (first request)");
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
  const started = Date.now();
  debugLog("TEXT", `fetch start ${url}`);
  const response = await performComix({
    url,
    method: "GET",
    headers: { Referer: `${DOMAIN}/`, "Cache-Control": "no-cache" },
  });
  debugLog(
    "TEXT",
    `fetch result ${url} status=${response.status} bytes=${response.raw.byteLength} ct=${getHeader(response.headers, "content-type") ?? "?"} enc=${getHeader(response.headers, "content-encoding") ?? "none"} in ${Date.now() - started}ms preview=${JSON.stringify(debugPreview(response.data, 180))}`,
  );
  throwIfSecurityCheck(response);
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
  const apiStarted = Date.now();
  for (let attempt = 0; attempt < 2; attempt++) {
    debugLog(
      "API",
      `request start path=${path} params=${JSON.stringify(params ?? null)} attempt=${attempt + 1}`,
    );
    const client = await getModuleClient();
    debugLog("API", `module client available path=${path} after ${Date.now() - apiStarted}ms`);
    const requestStarted = Date.now();
    lastModuleError = null;
    try {
      const result = await client.request<T>(path, params);
      debugLog(
        "API",
        `request OK path=${path} in ${Date.now() - requestStarted}ms type=${Object.prototype.toString.call(result)} keys=${
          result && typeof result === "object"
            ? Object.keys(result as object)
                .slice(0, 12)
                .join(",")
            : "n/a"
        } preview=${JSON.stringify(debugPreview(JSON.stringify(result), 220))}`,
      );
      return result;
    } catch (error) {
      const netError = lastModuleError;
      lastModuleError = null;
      const errorStatus = (error as { response?: { status?: number } })?.response?.status;
      const statusLabel = typeof errorStatus === "number" ? String(errorStatus) : "none";
      debugLog(
        "API",
        `request FAILED path=${path} attempt=${attempt + 1} in ${Date.now() - requestStarted}ms error=${errorText(error)} lastNetError=${netError ? errorText(netError) : "none"} responseStatus=${statusLabel} responseData=${JSON.stringify(debugPreview((error as { response?: { data?: unknown } })?.response?.data ?? "", 220))}`,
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
