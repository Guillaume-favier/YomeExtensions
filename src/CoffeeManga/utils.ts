// SPDX-FileCopyrightText: 2026 Inkdex
//
// SPDX-License-Identifier: GPL-3.0-or-later

import { DOMAIN, type ReaderManifest } from "./models";

// Derived from the site's browser fingerprint function for document.documentElement.tagName "HTML".
const READER_FINGERPRINT_KEY = "143d17cc4fbf2e4e9441e493c4765c915ce55d6d0f7bf1b45af32f5d76a7699c";

const SHA256_CONSTANTS = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

const BASE64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function sha256(data: Uint8Array): Uint8Array {
  const hash = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);

  const bitLength = data.length * 8;
  const paddedLength = Math.ceil((data.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLength);
  padded.set(data);
  padded[data.length] = 0x80;

  const view = new DataView(padded.buffer);
  view.setUint32(paddedLength - 8, Math.floor(bitLength / 0x100000000));
  view.setUint32(paddedLength - 4, bitLength >>> 0);

  const words = new Uint32Array(64);
  for (let offset = 0; offset < paddedLength; offset += 64) {
    for (let i = 0; i < 16; i++) {
      words[i] = view.getUint32(offset + i * 4);
    }
    for (let i = 16; i < 64; i++) {
      const w15 = words[i - 15]!;
      const w2 = words[i - 2]!;
      const s0 = ((w15 >>> 7) | (w15 << 25)) ^ ((w15 >>> 18) | (w15 << 14)) ^ (w15 >>> 3);
      const s1 = ((w2 >>> 17) | (w2 << 15)) ^ ((w2 >>> 19) | (w2 << 13)) ^ (w2 >>> 10);
      words[i] = (words[i - 16]! + s0 + words[i - 7]! + s1) >>> 0;
    }

    let a = hash[0]!;
    let b = hash[1]!;
    let c = hash[2]!;
    let d = hash[3]!;
    let e = hash[4]!;
    let f = hash[5]!;
    let g = hash[6]!;
    let h = hash[7]!;

    for (let i = 0; i < 64; i++) {
      const s1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + s1 + ch + SHA256_CONSTANTS[i]! + words[i]!) >>> 0;
      const s0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (s0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    hash[0] = (hash[0]! + a) >>> 0;
    hash[1] = (hash[1]! + b) >>> 0;
    hash[2] = (hash[2]! + c) >>> 0;
    hash[3] = (hash[3]! + d) >>> 0;
    hash[4] = (hash[4]! + e) >>> 0;
    hash[5] = (hash[5]! + f) >>> 0;
    hash[6] = (hash[6]! + g) >>> 0;
    hash[7] = (hash[7]! + h) >>> 0;
  }

  const output = new Uint8Array(32);
  const outputView = new DataView(output.buffer);
  for (let i = 0; i < 8; i++) {
    outputView.setUint32(i * 4, hash[i]!);
  }
  return output;
}

function hmacSha256(key: Uint8Array, message: string): Uint8Array {
  const block = new Uint8Array(64);
  block.set(key.length > 64 ? sha256(key) : key);

  const inner = new Uint8Array(64 + message.length);
  const outer = new Uint8Array(64 + 32);
  for (let i = 0; i < 64; i++) {
    inner[i] = block[i]! ^ 0x36;
    outer[i] = block[i]! ^ 0x5c;
  }
  for (let i = 0; i < message.length; i++) {
    inner[64 + i] = message.charCodeAt(i) & 0xff;
  }
  outer.set(sha256(inner), 64);
  return sha256(outer);
}

function hexToBytes(value: string): Uint8Array {
  const bytes = value.match(/../g);
  if (!bytes) return new Uint8Array();
  const output = new Uint8Array(bytes.length);
  for (let i = 0; i < bytes.length; i++) {
    output[i] = parseInt(bytes[i]!, 16);
  }
  return output;
}

function base64ToBytes(value: string): Uint8Array {
  const normalized = value
    .replace(/-/g, "+")
    .replace(/_/g, "/")
    .replace(/[^A-Za-z0-9+/]/g, "");
  const bytes = new Uint8Array(Math.floor((normalized.length * 6) / 8));
  let buffer = 0;
  let bits = 0;
  let index = 0;
  for (const char of normalized) {
    buffer = (buffer << 6) | BASE64_ALPHABET.indexOf(char);
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes[index++] = (buffer >> bits) & 0xff;
    }
  }
  return bytes.slice(0, index);
}

function utf8Decode(bytes: Uint8Array): string {
  let result = "";
  for (let i = 0; i < bytes.length;) {
    const first = bytes[i++]!;
    if (first < 0x80) {
      result += String.fromCharCode(first);
    } else if (first < 0xe0) {
      result += String.fromCharCode(((first & 0x1f) << 6) | (bytes[i++]! & 0x3f));
    } else if (first < 0xf0) {
      result += String.fromCharCode(
        ((first & 0x0f) << 12) | ((bytes[i++]! & 0x3f) << 6) | (bytes[i++]! & 0x3f),
      );
    } else {
      const codepoint =
        (((first & 0x07) << 18) |
          ((bytes[i++]! & 0x3f) << 12) |
          ((bytes[i++]! & 0x3f) << 6) |
          (bytes[i++]! & 0x3f)) -
        0x10000;
      result += String.fromCharCode(0xd800 + (codepoint >> 10), 0xdc00 + (codepoint & 0x3ff));
    }
  }
  return result;
}

export function decryptReaderManifest(encoded: string, chapterId: number): ReaderManifest {
  const host = DOMAIN.replace(/^https?:\/\//, "");
  const fingerprint = hexToBytes(READER_FINGERPRINT_KEY);
  const sessionKey = hmacSha256(fingerprint, `rk|${host}|${chapterId}`);

  const data = base64ToBytes(encoded);
  for (let offset = 0, block = 0; offset < data.length; offset += 32, block++) {
    const stream = hmacSha256(sessionKey, `ks|${block}`);
    for (let i = 0; i < 32 && offset + i < data.length; i++) {
      data[offset + i] = data[offset + i]! ^ stream[i]!;
    }
  }

  let manifest: Partial<ReaderManifest>;
  try {
    manifest = JSON.parse(utf8Decode(data)) as Partial<ReaderManifest>;
  } catch {
    throw new Error("Failed to decrypt reader manifest");
  }

  if (
    typeof manifest.e !== "string" ||
    !Array.isArray(manifest.p) ||
    manifest.p.length !== 3 ||
    !manifest.p.every((part) => typeof part === "string") ||
    typeof manifest.v !== "number" ||
    typeof manifest.k !== "string" ||
    typeof manifest.q !== "string"
  ) {
    throw new Error("Invalid reader manifest");
  }

  return manifest as ReaderManifest;
}

export function decryptReaderData(data: string, variant: number, keyHex: string): string {
  if (variant === 0) return data;
  if (variant !== 1 && variant !== 2) {
    throw new Error(`Unsupported reader manifest variant ${variant}`);
  }

  const bytes = base64ToBytes(data);
  if (variant === 2) {
    const key = hexToBytes(keyHex);
    if (key.length === 0) throw new Error("Invalid reader manifest key");
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = bytes[i]! ^ key[i % key.length]!;
    }
  }
  return utf8Decode(bytes);
}
