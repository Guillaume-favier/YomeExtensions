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
import { diag, httpErrorMessage, SOLVE_SECURITY_CHECK, UserFacingError } from "./utils/errors";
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

async function cloudflareChallenge(): Promise<CloudflareError> {
  return new CloudflareError({
    url: `${DOMAIN}/@waf/challenge?return=%2F`,
    method: "GET",
    headers: {
      "user-agent": await getComixUserAgent(),
      referer: `${DOMAIN}/`,
    },
  });
}

export class ComixInterceptor extends PaperbackInterceptor {
  override async interceptRequest(request: Request): Promise<Request> {
    const userAgent = await getComixUserAgent();
    const headers: Record<string, string> = {};
    for (const [key, value] of Object.entries(request.headers ?? {})) {
      if (key.toLowerCase() !== "user-agent") headers[key] = value;
    }
    headers["user-agent"] = userAgent;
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

    const scrambleParams = readScrambleHeaders(response.headers);
    if (scrambleParams) {
      try {
        return await descrambleImage(data, scrambleParams, response.mimeType ?? "image/webp");
      } catch (error) {
        console.log(
          `[Comix] descramble failed for ${request.url} (algo=${scrambleParams.algo} seed=${scrambleParams.seed}): ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
        return data;
      }
    }

    const encParams = readEncHeaders(response.headers);
    if (encParams) {
      try {
        return decryptImage(data, encParams);
      } catch (error) {
        console.log(
          `[Comix] image decrypt failed for ${request.url}: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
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
  const [response, buffer] = await Application.scheduleRequest({
    url: request.url,
    method: request.method,
    headers: request.headers,
    body: request.body,
  });
  return {
    request,
    status: response.status,
    headers: response.headers ?? {},
    data: Application.arrayBufferToUTF8String(buffer),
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
  try {
    await solveWafCaptcha(
      wafFetch,
      (cookie) => cookieStorageInterceptor.setCookie(cookie),
      challengePath,
    );
    lastWafSolve = { at: Date.now(), ok: true, reason: "" };
  } catch (error) {
    const reason =
      error && typeof error === "object" && "reason" in error
        ? String((error as { reason?: unknown }).reason)
        : error instanceof Error
          ? error.message
          : String(error);
    lastWafSolve = { at: Date.now(), ok: false, reason };
    throw error;
  }
}

async function performComix(request: WafFetchRequest): Promise<RawResponse> {
  const response = await scheduleRaw(request);
  if (!isSecurityCheck(response) || !getWafAutoSolve()) return response;
  if (lastWafSolve && !lastWafSolve.ok && Date.now() - lastWafSolve.at < SOLVE_RETRY_MS) {
    return response;
  }
  try {
    await solveWaf(challengePathOf(response));
  } catch {
    return response;
  }
  return scheduleRaw(request);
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
    const response = await performComix({ url, method, headers });
    throwIfSecurityCheck(response);
    if (response.status === 403) {
      const text = response.data ?? "";
      if (text.includes('"invalid_token"') || text.includes('"key_retired"')) {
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
    lastModuleError = error;
    throw error;
  }
};

type ModuleClient = Awaited<ReturnType<typeof loadComixModuleClient>>;
let moduleClient: Promise<ModuleClient> | undefined;

function getModuleClient(): Promise<ModuleClient> {
  moduleClient ??= loadComixModuleClient(fetchComixText, moduleHttpFetch).catch((error) => {
    moduleClient = undefined;
    throw error;
  });
  return moduleClient;
}

export async function fetchComixText(url: string): Promise<string> {
  const response = await performComix({
    url,
    method: "GET",
    headers: { Referer: `${DOMAIN}/`, "Cache-Control": "no-cache" },
  });
  throwIfSecurityCheck(response);
  if (response.status < 200 || response.status >= 300) {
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
      if (netError instanceof CloudflareError || netError instanceof UserFacingError) {
        throw netError;
      }
      if (netError instanceof ModuleReloadError && attempt === 0) {
        moduleClient = undefined;
        continue;
      }
      if (error instanceof ModuleReloadError && attempt === 0) {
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
        moduleClient = undefined;
        continue;
      }
      if (status) {
        throw new UserFacingError(httpErrorMessage(status));
      }
      if (attempt === 0 && error instanceof Error) {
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
