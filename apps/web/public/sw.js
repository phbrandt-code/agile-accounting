// Minimal service worker så att appen kan installeras på hemskärmen.
// Bokföringsdata cachas aldrig: allt under /api går alltid till servern.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
self.addEventListener("fetch", () => {});
