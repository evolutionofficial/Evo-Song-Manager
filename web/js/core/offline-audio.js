// Segmen CORE — pasang service worker supaya lagu yang sudah pernah diputar tersimpan di HP.
// Penyimpanannya dikerjakan sw.js (bagian "AUDIO LOKAL"); di sini hanya mendaftarkannya. Gagal
// mendaftar tidak apa-apa: pemutar tetap mengalirkan lagu dari jaringan seperti biasa.
export function registerAudioCache() {
  if (!('serviceWorker' in navigator) || !('caches' in window)) return;
  const go = () => { navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {}); };
  if (document.readyState === 'complete') go();
  else window.addEventListener('load', go, { once: true });
}
