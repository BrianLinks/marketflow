import "@testing-library/jest-dom/vitest";
import { cleanup, configure } from "@testing-library/react";
import { webcrypto } from "node:crypto";
import { TextEncoder as NodeTextEncoder } from "node:util";
import { afterEach } from "vitest";

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  window.location.hash = "";
});

configure({ asyncUtilTimeout: 8000 });

// jsdom may lack these; the app relies on them.
if (!globalThis.crypto?.randomUUID) Object.defineProperty(globalThis, "crypto", { value: webcrypto, configurable: true });

// Under jsdom, TextEncoder returns byte arrays from a different realm than the global Uint8Array, which makes the
// token library reject its own key ("instanceof Uint8Array" is false). Copying into this realm's Uint8Array fixes it.
// Test setup only; the real browser and server are unaffected.
class RealmSafeTextEncoder extends NodeTextEncoder {
  override encode(input?: string): Uint8Array<ArrayBuffer> {
    return new Uint8Array(super.encode(input));
  }
}
Object.defineProperty(globalThis, "TextEncoder", { value: RealmSafeTextEncoder, configurable: true, writable: true });
