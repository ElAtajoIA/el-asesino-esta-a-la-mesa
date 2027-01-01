/* El asesino está a la mesa — fotos y audios guardados en el dispositivo.
   Las 240 fotos de escena y los 306 mp3 (294 del narrador + 12 del
   tutorial) se descargan una sola vez y después salen de esta caché, sin
   pedirse al servidor en cada partida. La página y la API de salas NO se
   cachean aquí: el juego siempre carga la última versión y la mesa viva
   va por WebSocket.
   Si algún día se regraban audios o se cambian fotos, subir el número de
   CACHE para que los aparatos renueven su copia.
   v2 (2026-12-21): los 306 audios se regrabaron con el narrador y efectos,
   con los mismos nombres de archivo. Sin subir la caché, los aparatos que
   ya guardaron la voz de mujer la seguirían sirviendo para siempre. Al
   activar, las fotos de la caché anterior se conservan (no han cambiado)
   y solo se vuelven a bajar los audios. */
'use strict';

const CACHE = 'asesino-media-v2';
const BASE = self.registration.scope; // carpeta del juego, con / final

self.addEventListener('install', (ev) => {
  self.skipWaiting();
  ev.waitUntil(caches.open(CACHE).then((c) => c.addAll([
    BASE + 'fotos/manifiesto.json',
    BASE + 'fotos/sabueso.webp',
  ]).catch(() => {})));
});

self.addEventListener('activate', (ev) => {
  ev.waitUntil((async () => {
    const nombres = await caches.keys();
    const nueva = await caches.open(CACHE);
    for (const n of nombres.filter((n) => n.startsWith('asesino-media-') && n !== CACHE)) {
      // Conservar las fotos ya guardadas; los audios viejos se tiran para
      // que se bajen los del narrador.
      try {
        const vieja = await caches.open(n);
        for (const req of await vieja.keys()) {
          if (new URL(req.url).pathname.includes('/fotos/') && !(await nueva.match(req.url))) {
            const resp = await vieja.match(req.url);
            if (resp) await nueva.put(req.url, resp);
          }
        }
      } catch (e) { /* si falla, las fotos se vuelven a bajar solas */ }
      await caches.delete(n);
    }
    await self.clients.claim();
  })());
});

function esMedia(url) {
  return url.origin === self.location.origin &&
    (url.pathname.includes('/fotos/') || url.pathname.includes('/audios/'));
}

// Safari pide los mp3 por trozos (Range): si el archivo entero está en
// caché, se sirve el trozo pedido desde el dispositivo.
async function servirTrozo(respuesta, rango) {
  const m = /bytes=(\d*)-(\d*)/.exec(rango || '');
  if (!m) return respuesta;
  const datos = await respuesta.arrayBuffer();
  const total = datos.byteLength;
  let inicio = m[1] === '' ? Math.max(0, total - Number(m[2] || 0)) : Number(m[1]);
  let fin = m[2] === '' || m[1] === '' ? total - 1 : Math.min(Number(m[2]), total - 1);
  if (!(inicio >= 0) || inicio > fin || inicio >= total) {
    return new Response(null, { status: 416, headers: { 'content-range': 'bytes */' + total } });
  }
  return new Response(datos.slice(inicio, fin + 1), {
    status: 206,
    headers: {
      'content-type': respuesta.headers.get('content-type') || 'application/octet-stream',
      'content-range': 'bytes ' + inicio + '-' + fin + '/' + total,
      'content-length': String(fin - inicio + 1),
      'accept-ranges': 'bytes',
    },
  });
}

self.addEventListener('fetch', (ev) => {
  const req = ev.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (!esMedia(url)) return; // página, API y QR: siempre a la red
  ev.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const guardado = await cache.match(url.href, { ignoreSearch: true });
    if (guardado) {
      return req.headers.get('range') ? servirTrozo(guardado, req.headers.get('range')) : guardado;
    }
    // Primera vez: se descarga entero (sin Range) para guardarlo completo.
    const respuesta = await fetch(url.href);
    if (respuesta.ok) {
      await cache.put(url.href, respuesta.clone());
      return req.headers.get('range') ? servirTrozo(respuesta, req.headers.get('range')) : respuesta;
    }
    return respuesta;
  })());
});

/* Calentamiento en segundo plano: la página lo pide tras cargar (salvo
   ahorro de datos o conexión lenta). Descarga lo que falte, de 3 en 3 y
   sin prisa; si se corta, la próxima visita sigue donde iba porque lo ya
   guardado no se vuelve a pedir. */
let calentando = false;
async function calentarMedia() {
  if (calentando) return;
  calentando = true;
  try {
    const cache = await caches.open(CACHE);
    const urls = [];
    try {
      const mf = await (await fetch(BASE + 'fotos/manifiesto.json')).json();
      for (const lugar of mf.lugares || []) for (const f of lugar.fotos || []) urls.push(BASE + f);
    } catch (e) { /* sin manifiesto de fotos: se calientan solo los audios */ }
    urls.push(BASE + 'fotos/sabueso.webp');
    for (let n = 1; n <= 294; n++) urls.push(BASE + 'audios/' + String(n).padStart(3, '0') + '.mp3');
    for (let n = 1; n <= 12; n++) urls.push(BASE + 'audios/tutorial-' + String(n).padStart(2, '0') + '.mp3');
    const pendientes = [];
    for (const u of urls) if (!(await cache.match(u))) pendientes.push(u);
    let i = 0;
    async function obrero() {
      while (i < pendientes.length) {
        const u = pendientes[i++];
        try {
          const r = await fetch(u);
          if (r.ok) await cache.put(u, r);
        } catch (e) { /* sin red: se reintenta en la próxima visita */ }
      }
    }
    await Promise.all([obrero(), obrero(), obrero()]);
  } finally {
    calentando = false;
  }
}
self.addEventListener('message', (ev) => {
  if (ev.data && ev.data.tipo === 'calentar-media') ev.waitUntil(calentarMedia());
});
