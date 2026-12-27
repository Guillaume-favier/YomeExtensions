// SPDX-FileCopyrightText: 2026 Inkdex
//
// SPDX-License-Identifier: GPL-3.0-or-later

export const SOLVE_SECURITY_CHECK = `Tap the cloud button at the top right, finish the "Verify you're human" check, then try again.`;
export const CHECK_FOR_UPDATE = "Check for an update to the Comix extension.";
export const CANT_READ_DATA = `Comix changed how it protects its data and this version can't read it. ${CHECK_FOR_UPDATE}`;
export const GOT_WEB_PAGE = `Comix sent a web page instead of data, which usually means a security check. ${SOLVE_SECURITY_CHECK}`;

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
