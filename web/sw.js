// SERVICE WORKER — dua tugas:
//   1. Notifikasi panggilan meeting (push).
//   2. Audio lokal: lagu yang sudah pernah diputar disimpan di HP (bagian "AUDIO LOKAL" di bawah).
// Yang dicegat HANYA permintaan /audio/<token>/<idLagu>?v=<versi>. Halaman, skrip, dan permintaan
// lain tidak disentuh, jadi service worker ini tidak bisa membuat halaman tampil usang.
//
// Alur notifikasi: Edge Function `ring` mengirim push → 'push' di sini menampilkan notifikasi →
// orang mengetuknya → 'notificationclick' membuka (atau memunculkan) halaman di tab Meeting.

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('push', (event) => {
  let d = {};
  try { d = event.data ? event.data.json() : {}; } catch (_) { /* isi bukan JSON: pakai teks bawaan */ }
  const title = d.title || 'Incoming call';
  const url = typeof d.url === 'string' && d.url.startsWith('/') ? d.url : '/';

  event.waitUntil((async () => {
    // Push WAJIB menampilkan notifikasi (aturan peramban, terutama Safari/iPhone), jadi ini
    // dijalankan lebih dulu dan tidak bergantung pada halaman yang sedang terbuka atau tidak.
    await self.registration.showNotification(title, {
      body: d.body || 'Tap to open the meeting and answer.',
      icon: '/icon-192.png',
      badge: '/icon-192.png',
      tag: d.tag || 'evo-call',
      renotify: true,
      requireInteraction: true,
      vibrate: [300, 150, 300, 150, 300],
      data: { url, ts: d.ts || Date.now() },
    });
    // Halaman yang sedang terbuka diberi tahu supaya langsung pindah ke tab Meeting.
    const open = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of open) c.postMessage({ type: 'incoming-call', url });
  })());
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = (event.notification.data && event.notification.data.url) || '/';
  event.waitUntil((async () => {
    const target = new URL(url, self.location.origin);
    const open = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    // Aplikasi yang sama sudah terbuka (mis. vokalis di /v/<kode>, admin di /admin)? Pakai itu.
    for (const c of open) {
      const u = new URL(c.url);
      if (u.origin === target.origin && u.pathname === target.pathname) {
        await c.focus();
        c.postMessage({ type: 'open-call', url });
        return;
      }
    }
    await self.clients.openWindow(target.href);
  })());
});

// =============================== AUDIO LOKAL ===============================
// Lagu yang diputar vokalis disimpan utuh di HP pada putar pertama, supaya putar berikutnya
// langsung dari penyimpanan: nol data, tanpa bertanya ke Supabase/R2, dan tetap jalan walau sinyal
// jelek. Kunci simpanan memuat ?v= (versi audio), jadi revisi = versi baru = diunduh ulang, dan
// versi lama lagu yang sama dibuang.
//
// Putar pertama: lagu diunduh penuh dulu (paling lama ±6 detik), lalu dilayani dari salinan itu
// lewat Range (Safari/iPhone mewajibkan jawaban 206 yang benar). Kalau jaringan terlalu lambat
// untuk selesai dalam batas itu, unduhan dibatalkan dan lagunya dialirkan seperti dulu (tidak
// disimpan; dicoba lagi 10 menit kemudian). Apa pun yang gagal di sini → permintaan diteruskan ke
// jaringan seperti sebelum fitur ini ada. Halaman bisa menolak jalur ini per lagu dengan &nc=1.
const AUDIO_CACHE = 'evo-audio-v1';
const AUDIO_META = '/__audio/_meta';          // { kunci: { t: terakhir diputar, s: ukuran, song } }
const AUDIO_MAX_ENTRIES = 30;                 // lagu terakhir yang diputar
const AUDIO_MAX_BYTES = 200 * 1024 * 1024;
const AUDIO_WAIT_MS = 6000;                   // lebih lama dari ini → alirkan saja (Listen together menunggu 8 dtk)
const AUDIO_PROBE_MS = 1200;                  // setelah ini kecepatan unduh dinilai
const AUDIO_RETRY_MS = 10 * 60 * 1000;
const audioInflight = new Map();              // kunci → Promise<Blob|null>, unduhan yang sedang berjalan
const audioSkipUntil = new Map();             // kunci → waktu; unduh-dulu dilewati sampai saat itu
const audioTouched = new Map();               // kunci → waktu terakhir "terakhir diputar" ditulis

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  let u; try { u = new URL(req.url); } catch (_) { return; }
  if (u.origin !== self.location.origin) return;
  const m = /^\/audio\/[^/]+\/([0-9a-f-]{36})$/i.exec(u.pathname);
  const ver = u.searchParams.get('v');
  // Tanpa ?v= (mis. rescue WAV) atau diminta lewat jaringan (&nc=1): biarkan seperti biasa.
  if (!m || !ver || u.searchParams.has('nc')) return;
  event.respondWith(audioHandle(event, req, m[1].toLowerCase(), ver));
});

