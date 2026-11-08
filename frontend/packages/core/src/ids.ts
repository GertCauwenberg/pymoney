/**
 * Client-chosen ids. Every create the mobile client issues carries a UUIDv7:
 * time-ordered, so an offline client can apply the command locally and replay
 * it later with the server's copy and the local one being the same row.
 *
 * The random bits come from the host's `crypto.getRandomValues` — the Web
 * Crypto API, which browsers and Node have and React Native does not. A React
 * Native app must install the platform CSPRNG first
 * (`react-native-get-random-values`, imported before anything else); without
 * one this refuses to invent weaker ids than the browser would.
 */

function randomFill(bytes: Uint8Array): void {
  const webCrypto = (globalThis as { crypto?: { getRandomValues?: (a: Uint8Array) => void } }).crypto;
  if (typeof webCrypto?.getRandomValues !== "function") {
    throw new Error(
      "uuidv7 needs crypto.getRandomValues. In React Native, install and import react-native-get-random-values before anything else.",
    );
  }
  webCrypto.getRandomValues(bytes);
}

/** A fresh UUIDv7: 48-bit millisecond timestamp, then random bits. */
export function uuidv7(): string {
  const b = new Uint8Array(16);
  randomFill(b);
  const t = Date.now();
  b[0] = Math.floor(t / 2 ** 40) & 0xff;
  b[1] = Math.floor(t / 2 ** 32) & 0xff;
  b[2] = Math.floor(t / 2 ** 24) & 0xff;
  b[3] = Math.floor(t / 2 ** 16) & 0xff;
  b[4] = Math.floor(t / 2 ** 8) & 0xff;
  b[5] = t & 0xff;
  b[6] = ((b[6] as number) & 0x0f) | 0x70; // version 7
  b[8] = ((b[8] as number) & 0x3f) | 0x80; // variant 10
  const hex = Array.from(b, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
