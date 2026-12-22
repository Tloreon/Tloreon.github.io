'use strict';

/* ============================================================
   TRADING YANG 7 PRO — Service Worker (scope: /app/)
============================================================ */

const CACHE_NAME = 'ty-app-v8-3';

const APP_SHELL = [
    '/app/',
    '/app/index.html',
    '/app/style.css',
    '/app/app.js',
    '/app/manifest.webmanifest',
    '/assets/icon-192.png',
    '/assets/icon-512.png'
];

self.addEventListener('install', (event) => {
    event.waitUntil(
        caches.open(CACHE_NAME)
            .then((cache) => cache.addAll(APP_SHELL).catch(() => {}))
            .then(() => self.skipWaiting())
    );
});

self.addEventListener('activate', (event) => {
    event.waitUntil(
        caches.keys()
            .then((keys) => Promise.all(
                keys
                    .filter((key) => key !== CACHE_NAME)
                    .map((key) => caches.delete(key))
            ))
            .then(() => self.clients.claim())
    );
});

self.addEventListener('fetch', (event) => {
    const request = event.request;

    if (request.method !== 'GET') return;

    const url = new URL(request.url);

    if (url.origin !== self.location.origin) {
        // Внешние API (Binance, ExchangeRate, прокси) не кэшируем
        return;
    }

    // Навигация внутри /app/ → сеть, fallback на кэш
    if (request.mode === 'navigate') {
        event.respondWith(
            fetch(request)
                .then((response) => {
                    if (response && response.ok) {
                        const copy = response.clone();
                        caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
                    }
                    return response;
                })
                .catch(() => caches.match(request)
                    .then((cached) => cached || caches.match('/app/index.html')))
        );
        return;
    }

    // Статика приложения: stale-while-revalidate
    event.respondWith(
        caches.match(request).then((cached) => {
            const network = fetch(request)
                .then((response) => {
                    if (response && response.ok) {
                        const copy = response.clone();
                        caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
                    }
                    return response;
                })
                .catch(() => cached || new Response('Нет соединения', {
                    status: 503,
                    headers: { 'Content-Type': 'text/plain; charset=utf-8' }
                }));

            return cached || network;
        })
    );
});