async function audioHandle(event, req, song, ver) {
  try {
    const key = `/__audio/${song}/${encodeURIComponent(ver)}`;
    const cache = await caches.open(AUDIO_CACHE);
    let blob = null;
    const hit = await cache.match(key);
    if (hit) blob = await hit.blob();
    else if ((audioSkipUntil.get(key) || 0) < Date.now()) blob = await audioDownload(cache, req.url, key, song);
    if (blob) {
      event.waitUntil(audioTouch(cache, key, song, blob.size).catch(() => {}));
      return audioRangeResponse(req, blob);
    }
  } catch (_) { /* jatuh ke jaringan */ }
  return fetch(req);
}

function audioDownload(cache, url, key, song) {
  let p = audioInflight.get(key);
  if (!p) {
    p = audioFetchFull(url).then(async (blob) => {
      if (!blob) { audioSkipUntil.set(key, Date.now() + AUDIO_RETRY_MS); return null; }
      await cache.put(key, new Response(blob, { status: 200, headers: { 'content-type': 'audio/mp4', 'content-length': String(blob.size) } }));
      await audioPrune(cache, key, song, blob.size);
      return blob;
    }).catch(() => { audioSkipUntil.set(key, Date.now() + AUDIO_RETRY_MS); return null; })
      .finally(() => audioInflight.delete(key));
    audioInflight.set(key, p);
  }
  return p;
}

// Unduh seluruh file (tanpa Range). null = gagal / terlalu lambat / bukan file M4A.
async function audioFetchFull(url) {
  const ctl = new AbortController();
  const t0 = Date.now();
  const deadline = setTimeout(() => ctl.abort(), AUDIO_WAIT_MS);
  try {
    const res = await fetch(url, { signal: ctl.signal, cache: 'no-store', credentials: 'same-origin' });
    if (res.status !== 200 || !res.body) return null;
    const total = Number(res.headers.get('content-length')) || 0;
    const reader = res.body.getReader();
    const chunks = []; let got = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value); got += value.length;
      const dt = Date.now() - t0;
      // Perkiraan total waktu unduh sudah melewati batas → menyerah lebih awal.
      if (total && got < total && dt >= AUDIO_PROBE_MS && (dt * total) / got > AUDIO_WAIT_MS) { ctl.abort(); return null; }
    }
    if (total && got !== total) return null;
    const blob = new Blob(chunks, { type: 'audio/mp4' });
    const head = new Uint8Array(await blob.slice(0, 12).arrayBuffer());
    if (String.fromCharCode(head[4], head[5], head[6], head[7]) !== 'ftyp') return null; // bukan M4A
    return blob;
  } catch (_) { return null; }
  finally { clearTimeout(deadline); }
}

// Jawab permintaan dari salinan lokal, lengkap dengan Range (206).
function audioRangeResponse(req, blob) {
  const size = blob.size;
  const base = { 'content-type': 'audio/mp4', 'accept-ranges': 'bytes', 'cache-control': 'private, no-store' };
  const m = /^bytes=(\d*)-(\d*)$/.exec((req.headers.get('range') || '').trim());
  if (!m || (m[1] === '' && m[2] === '')) {
    return new Response(blob, { status: 200, headers: { ...base, 'content-length': String(size) } });
  }
  let start, end;
  if (m[1] === '') { start = Math.max(0, size - Number(m[2])); end = size - 1; }          // "-N": N byte terakhir
  else { start = Number(m[1]); end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1); }
  if (start >= size || start > end) {
    return new Response(null, { status: 416, headers: { ...base, 'content-range': `bytes */${size}` } });
  }
  return new Response(blob.slice(start, end + 1), {
    status: 206,
    headers: { ...base, 'content-range': `bytes ${start}-${end}/${size}`, 'content-length': String(end - start + 1) },
  });
}

async function audioMeta(cache) {
  try { const r = await cache.match(AUDIO_META); return r ? await r.json() : {}; } catch (_) { return {}; }
}
function audioSaveMeta(cache, meta) {
  return cache.put(AUDIO_META, new Response(JSON.stringify(meta), { headers: { 'content-type': 'application/json' } }));
}

// Tandai "baru saja diputar" (paling sering sekali per menit per lagu, supaya tidak menulis tiap Range).
async function audioTouch(cache, key, song, size) {
  const now = Date.now();
  if (now - (audioTouched.get(key) || 0) < 60000) return;
  audioTouched.set(key, now);
  const meta = await audioMeta(cache);
  meta[key] = { t: now, s: size, song };
  await audioSaveMeta(cache, meta);
}

// Setelah menyimpan lagu baru: buang versi lama lagu yang sama, lalu yang paling lama tidak
// diputar sampai jumlah dan ukuran di bawah batas.
async function audioPrune(cache, newKey, song, size) {
  const meta = await audioMeta(cache);
  meta[newKey] = { t: Date.now(), s: size, song };
  for (const k of Object.keys(meta)) {
    if (k !== newKey && meta[k].song === song) { await cache.delete(k); delete meta[k]; }
  }
  const keys = Object.keys(meta).sort((a, b) => meta[a].t - meta[b].t);
  let total = keys.reduce((n, k) => n + (meta[k].s || 0), 0);
  while (keys.length > 1 && (keys.length > AUDIO_MAX_ENTRIES || total > AUDIO_MAX_BYTES)) {
    const k = keys.shift();
    total -= meta[k].s || 0;
    await cache.delete(k); delete meta[k];
  }
  await audioSaveMeta(cache, meta);
}
