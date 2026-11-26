'use strict';

const version = 'brazil-expenses-v3';
const assets = ['./', './index.html', './app.js', './dashboard.css', './manifest.webmanifest', './icon-192.png', './icon-512.png'];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(version).then(cache => cache.addAll(assets)));
});
self.addEventListener('activate', event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys
    .filter(key => key.startsWith('brazil-expenses-') && key !== version)
    .map(key => caches.delete(key)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || !assets.some(path => new URL(path, self.registration.scope).pathname === url.pathname && url.origin === self.location.origin)) return;
  event.respondWith(caches.open(version).then(cache =>
    cache.match(event.request, { ignoreSearch: true }).then(response => response || fetch(event.request))));
});


