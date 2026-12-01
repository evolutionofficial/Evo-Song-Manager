// Segmen CORE — panggilan suara (dan kamera, kalau dinyalakan) di dalam ruang menyimak.
//
// MUSIKNYA TIDAK PERNAH LEWAT SINI. Panggilan ini hanya membawa suara orang. Musik tetap
// diputar masing-masing dari R2 dan diselaraskan oleh listen.js. Itu sengaja: codec panggilan
// dibuat untuk suara bicara (mono, sempit, ada peredam bising), dan kalau musik ikut dikirim
// lewat jalur ini hasilnya akan lebih buruk daripada memutar sendiri.
//
// Pesan perundingannya menumpang saluran realtime yang sama dengan perintah musik, jadi tidak
// ada sambungan kedua yang bisa gagal sendiri.
//
// Dua sisi bisa menekan "panggil" hampir bersamaan, dan itu akan merusak perundingan kalau
// tidak diatur. Jadi dipakai pola yang sudah baku: satu sisi "tidak sopan" (admin — tawarannya
// selalu menang) dan satu sisi "sopan" (vokalis — mengalah dan mengulang). Tanpa ini, tabrakan
// bikin panggilan gagal dengan cara yang sangat sulit ditelusuri.
//
// Kalau panggilan gagal, MUSIKNYA HARUS TETAP JALAN. Itu syarat utama di sini: semua kesalahan
// ditangkap di dalam modul ini dan tidak pernah dibiarkan menjatuhkan sesi menyimak.

const IOS = typeof navigator !== 'undefined' && (/iP(hone|ad|od)/.test(navigator.userAgent)
  || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1));
const ANDROID = typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent);

const MIC = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };

/* Dua jenis sumber suara, dengan kebutuhan yang BERLAWANAN.
 *
 *   bicara : peredam gema, peredam bising, dan auto-gain menyala. Bagus untuk suara orang.
 *   musik  : ketiganya DIMATIKAN. Inilah seluruh alasan membangun panggilan ini sendiri
 *            dan tidak memakai Zoom: peredam bising menganggap bagian sunyi sebagai derau
 *            lalu memotongnya, auto-gain menaik-turunkan volume persis saat dinamika sedang
 *            dinilai, dan peredam gema meruntuhkan stereo jadi mono.
 *
 * Harga yang dibayar: tanpa peredam gema, speaker akan melolong. Rapat ini wajib headphone.
 */
/* Dipakai juga oleh panel: sebelum panggilan dimulai, pratinjau harus memakai perangkat
 * dan mode yang SAMA persis dengan yang nanti terkirim — kalau tidak, meter mengukur
 * perangkat lain dan pengecekan sebelum menelepon jadi tidak ada artinya. */
export const audioFor = (deviceId, music) => ({
  ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
  echoCancellation: !music,
  noiseSuppression: !music,
  autoGainControl: !music,
  ...(music ? { channelCount: { ideal: 2 }, sampleRate: { ideal: 48000 } } : {}),
});

/* Opus default-nya mono dan hemat, karena dirancang untuk suara bicara. Untuk musik, stereo
 * dan bitrate tinggi harus diminta lewat SDP — tidak ada API JavaScript untuk ini, jadi baris
 * fmtp-nya memang disunting langsung. Dilakukan di KEDUA sisi tawaran supaya berlaku dua arah. */
function opusForMusic(sdp) {
  const pt = (sdp.match(/a=rtpmap:(\d+) opus\/48000\/2/i) || [])[1];
  if (!pt) return sdp;
  // 128 kbps stereo, pilihan Jeffry. Jauh di atas panggilan suara biasa (16-32 kbps mono),
  // dan cukup untuk menilai editing; kalau kurang, angka inilah yang dinaikkan.
  const want = 'stereo=1;sprop-stereo=1;maxaveragebitrate=128000;maxplaybackrate=48000;useinbandfec=1';
  const re = new RegExp('a=fmtp:' + pt + ' ([^\\r\\n]*)');
  if (re.test(sdp)) {
    return sdp.replace(new RegExp(re.source, 'g'), (m, body) => {
      const keep = body.split(';').filter((x) => !/^(stereo|sprop-stereo|maxaveragebitrate|maxplaybackrate|useinbandfec)=/.test(x.trim()));
      return 'a=fmtp:' + pt + ' ' + [...keep, want].filter(Boolean).join(';');
    });
  }
  return sdp.replace(new RegExp('(a=rtpmap:' + pt + ' opus/48000/2[^\\r\\n]*)', 'g'), '$1\r\na=fmtp:' + pt + ' ' + want);
}

// Yang dikirim lewat saluran harus DATA BIASA, bukan objek browser yang hidup.
// RTCSessionDescription dan RTCIceCandidate tidak bisa disalin antar-konteks, dan kalaupun
// sebuah transport berhasil mengubahnya sendiri, mengandalkan itu rapuh — jadi diubah di sini.
const plainDesc = (d) => (d ? { type: d.type, sdp: d.sdp } : null);
const plainCand = (c) => (c
  ? { candidate: c.candidate, sdpMid: c.sdpMid, sdpMLineIndex: c.sdpMLineIndex, usernameFragment: c.usernameFragment }
  : null);
// facingMode 'user' disebut eksplisit: di HP, tanpa ini browser boleh memilih kamera belakang,
// dan yang dibutuhkan rapat adalah wajah orangnya. 'ideal' bukan 'exact' supaya laptop yang
// hanya punya satu kamera tidak gagal sama sekali.
// Ukuran mengikuti orientasi layar: HP tegak diminta 480x640 (bukan 640x480). Meminta landscape
// pada HP tegak membuat sebagian perangkat memotong/meregangkan gambar sehingga wajah terlihat melebar.
const isPortrait = () => { try { return matchMedia('(orientation: portrait)').matches; } catch { return false; } };
// 720p, dengan sisi panjang mengikuti orientasi layar. Gambar "melebar" di HP tegak terjadi saat
// kamera diminta 4:3 mendatar padahal layar tegak; ukuran yang searah dengan layar tidak
// perlu diskalakan, jadi tidak ada yang meregang.
export const camSize = () => (isPortrait() ? { width: { ideal: 720 }, height: { ideal: 1280 } } : { width: { ideal: 1280 }, height: { ideal: 720 } });
const CAM = {
  get width() { return camSize().width; },
  get height() { return camSize().height; },
  frameRate: { ideal: 30 },
  facingMode: { ideal: 'user' },
};
// Batas kiriman video wajah. Tanpa batas, WebRTC memulai dari bitrate sangat rendah dan gambar
// pecah-pecah lama sebelum membaik. Resolusi dipertahankan, frame rate yang boleh turun.
const CAM_BITRATE = 1_500_000;

