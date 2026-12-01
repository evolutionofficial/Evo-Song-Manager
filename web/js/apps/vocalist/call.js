// VOKALIS — tab Call. Satu tombol saja: Call (jadi "Answer" kalau Jeffry menelepon lebih
// dulu). Saat tersambung ada tombol: tutup telepon, bisukan mikrofon, matikan kamera, dan PiP
// (jendela kecil supaya bisa membuka aplikasi lain). Tidak ada berbagi layar di sisi ini.
//
// Pindah tab di dalam aplikasi (mis. ke Order Song untuk menempel link) SELAGI menelepon tidak
// menutup panggilan: tampilannya disembunyikan dan pil hijau "In a call · Return" muncul.
// Hanya tombol tutup telepon yang mengakhiri panggilan. Sama seperti di sisi admin.
//
// Panelnya sendiri ada di core/callpanel.js, dipakai bersama halaman admin.
import { $ } from '/js/core/ui.js';
import { report } from '/js/core/guard.js';
import { createCallPanel } from '/js/core/callpanel.js';

let panel = null;
let pill = null;
let view = 'songs';

function paintPill() {
  if (pill) pill.hidden = !(panel?.busy && view !== 'call');
}

export function mount(rep) {
  pill = document.createElement('button');
  pill.className = 'call-pill';
  pill.type = 'button';
  pill.hidden = true;
  pill.textContent = 'In a call · Return';
  pill.addEventListener('click', () => window.dispatchEvent(new CustomEvent('fc:openview', { detail: 'call' })));
  document.body.appendChild(pill);

  panel = createCallPanel({
    mount: $('vCallPanel'),
    role: 'guest',
    token: rep.token,
    onError: (e) => report('call', e),
    onBusyChange: (busy) => {
      // Panggilan berakhir selagi vokalis di tab lain: lepaskan kamera dan mikrofon sekarang.
      if (!busy && view !== 'call') { panel?.setAway(false); panel?.hide(); }
      paintPill();
    },
  });

  // Kamera dan mikrofon baru diminta saat tab Call dibuka, bukan saat halaman dimuat.
  // Vokalis yang hanya mau melihat daftar lagunya tidak perlu ditanyai izin apa pun.
  window.addEventListener('fc:view', (e) => {
    view = e.detail;
    if (view === 'call') { panel.setAway(false); panel.show(); }
    else if (panel.busy) panel.setAway(true);   // sedang menelepon: jangan ditutup
    else panel.hide();
    paintPill();
  });
  if (location.hash === '#call') panel.show();
}
