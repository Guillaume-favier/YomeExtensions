// SPDX-FileCopyrightText: 2026 Inkdex
//
// SPDX-License-Identifier: GPL-3.0-or-later

import { API_BASE } from "../models";

export interface SignerKeys {
  prefix: string;
  macBytes: number;
  istate: number[];
  ostate: number[];
}

export interface ApicoreKeys extends SignerKeys {
  table: number[];
}

const B64_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const TOKEN_PREFIX = "5qj.";
const MAC_BYTES = 12;
const ISTATE = [
  351265062, 2131388969, 4155215823, 3233044027, 2237217869, 2096341232, 142990981, 92792595,
];
const OSTATE = [
  973438483, 4012387613, 4139944866, 1675536639, 321182065, 1876047137, 2608377370, 3549784728,
];
export const BAKED_SIGNER_KEYS: SignerKeys = {
  prefix: TOKEN_PREFIX,
  macBytes: MAC_BYTES,
  istate: ISTATE,
  ostate: OSTATE,
};

function validState(state: unknown): state is number[] {
  if (!Array.isArray(state) || state.length !== 8) return false;
  for (let i = 0; i < state.length; i++) {
    const word: unknown = state[i];
    if (
      !Object.prototype.hasOwnProperty.call(state, i) ||
      typeof word !== "number" ||
      !Number.isInteger(word) ||
      word < 0 ||
      word > 4294967295
    ) {
      return false;
    }
  }
  return true;
}

export function validateSignerKeys(keys: SignerKeys): void {
  if (
    !keys ||
    typeof keys !== "object" ||
    Array.isArray(keys) ||
    typeof keys.prefix !== "string" ||
    !keys.prefix ||
    /[^A-Za-z0-9._~-]/.test(keys.prefix) ||
    !Number.isInteger(keys.macBytes) ||
    keys.macBytes < 1 ||
    keys.macBytes > 32 ||
    !validState(keys.istate) ||
    !validState(keys.ostate)
  ) {
    throw new Error("Invalid Comix signer keys");
  }
}

const SHA256_K = [
  1116352408, 1899447441, 3049323471, 3921009573, 961987163, 1508970993, 2453635748, 2870763221,
  3624381080, 310598401, 607225278, 1426881987, 1925078388, 2162078206, 2614888103, 3248222580,
  3835390401, 4022224774, 264347078, 604807628, 770255983, 1249150122, 1555081692, 1996064986,
  2554220882, 2821834349, 2952996808, 3210313671, 3336571891, 3584528711, 113926993, 338241895,
  666307205, 773529912, 1294757372, 1396182291, 1695183700, 1986661051, 2177026350, 2456956037,
  2730485921, 2820302411, 3259730800, 3345764771, 3516065817, 3600352804, 4094571909, 275423344,
  430227734, 506948616, 659060556, 883997877, 958139571, 1322822218, 1537002063, 1747873779,
  1955562222, 2024104815, 2227730452, 2361852424, 2428436474, 2756734187, 3204031479, 3329325298,
];

function sha256FromMidstate(state: number[], msg: number[]): number[] {
  const h = state.map((x) => x | 0);
  const padLen = (msg.length + 9 + 63) & ~63;
  const buf = Array.from({ length: padLen }, () => 0);
  for (let i = 0; i < msg.length; i++) buf[i] = msg[i]!;
  buf[msg.length] = 128;
  const bits = (64 + msg.length) * 8;
  for (let i = 0; i < 4; i++) buf[padLen - 1 - i] = (bits >>> (8 * i)) & 255;
  const w = Array.from({ length: 64 }, () => 0);
  for (let off = 0; off < padLen; off += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] =
        (buf[off + 4 * i]! << 24) |
        (buf[off + 4 * i + 1]! << 16) |
        (buf[off + 4 * i + 2]! << 8) |
        buf[off + 4 * i + 3]!;
    }
    for (let i = 16; i < 64; i++) {
      const x = w[i - 15]!;
      const y = w[i - 2]!;
      const s0 = ((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3);
      const s1 = ((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10);
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) | 0;
    }
    let a = h[0]!;
    let b = h[1]!;
    let c = h[2]!;
    let d = h[3]!;
    let e = h[4]!;
    let f = h[5]!;
    let g = h[6]!;
    let hh = h[7]!;
    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const t1 = (hh + S1 + ((e & f) ^ (~e & g)) + SHA256_K[i]! + w[i]!) | 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const t2 = (S0 + ((a & b) ^ (a & c) ^ (b & c))) | 0;
      hh = g;
      g = f;
      f = e;
      e = (d + t1) | 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) | 0;
    }
    h[0] = (h[0]! + a) | 0;
    h[1] = (h[1]! + b) | 0;
    h[2] = (h[2]! + c) | 0;
    h[3] = (h[3]! + d) | 0;
    h[4] = (h[4]! + e) | 0;
    h[5] = (h[5]! + f) | 0;
    h[6] = (h[6]! + g) | 0;
    h[7] = (h[7]! + hh) | 0;
  }
  const out: number[] = [];
  for (let i = 0; i < 8; i++) {
    out.push((h[i]! >>> 24) & 255, (h[i]! >>> 16) & 255, (h[i]! >>> 8) & 255, h[i]! & 255);
  }
  return out;
}

