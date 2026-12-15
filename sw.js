/* Service worker: deja la app disponible sin conexión y recibe archivos compartidos desde otras apps. */
const VERSION = 'caja-chica-1.19.0';
// Dictado en el teléfono (1.19.0): motor y modelo de voz (~65 MB) en su propia caché, que sobrevive a las versiones de la app
const CACHE_VOZ = 'modelos-voz-whisper-tiny-1';
const ARCHIVOS = [
  './', 'index.html', 'styles.css', 'manifest.webmanifest', 'logo.svg', 'logo-simbolo.svg',
  'js/intro.js', 'js/vendor/pdfjs/pdf.min.js', 'js/vendor/pdfjs/pdf.worker.min.js', 'js/db.js', 'js/escaner.js', 'js/pdf.js', 'js/estabilizador.js', 'js/custodia.js', 'js/api.js', 'js/control.js', 'js/app.js', 'js/voz-worker.js',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/maskable-512.png', 'icons/atajo-escanear-96.png'
];

importScripts('js/db.js');

self.addEventListener('install', e => {
  // cache: 'reload' evita guardar copias viejas de la caché HTTP en la versión nueva
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(ARCHIVOS.map(u => new Request(u, { cache: 'reload' }))))
    .then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(claves => Promise.all(claves.filter(k => k !== VERSION && k !== CACHE_VOZ).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method === 'POST' && url.origin === location.origin && url.pathname.endsWith('/compartir')) {
    e.respondWith(recibirCompartido(e.request));
    return;
  }
  // Solo los archivos de la app: el servidor de Google (script.google.com) va siempre directo.
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  if (url.pathname.includes('/modelos/') || url.pathname.includes('/js/vendor/transformers/')) {
    e.respondWith(caches.open(CACHE_VOZ).then(c => c.match(e.request, { ignoreSearch: true }).then(r => r || fetch(e.request).then(res => {
      if (res.ok) c.put(e.request, res.clone());
      return res;
    }))));
    return;
  }
  e.respondWith(caches.match(e.request, { ignoreSearch: true }).then(r => r || fetch(e.request).then(res => {
    if (res.ok && url.pathname.includes('/js/vendor/')) { const copia = res.clone(); caches.open(VERSION).then(c => c.put(e.request, copia)); }
    return res;
  })));
});

async function recibirCompartido(pedido) {
  try {
    const datos = await pedido.formData();
    const archivos = datos.getAll('archivos').filter(f => f && f.size);
    await DB.guardar('compartidos', 'ultimo', archivos.map(f => ({ nombre: f.name, tipo: f.type, blob: f })));
  } catch (e) {
    /* si falla, la app abre igual en el inicio */
  }
  return Response.redirect('./?compartido=1', 303);
}
