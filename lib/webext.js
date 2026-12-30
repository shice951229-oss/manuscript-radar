// Prefer the Promise-based WebExtension namespace on WebKit. Chromium also
// supports Promises on the minimum version targeted by this extension.
export const webext = globalThis.browser?.runtime?.id ? globalThis.browser : globalThis.chrome;
