// Segmen CORE — panel panggilan video, dipakai halaman admin DAN halaman vokalis.
//
// Satu modul untuk dua halaman, dengan `role` yang menentukan tombolnya:
//   host  (Jeffry)  : pilih vokalis, panggil, berbagi layar
//   guest (vokalis) : satu tombol panggil; saat tersambung hanya tutup, mikrofon, kamera
//
// Berbagi layar sengaja HANYA untuk host. Bukan karena tidak bisa dua arah, tapi karena
// tujuan rapat ini memang Jeffry yang memperlihatkan DAW-nya; tombol yang tidak dipakai
// hanya menambah hal yang bisa salah ditekan di tengah rapat.
//
// Admin: kamera dan mikrofon HANYA hidup selama tab Meeting terbuka (lalu selalu hidup di situ).
// Vokalis: hanya KAMERA yang hidup di tab Meeting; mikrofon baru menyala saat Call/Answer ditekan.
// Kamera dan mikrofon HANYA hidup selama tab Meeting terbuka. Begitu orangnya pindah ke tab
// lain (Songlist, Invoice, dsb.), panggilan ditutup dan semua perangkat dilepas — lampu kamera
// mati. Kembali ke Meeting menyalakannya lagi. Tidak ada yang menyala di tab lain.
//
// Kedua sisi sampai ke ruang yang sama lewat call_room() di database, jadi tidak ada link
// yang perlu dikirim: vokalis menyebut tokennya, admin menyebut vokalisnya.
import { createRoom } from '/js/core/room.js';
import { createVoice } from '/js/core/voice.js';
import { createMeter } from '/js/core/meter.js';
import { audioFor, camSize } from '/js/core/voice.js';

const I = {
  call: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15.5 10.5 19 7V17l-3.5-3.5"/><rect x="3" y="6" width="12.5" height="12" rx="2.5"/></svg>',
  mic: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><path d="M12 19v3"/></svg>',
  micOff: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2a3 3 0 0 0-3 3v5"/><path d="M15 9V5a3 3 0 0 0-3-3"/><path d="M19 10v2a7 7 0 0 1-11 5.7"/><path d="M5 10v2a7 7 0 0 0 2 4.9"/><path d="M12 19v3"/><path d="M3 3l18 18"/></svg>',
  cam: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="6" width="14" height="12" rx="2.5"/><path d="m16 11 6-3.5v9L16 13z"/></svg>',
  camOff: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 8.5A2.5 2.5 0 0 1 4.5 6H13"/><path d="M16 11l6-3.5v9L16 13"/><path d="M3 3l18 18"/></svg>',
  share: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2.5" y="4" width="19" height="13" rx="2"/><path d="M9 21h6M12 17v4"/><path d="m12 8-3 3h6l-3-3z" fill="currentColor" stroke="none"/></svg>',
  shareOff: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2.5" y="4" width="19" height="13" rx="2"/><path d="M9 21h6M12 17v4"/><path d="M3 3l18 18"/></svg>',
  pip: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2.5" y="4.5" width="19" height="15" rx="2.5"/><rect x="12" y="11" width="8" height="6.5" rx="1.5" fill="currentColor" stroke="none"/></svg>',
  end: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  sliders: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/></svg>',
  flip: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 8h3l2-2.5h6L17 8h3v11H4z"/><path d="M9 14a3 3 0 0 0 5.2 2"/><path d="M15 13a3 3 0 0 0-5.2-2"/><path d="M14.2 16.6V16h.6M9.8 10.4v.6h-.6"/></svg>',
};

// Pesan kamera dibuat berisi LANGKAH, bukan sekadar "gagal". Yang paling sering terjadi
// adalah izinnya pernah ditolak, dan browser tidak akan bertanya lagi — jadi orangnya harus
// diberi tahu di mana mengubahnya, kalau tidak dia akan menekan tombol kamera berulang-ulang.
const CAM_MSG = {
  blocked: navigator.userAgent.includes('iPhone') || navigator.userAgent.includes('iPad')
    ? 'Camera is blocked. Tap the “aA” icon in Safari’s address bar → Website Settings → Camera → Allow, then press the camera button again. If it is not there, open Settings → Safari → Camera.'
    : 'Camera is blocked. Tap the padlock in the address bar → Permissions → allow Camera, then press the camera button again.',
  nocam: 'No camera found on this device. The call still works with sound.',
  busy: 'Another app is using the camera. Close it, then press the camera button again.',
  failed: 'The camera could not start. The call still works with sound.',
};

const TEXT = {
  idle: 'Not in a call', asking: 'Asking for your microphone and camera…',
  calling: 'Ringing…', ringing: 'Incoming call', connecting: 'Connecting…',
  live: 'In a call', failed: 'Could not connect',
};