// Layar DAW penuh tulisan kecil, jadi yang diutamakan KETAJAMAN, bukan kehalusan gerak:
// resolusi tinggi dengan frame rate rendah. Kebalikan dari setelan kamera. Kalau nanti terasa
// patah-patah saat menggeser timeline, frameRate yang dinaikkan, bukan resolusinya diturunkan.
const SCREEN = {
  width: { ideal: 1920, max: 2560 },
  height: { ideal: 1080, max: 1440 },
  frameRate: { ideal: 8, max: 15 },
};

/**
 * @param session  sesi dari listen.js (createSession) — dipakai untuk mengirim pesan
 * @param role     'host' | 'guest'
 * @param onState  (state, info) => void. state: idle|asking|ringing|connecting|live|failed
 * @param onRemote (MediaStream|null) => void
 */
export function createVoice({ session, role, onState, onRemote, onError }) {
  const impolite = role === 'host';

  let pc = null;
  let local = null;            // MediaStream dari mikrofon/kamera kita
  let mutedTicks = 0;          // berapa kali berturut-turut mikrofon terlihat terbisukan oleh sistem
  let reacquiring = false;     // ensureMic sedang meminta mikrofon baru
  // Penjaga mikrofon (diadaptasi dari EvoMic di repo EvoTune). `probe` hanya MEMBACA track yang dikirim
  // (tidak pernah disambung ke speaker), untuk tahu apakah isinya benar-benar ada suara.
  let probe = null;            // { ctx, src, an, buf, track }
  let stallTicks = 0, lastCT = -1, zeroMs = 0, deadRestarts = 0, lastCheck = 0;
  let remote = null;
  let state = 'idle';
  let info = {};               // { relay, reason, rtt, video }
  let muted = false;
  let wantVideo = false;
  let camSender = null;
  let resumingCam = false;
  let camPaused = false;       // kamera dilepas karena app ditinggalkan (pengirim tetap ada)
  let micSender = null;        // supaya sumber suara bisa ditukar tanpa memutus panggilan
  let musicMode = false;       // true = jalur mutu musik (pemroses suara bicara dimatikan)
  let negotiatedMusic = false; // mode musik yang SUDAH tersampaikan lewat SDP
  let stuckTimer = null;       // penjaga waktu untuk 'connecting' yang tidak kunjung selesai
  let camFail = null;          // kenapa kamera tidak jadi menyala, untuk ditampilkan
  let facing = 'user';         // kamera depan ('user') atau belakang ('environment') di HP
  let audioDev = '';           // perangkat suara terakhir, supaya bisa diminta ulang setelah mati

  // Layar dikirim sebagai track KEDUA, berdampingan dengan kamera — bukan menggantikannya.
  // Jeffry ingin wajahnya tetap terlihat sementara DAW-nya dibagikan, jadi keduanya harus
  // hidup bersamaan. Konsekuensinya sisi penerima harus bisa membedakan mana kamera mana
  // layar; itu diselesaikan dengan MediaStream terpisah yang id-nya dikabarkan lewat pesan
  // 'studio-mode'. Menebak dari ukuran atau urutan track tidak bisa diandalkan.
  let screenTrack = null;
  let screenStream = null;
  let screenSender = null;
  // Suara dari layar yang dibagikan (tab YouTube/Suno, jendela, atau seluruh layar). Ikut
  // di stream layar yang SAMA, jadi sisi lain memutarnya bersama gambar layarnya.
  let screenAudio = null;
  let screenAudioSender = null;
  // Dari sisi lain: id stream mana yang berisi layar, dan semua stream yang sudah tiba.
  let peerScreenId = null;
  const peerStreams = new Map();

  // Keadaan pola "sopan/tidak sopan".
  let makingOffer = false;
  let ignoreOffer = false;
  let ending = false;

  // Pesan bisa datang sebelum sambungan kita siap, karena kedua sisi bergerak sendiri-sendiri.
  // Dulu pesan seperti itu dibuang, dan akibatnya perundingan bisa mati tanpa jejak: tawaran
  // hilang, tidak ada yang menawarkan lagi, panggilan menggantung selamanya. Jadi disangga.
  let pendingDesc = null;
  let pendingIce = [];
  // Setiap kali seseorang menekan Call/Answer, sisinya membuat id panggilan baru. Kalau datang
  // 'rtc-ready' dengan id BARU sementara kita masih memegang sambungan lama, berarti sisi lain
  // mengulang (menekan Call lagi, atau halamannya dimuat ulang): sambungan lama dibuang dan
  // kita ikut menyambung ulang, tanpa ada yang perlu menekan apa-apa di sisi ini.
  let myCallId = '';
  let peerCallId = null;
  let pcPeerId = null;          // id panggilan sisi lain saat sambungan kita yang sekarang dibuat
  let iceRetried = false;       // satu kali pemulihan ICE per sambungan sebelum menyerah
  let failTimer = null, discTimer = null;
  let peerReady = false;   // sisi lain sudah punya mikrofon

  const set = (s, extra) => {
    state = s;
    if (extra) info = { ...info, ...extra };
    try { onState?.(s, info); } catch (_) { /* tampilan tidak boleh menjatuhkan panggilan */ }
  };
  const oops = (e) => { try { onError?.(e); } catch (_) {} };

  /** Batas bitrate + prioritas ketajaman untuk video wajah. Aman dipanggil berulang; kalau
   *  perundingan belum selesai (encodings kosong), dicoba lagi saat sambungan 'live'. */
  async function tuneVideo() {
    const s = camSender;
    if (!s) return;
    try {
      const p = s.getParameters();
      if (!p.encodings || !p.encodings.length) return;
      p.encodings[0].maxBitrate = CAM_BITRATE;
      p.encodings[0].maxFramerate = 30;
      p.degradationPreference = 'maintain-resolution';
      await s.setParameters(p);
    } catch (_) { /* browser yang menolak: pakai bawaan */ }
  }

  // HP diputar saat panggilan: ukuran kamera diselaraskan dengan layar yang baru.
  try {
    const mq = matchMedia('(orientation: portrait)');
    const onTurn = () => {
      const t = camSender?.track;
      if (t && t.readyState === 'live') t.applyConstraints({ ...camSize(), frameRate: { ideal: 30 } }).catch(() => {});
    };
    if (mq.addEventListener) mq.addEventListener('change', onTurn); else mq.addListener?.(onTurn);
  } catch (_) {}

  /** Tukar track kamera yang sedang terkirim dengan kamera `want`, tanpa perundingan ulang.
   *  Track lama dihentikan DULU: iOS tidak bisa membuka dua kamera sekaligus, jadi meminta
   *  kamera baru selagi yang lama hidup membuat permintaannya gagal. */
  async function swapCam(want) {
    if (!camSender || !local) return false;
    const old = camSender.track;
    try { old?.stop(); } catch (_) {}
    let t = null;
    try {
      t = (await navigator.mediaDevices.getUserMedia({ video: { ...CAM, facingMode: { exact: want } } })).getVideoTracks()[0];
    } catch (_) {
      try {
        t = (await navigator.mediaDevices.getUserMedia({ video: { ...CAM, facingMode: { ideal: want } } })).getVideoTracks()[0];
      } catch (e) { camFail = camReason(e); }
    }
    if (!t) { set(state, { video: false, cam: camFail || 'failed' }); return false; }
    await camSender.replaceTrack(t);
    if (old) { try { local.removeTrack(old); } catch (_) {} }
    local.addTrack(t);
    facing = want;
    camFail = null;
    set(state, { video: true, cam: null, facing });
    return true;
  }

  // ------------------------------------------------------------------ ICE

  async function iceServers() {
    // Kalau /turn tidak bisa dihubungi, panggilan tetap dicoba dengan STUN bawaan: di banyak
    // jaringan rumah itu cukup. Lebih baik mencoba daripada menolak memanggil.
    try {
      let res;
      try { res = await fetch(`/turn?room=${encodeURIComponent(session.code)}`, { cache: 'no-store' }); }
      catch (_) { await new Promise((r) => setTimeout(r, 800)); res = await fetch(`/turn?room=${encodeURIComponent(session.code)}`, { cache: 'no-store' }); }
      if (!res.ok) throw new Error('turn ' + res.status);
      const d = await res.json();
      info = { ...info, relay: !!d.relay, reason: d.reason || null };
      return Array.isArray(d.iceServers) && d.iceServers.length
        ? d.iceServers : [{ urls: ['stun:stun.cloudflare.com:3478'] }];
    } catch (e) {
      info = { ...info, relay: false, reason: 'turn_unreachable' };
      return [{ urls: ['stun:stun.cloudflare.com:3478'] }];
    }
  }

  // ------------------------------------------------------------------ sambungan

  /** Jalur gagal: satu kali ICE restart (jalur baru, termasuk relay) dengan tenggat 15 detik,
   *  baru kemudian menyerah. Dulu langsung 'failed' di detik yang sama. */
  function recoverIce() {
    if (!pc || ending) return;
    clearTimeout(stuckTimer); stuckTimer = null;
    if (!iceRetried) {
      iceRetried = true;
      try { pc.restartIce(); } catch (_) {}
      set('connecting', { note: 'reconnecting' });
      clearTimeout(failTimer);
      failTimer = setTimeout(() => {
        if (pc && !ending && pc.connectionState !== 'connected') set('failed', { note: info.relay ? 'network' : 'no_relay' });
      }, 15000);
      return;
    }
    clearTimeout(failTimer); failTimer = null;
    set('failed', { note: info.relay ? 'network' : 'no_relay' });
  }

  /** Buang sambungan lama TAPI pertahankan mikrofon/kamera kita, lalu sambung lagi. */
  async function resetAndConnect() {
    clearTimeout(failTimer); clearTimeout(discTimer); failTimer = discTimer = null;
    ending = true;
    try { pc?.close(); } catch (_) {}
    pc = null; camSender = null; micSender = null; screenSender = null; screenAudioSender = null;
    negotiatedMusic = false; peerScreenId = null; peerStreams.clear();
    makingOffer = false; ignoreOffer = false; pendingIce = [];
    try { onRemote?.(null); } catch (_) {}
    ending = false;
    set('connecting', { note: 'reconnecting' });
    watchStuck();
    await connect();
  }

  async function build() {
    info = { ...info, cands: {}, rcands: {} };   // diagnosis per panggilan, bukan menumpuk
    pcPeerId = peerCallId;
    iceRetried = false; clearTimeout(failTimer); clearTimeout(discTimer); failTimer = discTimer = null;
    pc = new RTCPeerConnection({ iceServers: await iceServers(), bundlePolicy: 'max-bundle' });

    pc.onnegotiationneeded = async () => {
      try {
        makingOffer = true;
        await pc.setLocalDescription();
        // Permintaan stereo + bitrate tinggi disisipkan ke SDP yang DIKIRIM. Tidak ada API
        // JavaScript untuk ini; baris fmtp Opus memang harus disunting sendiri.
        session.signal('rtc-desc', { sdp: musicSdp(plainDesc(pc.localDescription)) });
      } catch (e) { oops(e); } finally { makingOffer = false; }
    };

    pc.onicecandidate = ({ candidate }) => {
      if (candidate) {
        // Diagnosis: jenis jalur yang ditemukan sisi ini (host = jaringan lokal, srflx = lewat STUN, relay = lewat TURN).
        info.cands = { ...(info.cands || {}), [candidate.type || 'other']: 1 };
        try { session.signal('rtc-ice', { candidate: plainCand(candidate) }); } catch (e) { oops(e); }
      }
    };

    pc.ontrack = (e) => {
      const st = e.streams[0] || new MediaStream([e.track]);
      peerStreams.set(st.id, st);
      // Track yang berhenti (sisi lain menutup berbagi layar) harus ikut hilang dari layar,
      // kalau tidak yang tertinggal adalah gambar beku.
      e.track.addEventListener('ended', () => { peerStreams.delete(st.id); emitRemote(); });
      emitRemote();
      // Beberapa browser baru memberi 'connected' setelah track pertama tiba.
      if (pc.connectionState === 'connected') set('live');
    };

    pc.onconnectionstatechange = () => {
      if (!pc || ending) return;
      const s = pc.connectionState;
      if (s === 'connected') {
        clearTimeout(stuckTimer); stuckTimer = null; clearTimeout(failTimer); clearTimeout(discTimer); failTimer = discTimer = null;
        tuneVideo();
        set('live');
      }
      else if (s === 'connecting') set('connecting');
      else if (s === 'disconnected') {
        // Putus sesaat (HP pindah jaringan, layar mati sebentar). Beri 4 detik untuk pulih
        // sendiri; kalau belum, minta jalur baru.
        set('connecting', { note: 'reconnecting' });
        clearTimeout(discTimer);
        discTimer = setTimeout(() => { if (pc && pc.connectionState === 'disconnected') recoverIce(); }, 4000);
      }
      else if (s === 'failed') recoverIce();
    };
    return pc;
  }

  /** Kirim ke halaman: mana stream kamera, mana stream layar. Pemisahannya berdasarkan id
   *  yang dikabarkan sisi lain lewat 'studio-mode' — bukan tebakan. */
  function emitRemote() {
    const screen = peerScreenId ? peerStreams.get(peerScreenId) || null : null;
    let cam = null;
    for (const st of peerStreams.values()) if (st !== screen) { cam = st; break; }
    remote = cam || screen || null;
    try { onRemote?.(cam, screen); } catch (_) {}
  }

  /** 'connecting' yang menggantung tidak pernah berubah jadi 'failed' dengan sendirinya:
   *  WebRTC hanya melapor gagal kalau ia SEMPAT mencoba dan kalah. Kalau sisi lain membeku —
   *  tab Safari yang dilatarbelakangkan di iOS berhenti menjalankan JavaScript sama sekali —
   *  tidak ada yang menjawab dan tidak ada pula yang gagal. Penjaga ini yang memutus diamnya. */
  function watchStuck() {
    clearTimeout(stuckTimer);
    stuckTimer = setTimeout(() => {
      if (!pc || ending) return;
      if (state === 'connecting' || state === 'calling') {
        // Sudah punya sambungan tapi belum nyambung: coba jalur baru dulu.
        if (pc && !iceRetried && state === 'connecting') { recoverIce(); return; }
        set('failed', { note: 'stuck' });
      }
    }, 25000);
  }

  /** Buat sambungan dan masukkan track kita. Dipanggil hanya kalau KEDUA sisi sudah siap. */
  async function connect() {
    if (pc || !local) return;
    await build();
    for (const t of local.getTracks()) {
      const sender = pc.addTrack(t, local);
      if (t.kind === 'video') camSender = sender;
      if (t.kind === 'audio') micSender = sender;
    }
    // Layar yang sudah disiapkan sebelum menelepon ikut dipasang sekarang, lalu id stream-nya
    // dikabarkan supaya sisi lain bisa membedakannya dari kamera.
    if (screenTrack && screenStream && !screenSender) {
      screenSender = pc.addTrack(screenTrack, screenStream);
      if (screenAudio) screenAudioSender = pc.addTrack(screenAudio, screenStream);
      try { session.signal('studio-mode', { screen: screenStream.id }); } catch (_) {}
    }
    set('connecting', { video: local.getVideoTracks().length > 0, cam: camFail });

    // Apa pun yang sudah datang lebih dulu, dipakai sekarang.
    if (pendingDesc) { const d = pendingDesc; pendingDesc = null; await onDesc(d); }
    await drainIce();
  }

  async function drainIce() {
    if (!pc || !pc.remoteDescription) return;
    const list = pendingIce; pendingIce = [];
    for (const c of list) {
      try { await pc.addIceCandidate(c); } catch (e) { if (!ignoreOffer) oops(e); }
    }
  }

  /** Minta mikrofon (dan kamera kalau diminta). Harus dari tindakan orang, bukan otomatis. */
  async function getMedia(video) {
    if (!navigator.mediaDevices?.getUserMedia) {
      // Penyebab paling sering BUKAN browsernya, melainkan halaman yang dibuka lewat sambungan
      // tidak aman: mikrofon hanya boleh dipakai di https (atau localhost).
      const insecure = !window.isSecureContext;
      const e = new Error(insecure
        ? 'Mikrofon hanya bisa dipakai kalau halaman dibuka lewat https'
        : 'Browser ini tidak bisa memakai mikrofon');
      e.__kind = insecure ? 'insecure' : 'unsupported'; throw e;
    }
    set('asking');
    try {
      const st = await navigator.mediaDevices.getUserMedia({ audio: MIC, video: video ? CAM : false });
      camFail = null;
      return st;
    } catch (e) {
      // Kamera ditolak/tidak ada tapi mikrofon mungkin masih bisa: panggilan diteruskan dengan
      // suara saja. Tapi SEBABNYA harus sampai ke layar — sebelumnya ini dilakukan diam-diam,
      // dan gejalanya "kamera saya tidak menyala" tanpa petunjuk apa pun.
      if (video) {
        try {
          const st = await navigator.mediaDevices.getUserMedia({ audio: MIC, video: false });
          wantVideo = false;
          camFail = camReason(e);
          return st;
        } catch (e2) { e2.__kind = 'denied'; throw e2; }
      }
      e.__kind = 'denied'; throw e;
    }
  }

  /** Ambil mikrofon saja. Sambungan dibuat terpisah, setelah sisi lain juga siap. */
  // Nama kesalahan dari browser diterjemahkan ke sebab yang bisa ditindak orangnya.
  // 'blocked' artinya prompt tidak akan muncul lagi: izinnya harus diubah di setelan browser.
  function camReason(e) {
    const n = e?.name || '';
    if (n === 'NotAllowedError') return 'blocked';
    if (n === 'NotFoundError' || n === 'OverconstrainedError') return 'nocam';
    if (n === 'NotReadableError' || n === 'AbortError') return 'busy';
    return 'failed';
  }

  /** SDP yang dikirim diberi permintaan mutu musik kalau slot musik sedang aktif. */
  function musicSdp(d) {
    negotiatedMusic = musicMode;
    if (!d || !(musicMode || screenAudio) || !d.sdp) return d;
    try { return { type: d.type, sdp: opusForMusic(d.sdp) }; } catch (_) { return d; }
  }

  /** Tawaran baru dibuat sendiri. Dipakai saat mode musik berubah di tengah panggilan. */
  async function renegotiate() {
    if (!pc || makingOffer) return;
    try {
      makingOffer = true;
      await pc.setLocalDescription();
      session.signal('rtc-desc', { sdp: musicSdp(plainDesc(pc.localDescription)) });
    } catch (e) { oops(e); } finally { makingOffer = false; }
  }

  async function grab(video, ready) {
    // `ready` adalah stream pratinjau yang sudah hidup di halaman. Memakainya ulang bukan
    // sekadar hemat: meminta getUserMedia untuk kedua kalinya membuat browser mematikan
    // pratinjau yang sedang tampil, dan di iOS bisa gagal sama sekali.
    // Stream pratinjau yang mikrofonnya sudah mati (dilepas panggilan sebelumnya, perangkat dicabut,
    // diambil app lain) TIDAK dipakai: panggilannya akan bisu tanpa pesan apa pun. Minta yang baru.
    const usable = ready && ready.getAudioTracks().some((t) => t.readyState === 'live');
    if (ready && !usable) ready = null;
    local = usable ? ready : await getMedia(video);
    if (local === ready) { wantVideo = local.getVideoTracks().length > 0; camFail = null; }
    for (const t of local.getAudioTracks()) t.enabled = !muted;
  }

  // ------------------------------------------------------------------ pesan masuk

  async function onDesc({ sdp }) {
    if (!sdp) return;
    try {
      if (!pc) {
        // Datang sebelum sambungan kita ada. Disimpan, bukan dibuang — nanti dipakai begitu
        // sambungannya dibuat. Mikrofon TIDAK dinyalakan diam-diam: tunggu orangnya menjawab.
        pendingDesc = { sdp };
        // Kita sudah menekan Call/Answer (mikrofon ada) tapi belum menyambung: sisi lain sudah
        // mulai, jadi sambung sekarang. connect() memakai tawaran yang disimpan ini.
        if (local) { set('connecting'); return connect(); }
        if (state === 'idle') set('ringing');
        return;
      }
      const collision = sdp.type === 'offer' && (makingOffer || pc.signalingState !== 'stable');
      ignoreOffer = impolite && collision;
      if (ignoreOffer) return;                       // sisi tidak sopan menang

      if (collision) {
        // Sisi sopan mengalah: batalkan tawaran kita, lalu terima tawaran mereka.
        await Promise.all([
          pc.setLocalDescription({ type: 'rollback' }).catch(() => {}),
          pc.setRemoteDescription(sdp),
        ]);
      } else {
        await pc.setRemoteDescription(sdp);
      }
      if (sdp.type === 'offer') {
        await pc.setLocalDescription();
        // Permintaan stereo + bitrate tinggi disisipkan ke SDP yang DIKIRIM. Tidak ada API
        // JavaScript untuk ini; baris fmtp Opus memang harus disunting sendiri.
        session.signal('rtc-desc', { sdp: musicSdp(plainDesc(pc.localDescription)) });
      }
      await drainIce();
    } catch (e) { oops(e); }
  }

  async function onIce({ candidate }) {
    if (!candidate) return;
    { const ty = (/ typ (\w+)/.exec(candidate.candidate || '') || [])[1] || 'other'; info.rcands = { ...(info.rcands || {}), [ty]: 1 }; }
    // addIceCandidate hanya sah setelah remote description dipasang; sebelum itu disangga.
    if (!pc || !pc.remoteDescription) {
      pendingIce.push(candidate);
      if (pendingIce.length > 120) pendingIce.shift();
      return;
    }
    try { await pc.addIceCandidate(candidate); }
    catch (e) { if (!ignoreOffer) oops(e); }
  }

  function closeProbe() {
    try { probe?.src.disconnect(); } catch (_) {}
    try { probe?.ctx.close(); } catch (_) {}
    probe = null; stallTicks = 0; lastCT = -1; zeroMs = 0; deadRestarts = 0; lastCheck = 0;
  }
  function probeFor(track) {
    if (probe && probe.track === track) return probe;
    try { probe?.src.disconnect(); } catch (_) {}
    try {
      const ctx = probe?.ctx || new (window.AudioContext || window.webkitAudioContext)();
      const src = ctx.createMediaStreamSource(new MediaStream([track]));
      const an = ctx.createAnalyser();
      an.fftSize = 2048; an.smoothingTimeConstant = 0;
      src.connect(an);                       // berhenti di sini: TIDAK ke ctx.destination
      probe = { ctx, src, an, buf: new Float32Array(an.fftSize), track };
      stallTicks = 0; lastCT = -1; zeroMs = 0;
    } catch (_) { probe = null; }
    return probe;
  }

  function teardown() {
    ending = true;
    clearTimeout(stuckTimer); stuckTimer = null;
    try { for (const t of local?.getTracks() || []) t.stop(); } catch (_) {}
    closeProbe();
    // screenTrack TIDAK dihentikan di sini: Jeffry bisa menyiapkan layar sebelum menelepon,
    // dan menutup panggilan tidak boleh ikut mematikan persiapannya. Yang dilepas hanya
    // pengirimnya; track-nya dihentikan lewat setScreen(false) atau saat panel ditutup.
    screenSender = null; screenAudioSender = null;
    try { pc?.close(); } catch (_) {}
    pc = null; local = null; remote = null; camSender = null; camPaused = false; micSender = null;
    negotiatedMusic = false;
    // screenTrack dan screenStream sengaja DIPERTAHANKAN — lihat catatan di atas. Kalau
    // di-null-kan di sini tanpa dihentikan, browser terus merekam layar tanpa ada lagi yang
    // bisa menghentikannya.
    peerScreenId = null; peerStreams.clear();
    makingOffer = false; ignoreOffer = false;
    pendingDesc = null; pendingIce = []; peerReady = false; peerCallId = null;
    clearTimeout(failTimer); clearTimeout(discTimer); failTimer = discTimer = null;
    try { onRemote?.(null); } catch (_) {}
    ending = false;
  }

  // ------------------------------------------------------------------ yang dipakai di luar

  // Diberi nama supaya setScreen bisa memanggil dirinya sendiri saat browser menghentikan
  // berbagi layar dari tombolnya sendiri.
  const api = {
    get state() { return state; },
    get info() { return info; },
    get muted() { return muted; },
    get hasVideo() { return !!local?.getVideoTracks().length; },
    get localStream() { return local; },

    /**
     * Mulai memanggil, atau menjawab panggilan yang berdering — keduanya sama saja:
     * ambil mikrofon, bilang "saya siap", dan sambungan dibuat begitu sisi lain juga siap.
     * Harus dari klik, karena izin mikrofon hanya boleh diminta oleh tindakan orang.
     */
    async call({ video = false, stream = null } = {}) {
      // Dulu di sini ada `if (pc || local) return` yang keluar diam-diam. Sisa panggilan lama
      // yang masih menempel membuat tombol Call mati total tanpa satu pun pesan.
      if (pc && ['connecting', 'live', 'calling'].includes(state)) return;
      if (pc || local) teardown();
      wantVideo = video;
      myCallId = Math.random().toString(36).slice(2, 10);
      try {
        await grab(video, stream);
        set(peerReady || pendingDesc ? 'connecting' : 'calling',
            { video: local.getVideoTracks().length > 0 });
        watchStuck();
        session.signal('rtc-ready', { id: myCallId });
        session.signal('rtc-call', {});
        // Sisi lain sudah siap lebih dulu (atau tawarannya sudah menunggu) → sambung sekarang.
        if (peerReady || pendingDesc) await connect();
      } catch (e) {
        teardown();
        set('failed', { note: e.__kind || 'unsupported' });
        oops(e);
      }
    },

    answer(opts) { return this.call(opts); },

    /**
     * Lawan bicara baru masuk ruang padahal kita sudah menekan Call. Pesan panggilan tadi
     * hilang karena dia belum ada di saluran (siaran tidak disimpan), jadi kirim ulang.
     * Tidak berbuat apa-apa kalau kita tidak sedang memanggil.
     */
    reRing() {
      if (state !== 'calling') return;
      try { session.signal('rtc-ready', { id: myCallId }); session.signal('rtc-call', {}); } catch (_) {}
    },

    hangUp() {
      if (state === 'idle') return;
      try { session.signal('rtc-bye', {}); } catch (_) {}
      teardown();
      set('idle', { note: null });
    },

    setMuted(on) {
      muted = !!on;
      for (const t of local?.getAudioTracks() || []) t.enabled = !muted;
      set(state);
    },

    /** Kamera dinyalakan/dimatikan di tengah panggilan: track-nya ditambah/dicabut sungguhan,
     *  bukan hanya dibisukan, supaya lampu kamera benar-benar mati saat dimatikan. */
    async setCamera(on) {
      if (!pc) { wantVideo = !!on; return; }
      try {
        if (on && !camSender) {
          let cam;
          try {
            cam = await navigator.mediaDevices.getUserMedia({ video: { ...CAM, facingMode: { ideal: facing } } });
          } catch (e) {
            // Dilaporkan, bukan ditelan: tanpa ini tombol kamera terlihat ditekan tapi
            // tidak terjadi apa-apa, dan orangnya tidak tahu harus berbuat apa.
            camFail = camReason(e);
            set(state, { video: false, cam: camFail });
            return false;
          }
          const t = cam.getVideoTracks()[0];
          if (!t) { camFail = 'nocam'; set(state, { video: false, cam: camFail }); return false; }
          camFail = null;
          local.addTrack(t);
          camSender = pc.addTrack(t, local);
          setTimeout(tuneVideo, 1500);
          set(state, { video: true, cam: null });
          return true;
        } else if (!on && camSender) {
          const t = camSender.track;
          pc.removeTrack(camSender);
          camSender = null;
          if (t) { t.stop(); try { local.removeTrack(t); } catch (_) {} }
          set(state, { video: false, cam: null });
          return false;
        }
        return !!camSender;
      } catch (e) { oops(e); return !!camSender; }
    },

    /** App ditinggalkan: kamera dilepas (lampu mati) tapi pengirimnya TETAP ada, hanya diisi null
     *  lewat replaceTrack. Tidak ada perundingan ulang selagi halaman di latar — yang sering
     *  membuat sambungan macet dan suara dua arah hilang. */
    async pauseCamera() {
      if (!camSender) return false;
      const t = camSender.track;
      camPaused = true;
      try { await camSender.replaceTrack(null); } catch (_) {}
      if (t) { try { t.stop(); } catch (_) {} try { local?.removeTrack(t); } catch (_) {} }
      set(state, { video: false, cam: null });
      return true;
    },
    /** Kembali ke app: kamera dinyalakan lagi dan dipasang ke pengirim yang sama. */
    async resumeCamera() {
      if (!pc) return false;
      if (!camSender) return api.setCamera(true);
      if (camSender.track && camSender.track.readyState === 'live') { camPaused = false; return true; }
      if (resumingCam) return false;
      resumingCam = true;
      let t = null;
      try {
        try {
          t = (await navigator.mediaDevices.getUserMedia({ video: { ...CAM, facingMode: { ideal: facing } } })).getVideoTracks()[0];
        } catch (e) { camFail = camReason(e); }
        if (!t) { set(state, { video: false, cam: camFail || 'failed' }); return false; }
        try { await camSender.replaceTrack(t); } catch (_) { try { t.stop(); } catch (__) {} return false; }
      } finally { resumingCam = false; }
      camPaused = false;
      local?.addTrack(t);
      camFail = null;
      tuneVideo();
      set(state, { video: true, cam: null });
      return true;
    },

    get camProblem() { return camFail; },
    get facing() { return facing; },

    /** HP: pindah antara kamera depan dan belakang di tengah panggilan. */
    async flipCamera() {
      if (!camSender) return false;
      const prev = facing;
      const ok = await swapCam(prev === 'user' ? 'environment' : 'user');
      if (!ok) await swapCam(prev);
      return ok;
    },

    /** Dipanggil saat halaman terlihat lagi (orangnya kembali dari WhatsApp, layar utama, dst.).
     *  HP bisa mematikan mikrofon dan kamera selama aplikasi ditinggalkan; yang mati diminta
     *  ulang dan ditukar di tempat, tanpa memutus panggilan. */
    async revive() {
      if (!pc || !local) return;
      try {
        const a = local.getAudioTracks()[0];
        if (!a || a.readyState === 'ended') await api.setAudioSource(audioDev, musicMode);
        const v = camSender?.track;
        if (camSender && !camPaused && (!v || v.readyState === 'ended')) await swapCam(facing);
        // Sambungan yang sempat putus karena jaringan HP tertidur: minta jalur baru.
        if (pc && (pc.connectionState === 'disconnected' || pc.connectionState === 'failed')) {
          try { pc.restartIce(); } catch (_) {}
        }
      } catch (e) { oops(e); }
    },

    /** Penjaga mikrofon (diadaptasi dari EvoMic). Dipanggil tiap detik selama panggilan dan saat app
     *  dibuka lagi. Memulihkan mikrofon di tempat, TANPA memutus panggilan, bila:
     *   - track-nya mati (dicabut, diambil app lain, HP menghentikannya),
     *   - track terbisukan sistem >= 2 detik (telepon/alarm masuk, Siri),
     *   - jam audio macet (konteks audio ditangguhkan/tersangkut),
     *   - stream "hidup" tapi isinya nol mutlak (4 dtk; mode musik 15 dtk) — sebelum menyerah, maks 3x.
     *  Pilihan Mute orangnya sendiri tidak dianggap rusak. */
    async ensureMic() {
      if (!pc || !local || reacquiring) return true;
      const fix = async () => {
        try { return await api.setAudioSource(audioDev, musicMode); }
        catch (_) { return false; }
        finally { mutedTicks = 0; stallTicks = 0; lastCT = -1; zeroMs = 0; }
      };
      const a = local.getAudioTracks()[0];
      if (!a || a.readyState !== 'live') return fix();
      if (a.muted) { if (++mutedTicks >= 2) return fix(); return true; }
      mutedTicks = 0;
      // iPhone: tidak membuat AudioContext pada mikrofon panggilan (bisa memindahkan suara ke speaker
      // telinga). Pemeriksaan track mati/terbisukan di atas tetap berlaku.
      if (IOS) return true;
      const p = probeFor(a);
      if (!p) return true;
      if (p.ctx.state !== 'running') { try { await p.ctx.resume(); } catch (_) {} return true; }
      const ct = p.ctx.currentTime;
      // Halaman di latar: jam audio boleh berhenti, itu bukan mikrofon rusak.
      if (typeof document !== 'undefined' && document.hidden) { stallTicks = 0; lastCT = -1; }
      else if (ct === lastCT) { if (++stallTicks >= 3) return fix(); } else { stallTicks = 0; lastCT = ct; }
      const now = Date.now(), dt = lastCheck ? Math.min(now - lastCheck, 3000) : 1000;
      lastCheck = now;
      // Dibisukan sendiri, atau app sedang di latar: nol itu wajar.
      if (muted || !a.enabled || (typeof document !== 'undefined' && document.hidden)) { zeroMs = 0; return true; }
      p.an.getFloatTimeDomainData(p.buf);
      let pk = 0;
      for (let i = p.buf.length - 1024; i < p.buf.length; i++) { const v = Math.abs(p.buf[i]); if (v > pk) pk = v; }
      if (pk > 0 || !ANDROID) { zeroMs = 0; deadRestarts = 0; return true; }   // komputer: loopback DAW memang bisa nol mutlak
      zeroMs += dt;
      // Mode musik (loopback dari DAW) boleh benar-benar senyap antar lagu, jadi lebih sabar.
      if (zeroMs >= (musicMode ? 15000 : 4000)) {
        zeroMs = 0;
        if (deadRestarts < (musicMode ? 1 : 3)) { deadRestarts++; return fix(); }
      }
      return true;
    },

    get sharing() { return !!screenTrack; },
    get musicMode() { return musicMode; },

    /** Ganti sumber suara (slot A/B) tanpa memutus panggilan. `music` mematikan pemroses
     *  suara bicara dan meminta stereo — dipakai untuk loopback dari DAW. */
    async setAudioSource(deviceId, music = false) {
      musicMode = !!music;
      audioDev = deviceId || '';
      reacquiring = true;   // penjaga mikrofon menunggu sampai penggantian ini selesai
      try {
        const st = await navigator.mediaDevices.getUserMedia({ audio: audioFor(deviceId, music), video: false });
        const t = st.getAudioTracks()[0];
        if (!t) return false;
        t.enabled = !muted;
        if (local) {
          for (const old of local.getAudioTracks()) { local.removeTrack(old); try { old.stop(); } catch (_) {} }
          local.addTrack(t);
        }
        // replaceTrack: isinya ditukar tanpa perundingan ulang, jadi tidak ada jeda bicara.
        if (micSender) await micSender.replaceTrack(t);
        // replaceTrack sengaja TIDAK memicu perundingan ulang — itu gunanya, supaya tidak ada
        // jeda bicara. Tapi permintaan stereo hanya bisa disampaikan lewat SDP baru, jadi
        // kalau mode musiknya berubah, perundingan dipanggil sendiri.
        if (pc && musicMode !== negotiatedMusic) await renegotiate();
        set(state, { audio: deviceId || 'default', music: musicMode });
        return true;
      } catch (e) { oops(e); return false; }
      finally { reacquiring = false; }
    },
    /** Stream layar kita sendiri, supaya halaman bisa menampilkannya berdampingan
     *  dengan kamera — bukan menggantikannya. */
    get screenStream() { return screenStream; },
    /** Layar yang dibagikan ikut membawa suara? */
    get screenHasAudio() { return !!screenAudio; },

    /**
     * Berbagi layar. Track layar ditambahkan SEBAGAI PENGIRIM SENDIRI, berdampingan dengan
     * kamera, supaya wajah tetap terkirim selama DAW dibagikan. Harus dipicu klik: izin
     * berbagi layar hanya boleh diminta oleh tindakan orang.
     */
    async setScreen(on) {
      try {
        if (on && !screenTrack) {
          if (!navigator.mediaDevices?.getDisplayMedia) {
            set(state, { screen: false, screenNote: 'unsupported' });
            return false;
          }
          // Suara DAW tetap lewat loopback (slot A/B). Suara LAYAR diminta di sini, seperti
          // Google Meet: untuk memperdengarkan YouTube atau hasil Suno ke vokalis.
          //   tab Chrome      : centang "Also share tab audio" (semua sistem operasi)
          //   jendela         : suara jendela itu saja (windowAudio 'window', Chrome 141+, kalau didukung)
          //   seluruh layar   : suara sistem (Windows/ChromeOS; macOS di Chrome baru)
          // Pemrosesan suara dimatikan (ini musik), dan restrictOwnAudio meminta browser TIDAK
          // ikut mengambil suara halaman ini sendiri — kalau ikut, vokalis mendengar suaranya
          // sendiri kembali saat seluruh layar dibagikan. Opsi yang tidak dikenal browser diabaikan.
          const disp = await navigator.mediaDevices.getDisplayMedia({
            video: SCREEN,
            audio: {
              echoCancellation: false, noiseSuppression: false, autoGainControl: false,
              suppressLocalAudioPlayback: false, restrictOwnAudio: true,
              channelCount: { ideal: 2 }, sampleRate: { ideal: 48000 },
            },
            systemAudio: 'include',
            windowAudio: 'window',
            selfBrowserSurface: 'exclude',
            surfaceSwitching: 'include',
          });
          const t = disp.getVideoTracks()[0];
          if (!t) { for (const x of disp.getTracks()) x.stop(); return false; }
          screenTrack = t;
          screenAudio = disp.getAudioTracks()[0] || null;
          // Stream TERPISAH: id-nya yang nanti dipakai sisi lain untuk mengenali layar.
          screenStream = new MediaStream(screenAudio ? [t, screenAudio] : [t]);
          // Browser punya tombol "Stop sharing" sendiri di luar halaman kita.
          t.addEventListener('ended', () => { api.setScreen(false); });
          // Kalau panggilan belum ada, track-nya disimpan dulu dan dipasang oleh connect().
          // Itu yang memungkinkan Jeffry menyiapkan layarnya SEBELUM menelepon.
          if (pc) {
            screenSender = pc.addTrack(t, screenStream);
            if (screenAudio) screenAudioSender = pc.addTrack(screenAudio, screenStream);
            try { session.signal('studio-mode', { screen: screenStream.id }); } catch (_) {}
          }
          set(state, { screen: true, screenNote: null, screenAudio: !!screenAudio });
          return true;
        }

        if (!on && screenTrack) {
          const t = screenTrack;
          screenTrack = null;
          try { if (screenSender && pc) pc.removeTrack(screenSender); } catch (_) {}
          try { if (screenAudioSender && pc) pc.removeTrack(screenAudioSender); } catch (_) {}
          try { screenAudio?.stop(); } catch (_) {}
          screenSender = null; screenStream = null; screenAudio = null; screenAudioSender = null;
          try { t.stop(); } catch (_) {}
          if (pc) { try { session.signal('studio-mode', { screen: null }); } catch (_) {} }
          set(state, { screen: false });
          return false;
        }
        return !!screenTrack;
      } catch (e) {
        // Paling sering: orangnya menekan Cancel di dialog pemilih layar. Itu bukan kesalahan.
        screenTrack = null; screenStream = null; screenSender = null; screenAudio = null; screenAudioSender = null;
        set(state, { screen: false, screenNote: e?.name === 'NotAllowedError' ? 'cancelled' : 'failed' });
        if (e?.name !== 'NotAllowedError') oops(e);
        return false;
      }
    },

    /** Pesan dari saluran. Dipanggil listen.js, bukan dari luar. */
    handle(event, payload) {
      if (event === 'rtc-desc') return onDesc(payload);
      if (event === 'rtc-ice') return onIce(payload);
      if (event === 'rtc-bye') {
        if (state !== 'idle') { teardown(); set('idle', { note: 'ended_by_peer' }); }
        return;
      }
      if (event === 'rtc-call') {
        // Sisi lain menekan panggil. Kalau kita belum punya mikrofon, biarkan berdering.
        if (!local && state === 'idle') set('ringing');
        return;
      }
      if (event === 'studio-mode') {
        // Sisi lain memberi tahu stream mana yang berisi layarnya (atau berhenti berbagi).
        peerScreenId = payload?.screen || null;
        emitRemote();
        return;
      }
      if (event === 'rtc-ready') {
        const id = payload?.id || null;
        const isNew = !!id && id !== peerCallId;
        if (id) peerCallId = id;
        peerReady = true;
        // Sisi lain mengulang panggilan sementara kita masih memegang sambungan lama:
        // buang yang lama, kabari kita siap, lalu sambung lagi.
        // Hanya kalau sambungan kita dibuat untuk panggilan LAIN dari dia; sambungan yang baru saja
        // dibuat dari tawarannya yang baru tidak boleh ikut dibuang.
        if (local && pc && isNew && pcPeerId && pcPeerId !== id) {
          try { session.signal('rtc-ready', { id: myCallId }); } catch (_) {}
          return resetAndConnect();
        }
        // Kedua sisi sudah punya mikrofon → inilah saatnya menyambung. Sengaja tidak lebih
        // cepat: sambungan yang dibuat saat sisi lain belum siap membuat tawaran terbuang.
        if (local && !pc) { set('connecting'); return connect(); }
        if (!local && state === 'idle') set('ringing');
        return;
      }
    },

    /** Keadaan mentah sambungan — untuk menelusuri masalah, bukan untuk ditampilkan. */
    get debug() {
      return pc ? {
        signaling: pc.signalingState, ice: pc.iceConnectionState,
        gathering: pc.iceGatheringState, conn: pc.connectionState,
        senders: pc.getSenders().length, receivers: pc.getReceivers().length,
        pendingIce: pendingIce.length, pendingDesc: !!pendingDesc, peerReady,
      } : { pc: null, peerReady, pendingDesc: !!pendingDesc, pendingIce: pendingIce.length };
    },

    /** Mutu sambungan, untuk ditampilkan apa adanya. */
    async quality() {
      if (!pc) return null;
      try {
        const stats = await pc.getStats();
        let rtt = null, relay = false;
        const io = { inA: 0, inV: 0, outA: 0, outV: 0 };
        stats.forEach((r) => {
          // Byte yang benar-benar lewat, per arah dan jenis: inilah yang menjawab "terkirim tapi tidak sampai?"
          if (r.type === 'inbound-rtp' && (r.kind === 'audio' || r.kind === 'video')) io[r.kind === 'audio' ? 'inA' : 'inV'] += r.bytesReceived || 0;
          if (r.type === 'outbound-rtp' && (r.kind === 'audio' || r.kind === 'video')) io[r.kind === 'audio' ? 'outA' : 'outV'] += r.bytesSent || 0;
          if (r.type === 'candidate-pair' && r.state === 'succeeded' && r.currentRoundTripTime != null) {
            rtt = Math.round(r.currentRoundTripTime * 1000);
          }
          if (r.type === 'local-candidate' && r.candidateType === 'relay') relay = true;
        });
        return { rtt, relay, conn: pc.connectionState, ...io };
      } catch (e) { return null; }
    },

    /** Tutup total: dipakai saat panel ditinggalkan. Berbeda dengan hangUp(), ini juga
     *  menghentikan layar yang sedang disiapkan di luar panggilan. */
    stop() {
      try { screenTrack?.stop(); } catch (_) {}
      try { screenAudio?.stop(); } catch (_) {}
      screenTrack = null; screenStream = null; screenSender = null; screenAudio = null; screenAudioSender = null;
      teardown();
      set('idle', { screen: false });
    },
  };
  return api;
}
