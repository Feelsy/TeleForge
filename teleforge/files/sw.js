/* TeleForge service worker: shows Web Push notices for alerts and opens TeleForge on click. */
"use strict";

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("push", (event) => {
  let payload = { title: "TeleForge", body: "You have a new notice.", url: "/" };
  try {
    if (event.data) payload = { ...payload, ...event.data.json() };
  } catch (error) {
    if (event.data) payload.body = event.data.text();
  }
  const options = {
    body: payload.body || "",
    icon: "/icons/icon-192.png?v=4",
    badge: "/icons/icon-192.png?v=4",
    tag: payload.tag || "teleforge",
    data: { url: payload.url || "/" }
  };
  event.waitUntil(self.registration.showNotification(payload.title || "TeleForge", options));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const rawTarget = (event.notification.data && event.notification.data.url) || "/";
  let url;
  try {
    url = new URL(typeof rawTarget === "string" ? rawTarget : "/", self.location.origin + "/");
  } catch (error) {
    url = new URL("/", self.location.origin);
  }
  if (url.origin !== self.location.origin) url = new URL("/", self.location.origin);
  const target = url.href;
  event.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const client of all) {
      if (client.url.startsWith(self.location.origin)) {
        await client.focus();
        if (client.navigate) await client.navigate(target);
        return;
      }
    }
    await self.clients.openWindow(target);
  })());
});