export function createCallPanel({ mount, role, token = '', vocalists = null, testRoom = null, onError, onBusyChange = null }) {
  const isHost = role === 'host';
  // Halaman developer /test: ruang uji milik akun admin sendiri, bukan ruang vokalis.
  // Tanpa pilihan vokalis, tanpa dering push, tanpa panel notifikasi.
  const isTest = typeof testRoom === 'function';
  let room = null;
  let voice = null;
  let joinedCode = null;
  let camOn = true;         // kamera menyala begitu panggilan dimulai, sesuai permintaan
  let shareOn = false;
  let state = 'idle';
  let camProblem = null;
  let lastError = null;
  let stuckNote = false;
  let failInfo = null;      // info dari voice saat gagal: relay ada/tidak + jenis jalur yang ditemukan, untuk diagnosis
  let peerCam = null;      // stream kamera lawan bicara
  let peerScreen = null;   // stream layar lawan bicara (null kalau tidak berbagi)
  let preview = null;      // kamera + mikrofon kita, hidup SEBELUM panggilan dimulai
  // Slot A dan B: masing-masing satu perangkat masukan. Hanya SATU yang hidup pada satu waktu.
  const slots = { A: { dev: '', music: false }, B: { dev: '', music: true } };
  let activeSlot = 'A';
  let abOpen = false;
  let slotApplied = false;  // slot A/B sudah dipasang ke panggilan yang sedang berjalan       // pemilih perangkat A/B terbuka di tengah panggilan
  // Apa yang BENAR-BENAR terpasang di stream pratinjau saat ini, bukan apa yang dipilih di
  // layar. Pratinjau pertama diminta tanpa deviceId dengan pemrosesan suara menyala — persis
  // sama dengan slot A bawaan, jadi tidak perlu diminta ulang saat halaman baru dibuka.
  let previewSlot = '|false';
  let previewSeq = 0;
  // Ke mana suara panggilan KELUAR. Penting karena loopback: kalau keluaran halaman ini
  // jatuh ke perangkat loopback yang sama dengan masukannya, suara vokalis masuk ke
  // loopback dan terkirim balik — vokalis mendengar dirinya sendiri. Jadi perangkat
  // loopback sengaja dikunci di daftar keluaran, dan kalau bawaan sistem ternyata
  // loopback, dipindahkan sendiri.
  let sinkId = '';          // '' = ikut bawaan sistem
  let sinkNote = '';
  const canSink = typeof HTMLMediaElement !== 'undefined' && 'setSinkId' in HTMLMediaElement.prototype;
  const OUT_KEY = 'fc.callOut';
  // Nama perangkat adalah satu-satunya petunjuk yang diberikan browser. Untuk Quantum ES 4
  // namanya jelas ("Loopback 1 L/R"), jadi pencocokan nama sudah cukup.
  const isLoopback = (label) => /loop\s*-?\s*back/i.test(label || '');
  let meter = null;
  let meterTick = 0;
  let visible = false;      // tab Meeting sedang terbuka? Hanya saat itu perangkat boleh menyala
  // Admin pindah ke tab lain SELAGI menelepon: panggilan tetap jalan, hanya tampilannya
  // yang disembunyikan (lihat away()).
  let away = false;
  let lastBusy = false;
  let multiCam = false;     // perangkat ini punya lebih dari satu kamera (HP: depan + belakang)
  let soundBlocked = false; // sistem menolak memutar ulang suara tanpa ketukan
  let shareNote = '';       // layar dibagikan TANPA suara: beri tahu cara menyertakannya
  let shareNoteTimer = 0;
  // Penguat suara vokalis (admin saja). Elemen video hanya bisa sampai volume 1.0, jadi suara
  // lawan bicara dilewatkan ke WebAudio: Gain → limiter → speaker. Elemen videonya tetap
  // memegang stream (Chrome baru mengalirkan suara WebRTC ke WebAudio kalau stream-nya juga
  // terpasang di elemen media) tapi dibisukan supaya suaranya tidak terdengar dua kali.
  const BOOST_KEY = 'fc.voiceBoost';
  let boost = 2;
  try { const v = parseFloat(localStorage.getItem(BOOST_KEY)); if (v >= 1 && v <= 4) boost = v; } catch (_) {}
  let bctx = null, bgain = null, btrack = null;

  mount.innerHTML = `
    <div class="cl-wrap">
      ${isHost && !isTest ? `
      <div class="cl-pick">
        <label for="clVoc">Call</label>
        <select id="clVoc" style="width:auto"></select>
        <span class="cl-state" data-state></span>
      </div>` : `
      <div class="cl-pick"><span class="cl-state" data-state></span></div>`}

      <div class="cl-stage" data-stage>
        <video class="cl-main" data-main autoplay playsinline></video>
        <!-- Sumber PiP: HANYA facecam lawan bicara. Sengaja elemen sendiri (bukan [data-main], yang
             bisa sedang menampilkan layar yang dibagikan). Dibisukan karena suaranya sudah
             diputar oleh elemen utama. Disembunyikan lewat opacity, bukan display:none, karena
             browser menolak PiP dari elemen yang tidak dirender. -->
        <video class="cl-pipsrc" data-pipsrc autoplay playsinline muted aria-hidden="true" tabindex="-1"></video>
        <!-- Hanya admin: wajah vokalis BESAR di sebelah kanan layar yang dibagikan. -->
        <video class="cl-side" data-side autoplay playsinline hidden></video>
        <div class="cl-ph" data-ph><p data-ph-t></p><p class="note" data-ph-s></p></div>
        <span class="cl-badge" data-badge hidden>Preview</span>
        <button class="cl-unblock" data-unblock hidden>Tap to hear the call again</button>
        <!-- Urutan DOM = urutan di layar. Wajah lawan bicara di KIRI, wajah sendiri di kanan,
             sesuai permintaan: "di thumbnail bawah ada Facecam dia, di sebelah kirinya Facecamku". -->
        <div class="cl-thumbs" data-thumbs>
          <video class="cl-thumb" data-peerthumb autoplay playsinline hidden></video>
          <video class="cl-thumb" data-selfthumb autoplay playsinline muted hidden></video>
        </div>
      </div>

      ${isHost ? `
      <!-- Slot A/B: dua sumber suara yang disiapkan di depan, lalu DIPINDAH, bukan dicampur.
           Pencampuran dikerjakan Jeffry di Studio One (mic dinamis masuk ke track, keluar lewat
           loopback), jadi aplikasi ini tidak perlu punya pencampur sendiri. -->
      <div class="cl-ab" data-ab>
        <div class="cl-abrow">
          <button class="cl-abtab on" data-abtab="A">A</button>
          <select data-abdev="A"></select>
          <label class="cl-abmus"><input type="checkbox" data-abmusic="A"> music</label>
        </div>
        <div class="cl-abrow">
          <button class="cl-abtab" data-abtab="B">B</button>
          <select data-abdev="B"></select>
          <label class="cl-abmus"><input type="checkbox" data-abmusic="B" checked> music</label>
        </div>
        <div class="cl-abrow" data-outrow hidden>
          <span class="cl-ablbl">Out</span>
          <select data-out></select>
        </div>
        <div class="cl-abrow cl-volrow">
          <span class="cl-ablbl">Voice</span>
          <input type="range" min="1" max="4" step="0.25" data-vol aria-label="Vocalist volume">
          <span class="cl-volv" data-volv></span>
        </div>
        <p class="note" data-abnote></p>
        <p class="note cl-outnote" data-outnote hidden></p>
        <!-- Hanya tampil selama panggilan: membuka pemilih perangkat A/B dan Out TANPA menutup panggilan. -->
        <button class="cl-abtab cl-abgear" data-abedit type="button" aria-label="Choose input sources" aria-expanded="false">${I.sliders}</button>
      </div>` : ''}

      <div class="cl-meter" data-meterbox>
        <span class="cl-mlabel">Input</span>
        <canvas class="cl-mcanvas" data-meter width="320" height="10"></canvas>
        <span class="cl-mdb" data-mdb>—</span>
      </div>

      <p class="cl-err" data-err hidden></p>
      <p class="cl-camwarn" data-camwarn hidden></p>
      <p class="cl-camwarn" data-sharenote hidden></p>

      <div class="cl-bar">
        <button class="cl-go" data-go></button>
        <span class="grow"></span>
        <button class="st-btn" data-mic hidden aria-label="Mute microphone"></button>
        <button class="st-btn" data-cam hidden aria-label="Turn camera off"></button>
        <button class="st-btn" data-flip hidden aria-label="Switch camera"></button>
        ${isHost ? '<button class="st-btn" data-share hidden aria-label="Share screen"></button>' : ''}
        <button class="st-btn" data-pip hidden aria-label="Picture in picture"></button>
        <button class="st-btn st-end" data-end hidden aria-label="Hang up"></button>
      </div>
      ${isHost ? '<p class="note" data-hint></p>' : ''}
      <div class="cl-alerts" data-alerts aria-live="polite"></div>
    </div>`;

  const q = (sel) => mount.querySelector(sel);
  // Vokalis tidak punya mikrofon yang menyala sebelum menelepon, jadi meter masukan tidak ada gunanya.
  if (!isHost) q('[data-meterbox]').hidden = true;

  // Notifikasi panggilan. Semuanya dimuat terpisah dan gagal dengan tenang: notifikasi adalah
  // tambahan, jadi masalah di sini tidak boleh mengganggu panggilannya sendiri.
  let alerts = null;
  let peerHere = false;   // lawan bicara sedang ada di ruang (halaman Meeting-nya terbuka)
  let lastRingAt = 0;
  if (!isTest) import('/js/core/callalerts.js')
    .then((m) => {
      alerts = m.mountAlerts({ el: q('[data-alerts]'), role, token, onError });
      if (visible) alerts.refresh();
    })
    .catch((e) => console.warn('[FC:call-alerts]', e));

  /** Bunyikan HP lawan bicara lewat push — hanya kalau dia belum ada di ruang. Kalau halaman
   *  Meeting-nya sudah terbuka, dia sudah melihat tombol Answer sendiri. */
  function ringPeer() {
    if (isTest || peerHere) return;
    const now = Date.now();
    if (now - lastRingAt < 15000) return;      // tombol Call ditekan berulang tidak membanjiri HP orang
    lastRingAt = now;
    const vocalistId = isHost ? (q('#clVoc')?.value || '') : '';
    import('/js/core/push.js')
      .then((p) => p.ring({ role: isHost ? 'host' : 'guest', token, vocalistId }))
      .catch((e) => console.warn('[FC:ring]', e));
  }

  // ---------------------------------------------------------------- nada dering & nada sambung
  // Dibuat dengan WebAudio, tanpa file suara. Masuk ('ringing'): "triiing-triiing" seperti telepon,
  // diulang tiap 3 detik, plus getar di Android. Keluar ('calling'): nada sambung 425 Hz, 1 detik
  // bunyi tiap 5 detik (nada sambung telepon Indonesia). Berhenti sendiri setelah 60 detik.
  // Browser hanya mengizinkan suara setelah halaman pernah disentuh; mesin suaranya dibuat saat
  // mulai berdering dan ditutup lagi sesudahnya.
  let toneCtx = null, toneTimer = 0, toneKind = '', toneT0 = 0, reRingTimer = 0, reRings = 0;
  function toneAudio() {
    try {
      if (!toneCtx) toneCtx = new (window.AudioContext || window.webkitAudioContext)();
      if (toneCtx.state === 'suspended') toneCtx.resume().catch(() => {});
      return toneCtx;
    } catch (_) { return null; }
  }
  function beep(c, freqs, t0, dur, vol) {
    const g = c.createGain();
    g.gain.setValueAtTime(0, t0);
    g.gain.linearRampToValueAtTime(vol, t0 + 0.02);
    g.gain.setValueAtTime(vol, t0 + dur - 0.04);
    g.gain.linearRampToValueAtTime(0, t0 + dur);
    g.connect(c.destination);
    for (const f of freqs) {
      const o = c.createOscillator();
      o.type = 'sine'; o.frequency.value = f; o.connect(g);
      o.start(t0); o.stop(t0 + dur + 0.02);
    }
  }
  function tonePattern(kind) {
    const c = toneAudio();
    if (kind === 'in') { try { navigator.vibrate?.([400, 200, 400]); } catch (_) {} }
    if (!c) return;
    const t = c.currentTime + 0.05;
    if (kind === 'in') { beep(c, [440, 480], t, 0.4, 0.22); beep(c, [440, 480], t + 0.6, 0.4, 0.22); }
    else beep(c, [425], t, 1.0, 0.1);
  }
  function syncTone() {
    const want = state === 'ringing' ? 'in' : state === 'calling' ? 'out' : '';
    if (want === toneKind) return;
    clearInterval(toneTimer); toneTimer = 0; toneKind = want;
    // Mesin suara nada dering hanya hidup selama berdering. Kalau dibiarkan menganggur, di iPhone
    // ia berebut sesi audio dengan pemutar lagu setelah aplikasi ditinggalkan dan dibuka lagi.
    if (!want && toneCtx) { try { toneCtx.close(); } catch (_) {} toneCtx = null; }
    try { navigator.vibrate?.(0); } catch (_) {}
    // Penelepon: HP lawan bicara yang belum membuka Meeting dibunyikan lagi tiap 16 detik
    // (maks. 3 kali), supaya notifikasinya terasa seperti dering, bukan satu bunyi pendek.
    clearInterval(reRingTimer); reRingTimer = 0; reRings = 0;
    if (want === 'out') reRingTimer = setInterval(() => {
      if (state !== 'calling' || peerHere || ++reRings > 3) { clearInterval(reRingTimer); reRingTimer = 0; return; }
      lastRingAt = 0; ringPeer();
    }, 16000);
    if (!want) return;
    toneT0 = Date.now();
    tonePattern(want);
    toneTimer = setInterval(() => {
      if (Date.now() - toneT0 > 60000) { clearInterval(toneTimer); toneTimer = 0; try { navigator.vibrate?.(0); } catch (_) {} return; }
      tonePattern(want);
    }, want === 'in' ? 3000 : 5000);
  }

  /** Panggilan sudah dijawab atau berakhir: notifikasi dering yang masih menempel tidak berguna lagi. */
  const clearRinging = () => import('/js/core/push.js').then((p) => p.clearRinging()).catch(() => {});
  // Meter hanya untuk admin. Di vokalis (sering iPhone) AudioContext tambahan pada mikrofon yang sedang
  // dipakai panggilan bisa memindahkan suara ke speaker telinga atau mengganggu sesi audio.
  meter = isHost ? createMeter(mount.querySelector('[data-meter]')) : null;
  const inCall = () => ['asking', 'calling', 'ringing', 'connecting', 'live'].includes(state);

  function paint() {
    q('[data-state]').textContent = (TEXT[state] || state) + (inCall() && diag ? ' · ' + diag : '');
    syncTone();

    // Saat tersambung, videonya memenuhi layar dan tombolnya melayang di atasnya —
    // seperti FaceTime. Di luar panggilan panel kembali menjadi kotak biasa di halaman.
    const full = state === 'live';
    q('.cl-wrap').classList.toggle('live', full);
    // Pemilih audio (meter masukan; slot A/B beserta pemilih perangkatnya di admin) hanya untuk
    // PERSIAPAN. Begitu panggilan dimulai (memanggil, menyambung, tersambung) semuanya
    // disembunyikan; di admin tinggal tombol A dan B untuk berpindah sumber.
    q('.cl-wrap').classList.toggle('incall', ['calling', 'connecting', 'live'].includes(state));
    if (!inCall()) { abOpen = false; camWasOn = false; }
    q('.cl-wrap').classList.toggle('ab-open', abOpen);
    const gear = q('[data-abedit]'); if (gear) gear.setAttribute('aria-expanded', String(abOpen));
    document.body.classList.toggle('cl-live', full && !away);
    q('.cl-wrap').classList.toggle('rear', voice?.facing === 'environment');

    const err = q('[data-err]');
    err.hidden = !lastError;
    if (lastError) err.textContent = lastError;

    syncBackGuard();
    syncMicWatch();
    paintVol();
    const sn = q('[data-sharenote]');
    if (sn) { sn.hidden = !shareNote; sn.textContent = shareNote; }
    const warn = q('[data-camwarn]');
    warn.hidden = !camProblem;
    if (!warn.hidden) warn.textContent = CAM_MSG[camProblem] || CAM_MSG.failed;

    const go = q('[data-go]');
    if (state === 'ringing') { go.innerHTML = I.call + '<span>Answer</span>'; go.className = 'cl-go ring'; go.hidden = false; }
    else if (!inCall()) { go.innerHTML = I.call + '<span>Call</span>'; go.className = 'cl-go'; go.hidden = false; }
    else { go.hidden = true; }

    for (const [sel, show] of [['[data-mic]', inCall()], ['[data-cam]', inCall()], ['[data-end]', inCall()]]) {
      const el = q(sel); if (el) el.hidden = !show;
    }
    const flip = q('[data-flip]');
    flip.hidden = !(inCall() && camOn && multiCam);
    flip.innerHTML = I.flip;
    q('[data-unblock]').hidden = !(soundBlocked && inCall());
    const busyNow = inCall();
    if (busyNow !== lastBusy) { lastBusy = busyNow; try { onBusyChange?.(busyNow); } catch (_) {} }
    const sh = q('[data-share]');
    // Berbagi layar boleh disiapkan SEBELUM menelepon, jadi tombolnya tidak menunggu panggilan.
    if (sh) sh.hidden = false;
    const pip = q('[data-pip]');
    if (pip) { pip.hidden = state !== 'live' || !document.pictureInPictureEnabled; pip.innerHTML = I.pip; }

    q('[data-mic]').innerHTML = voice?.muted ? I.micOff : I.mic;
    q('[data-mic]').classList.toggle('off', !!voice?.muted);
    q('[data-cam]').innerHTML = camOn ? I.cam : I.camOff;
    q('[data-cam]').classList.toggle('off', !camOn);
    if (sh) { sh.innerHTML = shareOn ? I.shareOff : I.share; sh.classList.toggle('on', shareOn); }
    q('[data-end]').innerHTML = I.end;

    const live = state === 'live';
    // Kalau pratinjau sudah tampil, tulisan di tengah hanya mengganggu.
    q('[data-ph]').hidden = live || !!(preview && preview.getVideoTracks().length && !inCall());
    if (!live) {
      q('[data-ph-t]').textContent =
        state === 'ringing' ? 'Someone is calling' :
        state === 'calling' ? 'Ringing the other side…' :
        state === 'asking' ? 'Allow the microphone and camera' :
        state === 'connecting' ? 'Connecting…' :
        state === 'failed' ? 'Could not connect' : 'Not in a call';
      q('[data-ph-s]').textContent =
        state === 'failed' ? (stuckNote
          ? 'The other side never answered. If you are testing both ends on one phone, it cannot work: a background Safari tab is frozen by iOS and cannot answer. Use two devices.'
          : failText(failInfo))
        : state === 'connecting' || state === 'asking' || state === 'calling' ? ''
        : isHost ? 'Pick a vocalist, then press Call.' : 'Press Call to reach the studio.';
    }
    layout();
    syncMeter();
    const badge = q('[data-badge]');
    if (badge) {
      const showing = state !== 'live' && (voice?.screenStream || (preview && preview.getVideoTracks().length));
      badge.hidden = !showing;
      badge.textContent = voice?.screenStream ? 'Screen ready' : 'Preview';
    }
  }

  /** Pasang sebuah stream ke sebuah bingkai video.
   *
   *  Aturan pentingnya: stream MILIK KITA SENDIRI selalu dibisukan. Memutarnya kembali ke
   *  speaker sendiri adalah monitoring, dan monitoring itulah yang melolong — bukan panggilannya.
   *  Tanpa ini, pratinjau sebelum menelepon memutar mikrofon sendiri ke speaker sendiri.
   *  Dengan ini, Jeffry bisa tetap memakai speaker: yang terdengar hanya suara dari sana. */
  /** Meter selalu membaca stream yang SEDANG DIKIRIM — saat bicara itu stream panggilan,
   *  sebelum menelepon itu pratinjau. Kalau yang dibaca stream lain, meternya berbohong. */
  function syncMeter() {
    if (!meter) return;
    const live = voice?.localStream || preview || null;
    meter.attach(live);
    if (!meterTick) {
      meterTick = setInterval(() => {
        const c = q('[data-meter]');
        const out = q('[data-mdb]');
        if (!c || !out) return;
        const db = c.dataset.db;
        const silent = c.dataset.silent === '1';
        out.textContent = db === undefined ? '—' : (db === 'floor' ? '< −60' : db + ' dB');
        out.classList.toggle('quiet', silent);
        q('[data-meterbox]')?.classList.toggle('nosig', silent);
      }, 120);
    }
  }

  /** Kenapa sambungan gagal, dengan bukti: apakah relay (TURN) tersedia, dan jalur apa saja yang
   *  ditemukan tiap sisi. Tanpa relay, panggilan lewat data seluler hampir selalu gagal. */
  function failText(inf) {
    const kinds = (o) => Object.keys(o || {}).join('+') || 'none';
    const relay = inf?.relay ? 'relay OK' : 'NO relay (' + (inf?.reason || 'unknown') + ')';
    const tip = inf?.relay
      ? 'The network blocked the call. Press Call again, or switch one side between Wi-Fi and mobile data.'
      : 'The relay server (TURN) was not available, so calls over mobile data usually fail. Use Wi-Fi on both sides, and check the TURN keys in Cloudflare Pages.';
    return tip + ' [' + relay + ' · this side: ' + kinds(inf?.cands) + ' · other side: ' + kinds(inf?.rcands) + ']';
  }

  // Selama jendela PiP kita terbuka, SUARA lawan bicara diputar oleh jendela PiP itu (HP tidak
  // menjeda pemutar yang sedang di PiP), sedangkan pemutar di halaman dibisukan agar tidak dobel.
  let pipAudio = false;
  const put = (sel, stream) => {
    const el = q(sel);
    if (!el) return;
    if (el.srcObject !== (stream || null)) el.srcObject = stream || null;
    const mine = !!stream && (stream === preview || stream === voice?.localStream || stream === voice?.screenStream);
    el.muted = mine || (!!btrack && !!stream && stream === peerCam) || pipAudio;
    el.hidden = !stream;
  };

  /** Siapa tampil di mana. Dua peran, dua susunan yang memang berbeda:
   *
   *  ADMIN  — yang ingin dilihat Jeffry adalah WAJAH vokalis, besar. Saat dia membagikan DAW,
   *           layarnya mengambil alih bagian utama dan wajah vokalis pindah ke kanan, tetap
   *           besar, bukan mengecil jadi thumbnail.
   *  VOKALIS— yang penting baginya adalah LAYAR DAW, jadi itu yang memenuhi bagian utama.
   *           Dua wajah turun ke bawah: wajah Jeffry di kiri, wajahnya sendiri di kanan.
   */
  function boostOff() {
    try { bctx?.close(); } catch (_) {}
    bctx = null; bgain = null; btrack = null;
  }
  /** Pasang/perbarui penguat untuk track suara vokalis yang sedang aktif. */
  function syncBoost() {
    const t = (isHost && state === 'live' && boost > 1 && peerCam?.getAudioTracks()[0]) || null;
    if (t && t === btrack) { if (bgain) bgain.gain.value = boost; return; }
    boostOff();
    if (!t || typeof AudioContext === 'undefined') return;
    try {
      bctx = new AudioContext({ latencyHint: 'interactive' });
      if (sinkId && bctx.setSinkId) bctx.setSinkId(sinkId).catch(() => {});
      const src = bctx.createMediaStreamSource(new MediaStream([t]));
      bgain = bctx.createGain();
      bgain.gain.value = boost;
      // Limiter: suara yang dikeraskan tidak boleh pecah saat vokalis tertawa atau bernyanyi keras.
      const lim = bctx.createDynamicsCompressor();
      lim.threshold.value = -3; lim.knee.value = 0; lim.ratio.value = 20;
      lim.attack.value = 0.003; lim.release.value = 0.15;
      src.connect(bgain).connect(lim).connect(bctx.destination);
      bctx.resume?.().catch(() => {});
      btrack = t;
    } catch (_) { boostOff(); }
  }
  function paintVol() {
    const r = q('[data-vol]'), v = q('[data-volv]');
    if (r && document.activeElement !== r) r.value = String(boost);
    if (v) v.textContent = Math.round(boost * 100) + '%';
  }

  function layout() {
    const live = state === 'live';
    syncBoost();
    feedPip();
    const mine = voice?.localStream || null;        // kamera + mikrofon kita
    const myScreen = voice?.screenStream || null;

    if (!live) {
      // Sebelum tersambung, yang ditampilkan BESAR adalah kamera kita sendiri — gunanya
      // memang untuk memastikan kameranya jalan sebelum menelepon.
      const own = (inCall() ? mine : preview) || null;
      const ownCam = own && own.getVideoTracks().length ? own : null;
      // Kalau layar sudah disiapkan sebelum menelepon, ITU yang ditampilkan besar: yang perlu
      // dipastikan adalah apa yang nanti terkirim, bukan wajah sendiri.
      put('[data-main]', myScreen || ownCam);
      put('[data-side]', null);
      put('[data-peerthumb]', null);
      put('[data-selfthumb]', myScreen ? ownCam : null);
      q('[data-main]').classList.toggle('mirror', !myScreen && !!ownCam);
      q('[data-stage]').classList.remove('with-side', 'two-thumbs', 'split');
      return;
    }
    q('[data-main]').classList.remove('mirror');

    if (isHost) {
      const sharing = !!myScreen;
      // Tanpa berbagi layar, bingkainya DIBAGI DUA: wajah vokalis dan wajah Jeffry sama besar,
      // bukan satu wajah penuh dengan thumbnail kecil. Saat berbagi layar susunan lama dipakai:
      // layar di tengah, wajah vokalis besar di kanan, wajah sendiri thumbnail.
      const split = !sharing && !!peerCam && camOn && !!mine;
      put('[data-main]', sharing ? myScreen : peerCam);
      put('[data-side]', sharing ? peerCam : split ? mine : null);
      put('[data-peerthumb]', null);
      put('[data-selfthumb]', !split && camOn ? mine : null);
      q('[data-side]').classList.toggle('mirror', split);   // wajah sendiri dicerminkan, wajah orang lain tidak
      q('[data-stage]').classList.toggle('with-side', sharing && !!peerCam);
      q('[data-stage]').classList.toggle('split', split);
      q('[data-stage]').classList.remove('two-thumbs');
    } else {
      const theirScreen = peerScreen;
      put('[data-main]', theirScreen || peerCam);
      put('[data-side]', null);
      // Wajah Jeffry turun jadi thumbnail HANYA kalau layarnya sedang mengambil bagian utama.
      put('[data-peerthumb]', theirScreen ? peerCam : null);
      put('[data-selfthumb]', camOn ? mine : null);
      q('[data-stage]').classList.remove('with-side', 'split');
      q('[data-stage]').classList.toggle('two-thumbs', !!(theirScreen && peerCam));
    }
  }

  /** Daftar perangkat masukan baru punya NAMA setelah izin mikrofon diberikan — sebelum itu
   *  browser sengaja menyembunyikannya. Jadi daftar ini diisi ulang setelah pratinjau hidup. */
  async function fillDevices() {
    if (!isHost || !navigator.mediaDevices?.enumerateDevices) return;
    let list = [];
    try { list = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput'); }
    catch (_) { return; }
    for (const k of ['A', 'B']) {
      const sel = q(`[data-abdev="${k}"]`);
      if (!sel) continue;
      const keep = slots[k].dev || sel.value;
      sel.innerHTML = '<option value="">Default input</option>' + list.map((d, i) =>
        `<option value="${d.deviceId}">${(d.label || 'Input ' + (i + 1)).replace(/[<>]/g, '')}</option>`).join('');
      if (keep && [...sel.options].some((o) => o.value === keep)) sel.value = keep;
      slots[k].dev = sel.value;
    }
    paintAb();
  }

  function paintAb() {
    if (!isHost) return;
    for (const k of ['A', 'B']) {
      q(`[data-abtab="${k}"]`)?.classList.toggle('on', activeSlot === k);
      const cb = q(`[data-abmusic="${k}"]`);
      if (cb) cb.checked = slots[k].music;
    }
    const n = q('[data-abnote]');
    if (n) n.textContent = slots[activeSlot].music
      ? 'Slot ' + activeSlot + ': music mode — echo cancellation, noise suppression and auto-gain off, stereo requested. Your own sound is never played back here, so speakers are fine if this input is a loopback. If it is a real microphone in the same room as your speakers, wear headphones.'
      : 'Slot ' + activeSlot + ': voice mode — echo cancellation on. Good for talking, wrong for music.';
  }

  /** Kamera dinyalakan begitu halaman Call dibuka, bukan menunggu tombol Call ditekan —
   *  supaya bisa dicek dulu apakah kameranya memang jalan. Stream ini nanti DIPAKAI ULANG
   *  oleh panggilan; meminta izin dua kali membuat browser mematikan pratinjau yang sedang
   *  tampil, dan di iOS bisa gagal sama sekali. */
  let previewing = null;    // permintaan getUserMedia yang sedang berjalan (hanya satu pada satu waktu)
  function startPreview() {
    // show() memanggil ini dua kali; tanpa penjaga ini dua stream dibuat dan yang pertama
    // tidak pernah dimatikan — lampu kamera tetap menyala setelah pindah tab.
    if (preview || inCall()) return Promise.resolve();
    if (!previewing) previewing = openPreview().finally(() => { previewing = null; });
    return previewing;
  }
  async function openPreview() {
    try {
      preview = await navigator.mediaDevices.getUserMedia({
        // Vokalis: pratinjau HANYA kamera. Mikrofonnya baru dinyalakan saat Call / Answer ditekan
        // (micForCall) dan dilepas lagi saat panggilan berakhir. Admin: mikrofon + kamera selalu
        // hidup selama di Meeting.
        audio: isHost ? { echoCancellation: true, noiseSuppression: true, autoGainControl: true } : false,
        video: { ...camSize(), facingMode: { ideal: 'user' } },
      });
      camProblem = null;
    } catch (e) {
      // Tanpa kamera pun halaman tetap berguna: panggilan masih bisa dimulai dengan suara.
      const n = e?.name || '';
      camProblem = n === 'NotAllowedError' ? 'blocked'
        : n === 'NotFoundError' ? 'nocam'
        : n === 'NotReadableError' ? 'busy' : 'failed';
      try {
        preview = isHost ? await navigator.mediaDevices.getUserMedia({ audio: true, video: false }) : null;
      } catch (_) { preview = null; }
    }
    // Tab Meeting sudah ditinggalkan selagi izin diproses, ATAU panggilan sudah dimulai dengan stream
    // sendiri: lepaskan lagi. Kamera kedua yang hidup bersamaan membuat kamera panggilan dibisukan di HP.
    if (!visible || ['asking', 'calling', 'connecting', 'live'].includes(state)) {
      try { for (const t of preview?.getTracks() || []) t.stop(); } catch (_) {}
      preview = null;
      return;
    }
    paint();
    // Pratinjau yang baru dibuat selalu memakai mikrofon bawaan. Kalau slot aktif menunjuk
    // perangkat lain — misalnya setelah panggilan selesai — pasang lagi sekarang.
    previewSlot = '|false';
    await fillDevices();
    await fillOutputs();
    await applySlotToPreview();
  }

  /** Vokalis: mikrofon dinyalakan HANYA saat Call / Answer ditekan (tindakan orang, jadi izinnya
   *  sah diminta), lalu dipasang ke stream pratinjau (kamera) yang dipakai panggilan. Berakhirnya
   *  panggilan menghentikan semua track-nya, jadi mikrofon mati lagi sendiri. */
  async function micForCall() {
    if (isHost) return true;
    // Pratinjau kamera dilepas dulu, lalu panggilan meminta mikrofon + kamera dalam SATU permintaan
    // (voice.call tanpa stream). Menambah mikrofon ke stream kamera yang sudah hidup lewat permintaan
    // kedua bisa membisukan salah satunya di iPhone.
    try { for (const t of preview?.getTracks() || []) t.stop(); } catch (_) {}
    preview = null;
    return true;
  }

  /** Paksa suara panggilan keluar ke perangkat yang dipilih.
   *
   *  setSinkId berlaku per elemen dan menang atas setelan per-aplikasi di Windows, jadi
   *  halaman ini tidak akan pernah menumpahkan suara ke loopback meskipun setelan sistem
   *  berubah. Yang diatur hanya suara HALAMAN INI — tab lain tetap ikut setelan Windows. */
  async function applySink() {
    if (!canSink) return;
    try { if (bctx?.setSinkId) await bctx.setSinkId(sinkId); } catch (_) {}
    for (const s of ['[data-main]', '[data-side]', '[data-peerthumb]']) {
      const el = q(s);
      if (!el || el.dataset.sink === (sinkId || 'default')) continue;
      try { await el.setSinkId(sinkId); el.dataset.sink = sinkId || 'default'; }
      catch (_) { sinkNote = 'Tidak bisa memindahkan keluaran ke perangkat itu.'; }
    }
  }

  function paintOut() {
    const n = q('[data-outnote]');
    if (!n) return;
    n.textContent = sinkNote;
    n.hidden = !sinkNote;
  }

  /** Daftar perangkat keluaran. Yang loopback ditampilkan tapi DIKUNCI — dengan alasannya,
   *  supaya jelas kenapa tidak bisa dipilih, bukan sekadar hilang tanpa penjelasan. */
  async function fillOutputs() {
    const row = q('[data-outrow]');
    if (!isHost || !row) return;
    if (!canSink || !navigator.mediaDevices?.enumerateDevices) { row.hidden = true; return; }
    let list = [];
    try { list = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audiooutput'); }
    catch (_) { return; }
    if (!list.length) { row.hidden = true; return; }
    row.hidden = false;
    const sel = q('[data-out]');
    sel.innerHTML = list.map((d, i) => {
      const lab = (d.label || 'Output ' + (i + 1)).replace(/[<>]/g, '');
      const bad = isLoopback(lab);
      return `<option value="${d.deviceId}"${bad ? ' disabled' : ''}>${lab}${bad ? ' — blocked: this is your input' : ''}</option>`;
    }).join('');

    let saved = '';
    try { saved = localStorage.getItem(OUT_KEY) || ''; } catch (_) {}
    const byId = (id) => list.find((d) => d.deviceId === id);
    const firstSafe = list.find((d) => !isLoopback(d.label) && d.deviceId !== 'default') || list.find((d) => !isLoopback(d.label));

    sinkNote = '';
    if (saved && byId(saved) && !isLoopback(byId(saved).label)) {
      sinkId = saved;
    } else {
      // Bawaan sistem. Kalau ITU yang loopback, dipindahkan sendiri — tapi dikatakan,
      // bukan diam-diam: keluaran yang pindah tanpa penjelasan lebih membingungkan
      // daripada feedback-nya sendiri.
      const def = byId('default') || list[0];
      if (def && isLoopback(def.label) && firstSafe) {
        sinkId = firstSafe.deviceId;
        sinkNote = 'Output moved to ' + (firstSafe.label || 'another device')
          + ' — the system default is a loopback, which would send the vocalist her own voice back.';
      } else {
        sinkId = '';
      }
    }
    if (sinkId && byId(sinkId)) sel.value = sinkId;
    else if (byId('default')) sel.value = 'default';
    await applySink();
    paintOut();
  }

  /** Pasang slot aktif ke stream PRATINJAU, sebelum ada panggilan.
   *
   *  Dulu pemasangan sumber hanya terjadi setelah tersambung ('live'), jadi memilih Loopback
   *  sebelum menelepon tidak mengubah apa pun: yang hidup tetap mikrofon bawaan, dan meter
   *  dengan jujur mengukur perangkat yang SALAH. Gejalanya "no signal" padahal DAW sedang
   *  berbunyi. Pratinjau memang untuk memastikan sebelum menelepon, jadi di sinilah tempatnya.
   *
   *  Hanya track suaranya yang ditukar; track kamera tidak disentuh supaya pratinjau tidak
   *  berkedip dan izin kamera tidak diminta dua kali. */
  async function applySlotToPreview() {
    if (!isHost || inCall() || !preview) return;
    const { dev, music } = slots[activeSlot];
    const key = dev + '|' + music;
    if (previewSlot === key) return;
    const seq = ++previewSeq;
    try {
      const st = await navigator.mediaDevices.getUserMedia({ audio: audioFor(dev, music), video: false });
      const t = st.getAudioTracks()[0];
      // Pilihan bisa berubah lagi selagi izin diproses; yang menang harus yang TERAKHIR
      // dipilih, bukan yang terakhir selesai.
      if (!t || seq !== previewSeq || !preview || inCall()) { try { t?.stop(); } catch (_) {} return; }
      for (const old of preview.getAudioTracks()) { preview.removeTrack(old); try { old.stop(); } catch (_) {} }
      preview.addTrack(t);
      previewSlot = key;
      // meter.attach() berhenti kalau objek stream-nya sama, padahal yang berganti justru
      // ISInya. Tanpa dilepas dulu, meter terus menganalisis track lama yang sudah mati.
      meter?.detach();
      syncMeter();
    } catch (e) { onError?.(e); }
  }

  function stopMeter() {
    clearInterval(meterTick); meterTick = 0;
    meter?.detach();
    const out = q('[data-mdb]'); if (out) out.textContent = '—';
  }

  function stopPreview() {
    // Hanya dihentikan kalau BUKAN stream yang sedang dipakai panggilan.
    if (preview && preview !== voice?.localStream) {
      try { for (const t of preview.getTracks()) t.stop(); } catch (_) {}
    }
    preview = null;
  }

  /** Masuk ke ruang vokalis ini. Dipanggil saat panel dibuka, jauh SEBELUM tombol Call
   *  ditekan — kalau tidak, panggilan masuk tidak akan pernah terdengar. */
  async function enter(code) {
    if (joinedCode === code) return;
    leave();
    joinedCode = code;

    room = createRoom({
      code,
      role,
      onSignal: (ev, p) => voice?.handle(ev, p),
      onPeers: (list) => {
        const was = peerHere;
        peerHere = list.some((p) => p?.role && p.role !== role);
        // Lawan bicara BARU masuk ruang padahal kita sudah menekan Call: pesan panggilan tadi
        // tidak sampai karena dia belum ada di saluran. Kirim ulang supaya tombol Answer-nya muncul.
        // Inilah yang membuat ketukan pada notifikasi langsung berujung ke tombol Answer.
        if (peerHere && !was) voice?.reRing?.();
      },
      onError: (e) => onError?.(e),
    });
    await room.join();

    voice = createVoice({
      session: room,
      role,
      onState: (s, inf) => {
        state = s;
        if (typeof inf?.screen === 'boolean') shareOn = inf.screen;
        if (s === 'live' || s === 'connecting') camOn = !!inf?.video;
        if (inf && 'cam' in inf) {
          // Jangan hapus temuan pratinjau hanya karena panggilan memakai ulang stream yang
          // sama: kalau memang tidak ada track video, masalahnya masih ada.
          const gotVideo = voice?.localStream?.getVideoTracks?.().length > 0;
          camProblem = inf.cam || (gotVideo ? null : camProblem);
        }
        // Dulu ini jalan SETIAP kali status 'live' dilaporkan — termasuk dari setAudioSource sendiri —
        // sehingga kalau pratinjau bukan stream panggilan (mis. panggilan kedua setelah vokalis lain),
        // mikrofon diminta ulang tanpa henti dan suara/gambar ke vokalis tidak pernah stabil.
        if (s === 'idle' || s === 'failed') slotApplied = false;
        if (s === 'live' && isHost && !slotApplied && (slots[activeSlot].dev || slots[activeSlot].music)) {
          slotApplied = true;
          // Pratinjau sudah memakai sumber yang dipilih, dan panggilan memakai ULANG stream
          // itu. Jadi kalau keduanya sama, tidak ada yang perlu diganti — meminta
          // getUserMedia lagi di sini hanya membuat suara tersendat di detik pertama.
          const same = voice.localStream && voice.localStream === preview
            && previewSlot === slots[activeSlot].dev + '|' + slots[activeSlot].music;
          if (!same) voice.setAudioSource(slots[activeSlot].dev, slots[activeSlot].music);
        }
        if (s === 'connecting' || s === 'live') clearRinging();
        if (s === 'idle' || s === 'failed') {
          const alive = !!preview && preview.getTracks().length > 0
            && preview.getTracks().every((t) => t.readyState === 'live')
            && (isHost || !preview.getAudioTracks().length);   // vokalis: mikrofon tidak boleh tertinggal hidup
          if (!alive) {
            try { for (const t of preview?.getTracks() || []) t.stop(); } catch (_) {}
            preview = null;
            if (visible && !away) startPreview();
          }
        }
        if (s !== 'live') stopPip();
        armAutoPip();
        if (s === 'failed') { stuckNote = inf?.note === 'stuck'; failInfo = { ...(inf || {}) }; }
        if (s !== 'failed' && s !== 'idle') stuckNote = false;
        paint();
      },
      onRemote: (cam, screen) => { peerCam = cam || null; peerScreen = screen || null; paint(); },
      onError: (e) => onError?.(e),
    });
    paint();
  }

  function leave() {
    try { voice?.hangUp(); } catch (_) {}
    try { voice?.stop(); } catch (_) {}   // termasuk menghentikan layar yang sedang disiapkan
    try { room?.leave(); } catch (_) {}
    voice = null; room = null; joinedCode = null; state = 'idle'; shareOn = false; peerHere = false;
  }

  /** Pastikan kita sudah di dalam ruang. Dipanggil saat memilih vokalis DAN saat Call ditekan,
   *  supaya satu kegagalan membuka ruang tidak membuat tombol Call diam selamanya. */
  async function ensureRoom() {
    if (room) return true;
    try {
      const id = isHost && !isTest ? (q('#clVoc')?.value || '') : '';
      if (isHost && !isTest && !id) { lastError = 'Choose a vocalist first.'; paint(); return false; }
      const r = await roomFor(id || null);
      await enter(r.code);
      lastError = null;
      if (isHost) q('[data-hint]').textContent = isTest
        ? 'Test room open. Open /test?as=phone on your phone (signed in with this admin account) and answer there.'
        : `Room open for ${r.vocalist}. They see a Call button on their own page.`;
      paint();
      return true;
    } catch (e) {
      lastError = 'Could not open the room: ' + (e?.message || e) + ' — press Call to try again.';
      paint();
      onError?.(e);
      return false;
    }
  }

  async function roomFor(vocalistId) {
    if (isTest) {
      const r = await testRoom();
      if (!r?.code) throw new Error('no room');
      return r;
    }
    const { sb } = await import('/js/core/supabase.js');
    const { data, error } = await sb.rpc('call_room', { p_token: token, p_vocalist: vocalistId || null });
    if (error) throw error;
    const r = Array.isArray(data) ? data[0] : data;
    if (!r?.code) throw new Error('no room');
    return r;
  }

  // ------------------------------------------------------------------ tombol

  mount.addEventListener('click', async (e) => {
    try {
      if (e.target.closest('[data-go]')) {
        if (state === 'ringing') { if (!(await micForCall())) return; await voice.answer({ video: true, stream: preview }); return; }
        // Dulu di sini ada `if (!room) return` tanpa kabar apa pun: kalau ruangnya gagal
        // dibuka, tombol Call jadi mati total tanpa satu pun pesan. Sekarang dicoba lagi.
        if (!room && !(await ensureRoom())) return;
        lastError = null;
        camOn = true;
        if (!(await micForCall())) return;
        // Pratinjau yang sudah hidup dipakai langsung: tidak ada permintaan izin kedua.
        await voice.call({ video: true, stream: preview });
        ringPeer();            // lawan bicara belum membuka Meeting? bunyikan HP-nya
        return;
      }
      if (e.target.closest('[data-mic]')) { voice?.setMuted(!voice.muted); paint(); return; }
      if (e.target.closest('[data-flip]')) { await voice?.flipCamera(); paint(); return; }
      if (e.target.closest('[data-unblock]')) { await replay(true); return; }
      if (e.target.closest('[data-cam]')) {
        // Nilai baliknya yang dipercaya, bukan niat kita: kalau izinnya ditolak, setCamera
        // mengembalikan false dan tombolnya tidak boleh terlihat menyala.
        const want = !camOn;
        const got = await voice?.setCamera(want);
        camOn = !!got;
        if (got) camProblem = null;
        paint();
        return;
      }
      if (e.target.closest('[data-share]')) {
        // Sama seperti tombol Call: kalau ruangnya belum terbuka, buka dulu — jangan diam.
        if (!voice && !(await ensureRoom())) return;
        shareOn = await voice.setScreen(!shareOn);
        clearTimeout(shareNoteTimer);
        shareNote = shareOn && !voice.screenHasAudio
          ? 'Sharing without sound. To let the vocalist hear YouTube or Suno, stop sharing, share again, pick the Chrome tab and turn on “Also share tab audio”.'
          : '';
        if (shareNote) shareNoteTimer = setTimeout(() => { shareNote = ''; paint(); }, 12000);
        paint();
        return;
      }
      // Tombol Inputs: buka/tutup pemilih perangkat A/B selama panggilan (lihat CSS .ab-open).
      if (e.target.closest('[data-abedit]')) {
        abOpen = !abOpen;
        // Daftar perangkat diperbarui saat dibuka: kabel/antarmuka yang dicolok selama panggilan ikut muncul.
        if (abOpen) { await fillDevices(); fillOutputs().catch(() => {}); }
        paint();
        return;
      }
      const tab = e.target.closest('[data-abtab]');
      if (tab) {
        activeSlot = tab.dataset.abtab;
        paintAb();
        // Kalau sedang bicara, sumbernya ditukar saat itu juga tanpa memutus panggilan.
        if (voice && inCall()) await voice.setAudioSource(slots[activeSlot].dev, slots[activeSlot].music);
        else await applySlotToPreview();
        return;
      }
      // Tombol PIP ada di admin dan vokalis: jendela kecil lawan bicara saat pindah ke aplikasi lain.
      if (e.target.closest('[data-pip]')) { await enterPip(); return; }
      if (e.target.closest('[data-end]')) { voice?.hangUp(); shareOn = false; paint(); return; }
    } catch (err) { onError?.(err); }
  });

  if (isHost) {
    mount.addEventListener('input', (e) => {
      const r = e.target.closest('[data-vol]');
      if (!r) return;
      boost = Math.min(4, Math.max(1, parseFloat(r.value) || 1));
      try { localStorage.setItem(BOOST_KEY, String(boost)); } catch (_) {}
      if (bgain && boost > 1) bgain.gain.value = boost;
      else layout();      // dari/ke 100%: penguat dipasang atau dilepas, elemen dibunyikan lagi
      paintVol();
    });
  }

  if (isHost) {
    mount.addEventListener('change', async (e) => {
      const dev = e.target.closest('[data-abdev]');
      if (dev) {
        slots[dev.dataset.abdev].dev = dev.value;
        if (dev.dataset.abdev !== activeSlot) return;
        if (voice && inCall()) await voice.setAudioSource(slots[activeSlot].dev, slots[activeSlot].music);
        else await applySlotToPreview();
        return;
      }
      const out = e.target.closest('[data-out]');
      if (out) {
        sinkId = out.value === 'default' ? '' : out.value;
        try { localStorage.setItem(OUT_KEY, sinkId); } catch (_) {}
        sinkNote = '';
        await applySink();
        paintOut();
        return;
      }
      const mus = e.target.closest('[data-abmusic]');
      if (mus) {
        slots[mus.dataset.abmusic].music = mus.checked;
        paintAb();
        if (mus.dataset.abmusic !== activeSlot) return;
        if (voice && inCall()) await voice.setAudioSource(slots[activeSlot].dev, slots[activeSlot].music);
        else await applySlotToPreview();
      }
    });

    // Di halaman /test tidak ada pilihan vokalis.
    q('#clVoc')?.addEventListener('change', async () => {
      leave();                 // ganti vokalis = ganti ruang
      lastError = null;
      paint();
      if (q('#clVoc').value) await ensureRoom();
    });
  }

  /** Picture-in-picture, supaya wajah vokalis tetap terlihat saat Jeffry pindah ke DAW atau
   *  jendela lain. Yang tampil di jendela kecil itu HANYA facecam vokalis — bukan layar yang
   *  dibagikan dan bukan facecam Jeffry sendiri. Begitu Jeffry kembali ke aplikasi, jendela
   *  kecilnya ditutup dan semuanya (layar + kedua facecam) terlihat lagi di panelnya.
   *
   *  Browser hanya mengizinkan PiP dari tindakan orang. Dua jalannya: tombol PIP, dan (Chrome)
   *  Media Session `enterpictureinpicture` yang dipakai situs rapat video supaya PiP terbuka
   *  otomatis saat tab ditinggalkan. Percobaan lewat visibilitychange tetap ada sebagai cadangan. */
  const pipEl = () => q('[data-pipsrc]');
  function feedPip() {
    const v = pipEl();
    if (!v) return;
    const src = (state === 'live' && peerCam) || null;
    if (v.srcObject !== src) {
      v.srcObject = src;
      v.muted = !pipAudio;
      if (src) v.play?.().catch(() => {});
    }
  }
  function setPipAudio(on) {
    on = !!on && !btrack;            // penguat admin sudah memutar suaranya sendiri
    if (pipAudio === on) return;
    pipAudio = on;
    const pv = pipEl();
    if (pv) pv.muted = !on;
    for (const v of mount.querySelectorAll('video')) {
      if (v === pv || !v.srcObject) continue;
      if (on) v.muted = true;
    }
    if (!on) layout();               // kembali ke halaman: pemutar biasa memegang suaranya lagi
  }
  document.addEventListener('enterpictureinpicture', (e) => { if (e.target === pipEl()) setPipAudio(true); }, true);
  document.addEventListener('leavepictureinpicture', (e) => { if (e.target === pipEl()) { setPipAudio(false); replay(); } }, true);
  const inOurPip = () => !!document.pictureInPictureElement && document.pictureInPictureElement === pipEl();
  async function enterPip() {
    const v = pipEl();
    if (!v?.srcObject || !document.pictureInPictureEnabled || v.disablePictureInPicture) return false;
    try {
      if (document.pictureInPictureElement) { await document.exitPictureInPicture(); return false; }
      if (v.paused) await v.play().catch(() => {});
      await v.requestPictureInPicture();
      return true;
    } catch (_) { return false; }
  }
  async function stopPip() {
    if (!document.pictureInPictureElement) return;
    try { await document.exitPictureInPicture(); } catch (_) {}
  }
  function armAutoPip() {
    try {
      navigator.mediaSession?.setActionHandler('enterpictureinpicture', state === 'live' ? () => { enterPip(); } : null);
    } catch (_) { /* browser lama: tombol PIP tetap ada */ }
  }

  // Berlaku untuk admin DAN vokalis: ditinggalkan ke aplikasi lain (WhatsApp, YouTube) selagi
  // menelepon → wajah lawan bicara tetap tampil di jendela kecil, panggilan tidak putus.
  document.addEventListener('visibilitychange', () => {
    if (state !== 'live') return;
    if (document.hidden) { if (!document.pictureInPictureElement) enterPip(); }
    else if (inOurPip()) stopPip();
  });
  // Kembali ke jendela ini tanpa berganti tab (mis. dari DAW): tutup PiP juga.
  window.addEventListener('focus', () => { if (inOurPip() && !document.hidden) stopPip(); });

  // Salah pencet keluar tidak boleh mematikan panggilan. Tombol Back HP: satu entri riwayat
  // ditambahkan selama panggilan, jadi Back hanya memakai entri itu dan aplikasi tetap terbuka
  // (panggilan hanya berakhir lewat tombol tutup telepon). Menutup tab/jendela di desktop
  // diberi pertanyaan konfirmasi.
  let backGuard = false;
  function syncBackGuard() {
    if (inCall() && !backGuard) { try { history.pushState({ fcCall: 1 }, '', location.href); backGuard = true; } catch (_) {} }
    if (!inCall()) backGuard = false;
  }
  window.addEventListener('popstate', () => {
    if (!inCall() || !backGuard) return;
    try { history.pushState({ fcCall: 1 }, '', location.href); } catch (_) {}
    lastError = 'You are still in the call. Use the red button to hang up.';
    paint();
    setTimeout(() => { if (lastError && lastError.startsWith('You are still')) { lastError = null; paint(); } }, 3500);
  });
  window.addEventListener('beforeunload', (e) => {
    if (!inCall()) return;
    e.preventDefault(); e.returnValue = '';
  });

  // Antarmuka audio bisa dicolok atau dicabut selagi halaman terbuka. Tanpa ini, daftar
  // perangkat menunjukkan sesuatu yang sudah tidak ada lagi.
  if (isHost && navigator.mediaDevices && 'ondevicechange' in navigator.mediaDevices) {
    navigator.mediaDevices.addEventListener('devicechange', () => {
      fillDevices().catch(() => {});
      fillOutputs().catch(() => {});
    });
  }

  // Mikrofon dijaga selama panggilan: kalau mati atau terbisukan sistem, diminta ulang otomatis.
  let micTick = 0;
  // Data sambungan di samping status ("In a call · direct · ↓ audio 120 kB video 800 kB · ↑ ..."), supaya
  // kalau suara/gambar tidak sampai, terlihat apakah byte-nya memang tidak lewat, dan di arah mana.
  let diag = '', diagTick = 0;
  const kb = (n) => (n < 1024 ? '0' : Math.round(n / 1024)) + ' kB';
  async function pollDiag() {
    const qv = await voice?.quality?.().catch(() => null);
    if (!qv) return;
    diag = `${qv.conn || '…'} · ${qv.relay ? 'relay' : 'direct'} · ↓ audio ${kb(qv.inA)} video ${kb(qv.inV)} · ↑ audio ${kb(qv.outA)} video ${kb(qv.outV)}`;
    const el = q('[data-state]'); if (el && inCall()) el.textContent = (TEXT[state] || state) + ' · ' + diag;
  }  // Layar terkunci mematikan mikrofon di HP: selama panggilan layar dijaga tetap menyala (kalau didukung).
  let wake = null;
  async function holdScreen() {
    if (wake || document.hidden || !navigator.wakeLock) return;
    try { wake = await navigator.wakeLock.request('screen'); wake.addEventListener?.('release', () => { wake = null; }); } catch (_) { wake = null; }
  }
  function dropScreen() { try { wake?.release(); } catch (_) {} wake = null; }
  document.addEventListener('visibilitychange', () => { if (!document.hidden && state === 'live') holdScreen(); });
  // Ketukan apa pun membantu browser yang menahan konteks audio sampai ada tindakan orang.
  document.addEventListener('pointerdown', () => { if (state === 'live') voice?.ensureMic?.().catch(() => {}); }, { capture: true, passive: true });

  function syncMicWatch() {
    if (inCall() && !diagTick) diagTick = setInterval(() => { pollDiag(); }, 2000);
    else if (!inCall() && diagTick) { clearInterval(diagTick); diagTick = 0; diag = ''; }
    if (state === 'live') holdScreen(); else dropScreen();
    if (state === 'live' && !micTick) micTick = setInterval(() => { voice?.ensureMic?.().catch(() => {}); }, 1000);
    else if (state !== 'live' && micTick) { clearInterval(micTick); micTick = 0; }
  }

  // HP: begitu app ditinggalkan, kamera dimatikan (OS akan mematikannya juga) dan SUARA tetap
  // tersambung; kembali ke app, kamera menyala lagi sendiri. Di komputer kamera tidak disentuh.
  const mobileDevice = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent)
    || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
  let camWasOn = false;
  document.addEventListener('visibilitychange', async () => {
    if (!voice || state !== 'live' || !mobileDevice) return;
    try {
      if (document.hidden) {
        if (camOn && !camWasOn) { camWasOn = true; await voice.pauseCamera(); camOn = false; paint(); }
      } else if (camWasOn) {
        camWasOn = false;
        const got = await voice.resumeCamera();
        camOn = !!got; paint();
      }
    } catch (e) { onError?.(e); }
  });

  window.addEventListener('pagehide', () => { clearInterval(micTick); stopPip(); stopMeter(); meter?.close(); boostOff(); leave(); });

  /** Putar ulang semua video/suara di panel. Saat aplikasi ditinggalkan, HP menjeda pemutarnya
   *  dan tidak selalu memutarnya lagi sendiri — gejalanya: kembali ke aplikasi, gambar ada tapi
   *  suara lawan bicara hilang. srcObject dipasang ulang karena di iOS pemutar yang sempat
   *  diinterupsi kadang "hidup" tapi tetap bisu sampai sumbernya disambung lagi. */
  async function replay(byTap = false) {
    let blocked = false;
    try { await bctx?.resume(); } catch (_) {}
    for (const v of mount.querySelectorAll('video')) {
      const s = v.srcObject;
      if (!s) continue;
      if (!v.muted) { v.srcObject = null; v.srcObject = s; }
      try { await v.play(); } catch (_) { if (!v.muted) blocked = true; }
    }
    soundBlocked = blocked;
    paint();
  }

  /** Kembali dari aplikasi lain / layar utama. */
  async function resume() {
    if (document.hidden || !voice || !inCall()) return;
    await voice.revive?.();
    await voice.ensureMic?.();
    await replay();
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden) resume(); });
  window.addEventListener('pageshow', () => resume());

  async function checkCams() {
    try {
      const d = await navigator.mediaDevices?.enumerateDevices?.();
      multiCam = (d || []).filter((x) => x.kind === 'videoinput').length > 1;
    } catch (_) { multiCam = false; }
    paint();
  }
  navigator.mediaDevices?.addEventListener?.('devicechange', () => { checkCams(); });

  return {
    /** Panel ditampilkan. Vokalis langsung masuk ruangnya; admin menunggu pilihan. */
    async show() {
      visible = true;
      armAutoPip();
      startPreview();
      if (isHost && !isTest) {
        const list = vocalists?.() || [];
        const sel = q('#clVoc');
        const keep = sel.value;
        sel.innerHTML = '<option value="">Choose a vocalist…</option>'
          + list.map((v) => `<option value="${v.id}">${String(v.display_name).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;" }[c]))}</option>`).join('');
        if (keep) sel.value = keep;
      } else if (!room) {
        await ensureRoom();
      }
      paint();
      alerts?.refresh();     // status notifikasi di perangkat ini (menyala / belum / diblokir)
      clearRinging();        // dia sudah di Meeting: notifikasi dering yang menempel tidak perlu lagi
      startPreview();        // sengaja tidak di-await: panel tampil dulu, kamera menyusul
      checkCams();
    },
    /** Admin: dari notifikasi "Keket is calling" — pilih vokalisnya dan masuk ruangnya, sama seperti
     *  memilihnya sendiri di daftar. Tidak melakukan apa-apa kalau vokalisnya tidak ada di daftar. */
    async openVocalist(id) {
      if (!isHost || isTest || !id) return;
      const sel = q('#clVoc');
      if (!sel) return;
      if (sel.value !== id) {
        sel.value = id;
        if (sel.value !== id) return;
        leave();             // ganti vokalis = ganti ruang
        lastError = null;
        paint();
      }
      await ensureRoom();
    },
    /** Panel disembunyikan (tab lain dibuka). Lihat catatan di atas: semua perangkat dilepas. */
    hide() {
      visible = false;
      // Pratinjau yang berdiri sendiri (belum dipakai panggilan) dicatat dulu: onState('idle')
      // di bawah mengosongkan variabelnya, dan tanpa dicatat kameranya tidak akan pernah dimatikan.
      const loose = preview;
      // Pindah tab = keluar dari Meeting: panggilan ditutup (lawan bicara diberi tahu lewat
      // rtc-bye), layar yang dibagikan dihentikan, kamera dan mikrofon dilepas.
      try { if (inCall()) voice?.hangUp(); } catch (_) {}
      try { voice?.stop(); } catch (_) {}
      shareOn = false; camOn = true;
      stopPip();
      try { navigator.mediaSession?.setActionHandler('enterpictureinpicture', null); } catch (_) {}
      try { for (const t of loose?.getTracks() || []) t.stop(); } catch (_) {}
      stopPreview(); stopMeter();
      paint();
    },
    /** Admin pindah ke tab lain selagi menelepon: panggilan TIDAK ditutup. Tampilan layar
     *  penuhnya saja yang dilepas supaya halaman lain bisa dipakai. Kalau panggilannya
     *  berakhir selama itu, kamera tidak dinyalakan lagi untuk pratinjau (visible = false). */
    setAway(on) {
      away = !!on;
      if (away) visible = false;
      paint();
    },
    get away() { return away; },
    get busy() { return inCall(); },
    stop: leave,
  };
}
