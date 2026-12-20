/* El asesino está a la mesa — fotos y audios guardados en el dispositivo.
   Las 240 fotos de escena y los 306 mp3 (294 de la presentadora + 12 del
   tutorial) se descargan una sola vez y después salen de esta caché, sin
   pedirse al servidor en cada partida. La página y la API de salas NO se
   cachean aquí: el juego siempre carga la última versión y la mesa viva
   va por WebSocket.
   Si algún día se regraban audios o se cambian fotos, subir el número de
   CACHE para que los aparatos renueven su copia. */
'use strict';

const CACHE = 'asesino-media-v1';
const BASE = self.registration.scope; // carpeta del juego, con / final

self.addEventListener('install', (ev) => {
  self.skipWaiting();
  ev.waitUntil(caches.open(CACHE).then((c) => c.addAll([
    BASE + 'fotos/manifiesto.json',
    BASE + 'fotos/sabueso.png',
  ]).catch(() => {})));
});

self.addEventListener('activate', (ev) => {
  ev.waitUntil((async () => {
    const nombres = await caches.keys();
    await Promise.all(nombres.filter((n) => n.startsWith('asesino-media-') && n !== CACHE)
      .map((n) => caches.delete(n)));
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
    urls.push(BASE + 'fotos/sabueso.png');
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