function b64UrlEncode(bytes: number[]): string {
  let out = "";
  let i = 0;
  for (; i + 2 < bytes.length; i += 3) {
    const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8) | bytes[i + 2]!;
    out +=
      B64_CHARS[(n >> 18) & 63]! +
      B64_CHARS[(n >> 12) & 63]! +
      B64_CHARS[(n >> 6) & 63]! +
      B64_CHARS[n & 63]!;
  }
  if (i + 1 === bytes.length) {
    const n = bytes[i]! << 16;
    out += B64_CHARS[(n >> 18) & 63]! + B64_CHARS[(n >> 12) & 63]!;
  } else if (i + 2 === bytes.length) {
    const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8);
    out += B64_CHARS[(n >> 18) & 63]! + B64_CHARS[(n >> 12) & 63]! + B64_CHARS[(n >> 6) & 63]!;
  }
  return out.replace(/\+/g, "-").replace(/\//g, "_");
}

function utf8Encode(s: string): number[] {
  const out: number[] = [];
  for (let i = 0; i < s.length; i++) {
    let cp = s.charCodeAt(i);
    if (cp >= 55296 && cp <= 56319 && i + 1 < s.length) {
      const lo = s.charCodeAt(i + 1);
      if (lo >= 56320 && lo <= 57343) {
        cp = 65536 + ((cp - 55296) << 10) + (lo - 56320);
        i++;
      }
    }
    if (cp >= 55296 && cp <= 57343) cp = 65533;
    if (cp < 128) {
      out.push(cp);
    } else if (cp < 2048) {
      out.push(192 | (cp >> 6), 128 | (cp & 63));
    } else if (cp < 65536) {
      out.push(224 | (cp >> 12), 128 | ((cp >> 6) & 63), 128 | (cp & 63));
    } else {
      out.push(240 | (cp >> 18), 128 | ((cp >> 12) & 63), 128 | ((cp >> 6) & 63), 128 | (cp & 63));
    }
  }
  return out;
}

function decodeComponent(s: string): string {
  try {
    return decodeURIComponent(s.replace(/\+/g, " "));
  } catch {
    return s;
  }
}

function canonicalizeQuery(rawQuery: string): string {
  if (!rawQuery) return "";
  const groups: Record<string, string[]> = Object.create(null);
  const arrayCounts: Record<string, number> = Object.create(null);
  const parts = rawQuery.split("&");
  for (let p = 0; p < parts.length; p++) {
    const part = parts[p]!;
    if (!part) continue;
    const eq = part.indexOf("=");
    const key = decodeComponent(eq >= 0 ? part.slice(0, eq) : part);
    const value = decodeComponent(eq >= 0 ? part.slice(eq + 1) : "");
    let base: string;
    let rendered: string;
    if (key.slice(-2) === "[]") {
      base = key.slice(0, -2);
      const i = arrayCounts[base] ?? 0;
      arrayCounts[base] = i + 1;
      rendered = base + "[" + i + "]=" + value;
    } else {
      const bracket = key.indexOf("[");
      base = bracket >= 0 ? key.slice(0, bracket) : key;
      rendered = key + "=" + value;
    }
    if (groups[base]) {
      groups[base]!.push(rendered);
    } else {
      groups[base] = [rendered];
    }
  }
  return Object.keys(groups)
    .sort()
    .map((b) => groups[b]!.join("&"))
    .join("&");
}

function signString(s: string, keys: SignerKeys): string {
  const inner = sha256FromMidstate(keys.istate, utf8Encode(s));
  const outer = sha256FromMidstate(keys.ostate, inner);
  return keys.prefix + b64UrlEncode(outer.slice(0, keys.macBytes));
}

export function fastGenerateHash(rawPath: string, keys: SignerKeys = BAKED_SIGNER_KEYS): string {
  validateSignerKeys(keys);
  const stripped = rawPath.replace(/^https?:\/\/[^/]+/, "").replace(/^\/api\/v1/, "");
  const qIdx = stripped.indexOf("?");
  if (qIdx < 0) {
    return signString(stripped, keys);
  }
  const path = stripped.slice(0, qIdx);
  const canonical = canonicalizeQuery(stripped.slice(qIdx + 1));
  return signString(canonical ? path + "?" + canonical : path, keys);
}

const SIGNED_PATTERNS = [/^\/manga(?:\/|$)/, /^\/chapters\/[^/]+/];

export function isSignedPath(path: string): boolean {
  return SIGNED_PATTERNS.some((re) => re.test(path));
}

export function signUrl(url: string, keys?: SignerKeys): string {
  const path = url.replace(API_BASE, "").split("?")[0]!;
  if (!isSignedPath(path)) return url;
  const q = url.indexOf("?");
  if (q >= 0) {
    const params = url
      .slice(q + 1)
      .split("&")
      .filter((part) => {
        try {
          return decodeURIComponent(part.split("=")[0]!.replace(/\+/g, " ")) !== "_";
        } catch {
          return true;
        }
      })
      .filter(Boolean)
      .join("&");
    url = url.slice(0, q) + (params ? "?" + params : "");
  }
  const token = fastGenerateHash(url, keys);
  if (!token) return url;
  const sep = url.includes("?") ? "&" : "?";
  return `${url}${sep}_=${token}`;
}
