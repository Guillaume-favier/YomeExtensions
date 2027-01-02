// SPDX-FileCopyrightText: 2026 Inkdex
//
// SPDX-License-Identifier: GPL-3.0-or-later

export const SOLVE_SECURITY_CHECK = `Tap the cloud button at the top right, finish the "Verify you're human" check, then try again.`;
export const CHECK_FOR_UPDATE = "Check for an update to the Comix extension.";
export const CANT_READ_DATA = `Comix changed how it protects its data and this version can't read it. ${CHECK_FOR_UPDATE}`;
export const GOT_WEB_PAGE = `Comix sent a web page instead of data, which usually means a security check. ${SOLVE_SECURITY_CHECK}`;
export const CLOUDFLARE_IP_BLOCK = `Comix blocked this request before it could present a security check. Cloudflare may be blocking the current IP address, VPN, proxy, or network. Disable the VPN or proxy, or switch to another network or exit node, then try again.`;

export function keysChangedMessage(detail?: string): string {
  return `Comix changed its access keys and this version couldn't pick up the new ones${detail ? ` (${detail})` : ""}. ${CHECK_FOR_UPDATE}`;
}

export function httpErrorMessage(status: number): string {
  if (status === 403) {
    return `Comix refused this request (HTTP 403). ${SOLVE_SECURITY_CHECK} If that doesn't help, check for an update to the Comix extension.`;
  }
  if (status === 404) {
    return "Comix couldn't find this title or chapter (HTTP 404). It may have been removed; try searching for it again.";
  }
  if (status === 429) {
    return "Comix is asking you to slow down (HTTP 429). Wait a minute, then try again.";
  }
  if (status >= 500) {
    return `Comix's server had a problem (HTTP ${status}). Wait a moment, then try again.`;
  }
  return `Comix sent an unexpected response (HTTP ${status}). Try again in a moment; if it keeps happening, check for an update to the Comix extension.`;
}

export class UserFacingError extends Error {}

export function diag(detail: string): void {
  try {
    if (typeof console !== "undefined") console.log(`[Comix] ${detail}`);
  } catch {
    // Logging must never break a request.
  }
}

export function debugLog(scope: string, message: string): void {
  diag(`[${scope}] ${message}`);
}

export function debugPreview(value: unknown, max = 240): string {
  let text = "";
  if (typeof value === "string") text = value;
  else if (value === undefined || value === null) text = "";
  else if (typeof value === "object") text = JSON.stringify(value) ?? "";
  else if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint")
    text = value.toString();
  else if (typeof value === "symbol") text = value.toString();
  else text = "[unprintable]";

  let cleaned = "";
  for (const char of text.slice(0, max)) {
    const code = char.charCodeAt(0);
    if (code === 10 || code === 13 || code === 9) cleaned += " ";
    else if (code < 32 || code === 127) cleaned += ".";
    else cleaned += char;
  }
  cleaned = cleaned.replace(/\s+/g, " ");
  return text.length > max ? `${cleaned}…(+${text.length - max} chars)` : cleaned;
}

export function errorText(error: unknown): string {
  if (error instanceof Error) {
    return `${error.name}: ${error.message}${error.stack ? ` | stack=${error.stack}` : ""}`;
  }
  return String(error);
}
