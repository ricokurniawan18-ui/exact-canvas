/**
 * Halaman TV: layar pengikut tanpa React.
 *
 * Browser smart TV adalah bagian terlemah dari rantai ini, jadi halaman ini
 * hanya membawa yang perlu: dua <canvas>, satu WebSocket, dan fungsi gambar
 * yang sama persis dengan aplikasi utama — supaya yang tampil di TV adalah
 * goresan yang sama, bukan tiruannya. Ia mengikuti editor yang terakhir aktif:
 * Mac di depan kelas, atau tablet yang dibawa berkeliling.
 */

import { api as apiTanpaBatas, pinTersimpan, namaPerangkat, sesiAktif, simpanPin, simpanSesi } from '@/lib/api'
import { dengarkanLangsung, jumlahBelumDiakui, kirim, kirimPasti, mulaiSinkron, useSinkron, type PesanLangsung } from '@/lib/sinkron'
import { bunyi } from '@/lib/kelas'
import { pasangTombolKalkulator, terapkanKalkulator } from './kalkulator'
import { pilihTujuan, tulisBerkas } from '@/lib/berkas'
import { ANGGARAN_PDF, padatkanHalaman } from '@/lib/pdf'
import { JARAK_HALAMAN, kertasDari, kotakHalaman } from '@/modules/canvas/kertas'
import {
  coretanKena,
  gambarCoretan,
  gambarTeks,
  gambarTempelan,
  kotakCoretan,
  kotakGambar,
  kotakSemua,
  aturBatasCacheGambar,
  muatGambar,
  titikBulat,
  warnaToken,
  type BerkasKanvas,
  type Coretan,
  type Gambar,
  type Lapisan,
} from '@/modules/canvas/strokes'
import { gambarObjek, type Objek } from '@/modules/canvas/objek'
import {
  buatInstrumen,
  gambarInstrumen,
  kenaInstrumen,
  kuncianDi,
  kunciTitik,
  terapkanSeret,
  type Instrumen,
  type JenisInstrumen,
  type Kuncian,
  type Seretan,
} from '@/modules/canvas/instrumen'
import { AMBANG_DIAM, JEDA_TAHAN, kenaliBentuk } from '@/modules/canvas/bentuk'
import { newId } from '@/lib/id'
import { aktifkanPush, statusIzin } from '@/lib/push'

/**
 * HP murid sering di Wi-Fi lemah atau tunnel yang goyah. Tanpa batas waktu,
 * satu permintaan yang macet bisa mengunci tombol (mis. "Sending…" tidak
 * pernah kembali) walau permintaan sebelumnya sudah sukses terkirim — jadi
 * semua panggilan di halaman ini punya batas waktu bawaan, bisa ditimpa
 * lewat `timeoutMs` (seperti kirim foto, yang butuh lebih longgar).
 */
function api<T>(path: string, init: { method?: string; body?: BodyInit; json?: unknown; timeoutMs?: number } = {}): Promise<T> {
  return apiTanpaBatas<T>(path, { timeoutMs: 20000, ...init })
}

interface Tampilan {
  skala: number
  x: number
  y: number
}

const dasar = document.getElementById('dasar') as HTMLCanvasElement
const aktif = document.getElementById('aktif') as HTMLCanvasElement
const statusEl = document.getElementById('status') as HTMLDivElement
const pesanEl = document.getElementById('pesan') as HTMLDivElement

const params = new URLSearchParams(location.search)
const paramMode = params.get('mode')
/**
 * Tertanam di halaman latihan Exact Practice (iframe, `?embed=1`): tombol
 * 📝 Practice disembunyikan (kita sudah di dalamnya) dan halaman induk diberi
 * kabar lewat postMessage — siap, dan saat pertanyaannya mulai dibahas —
 * supaya panelnya bisa membesar sendiri tepat ketika guru mulai mencoret.
 */
const tertanam = params.get('embed') === '1'
if (tertanam) document.documentElement.classList.add('embed')
/**
 * `?sesi=<token>`: sesi akun yang diterbitkan Practice atas nama murid (lewat
 * /api/akun/sesi di Mac yang sama), jadi anak tidak perlu masuk lagi di dalam
 * iframe — localStorage iframe lintas-domain di HP terpisah dari tab Canvas
 * biasa. Token langsung dibuang dari alamat supaya tidak ikut tersalin.
 */
{
  const sesiDariTautan = params.get('sesi')
  if (sesiDariTautan) {
    simpanSesi(sesiDariTautan)
    params.delete('sesi')
    const q = params.toString()
    try {
      history.replaceState(null, '', location.pathname + (q ? `?${q}` : ''))
    } catch {
      /* abaikan */
    }
  }
}
function kabariInduk(apa: string, data: Record<string, unknown> = {}): void {
  if (!tertanam || window.parent === window) return
  try {
    window.parent.postMessage({ t: 'exact-canvas', apa, ...data }, '*')
  } catch {
    /* abaikan */
  }
}
/**
 * HP murid atau TV? TV: layar lebar tanpa sentuh, atau `?tv=1`. HP murid masuk
 * dengan nama, punya bilah tanya, dan lampunya diawasi guru.
 */
let sebagaiMurid = tertanam || (params.get('tv') !== '1' && (params.get('murid') === '1' || window.matchMedia('(pointer: coarse)').matches))
/**
 * Laptop atau Mac tanpa petunjuk di tautannya: tanyakan dulu. Perangkat sentuh
 * langsung dianggap murid; tautan dari Settings sudah membawa `tv=1` atau
 * `murid=1` jadi tidak pernah melihat pilihan ini.
 */
const perluPilih = !tertanam && params.get('tv') !== '1' && params.get('murid') !== '1' && !window.matchMedia('(pointer: coarse)').matches
/**
 * Id murid = id akunnya, bukan perangkatnya: ganti HP tetap orang yang sama,
 * kanvas "Tanya · Nama" dan antreannya ikut. Diisi setelah masuk.
 */
// Alamat Exact Practice untuk tombol 📝 Practice. Tiap Mac punya domainnya
// sendiri, jadi diambil dari Pengaturan lewat /api/practice saat halaman
// dibuka. Nilai saat build (VITE_PRACTICE_URL) hanya jadi cadangan kalau
// setelan itu kosong — membangun ulang tanpa env tidak lagi diam-diam
// mengarahkan murid ke Practice milik Mac lain.
const PRACTICE_BAWAAN = (import.meta.env.VITE_PRACTICE_URL as string | undefined) || 'https://practice2.exactprintsolution.com'
let alamatPractice = PRACTICE_BAWAAN

async function muatAlamatPractice(): Promise<void> {
  try {
    const r = await fetch('/api/practice', { cache: 'no-store' })
    if (!r.ok) return
    const { alamat } = (await r.json()) as { alamat?: string | null }
    if (alamat) alamatPractice = alamat.replace(/\/$/, '')
  } catch {
    /* biarkan cadangan yang dipakai */
  }
}

let muridId = ''
let namaSaya = ''
/** Apa yang diikuti grup ini: null = kanvas sendiri/grup (bawaan), 'editor:id' | 'sketsa:id'. */
let arah: string | null = null
let tanyaSaya: { id: string; status: string; urutan?: number } | null = null
/**
 * Menjelajah sendiri: murid boleh menggeser dan memperbesar kanvas grupnya
 * dengan jari. Layar kembali mengikuti guru bila murid menekan "Follow the
 * teacher", atau pada coretan guru pertama setelah murid diam 2 menit.
 */
let bebas = false
/** Kapan murid terakhir menggeser/memperbesar layarnya sendiri (ms). */
let terakhirBebasMs = 0
/** Jeda tanpa ikut guru setelah murid terakhir menggeser layar: sesudahnya, coretan guru berikutnya menariknya kembali. */
const JEDA_BEBAS_MS = 2 * 60 * 1000
/** ?mode=fit: selalu satu halaman penuh, apa pun zoom guru. */
const modeMuat = paramMode === 'fit'
/**
 * Layar sempit (HP) mengikuti zoom guru tapi *memenuhi* layarnya: wilayah yang
 * dilihat guru di monitor lebar dipas ke tinggi HP, sisi kiri-kanan yang tidak
 * muat dipotong. Memuat seluruh wilayah itu ke HP tegak hanya menyisakan pita
 * kecil di tengah layar. ?mode=follow memaksa cara TV (muat seluruhnya).
 */
const modePenuh = paramMode !== 'follow' && !modeMuat && window.innerWidth < 700
/**
 * Seberapa penuh layar HP diisi wilayah guru dalam mode "penuh" — 1 berarti
 * pas rapat di tepi (bisa terasa terlalu dekat di HP tegak), lebih kecil
 * menyisakan sedikit ruang di tepi. Guru bisa mengubahnya dari Settings;
 * diambil dari server tiap segarkanSaya, bawaannya 0.88 sebelum sempat dibaca.
 */
let zoomMurid = 0.88

/* ── Keadaan ───────────────────────────────────────────────────────── */

let sketsa: BerkasKanvas | null = null
let idSketsa: string | null = null
let sumber: string | null = null
let namaSumber = ''
/** Pandangan sumber: cukup untuk menurunkan wilayah dunia yang ia lihat. */
let pandanganSumber: { tampilan: Tampilan; layar: { w: number; h: number } } | null = null
let tampilan: Tampilan = { skala: 1, x: 0, y: 0 }
const goresanHidup = new Map<string, Coretan>()
let objekPratinjau: Objek | null = null
let instrumen: Instrumen | null = null
/**
 * Instrumen (penggaris/busur/jangka) milik murid sendiri — terpisah dari
 * `instrumen` milik guru, yang datang lewat siaran dan tidak boleh ia geser.
 * Satu saja pada satu waktu, sama seperti di editor guru.
 */
let instrumenKu: Instrumen | null = null
let seretInstrumenKu: Seretan | null = null
/** Kuncian tepi/lengkung instrumen untuk goresan yang sedang ditarik. */
let kuncianKu: Kuncian | null = null
/** Mode bentuk: coretan kasar dirapikan jadi garis/kotak/bulat saat diangkat. */
let bentukAktif = false
/**
 * Tahan-untuk-bentuk: aktif selalu, seperti di editor guru — tidak perlu
 * menyalakan mode apa pun dulu. Menahan pena diam sebentar di tengah goresan
 * mengunci pratinjau bentuknya; goresan yang dikuncikan ke tepi instrumen
 * dikecualikan, karena kelurusannya sudah dijamin instrumen itu.
 */
let bentukSnapKu: Objek | null = null
let timerTahanKu: number | null = null
let titikDiamKu: { x: number; y: number } | null = null
/** Lebih lama dari ini (ms) bukan ketukan lagi, melainkan jari yang menahan. */
const AMBANG_KETUK_MS = 400
/** Gestur sentuh berjalan: dipakai mengenali ketukan dua jari (undo). */
let gesturKetuk: { mulai: number; maksJari: number; bergeser: boolean } | null = null
let kursor: { x: number; y: number } | null = null
let kotorDasar = true
let kotorAktif = true
/** Siaran 'ubah' untuk sketsa yang sedang dimuat; diterapkan begitu selesai. */
const ubahTertunda = new Map<string, PesanLangsung[]>()
let sedangMemuat: string | null = null
let timerMuat: number | null = null
let timerStatus: number | null = null

function ukuran() {
  return { w: window.innerWidth, h: window.innerHeight }
}

function tampilkanStatus(teks: string, tahan = false) {
  statusEl.textContent = teks
  statusEl.classList.add('tampil')
  if (timerStatus) window.clearTimeout(timerStatus)
  if (!tahan) timerStatus = window.setTimeout(() => statusEl.classList.remove('tampil'), 3500)
}

function tampilkanPesan(html: string | null) {
  pesanEl.innerHTML = html ?? ''
  pesanEl.classList.toggle('tampil', html !== null)
}

/* ── Pandangan ─────────────────────────────────────────────────────── */

/**
 * Turunkan pandangan TV dari pandangan sumber.
 *
 * Mode ikut: wilayah dunia yang terlihat di layar sumber dimuat utuh di TV,
 * apa pun perbandingan layarnya — yang dilihat murid persis yang dilihat guru.
 * Mode muat (?mode=fit): halaman tempat guru bekerja selalu tampil penuh,
 * sementara guru boleh memperbesar sesukanya di monitornya sendiri.
 */
function hitungTampilan() {
  const { w, h } = ukuran()
  if (bebas) return
  if (!pandanganSumber) return
  const s = pandanganSumber
  let x1 = -s.tampilan.x / s.tampilan.skala
  let y1 = -s.tampilan.y / s.tampilan.skala
  let lw = s.layar.w / s.tampilan.skala
  let lh = s.layar.h / s.tampilan.skala

  const kertas = kertasDari(sketsa?.paper)
  if (modeMuat && kertas.w > 0) {
    const tengahY = y1 + lh / 2
    const i = Math.max(0, Math.min((sketsa?.pages ?? 1) - 1, Math.floor(tengahY / (kertas.h + JARAK_HALAMAN))))
    const k = kotakHalaman(kertas, i)
    const tepi = 24
    x1 = k.x1 - tepi
    y1 = k.y1 - tepi
    lw = kertas.w + tepi * 2
    lh = kertas.h + tepi * 2
  }
  const skala = modePenuh && !modeMuat ? Math.max(w / lw, h / lh) * zoomMurid : Math.min(w / lw, h / lh)
  tampilan = {
    skala,
    x: (w - lw * skala) / 2 - x1 * skala,
    y: (h - lh * skala) / 2 - y1 * skala,
  }
  kotorDasar = true
  kotorAktif = true
}

/* ── Gambar ────────────────────────────────────────────────────────── */

/**
 * HP murid yang lemah (RAM ≤ 3 GB atau ≤ 4 inti, menurut browsernya): kanvas
 * digambar dengan kerapatan piksel sedikit lebih rendah dan halaman PDF
 * diminta lebih kecil. Browser yang tidak memberi tahu dianggap biasa.
 */
const hpLemah = (() => {
  const n = navigator as Navigator & { deviceMemory?: number }
  return (n.deviceMemory ?? 8) <= 3 || (navigator.hardwareConcurrency ?? 8) <= 4
})()
if (sebagaiMurid) aturBatasCacheGambar(hpLemah ? 8 : 16)

/** Lebar halaman PDF/foto yang diminta HP murid (server memperkecilnya). TV: ukuran asli. */
function srcUntukLayar(src: string): string {
  if (!sebagaiMurid || !src.startsWith('/api/canvas/') || !src.includes('/gambar/')) return src
  return `${src}${src.includes('?') ? '&' : '?'}w=${hpLemah ? 800 : 1000}`
}

function siapkan(el: HTMLCanvasElement): CanvasRenderingContext2D | null {
  const dpr = Math.min(sebagaiMurid && hpLemah ? 1.5 : 2, window.devicePixelRatio || 1)
  const { w, h } = ukuran()
  const pw = Math.round(w * dpr)
  const ph = Math.round(h * dpr)
  if (el.width !== pw || el.height !== ph) {
    el.width = pw
    el.height = ph
  }
  const ctx = el.getContext('2d')
  if (!ctx) return null
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.clearRect(0, 0, w, h)
  return ctx
}

const tampak = (lapisan: Lapisan[] | undefined, layer: number) => lapisan?.[layer]?.tampak ?? true

function gambarDasar() {
  const ctx = siapkan(dasar)
  if (!ctx) return
  const { w, h } = ukuran()
  ctx.fillStyle = warnaToken('bg')
  ctx.fillRect(0, 0, w, h)
  if (!sketsa) return
  const { skala, x, y } = tampilan
  ctx.save()
  ctx.translate(x, y)
  ctx.scale(skala, skala)

  const kertas = kertasDari(sketsa.paper)
  if (kertas.w > 0) {
    ctx.lineWidth = 1 / skala
    for (let i = 0; i < (sketsa.pages ?? 1); i++) {
      const k = kotakHalaman(kertas, i)
      if (k.y2 * skala + y < -20 || k.y1 * skala + y > h + 20) continue
      ctx.fillStyle = warnaToken('paper')
      ctx.fillRect(k.x1, k.y1, kertas.w, kertas.h)
      ctx.strokeStyle = warnaToken('line-strong')
      ctx.strokeRect(k.x1, k.y1, kertas.w, kertas.h)
    }
  }

  const lapisan = sketsa.layers
  // Hanya yang terlihat di layar yang digambar. Sketsa 40 halaman PDF punya
  // 40 gambar besar; menggambar semuanya tiap perubahan menyedot CPU dan
  // baterai HP untuk piksel yang tidak pernah tampil.
  const x1 = -x / skala
  const y1 = -y / skala
  const x2 = x1 + w / skala
  const y2 = y1 + h / skala
  const terlihat = (k: { x1: number; y1: number; x2: number; y2: number }) => k.x2 >= x1 && k.x1 <= x2 && k.y2 >= y1 && k.y1 <= y2
  for (const g of sketsa.images ?? []) {
    if (!tampak(lapisan, g.layer) || !terlihat(kotakGambar(g))) continue
    gambarTempelan(ctx, g, () => {
      kotorDasar = true
    })
  }
  for (const c of sketsa.strokes) {
    if (!tampak(lapisan, c.layer)) continue
    if (c.points.length > 2 && !terlihat(kotakCoretan(c))) continue
    gambarCoretan(ctx, c)
  }
  const fontLabel = `${Math.max(13, 14 / skala)}px ui-monospace, monospace`
  for (const o of sketsa.objects ?? []) if (tampak(lapisan, o.layer)) gambarObjek(ctx, o, warnaToken(o.color), fontLabel)
  for (const t of sketsa.texts ?? []) if (tampak(lapisan, t.layer)) gambarTeks(ctx, t)
  ctx.restore()
}

function gambarAktif() {
  const ctx = siapkan(aktif)
  if (!ctx) return
  const { skala, x, y } = tampilan
  ctx.save()
  ctx.translate(x, y)
  ctx.scale(skala, skala)
  for (const c of goresanHidup.values()) {
    if (bentukSnapKu && goresanSaya && c.id === goresanSaya.c.id) continue
    if (c.points.length > 1) gambarCoretan(ctx, c)
  }
  if (bentukSnapKu) {
    gambarObjek(ctx, bentukSnapKu, warnaToken(bentukSnapKu.color), `${Math.max(13, 14 / skala)}px ui-monospace, monospace`)
  }
  if (objekPratinjau) {
    gambarObjek(ctx, objekPratinjau, warnaToken(objekPratinjau.color), `${Math.max(13, 14 / skala)}px ui-monospace, monospace`)
  }
  if (instrumen) gambarInstrumen(ctx, instrumen, skala)
  if (instrumenKu) gambarInstrumen(ctx, instrumenKu, skala)
  if (kursor) {
    // Titik pena sebagai penunjuk: murid melihat ke mana guru menunjuk,
    // bukan hanya apa yang sudah ditulis.
    // Di HP murid lebih kecil dan pudar (layar kecil, titik besar menutupi
    // tulisan); TV kelas tetap besar supaya terlihat dari belakang ruangan.
    const [rTitik, aTitik, rLingkar, aLingkar] = sebagaiMurid ? [3, 0.5, 8, 0.12] : [5, 0.85, 14, 0.25]
    ctx.beginPath()
    ctx.arc(kursor.x, kursor.y, rTitik / skala, 0, Math.PI * 2)
    ctx.fillStyle = warnaToken('accent')
    ctx.globalAlpha = aTitik
    ctx.fill()
    ctx.globalAlpha = aLingkar
    ctx.beginPath()
    ctx.arc(kursor.x, kursor.y, rLingkar / skala, 0, Math.PI * 2)
    ctx.fill()
    ctx.globalAlpha = 1
  }
  ctx.restore()
}

function bingkai() {
  if (kotorDasar) {
    kotorDasar = false
    gambarDasar()
  }
  if (kotorAktif) {
    kotorAktif = false
    gambarAktif()
  }
  requestAnimationFrame(bingkai)
}

/* ── Data ──────────────────────────────────────────────────────────── */

/**
 * Beri tahu server kanvas mana yang diikuti HP murid ini: server lalu tidak
 * mengirim goresan dari kanvas lain (goresan murid lain di kanvas pribadinya,
 * dsb.) yang dulu diterima lalu dibuang sendiri oleh tiap HP. TV kelas tidak
 * menyaring apa pun (ia mengikuti guru ke kanvas mana saja).
 */
let lihatTerakhir = ''
function laporLihat(paksa = false, tambahan?: string) {
  if (!sebagaiMurid) return
  const set = [...new Set([tambahan, idSketsa, kanvasSaya, kanvasPribadi, kanvasGrup].filter((x): x is string => !!x))].sort()
  if (!set.length) return
  const kunci = set.join(',')
  if (!paksa && kunci === lihatTerakhir) return
  lihatTerakhir = kunci
  kirim({ t: 'lihat', kanvas: set })
}

async function muatSketsa(id: string) {
  // Dilaporkan SEBELUM memuat: goresan yang datang selagi memuat harus tetap
  // sampai ke sini (diantrekan di ubahTertunda), bukan disaring server.
  laporLihat(false, id)
  sedangMemuat = id
  try {
    // Versi ringan: gambar tempelan diganti URL yang di-cache browser, jadi
    // yang lewat Wi-Fi tiap muat ulang hanya goresannya — bukan puluhan MB PDF.
    const teks = await api<string | object>(`/api/canvas/${encodeURIComponent(id)}/ringan`)
    const data = (typeof teks === 'string' ? JSON.parse(teks) : teks) as BerkasKanvas
    sketsa = {
      ...data,
      strokes: data.strokes ?? [],
      images: (data.images ?? []).map((g) => ({ ...g, src: srcUntukLayar(g.src) })),
      objects: data.objects ?? [],
      texts: data.texts ?? [],
    }
    if (idSketsa !== id) bebas = false
    idSketsa = id
    // Yang terakhir dilihat = yang dibuka saat Mac mati (isinya disimpan sw.js).
    // Riwayat hari lampau tidak dihitung: itu cuma mampir.
    if (sebagaiMurid && muridId && !luring && !melihatRiwayat) tulisSimpanan(KUNCI_TERAKHIR, { murid: muridId, id })
    // Goresan hidup yang sudah masuk berkas tidak perlu digambar dua kali.
    const ada = new Set(sketsa.strokes.map((c) => c.id))
    for (const k of Array.from(goresanHidup.keys())) if (ada.has(k)) goresanHidup.delete(k)
    // Gambar tempelan dimuat dulu supaya bingkai pertama tidak bolong.
    for (const g of sketsa.images ?? []) muatGambar(g.src, () => (kotorDasar = true))
    hitungTampilan()
    kotorDasar = true
    kotorAktif = true
    // Siaran yang tiba selagi memuat diterapkan sekarang, urut kedatangan.
    const antre = ubahTertunda.get(id) ?? []
    ubahTertunda.delete(id)
    for (const p of antre) terima(p)
  } catch (e) {
    tampilkanStatus(`Could not load the sketch: ${e instanceof Error ? e.message : String(e)}`, true)
  } finally {
    if (sedangMemuat === id) sedangMemuat = null
  }
}

function jadwalkanMuatUlang() {
  if (timerMuat) window.clearTimeout(timerMuat)
  // Perubahan yang terlihat sudah datang lewat pesan 'ubah'; muat ulang
  // berkas penuh cukup menyusul sedikit lebih santai — pada sketsa 20 MB,
  // memuatnya tiap jeda tulis justru yang membuat TV tersendat.
  timerMuat = window.setTimeout(() => {
    timerMuat = null
    if (idSketsa) void muatSketsa(idSketsa)
  }, 1200)
}

async function sketsaTerbaru(): Promise<string | null> {
  try {
    const r = await api<{ id: string | null }>('/api/kelas/terbaru')
    return r.id ?? null
  } catch {
    return null
  }
}

/** Formulir PIN kecil di layar pesan. */
function mintaPin(salah: boolean): Promise<string> {
  return new Promise((selesai) => {
    tampilkanPesan(
      `${salah ? 'That PIN was not accepted.' : 'Enter the class PIN from the teacher.'}` +
        `<form id="form-pin" style="margin-top:14px;display:flex;gap:8px;justify-content:center">` +
        `<input id="isi-pin" inputmode="numeric" pattern="[0-9]*" maxlength="8" placeholder="PIN" style="font:inherit;font-size:22px;letter-spacing:0.3em;text-align:center;width:150px;padding:8px;border-radius:10px;border:1px solid var(--line-strong)">` +
        `<button type="submit" style="font:inherit;font-size:16px;padding:8px 16px;border-radius:10px;border:0;background:var(--accent);color:#fff">Join</button></form>`,
    )
    pesanEl.style.pointerEvents = 'auto'
    const form = document.getElementById('form-pin') as HTMLFormElement
    const isi = document.getElementById('isi-pin') as HTMLInputElement
    isi.focus()
    form.onsubmit = (e) => {
      e.preventDefault()
      const v = isi.value.replace(/\D/g, '')
      if (v.length < 4) return
      simpanPin(v)
      tampilkanPesan(null)
      selesai(v)
    }
  })
}

/* ── Pesan langsung ────────────────────────────────────────────────── */

/**
 * Bolehkah pesan dari `src` diikuti layar ini?
 *
 * TV mengikuti editor yang sedang aktif, siapa pun itu — tidak ada lagi
 * pembagian ruangan. Grup boleh mengesampingkan lewat `arah`: mengikuti satu
 * editor tertentu, atau tidak mengikuti siapa pun karena dipaku ke satu
 * sketsa. Murid sendiri tidak lewat sini untuk urusan kanvas — mereka selalu
 * dipaku ke `kanvasSaya` (lihat pengecekan idKanvas di `terima`).
 */
/** Editor yang baru saja membuka pertanyaan saya/grup saya: diikuti apa pun kanvasnya. */
let sumberPaksa: string | null = null
/**
 * Kanvas saya (kalau sendiri) atau kanvas grup saya (kalau bergrup). Murid
 * selalu di sini — diisi dari server begitu masuk dan disegarkan berkala,
 * bukan cuma saat guru membuka pertanyaan, supaya murid selalu berada di
 * kanvasnya sendiri kapan pun, tidak pernah melihat kanvas anak lain.
 */
let kanvasSaya: string | null = null
/**
 * Setiap murid punya kanvas PRIBADI hari ini dan, kalau bergrup, kanvas GRUP
 * hari ini. Murid memilih mana yang ditampilkan (tombol 👤/👥); pilihannya
 * diingat. Saat guru aktif di kanvas grup, murid yang sedang di kanvas
 * pribadinya dipindah otomatis ke kanvas grup, dengan tombol "Back to my canvas".
 */
let kanvasPribadi: string | null = null
let kanvasGrup: string | null = null
const KUNCI_PILIHAN_KANVAS = 'exact-canvas-pilihan'
let pilihanKanvas: 'grup' | 'pribadi' = (() => {
  try {
    // `?kanvas=pribadi`: datang dari Practice sesudah mengirim hasil latihan ke guru.
    if (params.get('kanvas') === 'pribadi') {
      localStorage.setItem(KUNCI_PILIHAN_KANVAS, 'pribadi')
      return 'pribadi'
    }
    return localStorage.getItem(KUNCI_PILIHAN_KANVAS) === 'pribadi' ? 'pribadi' : 'grup'
  } catch {
    return 'grup'
  }
})()
/** Dipindah otomatis ke kanvas grup karena grup sedang dibahas. */
let otomatisKeGrup = false
/** Terakhir murid sendiri mencoret — selama itu tidak dipindah otomatis. */
let terakhirCoretSendiri = 0
/** Murid memilih tetap di kanvasnya sendiri: tidak dipindah otomatis lagi sampai saat ini. */
let tetapPribadiSampai = 0

function simpanPilihanKanvas(p: 'grup' | 'pribadi') {
  pilihanKanvas = p
  try {
    localStorage.setItem(KUNCI_PILIHAN_KANVAS, p)
  } catch {
    /* penyimpanan tidak tersedia */
  }
}

function kanvasPilihan(): string | null {
  if (pilihanKanvas === 'pribadi' && kanvasPribadi) return kanvasPribadi
  return kanvasGrup ?? kanvasPribadi
}

function perbaruiTombolKanvas() {
  const t = el('tombol-kanvas')
  t.hidden = !kanvasGrup || !kanvasPribadi
  const diPribadi = !!kanvasPribadi && kanvasSaya === kanvasPribadi
  // Tombol menunjukkan tujuan, bukan tempat sekarang.
  t.textContent = diPribadi ? '👥 Group canvas' : '👤 My canvas'
  el('kembali-pribadi').hidden = !(otomatisKeGrup && kanvasGrup && kanvasSaya === kanvasGrup)
}

/** Tampilkan salah satu kanvas saya. */
async function keKanvas(id: string | null) {
  if (!id) return
  if (id !== kanvasSaya || id !== idSketsa) {
    kanvasSaya = id
    sumber = null
    goresanHidup.clear()
    kursor = null
    await muatSketsa(id)
    pandanganSumber = null
    muatSatuHalaman()
    kotorAktif = true
  }
  perbaruiTombolKanvas()
}

/** Grup belajar saya sekarang, kalau ada — dipakai tombol "Group" di bilah. */
let grupSaya: { id: string; nama: string } | null = null
/** Sedang melihat kanvas grup dari hari lampau (baca saja) — bukan kanvasSaya. */
let melihatRiwayat = false

function bolehIkuti(src: string | undefined): boolean {
  if (!src) return false
  if (src === sumberPaksa) return true
  // TV kelas (bukan HP murid) hanya mengikuti guru utama: guru pembantu yang
  // sedang membahas pertanyaan seorang anak tidak merebut layar kelas.
  if (!sebagaiMurid && !arah?.startsWith('editor:')) {
    const k = useSinkron.getState().klien.find((x) => x.id === src)
    if (k?.guru) return false
  }
  if (arah?.startsWith('sketsa:')) return false
  if (arah?.startsWith('editor:')) return src === arah.slice(7)
  return true
}

function gantiSumber(p: PesanLangsung) {
  if (p.src && p.src !== sumber) {
    sumber = p.src
    const k = useSinkron.getState().klien.find((x) => x.id === sumber)
    namaSumber = k ? k.nama : 'editor'
    tampilkanStatus(`Following ${namaSumber}`)
    goresanHidup.clear()
    objekPratinjau = null
    instrumen = null
    kursor = null
  }
}

function terima(p: PesanLangsung) {
  if (p.t === 'data') {
    if (p.kanal === 'canvas') {
      // Hanya kanvas yang sedang ditampilkan, dan hanya bila isinya belum
      // sampai lewat pesan langsung. Dulu SETIAP simpanan kanvas mana pun
      // (termasuk kanvas pribadi murid lain, tiap 1,2 detik) membuat semua HP
      // mengunduh ulang kanvasnya sendiri — berat di HP dan di Cloudflare.
      const d = p.payload as { id?: string; langsung?: boolean } | null | undefined
      if ((!d?.id || d.id === idSketsa) && !d?.langsung) jadwalkanMuatUlang()
    }
    if (p.kanal === 'kelas') {
      void segarkanSaya()
      const apa = (p.payload as { apa?: string } | undefined)?.apa
      if (tabInfo && (apa === 'agenda' || apa === 'catatan' || apa === 'notes')) void bukaInfo(tabInfo)
    }
    return
  }
  if (p.t === 'bahas') {
    terimaBahas(p.tanya as { murid: string; nama: string; anggota?: string[]; grup?: string | null })
    return
  }
  if (p.t === 'panggil') {
    if (sebagaiMurid && p.murid === muridId) terimaPanggil(String(p.guru ?? 'the teacher'))
    return
  }
  if (p.t === 'tertinggal' || p.t === 'segarkan') {
    // Sambungan ini sempat tertinggal, putus, atau halaman dibekukan di latar:
    // yang terlewat sudah tersimpan di server — muat dari sana.
    jadwalkanMuatUlang()
    if (p.t === 'segarkan') {
      // Sambungan baru di server belum tahu kanvas yang diikuti: lapor lagi.
      laporLihat(true)
      void segarkanSaya()
    }
    return
  }
  if (p.t === 'izin') {
    if (p.murid === muridId) terapkanIzin(p.boleh === true, (p.sketsa as string | null) ?? null)
    return
  }
  if (p.t === 'kalkulator') {
    if (sebagaiMurid && p.murid === muridId && terapkanKalkulator(p.aktif === true))
      tampilkanStatus(p.aktif === true ? '🧮 Your teacher turned on the calculator (button at the bottom).' : '🧮 Your teacher turned off the calculator.')
    return
  }
  if (p.t === 'proktor') {
    if (sebagaiMurid && p.murid === muridId) terapkanProktor(p.aktif === true, (p.kunciKanvas as number | null) ?? null)
    return
  }
  if (p.dariMurid) {
    // Goresan murid berizin di kanvasnya: tampil di semua layar yang sedang
    // membuka kanvas itu, tanpa mengubah siapa yang diikuti.
    if (p.idKanvas !== idSketsa) return
    if (p.t === 'titik' || p.t === 'goresan-selesai' || p.t === 'ubah') terapkanPesan(p)
    return
  }
  if (!bolehIkuti(p.src)) return
  if (
    sebagaiMurid &&
    modeCoret &&
    p.aktif !== false &&
    ['goresan', 'titik', 'objek', 'ubah', 'instrumen'].includes(p.t) &&
    typeof p.idKanvas === 'string' &&
    (p.idKanvas === kanvasSaya || p.idKanvas === kanvasGrup) &&
    useSinkron.getState().klien.find((x) => x.id === p.src)?.guru
  ) {
    tawarkanIkuti(p.idKanvas)
  }
  // Guru aktif di kanvas grup saya sementara saya di kanvas pribadi: pindah
  // otomatis ke grup (bisa kembali) — kecuali saya baru saja mencoret sendiri.
  if (
    sebagaiMurid &&
    !melihatRiwayat &&
    kanvasGrup &&
    p.idKanvas === kanvasGrup &&
    kanvasSaya === kanvasPribadi &&
    p.aktif !== false &&
    ['goresan', 'titik', 'objek', 'ubah', 'instrumen'].includes(p.t) &&
    Date.now() - terakhirCoretSendiri > 20_000 &&
    Date.now() > tetapPribadiSampai
  ) {
    otomatisKeGrup = true
    void keKanvas(kanvasGrup)
    tampilkanStatus('The teacher is discussing your group — tap "Back to my canvas" to leave')
    return
  }
  // Guru sedang di kanvas anak lain: layar ini tidak pernah pindah ke sana —
  // murid selalu di kanvasnya sendiri, titik.
  if (kanvasSaya && typeof p.idKanvas === 'string' && p.idKanvas !== kanvasSaya) return
  // Editor yang sedang bekerja diikuti; denyut dari editor yang diam tidak
  // merebut layar. Sumber pertama diambil dari siapa pun yang bersuara.
  const aktifDariPengirim = p.aktif !== false
  if (p.src !== sumber && !(aktifDariPengirim || sumber === null)) return
  // Menghapus dan mengubah bentuk juga aktivitas: guru yang pindah dari tablet
  // ke Mac lalu langsung menghapus harus tetap diikuti.
  if (['pandangan', 'goresan', 'titik', 'instrumen', 'objek', 'ubah'].includes(p.t) && aktifDariPengirim) gantiSumber(p)
  else if (sumber === null) gantiSumber(p)
  if (p.src !== sumber) return

  // Murid yang menggeser/memperbesar layarnya sendiri (bebas) tidak diikutkan ke kamera guru
  // selama JEDA_BEBAS_MS sejak gesernya yang terakhir. Sesudah jeda itu, coretan guru berikutnya
  // menariknya kembali (kembaliIkuti); sebelum itu hanya tombol "Follow the teacher" yang
  // mengembalikannya. Pandangan guru tetap dicatat, jadi layar langsung pindah ke posisi guru sekarang.
  if (bebas && !modeCoret && (p.t === 'goresan' || p.t === 'instrumen' || p.t === 'objek') && p.src === sumber
      && Date.now() - terakhirBebasMs >= JEDA_BEBAS_MS) {
    kembaliIkuti()
  }
  // Sedang mencoret: pandangan guru tidak menggeser layar ini — tetapi kalau
  // guru sedang aktif di kanvas ini/grup, murid ditawari ikut (tawarkanIkuti).
  if (modeCoret && p.t === 'pandangan') return

  terapkanPesan(p)
}

/** Terapkan satu pesan langsung ke keadaan gambar. */
function terapkanPesan(p: PesanLangsung) {
  switch (p.t) {
    case 'pandangan': {
      pandanganSumber = { tampilan: p.tampilan as Tampilan, layar: p.layar as { w: number; h: number } }
      const id = p.idKanvas as string | null
      // Lagi melihat riwayat hari lampau: jangan ditarik balik ke kanvas hari
      // ini hanya karena guru menggeser pandangannya di sana.
      if (melihatRiwayat) break
      if (id && id !== idSketsa) void muatSketsa(id)
      else hitungTampilan()
      break
    }
    case 'goresan': {
      if (p.idKanvas && p.idKanvas !== idSketsa) break
      const c = p.c as Coretan
      goresanHidup.set(c.id, { ...c, points: [...c.points] })
      kotorAktif = true
      break
    }
    case 'titik': {
      if (p.idKanvas && p.idKanvas !== idSketsa) break
      let c = goresanHidup.get(p.id as string)
      if (!c && p.meta) {
        c = { ...(p.meta as Omit<Coretan, 'points'>), points: [] }
        goresanHidup.set(c.id, c)
      }
      if (!c) break
      const titik = p.titik as [number, number, number][]
      const dari = p.dari as number
      c.points.length = Math.min(c.points.length, dari)
      c.points.push(...titik)
      kotorAktif = true
      break
    }
    case 'goresan-selesai': {
      const c = goresanHidup.get(p.id as string)
      if (c && p.batal) goresanHidup.delete(c.id)
      kotorAktif = true
      break
    }
    case 'objek':
      if (p.idKanvas && p.idKanvas !== idSketsa) break
      objekPratinjau = (p.o as Objek | null) ?? null
      kotorAktif = true
      break
    case 'instrumen':
      if (p.idKanvas && p.idKanvas !== idSketsa) break
      instrumen = (p.i as Instrumen | null) ?? null
      kotorAktif = true
      break
    case 'kursor':
      if (p.idKanvas && p.idKanvas !== idSketsa) break
      kursor = typeof p.x === 'number' ? { x: p.x as number, y: p.y as number } : null
      kotorAktif = true
      break
    case 'ubah': {
      // Hapusan dan perubahan diterapkan seketika; berkas penuh menyusul.
      // Siaran untuk sketsa lain: kalau sketsa itu sedang dimuat (guru baru
      // berpindah), tahan dan terapkan sesudahnya; kalau bukan, abaikan.
      const idUbah = p.idKanvas as string | undefined
      if (idUbah && idUbah !== idSketsa) {
        if (idUbah === sedangMemuat) {
          const antre = ubahTertunda.get(idUbah) ?? []
          antre.push(p)
          ubahTertunda.set(idUbah, antre)
        }
        break
      }
      if (!sketsa) break
      const hapus = (p.hapus ?? {}) as { coretan?: string[]; objek?: string[]; teks?: string[]; gambar?: string[] }
      const tambah = (p.tambah ?? {}) as { coretan?: Coretan[]; objek?: Objek[]; gambar?: Gambar[] }
      const hc = new Set(hapus.coretan ?? [])
      const ho = new Set(hapus.objek ?? [])
      const ht = new Set(hapus.teks ?? [])
      const hg = new Set(hapus.gambar ?? [])
      if (hg.size || tambah.gambar?.length) {
        sketsa.images = (sketsa.images ?? []).filter((g) => !hg.has(g.id))
        for (const g of tambah.gambar ?? []) {
          if (!sketsa.images.some((x) => x.id === g.id)) {
            sketsa.images.push(g)
            muatGambar(g.src, () => (kotorDasar = true))
          }
        }
      }
      for (const id of hc) goresanHidup.delete(id)
      const upsert = <T extends { id: string }>(lama: T[], buang: Set<string>, baru: T[]): T[] => {
        const petaBaru = new Map(baru.map((x) => [x.id, x]))
        const hasil = lama.filter((x) => !buang.has(x.id)).map((x) => petaBaru.get(x.id) ?? x)
        const ada = new Set(hasil.map((x) => x.id))
        for (const x of baru) if (!ada.has(x.id)) hasil.push(x)
        return hasil
      }
      sketsa.strokes = upsert(sketsa.strokes, hc, tambah.coretan ?? [])
      sketsa.objects = upsert(sketsa.objects ?? [], ho, tambah.objek ?? [])
      if (ht.size) sketsa.texts = (sketsa.texts ?? []).filter((t) => !ht.has(t.id))
      kotorDasar = true
      kotorAktif = true
      break
    }
  }
}

/* ── Mulai ─────────────────────────────────────────────────────────── */

async function mulai() {
  if (perluPilih) sebagaiMurid = (await layarPilih()) === 'murid'
  let pin = ''
  if (sebagaiMurid) {
    // Murid masuk dengan akun; PIN kelas hanya diketik sekali saat mendaftar
    // dan tidak pernah ada di alamat HP-nya.
    document.documentElement.classList.add('hp')
    pasangLuring()
    await layarAkun()
    await layarMasuk()
    kabariInduk('siap', { murid: muridId, nama: namaSaya })
  } else {
    // TV tidak bisa mengetik: tautannya membawa PIN, atau diminta sekali.
    pin = pinTersimpan() ?? ''
    for (;;) {
      if (!pin) pin = await mintaPin(false)
      try {
        await api('/api/vault')
        break
      } catch {
        pin = await mintaPin(true)
      }
    }
  }

  const wsUrl = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`
  mulaiSinkron({
    url: wsUrl,
    pin,
    peran: 'tv',
    nama: sebagaiMurid ? namaSaya : `${namaPerangkat()} (TV)`,
    murid: muridId || undefined,
    sesi: sebagaiMurid ? sesiAktif() : undefined,
  })
  dengarkanLangsung(terima)
  if (sebagaiMurid) {
    pasangBilahMurid()
    pasangGestur()
    pasangCoret()
    pasangSembunyiBilah()
    pasangLayarPenuh()
    void pasangJalur()
    // Masuk pertama hari ini: minta nilai ulangan terbaru & konfirmasi jadwal les.
    window.setTimeout(() => void bukaHarian(true), 1500)
    pasangNotif()
    // Goresan yang belum dipastikan tersimpan di server lebih dari 15 detik:
    // beri tahu, supaya anak tidak menutup halaman dan mengira sudah aman.
    {
      let sejak = 0
      window.setInterval(() => {
        if (jumlahBelumDiakui() === 0) {
          if (sejak && Date.now() - sejak > 15_000) tampilkanStatus('Your drawing is saved.')
          sejak = 0
          return
        }
        if (!sejak) sejak = Date.now()
        else if (Date.now() - sejak > 15_000) tampilkanStatus('Connection is weak — your drawing will be saved when it comes back. Keep this page open.', true)
      }, 5_000)
    }
    el('tombol-info').onclick = () => void bukaInfo('agenda')
    // Dari notifikasi agenda/catatan: langsung buka tabnya.
    {
      const t = params.get('info')
      if (t === 'agenda' || t === 'catatan') window.setTimeout(() => void bukaInfo(t), 1800)
    }
    // Ditunggu, bukan dilepas: kanvas sendiri/grup harus sudah terpasang
    // sebelum jatuh ke sketsa terakhir kelas di bawah — kalau tidak, muatan
    // sketsa kelas bisa datang belakangan dan menimpa kanvas anak itu.
    if (luring) {
      await bukaCatatanTerakhir()
    } else {
      await segarkanSaya()
    }
    window.setInterval(() => void segarkanSaya(), 20_000)
  }

  let serverDikenal: string | null = null
  useSinkron.subscribe((s) => {
    // Aplikasi Mac dibuka ulang: halaman ini memuat ulang supaya selalu
    // menjalankan versi yang sama dengan Mac-nya. TV tidak punya tombol reload
    // yang gampang dijangkau, jadi ia mengurus dirinya sendiri.
    if (s.server) {
      if (serverDikenal && serverDikenal !== s.server) {
        location.reload()
        return
      }
      serverDikenal = s.server
    }
    // Dibuka tanpa Mac, dan Mac kini menjawab: mulai ulang lewat alur biasa
    // (masuk kelas, kanvas terbaru, izin coret).
    // Dibatasi sekali per menit: kalau "luring" tadi cuma karena sinyal lambat
    // (Mac sebenarnya hidup), jangan sampai halaman memuat ulang terus-menerus.
    if (luring && s.status === 'tersambung') {
      let terakhir = 0
      try {
        terakhir = Number(sessionStorage.getItem('exact-muat-ulang-luring') ?? 0)
        sessionStorage.setItem('exact-muat-ulang-luring', String(Date.now()))
      } catch {
        /* abaikan */
      }
      if (Date.now() - terakhir > 60_000) {
        location.reload()
        return
      }
    }
    if (s.serverMati) tampilkanPesan('Sharing was turned off on the Mac.<small>Turn it on again in Settings → Share on this network.</small>')
    else if (s.status === 'menyambung') tampilkanStatus(luring ? PESAN_LURING : 'Reconnecting…', true)
    else if (s.status === 'tersambung') {
      tampilkanPesan(null)
      tampilkanStatus(namaSumber ? `Following ${namaSumber}` : 'Connected — waiting for the teacher')
    }
    if (sumber && (!s.klien.some((k) => k.id === sumber) || !bolehIkuti(sumber))) {
      // Editor yang diikuti pergi atau pindah ruangan; siapa pun yang bergerak
      // berikutnya di ruangan ini yang diikuti.
      sumber = null
      kursor = null
      goresanHidup.clear()
      kotorAktif = true
    }
  })

  // Murid yang sudah punya kanvasnya sendiri tidak perlu sketsa terakhir
  // kelas — itu cuma cadangan supaya layar tidak kosong (TV, atau jaringan
  // sedang putus saat masuk; siklus segarkanSaya berikutnya membetulkannya).
  const awal = sebagaiMurid && (kanvasSaya || luring) ? null : await sketsaTerbaru()
  if (awal) {
    await muatSketsa(awal)
    // Belum ada sumber: muat satu halaman penuh supaya layar tidak kosong.
    const k = kertasDari(sketsa?.paper)
    const { w, h } = ukuran()
    const lw = k.w > 0 ? k.w + 48 : 1200
    const lh = k.w > 0 ? k.h + 48 : 800
    const skala = Math.min(w / lw, h / lh)
    tampilan = { skala, x: (w - (lw - 48) * skala) / 2, y: 24 * skala }
    kotorDasar = true
  }

  window.addEventListener('resize', () => {
    // Sedang mencoret: zoom yang diatur murid sendiri dipertahankan; kalau
    // tidak, membuka papan ketik atau memutar layar melempar pandangannya.
    if (!modeCoret) hitungTampilan()
    kotorDasar = true
    kotorAktif = true
  })

  // Layar tidak boleh tidur di tengah pelajaran — kecuali murid sengaja
  // memilih mode menunggu, yang melepasnya supaya HP boleh terkunci.
  await mintaWakeLock()
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && !modeTunggu) void mintaWakeLock()
  })

  requestAnimationFrame(bingkai)
}


/* ── Proctor ───────────────────────────────────────────────────────── */
//
// Guru menyalakan proctor per murid dari panel Class. Murid yang diawasi dan
// meninggalkan halaman ini (pindah aplikasi/tab, layar mati) lebih dari
// BATAS_PERGI_MS terkunci kanvasnya sampai guru membukanya. Server yang
// menghitung waktunya (lihat `awasi_pergi`); HP ini hanya melapor, ditambah
// cadangan: kembali setelah lewat batas → minta kunci sendiri, kalau
// sambungannya sempat putus sebelum laporan "pergi" sampai.
// Di dalam Exact Practice (embed) kanvas tidak mengawasi: ujiannya sendiri
// yang diawasi Practice. Tetapi papan itu melapor terlihat/tidaknya, supaya
// server tidak mengunci kanvas anak yang sedang latihan di Practice.

const BATAS_PERGI_MS = 30_000
let proktorAktif = false
let kunciKanvas: number | null = null
/** Baru menekan tombol Practice: pergi ke tab Practice tidak dihitung. */
let kePractice = false
let pergiLokalSejak: number | null = null

function diawasi() {
  return sebagaiMurid && proktorAktif && !tertanam
}

function laporFokus() {
  const tersembunyi = document.visibilityState !== 'visible'
  kirim({
    t: 'fokus',
    aktif: !tersembunyi && document.hasFocus(),
    tunggu: modeTunggu,
    // Papan guru di dalam Practice (tertanam) juga melapor: selama tab
    // Practice itu terlihat, server tahu murid masih di kelas dan tidak
    // mengunci kanvasnya walau tab Canvas-nya sendiri ditinggal.
    pergi: sebagaiMurid && proktorAktif && tersembunyi && !kePractice,
  })
}

function catatPergiLokal() {
  if (document.visibilityState !== 'visible') {
    if (pergiLokalSejak === null && diawasi() && !kePractice) pergiLokalSejak = Date.now()
    return
  }
  kePractice = false
  const sejak = pergiLokalSejak
  pergiLokalSejak = null
  if (sejak === null || !diawasi() || kunciKanvas) return
  const detik = Math.round((Date.now() - sejak) / 1000)
  if (Date.now() - sejak > BATAS_PERGI_MS) {
    // Server yang memutuskan: bisa jadi selama itu anak sedang latihan di
    // Practice (papan guru di sana terlihat) — itu tidak dihitung pergi.
    // Kalau memang dikunci, kabar proctor-nya datang lewat sambungan ini.
    kirim({ t: 'kembali', lamaMs: Date.now() - sejak })
  } else if (detik >= 3) {
    tampilkanStatus(`You left the page for ${detik} s. More than ${BATAS_PERGI_MS / 1000} s locks your canvas.`)
  }
}

function terapkanProktor(aktif: boolean, kunci: number | null) {
  const sebelumnya = proktorAktif
  proktorAktif = aktif
  kunciKanvas = aktif ? kunci : null
  // Mode menunggu melepas layar supaya HP boleh terkunci — itu sama dengan
  // meninggalkan halaman, jadi tidak ditawarkan untuk murid yang diawasi.
  const tunggu = document.getElementById('tombol-tunggu')
  if (tunggu) tunggu.hidden = diawasi()
  if (aktif && !sebelumnya && !tertanam) {
    tampilkanStatus(`👁 Proctor is on: leaving this page for more than ${BATAS_PERGI_MS / 1000} s locks your canvas.`)
  }
  tampilkanKunciKanvas(!!kunciKanvas)
  el('tombol-coret').hidden = !izinCoret.boleh && !bisaCoretSendiri()
  laporFokus()
}

function tampilkanKunciKanvas(terkunci: boolean) {
  let lapis = document.getElementById('kunci-proktor')
  if (!terkunci) {
    lapis?.remove()
    return
  }
  if (lapis) return
  if (modeTunggu) void keluarModeTunggu('')
  lapis = document.createElement('div')
  lapis.id = 'kunci-proktor'
  lapis.setAttribute('role', 'alertdialog')
  lapis.style.cssText =
    'position:fixed;inset:0;z-index:2147483000;display:flex;align-items:center;justify-content:center;padding:24px;' +
    'background:rgba(15,15,20,.92);color:#fff;text-align:center;font:500 16px/1.5 system-ui,-apple-system,sans-serif;touch-action:none'
  lapis.innerHTML =
    '<div style="max-width:360px"><div style="font-size:44px;line-height:1">🔒</div>' +
    '<h2 style="margin:12px 0 6px;font-size:22px">Canvas locked</h2>' +
    `<p style="margin:0;opacity:.85">You left this page for more than ${BATAS_PERGI_MS / 1000} seconds while proctored. ` +
    'Ask your teacher to unlock it.</p></div>'
  // Telan semua sentuhan supaya kanvas di belakangnya tidak bisa dipakai.
  for (const e of ['pointerdown', 'pointermove', 'pointerup', 'touchstart', 'touchmove', 'wheel', 'keydown'])
    lapis.addEventListener(e, (ev) => {
      ev.stopPropagation()
      ev.preventDefault()
    }, { passive: false })
  document.body.appendChild(lapis)
}

/* ── Wake lock ─────────────────────────────────────────────────────── */

type Sentinel = { release: () => Promise<void> }
let sentinel: Sentinel | null = null

async function mintaWakeLock() {
  try {
    const n = navigator as Navigator & { wakeLock?: { request: (t: 'screen') => Promise<Sentinel> } }
    sentinel = (await n.wakeLock?.request('screen')) ?? null
  } catch {
    /* tidak didukung — pengaturan hemat daya perangkat yang menentukan */
  }
}

async function lepasWakeLock() {
  try {
    await sentinel?.release()
  } catch {
    /* sudah lepas */
  }
  sentinel = null
}

/* ── Murid (HP) ────────────────────────────────────────────────────── */

/**
 * Mode menunggu: layar dihitamkan dan wake lock dilepas, jadi HP boleh
 * meredup atau terkunci sendiri sambil menunggu giliran. Guru melihatnya
 * sebagai lampu biru, bukan merah. Berakhir saat pertanyaannya dibahas,
 * saat status antreannya berubah jadi "dibahas", atau saat layar diketuk.
 */
let modeTunggu = false

const el = (id: string) => document.getElementById(id) as HTMLElement

/** peran 'guru' = guru pembantu: dialihkan ke editor (/admin) dengan sesi yang sama. */
type Akun = { id: string; nama: string; hp: string; disetujui?: boolean; peran?: string | null }

/* ── Tanpa Mac ─────────────────────────────────────────────────────── */

/**
 * Mac guru mati (tunnel Cloudflare menjawab 5xx) atau HP sedang tanpa
 * internet: anak tetap bisa membuka halaman ini dan melihat kanvas terakhir
 * yang ia lihat — halaman dan isi kanvasnya disimpan service worker (sw.js),
 * akun dan id kanvasnya di sini. Hanya lihat: coret, tanya, dsb. butuh Mac.
 * Begitu Mac menjawab lagi, halaman memuat ulang ke alur biasa.
 */
let luring = false
const KUNCI_AKUN = 'exact-murid-akun'
const KUNCI_TERAKHIR = 'exact-murid-kanvas-terakhir'
const PESAN_LURING = "Offline — the teacher's Mac is off. Showing your last notes (view only)."

/** Galat ini berarti Mac tidak terjangkau — bukan Mac yang menolak (401 dsb.). */
function galatLuring(err: unknown): boolean {
  const s = (err as { status?: unknown } | null)?.status
  return typeof s !== 'number' || s >= 500
}

function bacaSimpanan<T>(kunci: string): T | null {
  try {
    const t = localStorage.getItem(kunci)
    return t ? (JSON.parse(t) as T) : null
  } catch {
    return null
  }
}

function tulisSimpanan(kunci: string, nilai: unknown): void {
  try {
    if (nilai === null) localStorage.removeItem(kunci)
    else localStorage.setItem(kunci, JSON.stringify(nilai))
  } catch {
    /* penyimpanan browser dimatikan */
  }
}

function simpanAkun(a: Akun): void {
  tulisSimpanan(KUNCI_AKUN, { id: a.id, nama: a.nama, hp: a.hp, disetujui: a.disetujui, peran: a.peran ?? null })
}

/** Daftarkan service worker (juga dipakai notifikasi) supaya halaman ini terbuka tanpa Mac. */
function pasangLuring(): void {
  if (!('serviceWorker' in navigator) || !window.isSecureContext) return
  navigator.serviceWorker.register('/sw.js').catch(() => undefined)
  // Minta browser tidak membuang simpanan ini saat ruang HP menipis.
  void navigator.storage?.persist?.().catch(() => false)
}

/** Tampilkan kanvas terakhir yang dilihat murid ini di perangkat ini. */
async function bukaCatatanTerakhir(): Promise<void> {
  const t = bacaSimpanan<{ murid: string; id: string }>(KUNCI_TERAKHIR)
  if (!t || t.murid !== muridId) {
    tampilkanPesan("The teacher's Mac is off.<small>No notes are saved on this device yet. They will be next time you open the class while the Mac is on.</small>")
    return
  }
  await muatSketsa(t.id)
  if (!sketsa) {
    tampilkanPesan("The teacher's Mac is off.<small>Your last notes could not be opened on this device.</small>")
    return
  }
  pandanganSumber = null
  muatSatuHalaman()
  tampilkanStatus(PESAN_LURING, true)
}

/**
 * Akun yang belum diterima guru menunggu di sini, bertanya tiap beberapa
 * detik. Tanpa langkah ini siapa pun yang tahu PIN bisa masuk kelas.
 */
async function tungguPersetujuan(a: Akun): Promise<void> {
  if (a.disetujui) return
  const kotak = el('setuju')
  el('setuju-siapa').textContent = `${a.nama} · ${a.hp}`
  el('setuju-teks').textContent = 'Your account is registered. The teacher needs to accept it in the Class panel before you can join — this screen continues by itself.'
  el('setuju-keluar').onclick = () => void keluarAkun()
  kotak.classList.add('tampil')
  for (;;) {
    await new Promise((r) => setTimeout(r, 4000))
    try {
      const b = await api<Akun>('/api/akun/saya')
      if (b.disetujui) break
    } catch (err) {
      // Ditolak guru: akunnya hilang, mulai lagi dari layar akun.
      if ((err as { status?: number }).status === 401) {
        simpanSesi('')
        kotak.classList.remove('tampil')
        tampilkanStatus('Your registration was not accepted. Ask the teacher.', true)
        await layarAkun()
        return
      }
    }
  }
  kotak.classList.remove('tampil')
  bunyi('bahas')
}

/**
 * Akun guru pembantu yang masuk di halaman murid langsung dibawa ke editor
 * (/admin); editor membaca sesi yang sama dari penyimpanan browser, jadi tidak
 * perlu masuk kedua kali. Layar murid yang tertanam di Exact Practice tidak
 * dialihkan — di sana ia memang layar murid.
 */
function keEditorBilaGuru(a: Akun): boolean {
  if (a.peran !== 'guru' || !a.disetujui || tertanam) return false
  tampilkanStatus('Teacher account — opening the editor…')
  location.replace('/admin')
  return true
}

/**
 * Layar akun: masuk dengan nomor HP + sandi, atau daftar (nama, HP, sandi,
 * konfirmasi, kode kelas). Sesi yang masih berlaku melewati layar ini.
 */
async function layarAkun(): Promise<void> {
  if (sesiAktif()) {
    try {
      const a = await api<Akun>('/api/akun/saya')
      simpanAkun(a)
      if (keEditorBilaGuru(a)) return new Promise<void>(() => {})
      muridId = a.id
      namaSaya = a.nama
      await tungguPersetujuan(a)
      return
    } catch (err) {
      // Mac tidak terjangkau: sesinya JANGAN dibuang (dulu begitu, jadi tiap
      // Mac mati anak harus masuk ulang). Akun tersimpan dipakai untuk lihat saja.
      if (galatLuring(err)) {
        const a = bacaSimpanan<Akun>(KUNCI_AKUN)
        if (a?.id && a.disetujui && a.peran !== 'guru') {
          muridId = a.id
          namaSaya = a.nama
          luring = true
          return
        }
      } else {
        simpanSesi('')
      }
    }
  }
  await new Promise<void>((selesai) => {
    const kotak = el('akun')
    const form = el('form-akun') as HTMLFormElement
    const nama = el('akun-nama') as HTMLInputElement
    const hp = el('akun-hp') as HTMLInputElement
    const sandi = el('akun-sandi') as HTMLInputElement
    const ulang = el('akun-ulang') as HTMLInputElement
    const kode = el('akun-kode') as HTMLInputElement
    const galat = el('akun-galat')
    const kirim = el('akun-kirim') as HTMLButtonElement
    const catatan = el('akun-catatan')
    let daftar = false
    const pasangTab = () => {
      el('tab-masuk').classList.toggle('aktif', !daftar)
      el('tab-daftar').classList.toggle('aktif', daftar)
      nama.hidden = !daftar
      ulang.hidden = !daftar
      kode.hidden = !daftar
      nama.required = daftar
      ulang.required = daftar
      kode.required = daftar
      sandi.autocomplete = daftar ? 'new-password' : 'current-password'
      kirim.textContent = daftar ? 'Create account' : 'Sign in'
      catatan.textContent = daftar
        ? 'The class code is the PIN the teacher shows on the board. You only need it once.'
        : 'Your phone number is your username. Forgot the password? Ask the teacher to reset it.'
      galat.textContent = ''
    }
    el('tab-masuk').onclick = () => {
      daftar = false
      pasangTab()
    }
    el('tab-daftar').onclick = () => {
      daftar = true
      pasangTab()
    }
    try {
      hp.value = localStorage.getItem('exact-murid-hp') ?? ''
    } catch {
      /* abaikan */
    }
    pasangTab()
    kotak.classList.add('tampil')
    form.onsubmit = async (e) => {
      e.preventDefault()
      galat.textContent = ''
      if (daftar && sandi.value !== ulang.value) {
        galat.textContent = 'The two passwords are different.'
        return
      }
      kirim.disabled = true
      try {
        const a = daftar
          ? await api<Akun & { token: string }>('/api/akun/daftar', {
              method: 'POST',
              json: { nama: nama.value.trim(), hp: hp.value.trim(), sandi: sandi.value, kode: kode.value.trim() },
            })
          : await api<Akun & { token: string }>('/api/akun/masuk', {
              method: 'POST',
              json: { hp: hp.value.trim(), sandi: sandi.value },
            })
        simpanSesi(a.token)
        simpanAkun(a)
        muridId = a.id
        namaSaya = a.nama
        try {
          localStorage.setItem('exact-murid-hp', a.hp)
        } catch {
          /* abaikan */
        }
        kotak.classList.remove('tampil')
        if (keEditorBilaGuru(a)) return
        await tungguPersetujuan(a)
        selesai()
      } catch (err) {
        // Tanpa ini galatnya berisi halaman HTML galat Cloudflare (530).
        galat.textContent = galatLuring(err)
          ? "The teacher's Mac is off or you are offline. Try again later."
          : err instanceof Error
            ? err.message
            : String(err)
      } finally {
        kirim.disabled = false
      }
    }
  })
}

/** Keluar dari akun di HP ini dan mulai lagi dari layar masuk. */
async function keluarAkun() {
  try {
    await api('/api/akun/keluar', { method: 'POST' })
  } catch {
    /* sesi sudah tidak ada */
  }
  simpanSesi('')
  // HP bisa dipakai bergantian: catatan anak ini tidak boleh terbuka untuk berikutnya.
  tulisSimpanan(KUNCI_AKUN, null)
  tulisSimpanan(KUNCI_TERAKHIR, null)
  location.reload()
}

/** Tombol "Room N ▾": anak pindah ruangan tanpa memuat ulang. */
/**
 * Layar "Join the lesson": satu ketukan, tanpa pilihan ruangan lagi. Tetap
 * perlu ketukannya sendiri (bukan cuma lanjut dari layar akun) karena izin
 * audio (bunyi "dibahas") dan layar penuh hanya boleh diminta browser dari
 * ketukan pengguna — termasuk untuk murid lama yang sesinya sudah aktif dan
 * tidak melewati form akun sama sekali.
 */
function layarMasuk(): Promise<void> {
  return new Promise((selesai) => {
    const masuk = el('masuk')
    const form = el('form-masuk') as HTMLFormElement
    el('masuk-siapa').textContent = luring ? `Hi, ${namaSaya} — the teacher's Mac is off, you can still read your last notes` : `Hi, ${namaSaya}`
    el('masuk-keluar').onclick = () => void keluarAkun()
    if (luring) {
      const tombol = form.querySelector('button[type="submit"]')
      if (tombol) tombol.textContent = 'Open my notes'
    }
    masuk.classList.add('tampil')
    form.onsubmit = async (e) => {
      e.preventDefault()
      bunyi('diam')
      // Layar penuh tidak lagi diminta otomatis saat masuk (sering bermasalah,
      // dan iPhone tidak mendukungnya); murid memakai tombol ⛶ bila mau.
      if (!luring) {
        try {
          await api('/api/kelas/masuk', { method: 'POST', json: { murid: muridId, nama: namaSaya } })
        } catch (err) {
          // Mac mati di antara layar akun dan ketukan ini: tetap masuk, lihat saja.
          if (!galatLuring(err)) {
            tampilkanStatus(`Could not join: ${err instanceof Error ? err.message : String(err)}`, true)
            return
          }
          luring = true
        }
      }
      masuk.classList.remove('tampil')
      selesai()
    }
  })
}

/** Ambil grup/arah dan status pertanyaan sendiri dari server. */
async function segarkanSaya() {
  // Tanpa Mac: belum masuk kelas, jadi jangan pasang kanvas/izin coret di sini —
  // begitu Mac menjawab, halaman memuat ulang ke alur biasa (lihat mulai()).
  if (!sebagaiMurid || luring) return
  try {
    const r = await api<{
      grup: { id: string; nama: string; target: string | null } | null
      tanya: { id: string; status: string; urutan?: number } | null
      boleh?: boolean
      sketsa?: string | null
      kanvas?: string | null
      kanvasPribadi?: string | null
      kanvasGrup?: string | null
      zoom?: number
      duaJariUndo?: boolean
      proktor?: boolean
      kunciKanvas?: number | null
      kalkulator?: boolean
    }>(`/api/kelas/saya?murid=${encodeURIComponent(muridId)}`)
    terapkanProktor(r.proktor === true, r.kunciKanvas ?? null)
    terapkanKalkulator(r.kalkulator === true)
    kanvasPribadi = r.kanvasPribadi ?? null
    kanvasGrup = r.kanvasGrup ?? null
    terapkanIzin(r.boleh === true, r.sketsa ?? null)
    if (typeof r.duaJariUndo === 'boolean') duaJariUndoAktif = r.duaJariUndo
    if (typeof r.zoom === 'number') {
      const baru = Math.max(0.5, Math.min(1, r.zoom / 100))
      if (baru !== zoomMurid) {
        zoomMurid = baru
        hitungTampilan()
      }
    }
    grupSaya = r.grup ? { id: r.grup.id, nama: r.grup.nama } : null
    const arahBaru = r.grup?.target ?? null
    // Kanvas yang harus selalu ditampilkan: kalau grup diarahkan ke satu
    // sketsa tetap pakai itu, kalau tidak pakai kanvas grup/sendiri bawaan —
    // murid tidak pernah tanpa kanvas begitu satu sudah ada untuknya.
    // Kanvas yang sedang dibuka masih milik saya (misalnya dipindah otomatis
    // ke kanvas grup): biarkan; kalau tidak, pakai pilihan murid.
    const masihMilikku = !!kanvasSaya && (kanvasSaya === kanvasPribadi || kanvasSaya === kanvasGrup)
    const kanvasBaru = arahBaru?.startsWith('sketsa:')
      ? arahBaru.slice(7)
      : r.kanvasPribadi !== undefined
        ? masihMilikku && (otomatisKeGrup || sumberPaksa)
          ? kanvasSaya
          : kanvasPilihan()
        : (r.kanvas ?? null)
    if (arahBaru !== arah) arah = arahBaru
    if (kanvasBaru !== kanvasSaya) {
      kanvasSaya = kanvasBaru
      // Lagi melihat riwayat: jangan pindahkan layar yang sedang dilihat —
      // kanvasSaya tetap diperbarui di latar, dipakai begitu kembali ke hari ini.
      if (!melihatRiwayat) {
        sumber = null
        goresanHidup.clear()
        kursor = null
        if (kanvasSaya) {
          await muatSketsa(kanvasSaya)
          pandanganSumber = null
          muatSatuHalaman()
        }
        kotorAktif = true
      }
    }
    perbaruiTombolKanvas()
    laporLihat()
    tanyaSaya = r.tanya
    perbaruiStatusSaya()
    if (modeTunggu) {
      if (tanyaSaya?.status === 'dibahas') void keluarModeTunggu('Your question is being discussed — look at the board', true)
      else el('tunggu-antrean').textContent = tanyaSaya ? `Queue position #${tanyaSaya.urutan ?? '?'}` : 'No question in the queue'
    }
  } catch {
    /* jaringan sedang putus — coba lagi di siklus berikutnya */
  }
}

/** Sketsa yang dipaku: tampilkan halaman pertama penuh. */
function muatSatuHalaman() {
  const k = kertasDari(sketsa?.paper)
  const { w, h } = ukuran()
  const lw = k.w > 0 ? k.w + 48 : 1200
  const lh = k.w > 0 ? k.h + 48 : 800
  const skala = Math.min(w / lw, h / lh)
  tampilan = { skala, x: (w - (lw - 48) * skala) / 2, y: 24 * skala }
  kotorDasar = true
  kotorAktif = true
}

function perbaruiStatusSaya() {
  const st = el('status-saya')
  const paham = el('tombol-paham') as HTMLButtonElement
  if (!tanyaSaya) {
    st.innerHTML = ''
    paham.disabled = true
    return
  }
  paham.disabled = false
  st.innerHTML =
    tanyaSaya.status === 'dibahas'
      ? '<b>Your question is being discussed</b> — look at the board'
      : `Waiting · <b>#${tanyaSaya.urutan ?? '?'}</b> in the queue`
}

/** Paling banyak sekian foto sekaligus — sejalan dengan batas di server. */
const MAKS_FOTO = 8

let fotoDataList: string[] = []
let pdfData = ''
/** Lembar sedang dipakai untuk: '' pertanyaan, 'latihan' minta soal, 'print' minta cetak. */
let jenisLembar: '' | 'latihan' | 'print' = ''
/** Permintaan soal latihan: paling banyak 10 foto (plus satu PDF). */
const MAKS_FOTO_LATIHAN = 10

declare global {
  interface Window {
    Scan?: {
      buka: (o: { foto?: File[]; kamera?: boolean; cepat?: boolean; filter?: string; selesai: (f: File | null) => void }) => void
      ubah: (o: { selesai: (f: File | null) => void }) => void
    }
  }
}

/** Alat pindai Exact Print (deteksi sudut, filter hemat tinta, A4/F4 → satu PDF), dimuat saat pertama dipakai. */
let janjiScan: Promise<void> | null = null
function muatScan(): Promise<void> {
  if (window.Scan) return Promise.resolve()
  janjiScan ??= new Promise<void>((selesai, gagal) => {
    const css = document.createElement('link')
    css.rel = 'stylesheet'
    css.href = '/scan/scan.css'
    document.head.append(css)
    const muat = (src: string) =>
      new Promise<void>((ok, nok) => {
        const sk = document.createElement('script')
        sk.src = src
        sk.onload = () => ok()
        sk.onerror = () => nok(new Error(`Could not load ${src}`))
        document.head.append(sk)
      })
    muat('/scan/pdf-lib.min.js').then(() => muat('/scan/scan.js')).then(selesai, (e) => {
      janjiScan = null
      gagal(e)
    })
  })
  return janjiScan
}

function pasangBilahMurid() {
  el('bilah').classList.add('tampil')
  const lembar = el('lembar')
  const teks = el('teks-tanya') as HTMLTextAreaElement
  const pratinjau = el('pratinjau-foto') as HTMLDivElement
  const pratinjauPdf = el('pratinjau-pdf')
  const berkasKamera = el('berkas-foto') as HTMLInputElement
  const berkasGaleri = el('berkas-galeri') as HTMLInputElement
  const berkasPdf = el('berkas-pdf') as HTMLInputElement

  // Galeri gambar dari foto yang sudah dipilih, masing-masing bisa dilepas
  // satu-satu sebelum dikirim.
  function gambarUlangPratinjau() {
    pratinjau.innerHTML = ''
    fotoDataList.forEach((src, i) => {
      const item = document.createElement('div')
      item.className = 'foto-item'
      const img = document.createElement('img')
      img.src = src
      img.alt = ''
      const hapus = document.createElement('button')
      hapus.textContent = '×'
      hapus.type = 'button'
      hapus.setAttribute('aria-label', 'Remove this photo')
      hapus.onclick = () => {
        fotoDataList.splice(i, 1)
        gambarUlangPratinjau()
      }
      item.append(img, hapus)
      pratinjau.append(item)
    })
    pratinjau.hidden = fotoDataList.length === 0
  }

  const tombolFoto = el('tombol-foto')
  const tombolGaleri = el('tombol-galeri')
  /** Atur lembar untuk pertanyaan ('') atau permintaan (latihan / print). */
  function aturLembar(jenis: '' | 'latihan' | 'print') {
    if (jenis === 'print' && jenisLembar !== 'print') {
      // Print hanya membawa satu PDF (hasil pindai atau berkas PDF).
      fotoDataList = []
      gambarUlangPratinjau()
    }
    jenisLembar = jenis
    el('judul-lembar').textContent = jenis === 'latihan' ? 'Request practice questions' : jenis === 'print' ? 'Request a printout' : 'Ask the teacher'
    const pilihJenis = el('jenis-minta')
    pilihJenis.hidden = !jenis
    el('buka-harian').hidden = !jenis
    pilihJenis.querySelectorAll('button').forEach((b) => b.classList.toggle('dipilih', b.dataset.jenis === jenis))
    teks.placeholder =
      jenis === 'latihan'
        ? 'What do you need today? Topic, chapter, how many questions… Add example questions as photos (max 10) or a PDF.'
        : jenis === 'print'
          ? 'Notes for the teacher (how many copies, which pages…)'
          : 'Type your question (optional)…'
    tombolFoto.textContent = jenis === 'print' ? '📷 Scan' : '📷 Camera'
    tombolGaleri.textContent = jenis === 'print' ? '🖼 Scan from gallery' : '🖼 Gallery'
  }
  function bukaLembar(jenis: '' | 'latihan' | 'print') {
    void muatPilihanGuru()
    teks.value = ''
    fotoDataList = []
    pdfData = ''
    gambarUlangPratinjau()
    pratinjauPdf.hidden = true
    jenisLembar = ''
    aturLembar(jenis)
    lembar.classList.add('tampil')
  }
  el('buka-harian').onclick = () => {
    lembar.classList.remove('tampil')
    void bukaHarian(false)
  }
  el('jenis-minta').querySelectorAll('button').forEach((b) => {
    ;(b as HTMLButtonElement).onclick = () => aturLembar((b as HTMLButtonElement).dataset.jenis as 'latihan' | 'print')
  })

  // Print: foto lewat alat pindai Exact Print dalam mode cepat — sudut dan
  // filter Hemat Tinta otomatis, PDF langsung jadi. "Edit pages" membuka lagi
  // halaman yang sama dalam mode lengkap bila ada yang perlu dibetulkan.
  const terimaPindai = (f: File | null) => {
    if (!f) return
    const fr = new FileReader()
    fr.onload = () => {
      pdfData = String(fr.result)
      fotoDataList = []
      gambarUlangPratinjau()
      pratinjauPdf.replaceChildren()
      const label = document.createElement('span')
      label.textContent = `📄 Scanned PDF ready · ${(f.size / 1024 / 1024).toFixed(1)} MB  `
      const edit = document.createElement('button')
      edit.type = 'button'
      edit.textContent = '✏️ Edit pages'
      edit.style.cssText = 'margin-left:6px;padding:4px 10px;font-size:13px'
      edit.onclick = () => window.Scan?.ubah({ selesai: terimaPindai })
      pratinjauPdf.append(label, edit)
      pratinjauPdf.hidden = false
    }
    fr.readAsDataURL(f)
  }
  async function pindai(o: { foto?: File[]; kamera?: boolean }) {
    try {
      await muatScan()
    } catch {
      tampilkanStatus('Could not open the scanner — check the connection and try again.', true)
      return
    }
    window.Scan?.buka({ ...o, cepat: true, filter: 'hemat', selesai: terimaPindai })
  }

  el('tombol-tangan').onclick = () => void kirimTanya('', [])
  el('tombol-tanya').onclick = () => bukaLembar('')
  el('tombol-minta').onclick = () => bukaLembar('latihan')
  el('tombol-batal').onclick = () => lembar.classList.remove('tampil')

  // Dipakai oleh kamera (satu foto) dan galeri (boleh banyak) — sama-sama
  // berakhir di antrean foto yang sama, siap dikirim bareng.
  async function tambahFoto(berkasTerpilih: File[]) {
    if (!berkasTerpilih.length) return
    const maks = jenisLembar === 'latihan' ? MAKS_FOTO_LATIHAN : MAKS_FOTO
    const sisaSlot = maks - fotoDataList.length
    if (sisaSlot <= 0) {
      tampilkanStatus(`You can attach up to ${maks} photos.`, true)
      return
    }
    const dipakai = berkasTerpilih.slice(0, sisaSlot)
    let gagal = 0
    for (const f of dipakai) {
      try {
        fotoDataList.push((await perkecilFoto(f)).src)
      } catch {
        gagal++
      }
    }
    if (berkasTerpilih.length > dipakai.length) tampilkanStatus(`Only added ${dipakai.length} — max ${maks} photos.`, true)
    else if (gagal) tampilkanStatus(gagal === dipakai.length ? 'Could not read those photos — try again.' : `Could not read ${gagal} of the photos.`, true)
    // Permintaan latihan boleh foto + PDF sekaligus; pertanyaan biasa satu jenis saja.
    if (jenisLembar !== 'latihan') {
      pdfData = ''
      pratinjauPdf.hidden = true
    }
    gambarUlangPratinjau()
  }

  // Kamera: "capture" di HTML membuka kamera langsung, satu foto tiap ketuk —
  // bisa diketuk berkali-kali untuk menambah lebih dari satu.
  el('tombol-foto').onclick = () => (jenisLembar === 'print' ? void pindai({ kamera: true }) : berkasKamera.click())
  berkasKamera.onchange = async () => {
    const f = berkasKamera.files?.[0]
    berkasKamera.value = ''
    if (f) await tambahFoto([f])
  }
  // Galeri: tanpa "capture", dengan "multiple" — pilih beberapa foto sekaligus.
  el('tombol-galeri').onclick = () => berkasGaleri.click()
  berkasGaleri.onchange = async () => {
    const berkasTerpilih = Array.from(berkasGaleri.files ?? [])
    berkasGaleri.value = ''
    if (jenisLembar === 'print') {
      if (berkasTerpilih.length) await pindai({ foto: berkasTerpilih })
      return
    }
    await tambahFoto(berkasTerpilih)
  }
  // PDF dikirim apa adanya (maks 40 MB); guru membukanya halaman per halaman
  // di kanvas khusus anak ini. Satu PDF saja per pertanyaan — memilihnya
  // mengganti foto-foto yang sudah dipilih, bukan menambah.
  el('tombol-pdf').onclick = () => berkasPdf.click()
  berkasPdf.onchange = async () => {
    const f = berkasPdf.files?.[0]
    berkasPdf.value = ''
    if (!f) return
    if (f.size > 40 * 1024 * 1024) {
      tampilkanStatus('That PDF is over 40 MB — too big to send.', true)
      return
    }
    const dibaca = await new Promise<string>((res) => {
      const fr = new FileReader()
      fr.onload = () => res(String(fr.result))
      fr.onerror = () => res('')
      fr.readAsDataURL(f)
    })
    if (!dibaca) {
      tampilkanStatus('Could not read that PDF — try again.', true)
      return
    }
    pdfData = dibaca
    if (jenisLembar !== 'latihan') fotoDataList = []
    gambarUlangPratinjau()
    pratinjauPdf.textContent = `📄 ${f.name} · ${(f.size / 1024 / 1024).toFixed(1)} MB`
    pratinjauPdf.hidden = false
  }
  const tombolKirim = el('tombol-kirim') as HTMLButtonElement
  const labelKirim = tombolKirim.textContent
  tombolKirim.onclick = () => {
    // Lembar (dan foto-fotonya) tetap terbuka kalau gagal — supaya murid
    // tidak perlu memfoto ulang hanya karena Wi-Fi/tunnel sempat tersendat.
    const lampiran = jenisLembar === 'latihan' ? [...fotoDataList, ...(pdfData ? [pdfData] : [])] : pdfData ? [pdfData] : fotoDataList
    if (jenisLembar === 'print' && !pdfData) {
      tampilkanStatus('Scan your pages or choose a PDF to print first.', true)
      return
    }
    if (jenisLembar === 'latihan' && !teks.value.trim() && !lampiran.length) {
      tampilkanStatus('Tell the teacher what you need, or add example questions.', true)
      return
    }
    tombolKirim.disabled = true
    tombolKirim.textContent = 'Sending…'
    void kirimTanya(teks.value, lampiran, jenisLembar || undefined).then((ok) => {
      tombolKirim.disabled = false
      tombolKirim.textContent = labelKirim
      if (ok) lembar.classList.remove('tampil')
    })
  }
  el('tombol-tunggu').onclick = () => void masukModeTunggu()
  pasangTombolKalkulator(document.getElementById('tombol-kalkulator') as HTMLButtonElement | null)
  el('tunggu').onclick = () => void keluarModeTunggu('Back on the board.')
  // Izin notifikasi diminta di sini, saat masih ada ketukan pengguna di sesi ini.
  try {
    if ('Notification' in window && Notification.permission === 'default') void Notification.requestPermission()
  } catch {
    /* abaikan */
  }
  el('tombol-paham').onclick = () => {
    if (!tanyaSaya) return
    void api('/api/kelas/paham', { method: 'POST', json: { murid: muridId } })
      .then(() => {
        tanyaSaya = null
        el('ikuti').hidden = true
        perbaruiStatusSaya()
        tampilkanStatus('Marked as understood.')
        // Kembali ke kanvas sendiri/grup — bukan dilepas ke ruangan, karena
        // sudah tidak ada lagi konsep ruangan.
        void segarkanSaya()
      })
      .catch(() => tampilkanStatus('Could not send that.', true))
  }

  // Lampu pengawasan: halaman disembunyikan (pindah aplikasi, layar dikunci)
  // atau kehilangan fokus dilaporkan ke guru. Untuk murid yang diawasi
  // (proctor), halaman tersembunyi juga dilaporkan sebagai `pergi`: server
  // mengunci kanvasnya kalau ia tidak kembali dalam 30 detik.
  document.addEventListener('visibilitychange', () => {
    catatPergiLokal()
    laporFokus()
  })
  window.addEventListener('blur', laporFokus)
  window.addEventListener('focus', laporFokus)

  pasangGrup()
  el('tombol-ekspor').onclick = () => void eksporPdfSaya()
  /* Exact Practice menumpang akun Canvas: token sesi ini ditukar jadi sesi
   * Practice di sana, jadi murid tidak perlu masuk dua kali. */
  void muatAlamatPractice()
  el('tombol-latihan').onclick = () => {
    const sesi = sesiAktif()
    // Di Wi-Fi les lewat alamat lokal: Practice di Mac yang sama juga lewat lokal.
    const dasar = diLokal ? `http://${location.hostname}:8770` : alamatPractice
    const tujuan = sesi ? `${dasar}/api/auth/canvas?sesi=${encodeURIComponent(sesi)}` : dasar
    // Pindah ke Practice lewat tombol ini bukan "kabur": ujian di sana diawasi sendiri.
    kePractice = true
    window.open(tujuan, '_blank', 'noopener')
  }
}

/**
 * Grup belajar mandiri: murid boleh membuat grupnya sendiri atau bergabung
 * ke grup yang sudah ada, tanpa lewat guru. Satu murid satu grup — masuk ke
 * grup baru otomatis keluar dari yang lama (sama seperti kalau guru yang atur).
 */
function pasangGrup() {
  const kotak = el('grup')
  const sekarangDiv = el('grup-sekarang')
  const sekarangTeks = el('grup-sekarang-teks')
  const buatDiv = el('grup-buat')
  const namaInput = el('grup-nama') as HTMLInputElement
  const daftarDiv = el('grup-daftar')
  const riwayatDiv = el('grup-riwayat')
  const riwayatDaftarDiv = el('grup-riwayat-daftar')

  // Dipanggil baik untuk murid bergrup maupun sendiri — endpoint-nya sendiri
  // yang memilih riwayat grup atau riwayat pribadi (lihat api_grup_riwayat).
  async function muatRiwayat() {
    try {
      const daftar = await api<{ id: string; judul: string; diubah: number }[]>(
        `/api/kelas/grup/riwayat?murid=${encodeURIComponent(muridId)}`,
      )
      // Hari ini (kanvasSaya) sudah kelihatan di papan biasa; di sini cuma hari lampau.
      const lampau = daftar.filter((d) => d.id !== kanvasSaya)
      riwayatDaftarDiv.replaceChildren()
      riwayatDiv.hidden = lampau.length === 0
      for (const d of lampau) {
        const baris = document.createElement('div')
        baris.className = 'grup-baris'
        const judul = document.createElement('span')
        judul.className = 'nama'
        judul.textContent = d.judul
        const tombol = document.createElement('button')
        tombol.textContent = 'View'
        tombol.onclick = () => void lihatRiwayat(d.id)
        baris.append(judul, tombol)
        riwayatDaftarDiv.append(baris)
      }
    } catch {
      riwayatDiv.hidden = true
    }
  }

  async function render() {
    if (grupSaya) {
      sekarangDiv.hidden = false
      sekarangTeks.textContent = `You're in "${grupSaya.nama}".`
      buatDiv.hidden = true
      daftarDiv.hidden = true
      daftarDiv.replaceChildren()
      await muatRiwayat()
      return
    }
    sekarangDiv.hidden = true
    buatDiv.hidden = false
    await muatRiwayat()
    try {
      const daftar = await api<{ id: string; nama: string; warna: string | null; anggota: number }[]>('/api/kelas/grup/daftar')
      daftarDiv.replaceChildren()
      daftarDiv.hidden = daftar.length === 0
      for (const g of daftar) {
        const baris = document.createElement('div')
        baris.className = 'grup-baris'
        const titik = document.createElement('span')
        titik.className = 'titik'
        titik.style.background = g.warna ?? '#b4531a'
        const nama = document.createElement('span')
        nama.className = 'nama'
        nama.textContent = g.nama
        const jumlah = document.createElement('span')
        jumlah.className = 'jumlah'
        jumlah.textContent = `${g.anggota} ${g.anggota === 1 ? 'student' : 'students'}`
        const tombol = document.createElement('button')
        tombol.textContent = 'Join'
        tombol.onclick = () => void gabung(g.id, g.nama)
        baris.append(titik, nama, jumlah, tombol)
        daftarDiv.append(baris)
      }
    } catch {
      daftarDiv.hidden = true
    }
  }

  async function gabung(id: string, nama: string) {
    try {
      await api('/api/kelas/grup/gabung', { method: 'POST', json: { murid: muridId, grup: id } })
      grupSaya = { id, nama }
      tampilkanStatus(`Joined "${nama}".`)
      await render()
      void segarkanSaya()
    } catch (err) {
      tampilkanStatus(`Could not join: ${err instanceof Error ? err.message : String(err)}`, true)
    }
  }

  /** Buka satu kanvas grup dari hari lampau — baca saja, coret dimatikan. */
  async function lihatRiwayat(id: string) {
    melihatRiwayat = true
    kotak.classList.remove('tampil')
    el('tombol-coret').hidden = true
    sumber = null
    goresanHidup.clear()
    kursor = null
    await muatSketsa(id)
    pandanganSumber = null
    muatSatuHalaman()
    el('kembali-riwayat').hidden = false
    tampilkanStatus('Viewing a past day — read-only.')
  }

  el('kembali-riwayat').onclick = () => {
    void (async () => {
      melihatRiwayat = false
      el('kembali-riwayat').hidden = true
      if (bisaCoretSendiri() || (izinCoret.boleh && (izinCoret.sketsa === kanvasSaya || kanvasSaya === kanvasPribadi))) el('tombol-coret').hidden = false
      if (kanvasSaya) {
        await muatSketsa(kanvasSaya)
        pandanganSumber = null
        muatSatuHalaman()
      }
      tampilkanStatus('Back to today.')
    })()
  }

  el('tombol-kanvas').onclick = () => {
    const kePribadi = kanvasSaya !== kanvasPribadi
    simpanPilihanKanvas(kePribadi ? 'pribadi' : 'grup')
    tetapPribadiSampai = kePribadi ? Date.now() + 30 * 60_000 : 0
    otomatisKeGrup = false
    sumberPaksa = null
    void keKanvas(kePribadi ? kanvasPribadi : kanvasGrup)
  }
  el('kembali-pribadi').onclick = () => {
    otomatisKeGrup = false
    sumberPaksa = null
    // Pilihan sadar untuk tetap di kanvas sendiri: jangan ditarik lagi selama sesi bahas ini.
    tetapPribadiSampai = Date.now() + 30 * 60_000
    void keKanvas(kanvasPribadi)
  }
  el('tombol-grup').onclick = () => {
    kotak.classList.add('tampil')
    void render()
  }
  el('grup-tutup').onclick = () => kotak.classList.remove('tampil')
  el('grup-keluar').onclick = () => {
    void api('/api/kelas/grup/keluar', { method: 'POST', json: { murid: muridId } })
      .then(async () => {
        grupSaya = null
        tampilkanStatus('Left the group.')
        await render()
        void segarkanSaya()
      })
      .catch((err) => tampilkanStatus(`Could not leave: ${err instanceof Error ? err.message : String(err)}`, true))
  }
  el('grup-buat-kirim').onclick = () => {
    const nama = namaInput.value.trim()
    if (!nama) return
    void api<{ id: string; nama: string }>('/api/kelas/grup/buat', { method: 'POST', json: { murid: muridId, nama } })
      .then(async (r) => {
        grupSaya = { id: r.id, nama: r.nama }
        namaInput.value = ''
        tampilkanStatus(`Created "${r.nama}".`)
        await render()
        void segarkanSaya()
      })
      .catch((err) => tampilkanStatus(`Could not create: ${err instanceof Error ? err.message : String(err)}`, true))
  }
}

/* ── Ekspor PDF (murid) ───────────────────────────────────────────── */

/** Piksel dunia (96 dpi) → milimeter — sama seperti di app guru. */
const keMm = (px: number) => (px / 96) * 25.4

/** Rekam satu wilayah dunia ke kanvas lepas, sama seperti di app guru. */
async function rekamWilayahSaya(x1: number, y1: number, lebar: number, tinggi: number, skala: number): Promise<HTMLCanvasElement | null> {
  if (!sketsa) return null
  const s = sketsa
  const c = document.createElement('canvas')
  c.width = Math.round(lebar * skala)
  c.height = Math.round(tinggi * skala)
  const ctx = c.getContext('2d')
  if (!ctx) return null
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, c.width, c.height)
  ctx.scale(skala, skala)
  ctx.translate(-x1, -y1)
  const lapisan = s.layers
  const dipakai = (s.images ?? []).filter((g) => tampak(lapisan, g.layer))
  await Promise.all(
    dipakai.map(
      (g) =>
        new Promise<void>((res) => {
          const img = muatGambar(g.src)
          if (img.complete && img.naturalWidth > 0) return res()
          img.addEventListener('load', () => res(), { once: true })
          img.addEventListener('error', () => res(), { once: true })
        }),
    ),
  )
  for (const g of dipakai) gambarTempelan(ctx, g)
  for (const k of s.strokes.filter((k) => tampak(lapisan, k.layer))) gambarCoretan(ctx, k)
  const fontLabel = '13px ui-monospace, monospace'
  for (const o of (s.objects ?? []).filter((o) => tampak(lapisan, o.layer))) gambarObjek(ctx, o, warnaToken(o.color), fontLabel)
  for (const t of (s.texts ?? []).filter((t) => tampak(lapisan, t.layer))) gambarTeks(ctx, t)
  return c
}

/** Ekspor kanvas saya (atau grup saya) jadi satu PDF, dibagikan lewat browser. */
async function eksporPdfSaya() {
  if (!sketsa) {
    tampilkanStatus('Nothing to export yet.', true)
    return
  }
  const kertas = kertasDari(sketsa.paper)
  const wilayah =
    kertas.w > 0
      ? Array.from({ length: Math.max(1, sketsa.pages ?? 1) }, (_, i) => {
          const k = kotakHalaman(kertas, i)
          return { x: k.x1, y: k.y1, w: kertas.w, h: kertas.h }
        })
      : (() => {
          const k = kotakSemua(sketsa!.strokes, sketsa!.images ?? [], sketsa!.objects ?? [], sketsa!.texts ?? [])
          if (!k) return null
          const margin = 24
          return [{ x: k.x1 - margin, y: k.y1 - margin, w: k.x2 - k.x1 + margin * 2, h: k.y2 - k.y1 + margin * 2 }]
        })()
  if (!wilayah) {
    tampilkanStatus('Nothing on the canvas yet.', true)
    return
  }
  tampilkanStatus('Preparing PDF…')
  try {
    const { jsPDF } = await import('jspdf')
    const mmW = kertas.mmW || keMm(wilayah[0].w)
    const mmH = kertas.mmH || keMm(wilayah[0].h)
    const arah = mmW > mmH ? 'landscape' : 'portrait'
    const pdf = new jsPDF({ unit: 'mm', format: [mmW, mmH], orientation: arah, compress: true })
    const jatah = (ANGGARAN_PDF * 0.92) / wilayah.length
    const skala = wilayah.length <= 4 ? 3 : wilayah.length <= 16 ? 2.5 : 2
    let terlampaui = false
    for (const [i, w] of wilayah.entries()) {
      const c = await rekamWilayahSaya(w.x, w.y, w.w, w.h, skala)
      if (!c) return
      const padat = padatkanHalaman(c, jatah)
      if (padat.byte > jatah) terlampaui = true
      if (i > 0) pdf.addPage([mmW, mmH], arah)
      pdf.addImage(padat.data, padat.rupa, 0, 0, mmW, mmH)
    }
    const bytes = new Uint8Array(pdf.output('arraybuffer'))
    const nama = `${sketsa.title || 'Sketch'}.pdf`
    const tujuan = await pilihTujuan(nama, 'pdf')
    if (!tujuan) return
    await tulisBerkas(tujuan, bytes, 'application/pdf', nama, { buka: true })
    const mb = (bytes.length / 1024 / 1024).toFixed(1)
    tampilkanStatus(terlampaui ? `Exported — ${mb} MB (some detail was reduced to fit).` : `Exported — ${mb} MB.`)
  } catch (e) {
    tampilkanStatus(e instanceof Error ? e.message : 'Could not export the PDF.', true)
  }
}

let timerKunci: number | null = null

/** Kunci tombol tanya selama `detik`, dengan hitung mundur di tombolnya. */
function kunciTombol(detik: number) {
  const tombol = [el('tombol-tangan'), el('tombol-tanya')] as HTMLButtonElement[]
  const label = ['✋ Raise hand', '❓ Ask']
  let sisa = detik
  if (timerKunci) window.clearInterval(timerKunci)
  const tik = () => {
    tombol.forEach((b, i) => {
      b.disabled = sisa > 0
      b.textContent = sisa > 0 ? `${label[i]} · ${sisa}s` : label[i]
    })
    if (sisa <= 0 && timerKunci) {
      window.clearInterval(timerKunci)
      timerKunci = null
    }
    sisa--
  }
  tik()
  timerKunci = window.setInterval(tik, 1000)
}

/* ── Pilih guru ───────────────────────────────────────────────────── */

const KUNCI_GURU = 'exact-canvas-guru'
/** '' = siapa saja; 'utama' = guru utama; selain itu id akun guru pembantu. */
let guruDipilih = (() => {
  try {
    return localStorage.getItem(KUNCI_GURU) ?? ''
  } catch {
    return ''
  }
})()

/** Isi deretan pilihan guru di lembar tanya — hanya kalau gurunya lebih dari satu. */
async function muatPilihanGuru() {
  const wadah = el('pilih-guru')
  let daftar: { id: string; nama: string; online: boolean }[] = []
  try {
    daftar = await api('/api/kelas/guru')
  } catch {
    daftar = []
  }
  if (daftar.length <= 1) {
    wadah.hidden = true
    guruDipilih = ''
    return
  }
  if (guruDipilih && !daftar.some((g) => g.id === guruDipilih)) guruDipilih = ''
  wadah.replaceChildren()
  const pilihan: { id: string; nama: string; online?: boolean }[] = [{ id: '', nama: 'Anyone' }, ...daftar]
  for (const g of pilihan) {
    const b = document.createElement('button')
    b.type = 'button'
    b.textContent = g.nama
    if (g.online) {
      const titik = document.createElement('span')
      titik.className = 'titik'
      titik.title = 'Online now'
      b.append(titik)
    }
    b.classList.toggle('dipilih', g.id === guruDipilih)
    b.onclick = () => {
      guruDipilih = g.id
      try {
        localStorage.setItem(KUNCI_GURU, g.id)
      } catch {
        /* penyimpanan diblokir */
      }
      wadah.querySelectorAll('button').forEach((x) => x.classList.remove('dipilih'))
      b.classList.add('dipilih')
    }
    wadah.append(b)
  }
  wadah.hidden = false
}

async function kirimTanya(teks: string, fotos: string[], jenis?: 'latihan' | 'print'): Promise<boolean> {
  try {
    // Foto-foto bisa beberapa ratus KB sampai beberapa MB total; lewat
    // Wi-Fi/tunnel yang lemah butuh waktu — 45 s cukup longgar tapi tetap
    // memberi kabar alih-alih menggantung diam.
    await api('/api/kelas/tanya', {
      method: 'POST',
      json: { murid: muridId, nama: namaSaya, teks, fotos, guru: guruDipilih || null, jenis: jenis ?? null, kanvas: kanvasSaya },
      timeoutMs: 45000,
    })
    if (jenis) {
      tampilkanStatus(jenis === 'print' ? 'Print request sent.' : 'Request sent — the teacher will prepare your questions.')
      kunciTombol(20)
      return true
    }
    tampilkanStatus(
      fotos[0]?.startsWith('data:application/pdf')
        ? 'PDF sent.'
        : fotos.length > 1
          ? `${fotos.length} photos sent.`
          : fotos.length === 1 || teks
            ? 'Question sent.'
            : 'Hand raised.',
    )
    kunciTombol(20)
    await segarkanSaya()
    return true
  } catch (e) {
    // Pesan server berkode: TUNGGU:<detik>:<pesan> | ANTRE:<pesan> | MUTED:<pesan>
    const mentah = e instanceof Error ? e.message : String(e)
    const m = mentah.match(/^TUNGGU:(\d+):(.*)$/)
    if (m) {
      kunciTombol(Number(m[1]))
      tampilkanStatus(m[2], true)
    } else if (mentah.startsWith('ANTRE:') || mentah.startsWith('MUTED:')) {
      tampilkanStatus(mentah.replace(/^[A-Z]+:/, ''), true)
      if (mentah.startsWith('MUTED:')) kunciTombol(60)
    } else {
      tampilkanStatus(`Could not send: ${mentah}`, true)
    }
    await segarkanSaya()
    return false
  }
}

/** Muat gambar lewat <img>+object URL — cadangan untuk WebView yang menolak createImageBitmap pada berkas tertentu (mis. HEIC di beberapa Android). */
function muatGambarCadangan(f: File): Promise<HTMLImageElement> {
  return new Promise((res, rej) => {
    const url = URL.createObjectURL(f)
    const img = new Image()
    img.onload = () => {
      URL.revokeObjectURL(url)
      res(img)
    }
    img.onerror = () => {
      URL.revokeObjectURL(url)
      rej(new Error('Unreadable image'))
    }
    img.src = url
  })
}

/**
 * Foto dari kamera HP berukuran 3–8 MB; yang dibutuhkan guru cukup 1280 px.
 * Diperkecil di HP sebelum diunggah supaya Wi-Fi dan vault tetap ringan.
 * Melempar galat (bukan diam-diam gagal) kalau berkasnya tidak terbaca —
 * pemanggilnya wajib memberi tahu murid, bukan mengirim "hand raised" kosong.
 */
async function perkecilFoto(f: File): Promise<{ src: string; w: number; h: number }> {
  let sumber: CanvasImageSource
  let w: number
  let h: number
  const bitmap = await createImageBitmap(f).catch(() => null)
  if (bitmap) {
    sumber = bitmap
    w = bitmap.width
    h = bitmap.height
  } else {
    const img = await muatGambarCadangan(f)
    sumber = img
    w = img.naturalWidth
    h = img.naturalHeight
  }
  if (!w || !h) throw new Error('Unreadable image')
  const skala = Math.min(1, 1280 / Math.max(w, h))
  const c = document.createElement('canvas')
  c.width = Math.round(w * skala)
  c.height = Math.round(h * skala)
  const ctx = c.getContext('2d')
  if (!ctx) throw new Error('Canvas unavailable')
  // Kanvas kosong itu transparan; JPEG tidak punya alpha, jadi tanpa latar
  // putih di sini, foto dengan transparansi (mis. screenshot PNG dari galeri)
  // akan keluar hitam di bagian yang tadinya transparan.
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, c.width, c.height)
  ctx.drawImage(sumber, 0, 0, c.width, c.height)
  const url = c.toDataURL('image/jpeg', 0.72)
  if (!url || url === 'data:,') throw new Error('Could not encode photo')
  return { src: url, w: c.width, h: c.height }
}

let timerKabar: number | null = null

/**
 * Guru memanggil murid ini ke mejanya: layar penuh yang tidak bisa terlewat,
 * bunyi, getar, dan notifikasi sistem bila halaman sedang di latar belakang.
 */
function terimaPanggil(namaGuru: string) {
  const teks = `Please come to ${namaGuru}'s desk`
  bunyi('bahas')
  window.setTimeout(() => bunyi('bahas'), 900)
  try {
    navigator.vibrate?.([300, 150, 300, 150, 300])
  } catch {
    /* tidak didukung */
  }
  if (modeTunggu) void keluarModeTunggu(teks, true)
  try {
    if (document.visibilityState !== 'visible' && 'Notification' in window && Notification.permission === 'granted') {
      new Notification('Exact Canvas', { body: teks, tag: 'panggil' })
    }
  } catch {
    /* abaikan */
  }
  document.getElementById('kabar-panggil')?.remove()
  const lapis = document.createElement('div')
  lapis.id = 'kabar-panggil'
  lapis.style.cssText =
    'position:fixed;inset:0;z-index:9999;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:18px;padding:24px;text-align:center;background:rgba(20,22,26,.92);color:#fff'
  const ikon = document.createElement('div')
  ikon.textContent = '🙋'
  ikon.style.cssText = 'font-size:64px'
  const judul = document.createElement('div')
  judul.textContent = teks
  judul.style.cssText = 'font-size:26px;font-weight:700;line-height:1.3'
  const tombol = document.createElement('button')
  tombol.textContent = "OK, I'm coming"
  tombol.style.cssText = 'font-size:18px;padding:12px 28px;border-radius:999px;border:0;background:var(--accent,#c2410c);color:#fff'
  tombol.onclick = () => lapis.remove()
  lapis.append(ikon, judul, tombol)
  document.body.append(lapis)
  kabariInduk('panggil', { guru: namaGuru })
}

function terimaBahas(t: { murid: string; nama: string; anggota?: string[]; grup?: string | null; editor?: string | null }) {
  if (!sebagaiMurid) return
  const punyaku = t.murid === muridId
  const segrup = !punyaku && (t.anggota ?? []).includes(muridId)
  if (!punyaku && !segrup) return
  kabariInduk('bahas', { punyaku, nama: t.nama })
  // Sedang mencoret sendiri: jangan direbut paksa — tawarkan ikut guru.
  if (modeCoret) {
    tawaranDiamSampai = 0
    tawarkanIkuti((t as { sketsa?: string | null }).sketsa ?? kanvasSaya ?? '')
  }
  // Langsung ikuti perangkat guru yang membahas — tidak menunggu ia bergerak.
  bebas = false
  kanvasSaya = (t as { sketsa?: string | null }).sketsa ?? null
  if (kanvasSaya && kanvasSaya === kanvasGrup && pilihanKanvas === 'pribadi') otomatisKeGrup = true
  else if (kanvasSaya && kanvasSaya === kanvasPribadi) otomatisKeGrup = false
  perbaruiTombolKanvas()
  el('ikuti').hidden = true
  const teksKabar = punyaku
    ? 'Your question is being discussed — look at the board'
    : `${t.nama}'s question is being discussed${t.grup ? ` (${t.grup})` : ''} — look at the board`
  if (modeTunggu) void keluarModeTunggu(teksKabar, true)
  // Halaman di latar belakang (HP terkunci tapi masih hidup): notifikasi sistem.
  try {
    if (document.visibilityState !== 'visible' && 'Notification' in window && Notification.permission === 'granted') {
      new Notification('Exact Canvas', { body: teksKabar, tag: 'bahas' })
    }
  } catch {
    /* abaikan */
  }
  if (t.editor) {
    sumberPaksa = t.editor
    if (sumber !== t.editor) {
      sumber = t.editor
      goresanHidup.clear()
      kursor = null
      kotorAktif = true
    }
    window.setTimeout(() => {
      if (sumberPaksa === t.editor) sumberPaksa = null
    }, 15 * 60_000)
  }
  bunyi('bahas')
  try {
    navigator.vibrate?.([120, 60, 120])
  } catch {
    /* tidak didukung */
  }
  const kabar = el('kabar')
  kabar.textContent = punyaku
    ? 'Your question is being discussed — look at the board'
    : `${t.nama}'s question is being discussed${t.grup ? ` (${t.grup})` : ''} — look at the board`
  kabar.classList.add('tampil')
  if (timerKabar) window.clearTimeout(timerKabar)
  timerKabar = window.setTimeout(() => kabar.classList.remove('tampil'), 6000)
  if (punyaku) void segarkanSaya()
  if (kanvasSaya && kanvasSaya !== idSketsa) void muatSketsa(kanvasSaya)
  else laporLihat()
}

/* ── Notifikasi (pengingat les, dipanggil, dibahas) ─────────────────── */

/**
 * Tombol 🔔 muncul selama notifikasi belum diizinkan di HP ini. Yang sudah
 * mengizinkan didaftarkan ulang diam-diam tiap kali masuk, supaya server
 * selalu tahu HP ini milik murid yang mana. Di iPhone hanya tersedia setelah
 * Exact Canvas dipasang ke layar utama.
 */
function pasangNotif() {
  if (tertanam) return
  const tombol = el('tombol-notif') as HTMLButtonElement
  const perbarui = () => {
    tombol.hidden = statusIzin() !== 'belum'
  }
  perbarui()
  if (statusIzin() === 'aktif') void aktifkanPush(api, 'murid', muridId, false).catch(() => undefined)
  tombol.onclick = () => {
    void aktifkanPush(api, 'murid', muridId, true)
      .then((s) => {
        perbarui()
        if (s === 'aktif') tampilkanStatus('Reminders on — you will get a notification 1 hour before your lesson.')
        else if (s === 'ditolak') tampilkanStatus('Notifications are blocked — allow them in the phone settings.', true)
      })
      .catch((e) => tampilkanStatus(`Could not turn on reminders: ${e instanceof Error ? e.message : e}`, true))
  }
}

/* ── Menjelajah sendiri (HP) ───────────────────────────────────────── */

function kembaliIkuti() {
  bebas = false
  el('ikuti').hidden = true
  hitungTampilan()
  kotorDasar = true
  kotorAktif = true
}

/** Satu jari menggeser, dua jari mencubit; roda mouse untuk pengujian di desktop. */
function pasangGestur() {
  const jari = new Map<number, { x: number; y: number }>()
  let geser: { x: number; y: number; tx: number; ty: number } | null = null
  let cubit: { jarak: number; tengah: { x: number; y: number }; awal: Tampilan } | null = null
  const tombol = el('ikuti')
  tombol.onclick = kembaliIkuti

  const mulaiBebas = () => {
    terakhirBebasMs = Date.now()
    if (!bebas) {
      bebas = true
      tombol.hidden = false
    }
  }
  const susun = () => {
    const daftar = Array.from(jari.values())
    if (daftar.length >= 2) {
      const [a, b] = daftar
      cubit = { jarak: Math.max(1, Math.hypot(b.x - a.x, b.y - a.y)), tengah: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, awal: { ...tampilan } }
      geser = null
    } else if (daftar.length === 1) {
      geser = { x: daftar[0].x, y: daftar[0].y, tx: tampilan.x, ty: tampilan.y }
      cubit = null
    } else {
      geser = null
      cubit = null
    }
  }
  aktif.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return
    aktif.setPointerCapture(e.pointerId)
    // Ketukan dua jari = undo (konvensi Procreate). Dicatat di sini, diputuskan
    // saat jari terakhir diangkat: yang turun-diam-naik cepat adalah ketukan,
    // yang bergeser adalah cubit/geser biasa.
    if (jari.size === 0 && !goresanSaya && !hapusanSaya) {
      gesturKetuk = { mulai: performance.now(), maksJari: 1, bergeser: false }
    } else if (gesturKetuk) {
      gesturKetuk.maksJari = Math.max(gesturKetuk.maksJari, jari.size + 1)
    }
    // Pegangan instrumen didahulukan: menyeretnya bukan menggambar.
    if (modeCoret && instrumenKu && jari.size === 0 && !goresanSaya && !hapusanSaya) {
      const p = keDunia(e.clientX, e.clientY)
      const mode = kenaInstrumen(instrumenKu, p, tampilan.skala)
      if (mode) {
        seretInstrumenKu = { mode, awal: p, asal: instrumenKu }
        gesturKetuk = null
        return
      }
    }
    // Mode coret: satu jari/pena menggambar; jari kedua membatalkan goresan
    // itu dan mengambil alih sebagai cubit/geser.
    // Sakelar "gambar dengan jari" mati: jari hanya menggeser/mencubit,
    // yang menggambar cuma stylus (dan mouse).
    if (modeCoret && jari.size === 0 && !goresanSaya && !hapusanSaya && (gambarJari || e.pointerType !== 'touch')) {
      if (alatCoret === 'hapus') mulaiHapus(e)
      else mulaiGoresan(e)
      return
    }
    // Jari pertama sedang menggambar: goresannya dibatalkan dan jari itu ikut
    // dicatat di posisi terakhirnya — tanpa itu, dua jari hanya terhitung satu
    // dan cubit menjadi geser.
    if (goresanSaya) {
      jari.set(goresanSaya.pointer, goresanSaya.layar)
      batalGoresan()
    }
    if (hapusanSaya) {
      jari.set(hapusanSaya.pointer, hapusanSaya.layar)
      selesaiHapus()
    }
    jari.set(e.pointerId, { x: e.clientX, y: e.clientY })
    susun()
  })
  aktif.addEventListener('pointermove', (e) => {
    if (seretInstrumenKu) {
      instrumenKu = terapkanSeret(seretInstrumenKu, keDunia(e.clientX, e.clientY))
      kotorAktif = true
      return
    }
    if (goresanSaya && goresanSaya.pointer === e.pointerId) {
      lanjutGoresan(e)
      return
    }
    if (hapusanSaya && hapusanSaya.pointer === e.pointerId) {
      lanjutHapus(e)
      return
    }
    if (!jari.has(e.pointerId)) return
    if (gesturKetuk) gesturKetuk.bergeser = true
    jari.set(e.pointerId, { x: e.clientX, y: e.clientY })
    const daftar = Array.from(jari.values())
    if (cubit && daftar.length >= 2) {
      const [a, b] = daftar
      const c = cubit
      const jarak = Math.max(1, Math.hypot(b.x - a.x, b.y - a.y))
      const rasio = Math.min(6 / c.awal.skala, Math.max(0.1 / c.awal.skala, jarak / c.jarak))
      const tengah = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
      mulaiBebas()
      tampilan = {
        skala: c.awal.skala * rasio,
        x: tengah.x - c.tengah.x + c.tengah.x - (c.tengah.x - c.awal.x) * rasio,
        y: tengah.y - c.tengah.y + c.tengah.y - (c.tengah.y - c.awal.y) * rasio,
      }
      kotorDasar = true
      kotorAktif = true
    } else if (geser && daftar.length === 1) {
      const dx = e.clientX - geser.x
      const dy = e.clientY - geser.y
      // Ambang kecil: ketukan biasa bukan gestur menjelajah.
      if (!bebas && Math.hypot(dx, dy) < 8) return
      mulaiBebas()
      tampilan = { ...tampilan, x: geser.tx + dx, y: geser.ty + dy }
      kotorDasar = true
      kotorAktif = true
    }
  })
  const lepas = (e: PointerEvent) => {
    if (seretInstrumenKu) {
      seretInstrumenKu = null
      return
    }
    if (goresanSaya && goresanSaya.pointer === e.pointerId) {
      if (e.type === 'pointercancel') batalGoresan()
      else selesaiGoresan()
      return
    }
    if (hapusanSaya && hapusanSaya.pointer === e.pointerId) {
      selesaiHapus()
      return
    }
    jari.delete(e.pointerId)
    // Jari terakhir diangkat: dua jari yang cuma menempel sebentar tanpa
    // bergeser adalah ketukan undo, bukan cubit yang gagal.
    if (jari.size === 0 && gesturKetuk) {
      const g = gesturKetuk
      gesturKetuk = null
      if (duaJariUndoAktif && modeCoret && !g.bergeser && g.maksJari === 2 && performance.now() - g.mulai < AMBANG_KETUK_MS) {
        urungkanKu()
      }
    }
    susun()
  }
  aktif.addEventListener('pointerup', lepas)
  aktif.addEventListener('pointercancel', lepas)
  aktif.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault()
      mulaiBebas()
      if (e.ctrlKey || e.metaKey) {
        const f = Math.exp(-e.deltaY * 0.01)
        const skala = Math.min(6, Math.max(0.1, tampilan.skala * f))
        const r = skala / tampilan.skala
        tampilan = { skala, x: e.clientX - (e.clientX - tampilan.x) * r, y: e.clientY - (e.clientY - tampilan.y) * r }
      } else {
        tampilan = { ...tampilan, x: tampilan.x - e.deltaX, y: tampilan.y - e.deltaY }
      }
      kotorDasar = true
      kotorAktif = true
    },
    { passive: false },
  )
}

/* ── Mencoret sendiri (murid berizin) ─────────────────────────────── */

/** Izin dari guru: boleh mencoret, dan kanvas mana. */
let izinCoret: { boleh: boolean; sketsa: string | null } = { boleh: false, sketsa: null }
/** Ketukan dua jari = undo — disetel guru, dikirim lewat /api/kelas/saya. */
let duaJariUndoAktif = true
let modeCoret = false
let warnaCoret = 'ink'
let ukuranCoret = 5
/** Pena menulis; penghapus membuang goresan saya yang tersentuh, utuh. */
let alatCoret: 'pen' | 'hapus' = 'pen'
/** Jari boleh menggambar? Mati = hanya stylus. Diingat per perangkat. */
let gambarJari = localStorage.getItem('exact-gambar-jari') !== '0'
/** Goresan yang sedang ditarik jari/pena saya; `layar` posisi terakhirnya di layar. */
let goresanSaya: { c: Coretan; pointer: number; terkirim: number; layar: { x: number; y: number } } | null = null
/** Sapuan penghapus yang sedang berjalan: goresan yang sudah terbuang di sapuan ini. */
let hapusanSaya: { pointer: number; dihapus: Coretan[]; layar: { x: number; y: number } } | null = null
/** Id goresan buatan saya di sesi ini — pelengkap cap `murid` dari server. */
const milikKu = new Set<string>()
/**
 * Riwayat untuk undo: satu langkah = goresan yang ditambah dan/atau dibuang.
 * Undo menulis balik: yang ditambah dihapus, yang dibuang dikembalikan.
 */
const riwayatKu: { tambah: Coretan[]; hapus: Coretan[]; objek?: Objek[] }[] = []
let bingkaiKirim: number | null = null

/** Goresan ini milik saya? Dari sesi ini, atau bercap id akun saya di berkas. */
function milikSaya(c: Coretan): boolean {
  return milikKu.has(c.id) || (!!muridId && c.murid === muridId)
}

function catatRiwayat(langkah: { tambah: Coretan[]; hapus: Coretan[]; objek?: Objek[] }) {
  riwayatKu.push(langkah)
  if (riwayatKu.length > 200) riwayatKu.shift()
}

/** Urungkan satu langkah saya — dari tombol, atau dari ketukan dua jari. */
function urungkanKu() {
  const langkah = riwayatKu.pop()
  if (!langkah || !sketsa || !idSketsa) return
  const buang = new Set(langkah.tambah.map((c) => c.id))
  sketsa.strokes = [...sketsa.strokes.filter((c) => !buang.has(c.id)), ...langkah.hapus]
  const buangObjek = new Set((langkah.objek ?? []).map((o) => o.id))
  if (buangObjek.size) sketsa.objects = (sketsa.objects ?? []).filter((o) => !buangObjek.has(o.id))
  kotorDasar = true
  kotorAktif = true
  kirim({
    t: 'ubah',
    idKanvas: idSketsa,
    hapus: { coretan: langkah.tambah.map((c) => c.id), objek: Array.from(buangObjek) },
    tambah: { coretan: langkah.hapus, objek: [] },
  })
}

function setBentuk(nyala: boolean) {
  bentukAktif = nyala
  el('coret-bentuk').classList.toggle('aktif', nyala)
  if (nyala) setAlatCoret('pen')
}

/**
 * Instrumen murid: ditaruh di tengah layarnya sendiri, bukan mengikuti guru.
 * Satu saja pada satu waktu — memasang yang lain melepas yang lama. Menggambar
 * di tepi/lengkungnya mengunci goresan ke situ; pegangannya untuk menggeser,
 * memutar, atau mengubah ukurannya.
 */
function setInstrumenKu(jenis: JenisInstrumen | null) {
  if (!jenis) {
    instrumenKu = null
    seretInstrumenKu = null
  } else {
    const r = aktif.getBoundingClientRect()
    const tengah = keDunia(r.width / 2, r.height / 2)
    instrumenKu = buatInstrumen(jenis, tengah, r.width / tampilan.skala, r.height / tampilan.skala)
  }
  el('coret-penggaris').classList.toggle('aktif', jenis === 'penggaris')
  el('coret-busur').classList.toggle('aktif', jenis === 'busur')
  el('coret-jangka').classList.toggle('aktif', jenis === 'jangka')
  kotorAktif = true
}

function setAlatCoret(alat: 'pen' | 'hapus') {
  alatCoret = alat
  el('coret-hapus').classList.toggle('aktif', alat === 'hapus')
  el('coret-pen').classList.toggle('aktif', alat === 'pen')
  document.documentElement.classList.toggle('menghapus', alat === 'hapus')
}

function terapkanIzin(boleh: boolean, sketsaId: string | null) {
  const berubah = izinCoret.boleh !== boleh || izinCoret.sketsa !== sketsaId
  izinCoret = { boleh, sketsa: sketsaId }
  const tombol = el('tombol-coret') as HTMLButtonElement
  tombol.hidden = !boleh && !bisaCoretSendiri()
  el('tombol-sisip-foto').hidden = !boleh
  // Berizin menulis: layar penuh miliknya, tombol "ikuti" (kembali ke guru)
  // tidak relevan lagi — lihat pengecekan izinCoret.boleh di `terima`.
  if (boleh) el('ikuti').hidden = true
  if (!boleh && modeCoret) {
    selesaiCoret()
    tampilkanStatus('The teacher turned off drawing.', true)
  } else if (boleh && berubah && !modeCoret && !mintaSendiri) {
    tampilkanStatus('You may draw on your canvas — tap ✏️', true)
    bunyi('bahas')
  }
}

/** Murid yang masuk dengan akunnya boleh menyalakan coret sendiri (tanpa
 *  menunggu guru), kecuali kanvasnya dikunci proctor atau sedang melihat riwayat. */
function bisaCoretSendiri(): boolean {
  return sebagaiMurid && !!muridId && !luring && !kunciKanvas && !melihatRiwayat
}
/** Sedang menyalakan coret atas permintaan sendiri — tak perlu bunyi "boleh mencoret". */
let mintaSendiri = false

/** Buka kanvas saya dan nyalakan mode coret. */
async function mulaiCoret() {
  if ((!izinCoret.boleh || !izinCoret.sketsa) && bisaCoretSendiri()) {
    mintaSendiri = true
    try {
      const r = await api<{ sketsa?: string | null }>('/api/kelas/izin', { method: 'POST', json: { murid: muridId, boleh: true } })
      terapkanIzin(!!r.sketsa, r.sketsa ?? null)
    } catch (e) {
      const pesan = e instanceof Error && /locked/i.test(e.message) ? 'Your canvas is locked by the teacher.' : 'Could not turn on drawing — ask your teacher.'
      tampilkanStatus(pesan, true)
    } finally {
      mintaSendiri = false
    }
  }
  if (!izinCoret.boleh || !izinCoret.sketsa) return
  // Mencoret di kanvas yang sedang dilihat kalau itu kanvas saya (pribadi
  // atau grup); selain itu di kanvas izin bawaan.
  const tujuan = kanvasSaya && (kanvasSaya === kanvasPribadi || kanvasSaya === kanvasGrup) ? kanvasSaya : izinCoret.sketsa
  kanvasSaya = tujuan
  terakhirCoretSendiri = Date.now()
  bebas = false
  el('ikuti').hidden = true
  if (idSketsa !== tujuan) {
    await muatSketsa(tujuan)
    pandanganSumber = null
    muatSatuHalaman()
  }
  modeCoret = true
  document.documentElement.classList.add('mencoret')
  el('tombol-coret').classList.add('aktif')
  el('alat-coret').classList.add('tampil')
  tampilkanStatus('Drawing on your canvas · two fingers to move')
}

/* ── Tawaran "ikuti guru" ─────────────────────────────────────────── */
/** Sampai kapan tawaran tidak muncul lagi setelah murid memilih tetap mencoret. */
let tawaranDiamSampai = 0

function tutupTawaranIkuti() {
  document.getElementById('tawaran-ikuti')?.remove()
}

/** Guru sedang membahas di kanvas ini (atau kanvas grup) sementara murid
 *  mencoret sendiri: tawarkan kembali mengikuti layar guru. */
function tawarkanIkuti(idKanvas: string) {
  if (Date.now() < tawaranDiamSampai || document.getElementById('tawaran-ikuti')) return
  const kotak = document.createElement('div')
  kotak.id = 'tawaran-ikuti'
  kotak.setAttribute('role', 'alertdialog')
  kotak.style.cssText =
    'position:fixed;left:50%;bottom:calc(84px + env(safe-area-inset-bottom));transform:translateX(-50%);z-index:2147482000;' +
    'display:flex;flex-wrap:wrap;align-items:center;justify-content:center;gap:8px;max-width:94vw;padding:10px 12px;border-radius:14px;' +
    'background:var(--ink,#111);color:var(--bg,#fff);font:500 14px/1.35 system-ui,-apple-system,sans-serif;box-shadow:0 8px 28px rgba(0,0,0,.3)'
  const teks = document.createElement('span')
  teks.textContent = idKanvas === kanvasGrup && kanvasSaya !== kanvasGrup
    ? '🧑‍🏫 The teacher is explaining on your group canvas.'
    : '🧑‍🏫 The teacher is explaining.'
  const ikut = document.createElement('button')
  ikut.textContent = 'Follow the teacher'
  ikut.style.cssText = 'font:inherit;font-weight:600;padding:8px 12px;border-radius:10px;border:0;background:var(--accent,#2563eb);color:#fff'
  const tetap = document.createElement('button')
  tetap.textContent = 'Keep drawing'
  tetap.style.cssText = 'font:inherit;padding:8px 12px;border-radius:10px;border:1px solid currentColor;background:transparent;color:inherit'
  ikut.onclick = () => {
    tutupTawaranIkuti()
    selesaiCoret()
    if (idKanvas !== kanvasSaya) {
      if (idKanvas === kanvasGrup) otomatisKeGrup = true
      void keKanvas(idKanvas)
    }
    kembaliIkuti()
    tampilkanStatus('Following the teacher · tap ✏️ to draw again')
  }
  tetap.onclick = () => {
    tutupTawaranIkuti()
    tawaranDiamSampai = Date.now() + 90_000
  }
  kotak.append(teks, ikut, tetap)
  document.body.appendChild(kotak)
  bunyi('bahas')
  // Tidak dijawab: hilang sendiri, muncul lagi pada coretan guru berikutnya setelah jeda.
  setTimeout(() => {
    if (kotak.isConnected) {
      kotak.remove()
      tawaranDiamSampai = Date.now() + 30_000
    }
  }, 20_000)
}

function selesaiCoret() {
  if (goresanSaya) selesaiGoresan()
  if (hapusanSaya) selesaiHapus()
  setAlatCoret('pen')
  // Perkakas murid ikut dibereskan: instrumen yang tertinggal akan tetap
  // tergambar di layar padahal ia sudah tidak bisa memakainya.
  setBentuk(false)
  setInstrumenKu(null)
  gesturKetuk = null
  kuncianKu = null
  modeCoret = false
  tutupTawaranIkuti()
  document.documentElement.classList.remove('mencoret')
  el('tombol-coret').classList.remove('aktif')
  el('alat-coret').classList.remove('tampil')
}

/**
 * Susun beberapa foto sebagai kisi di halaman baru — sama seperti guru
 * menempel pertanyaan berfoto, hanya di sini murid menempelnya sendiri ke
 * kanvasnya, jadi tidak tergantung server meneruskan/mendekode ulang fotonya.
 */
function susunGambarKanvas(daftar: { src: string; w: number; h: number }[]): Gambar[] {
  if (!sketsa || daftar.length === 0) return []
  const kertas = kertasDari(sketsa.paper)
  const isiAda = kotakSemua(sketsa.strokes, sketsa.images ?? [], sketsa.objects ?? [], sketsa.texts ?? [])
  const kolom = daftar.length <= 1 ? 1 : daftar.length <= 4 ? 2 : 3
  const gap = 16
  let lebarBlok: number
  let x0: number
  let y0: number
  if (kertas.w > 0) {
    const slot = kertas.h + JARAK_HALAMAN
    const indeks = isiAda ? Math.floor(isiAda.y2 / slot) + 1 : 0
    const k = kotakHalaman(kertas, indeks)
    lebarBlok = kertas.w * 0.9
    x0 = k.x1 + (kertas.w - lebarBlok) / 2
    y0 = k.y1 + 24
  } else {
    lebarBlok = 900
    x0 = 0
    y0 = isiAda ? isiAda.y2 + 40 : 0
  }
  const lebarSel = (lebarBlok - gap * (kolom - 1)) / kolom
  const baris = Math.ceil(daftar.length / kolom)
  const tinggiSelTarget = kertas.w > 0 ? (kertas.h * 0.9 - gap * (baris - 1)) / baris : 260

  const baru: Gambar[] = []
  let y = y0
  for (let i = 0; i < daftar.length; i += kolom) {
    const potong = daftar.slice(i, i + kolom)
    const ditempatkan = potong.map((g) => {
      const skala = Math.min(lebarSel / g.w, tinggiSelTarget / g.h, 1)
      return { src: g.src, w: g.w * skala, h: g.h * skala }
    })
    const tinggiBaris = Math.max(...ditempatkan.map((g) => g.h))
    let x = x0
    for (const g of ditempatkan) {
      baru.push({ id: newId('img'), layer: 0, x: x + (lebarSel - g.w) / 2, y: y + (tinggiBaris - g.h) / 2, w: g.w, h: g.h, src: g.src })
      x += lebarSel + gap
    }
    y += tinggiBaris + gap
  }
  return baru
}

/**
 * Foto dipilih di HP ini langsung ditempel ke kanvas sendiri — tidak lewat
 * antrian guru sama sekali, jadi tidak ada server lain yang perlu mengambil
 * dan mendekode ulang fotonya (itu yang beberapa kali gagal di tablet).
 */
async function sisipFotoKanvas(berkasTerpilih: File[]) {
  if (!izinCoret.boleh || !izinCoret.sketsa || !berkasTerpilih.length) return
  if (idSketsa !== izinCoret.sketsa) {
    await muatSketsa(izinCoret.sketsa)
    pandanganSumber = null
    muatSatuHalaman()
  }
  if (!sketsa || !idSketsa) return
  const dipakai = berkasTerpilih.slice(0, MAKS_FOTO)
  const diproses: { src: string; w: number; h: number }[] = []
  let gagal = 0
  for (const f of dipakai) {
    try {
      diproses.push(await perkecilFoto(f))
    } catch {
      gagal++
    }
  }
  if (berkasTerpilih.length > dipakai.length) tampilkanStatus(`You can insert up to ${MAKS_FOTO} photos at a time.`, true)
  else if (gagal) tampilkanStatus(gagal === dipakai.length ? 'Could not read those photos — try again.' : `Could not read ${gagal} of the photos.`, true)
  if (!diproses.length) return
  const baru = susunGambarKanvas(diproses)
  sketsa.images = [...(sketsa.images ?? []), ...baru]
  for (const g of baru) muatGambar(g.src, () => (kotorDasar = true))
  kotorDasar = true
  kotorAktif = true
  kirimPasti({ t: 'ubah', idKanvas: idSketsa, hapus: { coretan: [], objek: [] }, tambah: { coretan: [], objek: [], gambar: baru } })
  tampilkanStatus(baru.length > 1 ? `${baru.length} photos added to your canvas.` : 'Photo added to your canvas.')
}

/* ── Isian harian: nilai ulangan & jadwal les ──────────────────────── */

const HARI = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const
const MAPEL_UMUM = ['Math', 'Physics', 'Chemistry', 'Biology', 'English', 'Indonesian', 'Science', 'Economics']

/** Buka lembar isian harian. `otomatis`: hanya kalau hari ini belum diisi. */
async function bukaHarian(otomatis: boolean) {
  if (!sebagaiMurid || !muridId || tertanam) return
  let info: { perlu: boolean; jadwal: Record<string, string> | null }
  try {
    info = await api(`/api/kelas/harian?murid=${encodeURIComponent(muridId)}`)
  } catch {
    return
  }
  if (otomatis && (!info.perlu || tabInfo)) return
  const kotak = el('harian')
  const isi = el('harian-isi')
  isi.replaceChildren()
  const buat = <K extends keyof HTMLElementTagNameMap>(tag: K, teks = '', attr: Record<string, string> = {}) => {
    const e = document.createElement(tag)
    if (teks) e.textContent = teks
    for (const [k, v] of Object.entries(attr)) e.setAttribute(k, v)
    return e
  }
  isi.append(buat('strong', `Hi ${namaSaya.split(' ')[0] || ''}! Quick check-in`))
  isi.append(buat('span', 'Got a new test score? Did your lesson schedule change? It only takes a moment.', { style: 'font-size:13px;color:var(--ink-soft)' }))

  // Nilai ulangan: baris mapel · nama ulangan · nilai (+ tanggal).
  isi.append(buat('h4', '📝 New test score'))
  const daftarMapel = buat('datalist', '', { id: 'mapel-umum' })
  for (const m of MAPEL_UMUM) daftarMapel.append(buat('option', '', { value: m }))
  isi.append(daftarMapel)
  const wadahNilai = buat('div', '', { style: 'display:flex;flex-direction:column;gap:6px' })
  const barisNilai: { mapel: HTMLInputElement; ujian: HTMLInputElement; nilai: HTMLInputElement; tanggal: HTMLInputElement }[] = []
  const tambahBaris = () => {
    const kotakBaris = buat('div', '', { style: 'display:flex;flex-direction:column;gap:6px;padding-bottom:6px;border-bottom:1px dashed var(--line)' })
    const atas = buat('div', '', { class: 'baris-nilai' })
    const mapel = buat('input', '', { placeholder: 'Subject', list: 'mapel-umum' }) as HTMLInputElement
    const ujian = buat('input', '', { placeholder: 'Test (quiz, mid-term…)' }) as HTMLInputElement
    const nilai = buat('input', '', { placeholder: 'Score', inputmode: 'decimal' }) as HTMLInputElement
    atas.append(mapel, ujian, nilai)
    const tanggal = buat('input', '', { type: 'date', 'aria-label': 'Test date' }) as HTMLInputElement
    tanggal.value = new Date().toISOString().slice(0, 10)
    kotakBaris.append(atas, tanggal)
    wadahNilai.append(kotakBaris)
    barisNilai.push({ mapel, ujian, nilai, tanggal })
  }
  tambahBaris()
  const tambah = buat('button', '+ Add another score', { type: 'button' })
  tambah.onclick = () => tambahBaris()
  isi.append(wadahNilai, tambah)

  // Jadwal les: hari yang dipilih + jamnya, diisi dari jadwal tersimpan.
  isi.append(buat('h4', '📅 Your lesson schedule'))
  const tersimpan = info.jadwal && typeof info.jadwal === 'object' ? { ...info.jadwal } : null
  isi.append(
    buat('span', tersimpan ? 'This is what you chose before — change it if needed.' : 'Choose your lesson days and times.', {
      style: 'font-size:12px;color:var(--ink-soft)',
    }),
  )
  const jadwal: Record<string, string> = tersimpan ?? {}
  const wadahHari = buat('div', '', { class: 'hari' })
  const wadahJam = buat('div', '', { style: 'display:flex;flex-direction:column;gap:6px' })
  const gambarJam = () => {
    wadahJam.replaceChildren()
    for (const h of HARI) {
      if (!(h in jadwal)) continue
      const baris = buat('div', '', { class: 'jam' })
      const masuk = buat('input', '', { type: 'time', 'aria-label': `${h} time` }) as HTMLInputElement
      masuk.value = jadwal[h] || ''
      masuk.onchange = () => (jadwal[h] = masuk.value)
      baris.append(buat('span', h), masuk)
      wadahJam.append(baris)
    }
  }
  for (const h of HARI) {
    const b = buat('button', h, { type: 'button' })
    b.classList.toggle('dipilih', h in jadwal)
    b.onclick = () => {
      if (h in jadwal) delete jadwal[h]
      else jadwal[h] = '16:00'
      b.classList.toggle('dipilih', h in jadwal)
      gambarJam()
    }
    wadahHari.append(b)
  }
  gambarJam()
  isi.append(wadahHari, wadahJam)

  const kirimHarian = async (simpan: boolean) => {
    const nilai = simpan
      ? barisNilai
          .filter((b) => b.nilai.value.trim())
          .map((b) => ({ mapel: b.mapel.value, ujian: b.ujian.value, nilai: b.nilai.value, tanggal: b.tanggal.value }))
      : []
    try {
      await api('/api/kelas/harian', {
        method: 'POST',
        json: { murid: muridId, nama: namaSaya, nilai, jadwal: simpan ? jadwal : null },
      })
      kotak.classList.remove('tampil')
      if (simpan) tampilkanStatus(nilai.length ? 'Thanks! Your teacher will see your score.' : 'Saved.')
    } catch (e) {
      tampilkanStatus(e instanceof Error ? e.message : String(e), true)
    }
  }
  const baris = buat('div', '', { class: 'baris' })
  const lewati = buat('button', 'Nothing new', { type: 'button' })
  lewati.onclick = () => void kirimHarian(false)
  const simpan = buat('button', 'Save', { type: 'button', class: 'utama' })
  simpan.onclick = () => void kirimHarian(true)
  baris.append(lewati, simpan)
  isi.append(baris)
  kotak.classList.add('tampil')
}

/* ── My info: jadwal, nilai, agenda, catatan ───────────────────────── */

type TabInfo = 'jadwal' | 'nilai' | 'agenda' | 'catatan'
interface InfoSaya {
  jadwal: Record<string, string> | null
  nilai: { mapel: string | null; ujian: string | null; nilai: string; tanggal: string | null; dibuat: number }[]
  agenda: { id: string; tanggal: string; jenis: 'ulangan' | 'tugas' | 'lain'; mapel: string | null; teks: string | null; oleh: string; penulis: string | null; grup: string | null }[]
  catatan: { id: string; oleh: 'guru' | 'murid'; penulis: string | null; teks: string; dibuat: number }[]
}
/** Tab yang sedang terbuka; null = lembar My info tertutup. */
let tabInfo: TabInfo | null = null

function buatEl<K extends keyof HTMLElementTagNameMap>(tag: K, teks = '', attr: Record<string, string> = {}): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag)
  if (teks) e.textContent = teks
  for (const [k, v] of Object.entries(attr)) e.setAttribute(k, v)
  return e
}

const LABEL_JENIS: Record<string, string> = { ulangan: 'Test', tugas: 'Homework', lain: 'Other' }
const NAMA_HARI: Record<string, string> = { Mon: 'Monday', Tue: 'Tuesday', Wed: 'Wednesday', Thu: 'Thursday', Fri: 'Friday', Sat: 'Saturday', Sun: 'Sunday' }

function tanggalLokal(iso: string): string {
  const d = new Date(`${iso}T00:00:00`)
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })
}

function hariIniIso(tambahHari = 0): string {
  const d = new Date()
  d.setDate(d.getDate() + tambahHari)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** Buka (atau segarkan) lembar My info pada satu tab. */
async function bukaInfo(tab: TabInfo) {
  if (!sebagaiMurid || !muridId || tertanam) return
  let info: InfoSaya
  try {
    info = await api<InfoSaya>(`/api/kelas/info?murid=${encodeURIComponent(muridId)}`)
  } catch (e) {
    tampilkanStatus(`Could not load your info: ${e instanceof Error ? e.message : e}`, true)
    return
  }
  tabInfo = tab
  const kotak = el('harian')
  const isi = el('harian-isi')
  isi.replaceChildren()
  const kepala = buatEl('div', '', { class: 'baris', style: 'align-items:center' })
  kepala.append(buatEl('strong', '📒 My info', { style: 'flex:1' }))
  const tutup = buatEl('button', 'Close', { type: 'button', style: 'flex:0 0 auto;padding:6px 12px' })
  tutup.onclick = () => {
    tabInfo = null
    kotak.classList.remove('tampil')
  }
  kepala.append(tutup)
  isi.append(kepala)

  const besok = hariIniIso(1)
  const hariIni = hariIniIso()
  const akanDatang = info.agenda.filter((a) => a.tanggal >= hariIni).length
  const tabs = buatEl('div', '', { class: 'tab-info' })
  for (const [id, label] of [
    ['jadwal', '📅 Schedule'],
    ['nilai', '📝 Scores'],
    ['agenda', `📌 Agenda${akanDatang ? ` · ${akanDatang}` : ''}`],
    ['catatan', '🗒️ Notes'],
  ] as [TabInfo, string][]) {
    const b = buatEl('button', label, { type: 'button' })
    b.classList.toggle('dipilih', id === tab)
    b.onclick = () => void bukaInfo(id)
    tabs.append(b)
  }
  isi.append(tabs)
  const kosong = (teks: string) => isi.append(buatEl('span', teks, { style: 'font-size:13px;color:var(--ink-soft);padding:8px 2px' }))

  if (tab === 'jadwal') {
    const hari = HARI.filter((h) => info.jadwal && h in info.jadwal)
    if (!hari.length) kosong('No lesson schedule yet.')
    for (const h of hari) {
      const k = buatEl('div', '', { class: 'kartu-info' })
      const u = buatEl('div', '', { class: 'utama-info' })
      u.append(buatEl('strong', NAMA_HARI[h] ?? h), buatEl('small', info.jadwal?.[h] ? `at ${info.jadwal[h]}` : 'time not set'))
      k.append(u)
      isi.append(k)
    }
    const ubah = buatEl('button', '✏️ Change my schedule', { type: 'button' })
    ubah.onclick = () => {
      tabInfo = null
      void bukaHarian(false)
    }
    isi.append(ubah)
  }

  if (tab === 'nilai') {
    if (!info.nilai.length) kosong('No test scores this semester yet.')
    for (const n of info.nilai) {
      const k = buatEl('div', '', { class: 'kartu-info' })
      const u = buatEl('div', '', { class: 'utama-info' })
      u.append(buatEl('strong', [n.mapel, n.ujian].filter(Boolean).join(' · ') || 'Test'))
      u.append(buatEl('small', n.tanggal ? tanggalLokal(n.tanggal) : new Date(n.dibuat).toLocaleDateString()))
      k.append(u, buatEl('strong', n.nilai, { style: 'font-size:20px' }))
      isi.append(k)
    }
    const tambah = buatEl('button', '+ Report a new score', { type: 'button' })
    tambah.onclick = () => {
      tabInfo = null
      void bukaHarian(false)
    }
    isi.append(tambah)
  }

  if (tab === 'agenda') {
    // Formulir: tanggal, jenis, mapel, keterangan.
    const form = buatEl('div', '', { class: 'form-agenda' })
    const tanggal = buatEl('input', '', { type: 'date', 'aria-label': 'Date' })
    tanggal.value = besok
    const jenis = buatEl('select', '', { 'aria-label': 'Type' })
    for (const [v, l] of [['ulangan', '📝 Test'], ['tugas', '📚 Homework'], ['lain', '📌 Other']]) jenis.append(buatEl('option', l, { value: v }))
    const daftarMapel = buatEl('datalist', '', { id: 'mapel-agenda' })
    for (const m of MAPEL_UMUM) daftarMapel.append(buatEl('option', '', { value: m }))
    const mapel = buatEl('input', '', { placeholder: 'Subject', list: 'mapel-agenda', class: 'penuh' })
    const teks = buatEl('input', '', { placeholder: 'What is it? (chapter, pages…)', class: 'penuh', maxlength: '300' })
    const simpan = buatEl('button', '+ Add to agenda', { type: 'button', class: 'utama penuh' })
    simpan.onclick = async () => {
      if (!mapel.value.trim() && !teks.value.trim()) {
        tampilkanStatus('Write the subject or what it is about.', true)
        return
      }
      try {
        await api('/api/kelas/agenda', { method: 'POST', json: { murid: muridId, tanggal: tanggal.value, jenis: jenis.value, mapel: mapel.value, teks: teks.value } })
        tampilkanStatus('Added — you will get a reminder the evening before.')
        void bukaInfo('agenda')
      } catch (e) {
        tampilkanStatus(e instanceof Error ? e.message : String(e), true)
      }
    }
    form.append(tanggal, jenis, mapel, teks, simpan)
    isi.append(daftarMapel, form)

    if (!info.agenda.length) kosong('Nothing on your agenda. Add upcoming tests and homework so you get a reminder.')
    for (const a of info.agenda) {
      const k = buatEl('div', '', { class: `kartu-info${a.tanggal < hariIni ? ' lampau' : ''}` })
      const u = buatEl('div', '', { class: 'utama-info' })
      const kapan = a.tanggal === hariIni ? 'Today' : a.tanggal === besok ? 'Tomorrow' : tanggalLokal(a.tanggal)
      u.append(buatEl('span', LABEL_JENIS[a.jenis] ?? 'Other', { class: `lencana ${a.jenis}` }))
      u.append(buatEl('strong', `${kapan}${a.mapel ? ` · ${a.mapel}` : ''}`))
      if (a.teks) u.append(buatEl('span', a.teks, { style: 'font-size:14px' }))
      if (a.oleh === 'guru') u.append(buatEl('small', `from ${a.penulis || 'your teacher'}${a.grup ? ` · group ${a.grup}` : ''}`))
      k.append(u)
      if (a.oleh === 'murid') {
        const hapus = buatEl('button', '✕', { type: 'button', class: 'hapus-info', 'aria-label': 'Delete' })
        hapus.onclick = async () => {
          try {
            await api('/api/kelas/agenda/hapus', { method: 'POST', json: { id: a.id, murid: muridId } })
            void bukaInfo('agenda')
          } catch (e) {
            tampilkanStatus(e instanceof Error ? e.message : String(e), true)
          }
        }
        k.append(hapus)
      }
      isi.append(k)
    }
  }

  if (tab === 'catatan') {
    const teks = buatEl('textarea', '', { placeholder: 'Write a note for yourself — your teacher can read it too.', maxlength: '1000' })
    const simpan = buatEl('button', 'Save note', { type: 'button', class: 'utama' })
    simpan.onclick = async () => {
      if (!teks.value.trim()) return
      try {
        await api('/api/kelas/catatan', { method: 'POST', json: { murid: muridId, teks: teks.value } })
        void bukaInfo('catatan')
      } catch (e) {
        tampilkanStatus(e instanceof Error ? e.message : String(e), true)
      }
    }
    isi.append(teks, simpan)
    if (!info.catatan.length) kosong('No notes yet. Notes from your teacher appear here too.')
    for (const n of info.catatan) {
      const k = buatEl('div', '', { class: 'kartu-info' })
      if (n.oleh === 'guru') k.style.borderColor = 'var(--accent)'
      const u = buatEl('div', '', { class: 'utama-info' })
      u.append(buatEl('small', `${n.oleh === 'guru' ? `👩‍🏫 ${n.penulis || 'Teacher'}` : '🙂 Me'} · ${new Date(n.dibuat).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}`))
      u.append(buatEl('span', n.teks, { style: 'white-space:pre-wrap;font-size:15px' }))
      k.append(u)
      if (n.oleh === 'murid') {
        const hapus = buatEl('button', '✕', { type: 'button', class: 'hapus-info', 'aria-label': 'Delete' })
        hapus.onclick = async () => {
          try {
            await api('/api/kelas/catatan/hapus', { method: 'POST', json: { id: n.id, murid: muridId } })
            void bukaInfo('catatan')
          } catch (e) {
            tampilkanStatus(e instanceof Error ? e.message : String(e), true)
          }
        }
        k.append(hapus)
      }
      isi.append(k)
    }
  }
  kotak.classList.add('tampil')
}

/** Tombol ⛶ sukarela: hanya tampil di perangkat yang mendukung layar penuh. */
/* ── Wi-Fi les ↔ online ───────────────────────────────────────────── */

/** Halaman ini dibuka lewat alamat lokal Mac (http://192.168.x.x:4747). */
const diLokal = location.protocol === 'http:' && /^\d+\.\d+\.\d+\.\d+$/.test(location.hostname)

/** Alamat halaman ini di `dasar` lain, membawa sesi supaya tidak perlu masuk lagi. */
function alamatPindah(dasar: string): string {
  const p = new URLSearchParams(location.search)
  p.set('murid', '1')
  const sesi = sesiAktif()
  if (sesi) p.set('sesi', sesi)
  return `${dasar.replace(/\/$/, '')}/tv?${p}`
}

/**
 * Anak yang duduk di Wi-Fi les tapi masuk lewat Cloudflare bisa pindah ke
 * alamat lokal Mac (⚡ Local) — tanpa bolak-balik ke server Singapura — dan
 * kembali (🌐 Online) kalau keluar dari Wi-Fi les. Server yang memutuskan
 * siapa yang ada di Wi-Fi les (IP publiknya sama dengan Mac).
 */
async function pasangJalur() {
  if (tertanam) return
  const tombol = el('tombol-jalur') as HTMLButtonElement
  let info: { publik: string | null; lokal: { url: string; nama: string }[] }
  try {
    info = await api('/api/lokal')
  } catch {
    return
  }
  if (diLokal) {
    if (!info.publik) return
    const publik = info.publik
    tombol.textContent = '🌐 Online'
    tombol.title = 'Switch back to the internet connection (use this when you leave the classroom Wi-Fi)'
    tombol.hidden = false
    tombol.onclick = () => (location.href = alamatPindah(publik))
    return
  }
  if (!info.lokal.length) return
  const lokal = info.lokal
  tombol.textContent = '⚡ Local'
  tombol.title = 'Faster: connect straight to the teacher through the classroom Wi-Fi'
  tombol.hidden = false
  tombol.onclick = () => {
    if (lokal.length === 1) location.href = alamatPindah(lokal[0].url)
    else pilihWifi(lokal)
  }
}

/** Mac ada di beberapa jaringan: anak memilih Wi-Fi yang sedang ia pakai. */
function pilihWifi(lokal: { url: string; nama: string }[]) {
  const latar = document.createElement('div')
  latar.style.cssText =
    'position:fixed;inset:0;z-index:60;background:rgba(0,0,0,0.45);display:flex;align-items:center;justify-content:center;padding:16px'
  const kotak = document.createElement('div')
  kotak.style.cssText =
    'background:var(--paper,#fff);color:var(--ink,#111);border-radius:16px;padding:18px;max-width:340px;width:100%;display:flex;flex-direction:column;gap:10px;font:inherit'
  const judul = document.createElement('div')
  judul.textContent = 'Which Wi-Fi is your phone on?'
  judul.style.cssText = 'font-weight:600;font-size:17px'
  const catatan = document.createElement('small')
  catatan.textContent = "If the page doesn't open, press Back and choose the other one."
  catatan.style.color = 'var(--ink-faint,#666)'
  kotak.append(judul)
  for (const j of lokal) {
    const b = document.createElement('button')
    b.textContent = `📶 ${j.nama}`
    b.style.cssText = 'padding:12px;border-radius:10px;border:1px solid var(--line-strong,#ccc);background:transparent;color:inherit;font:inherit;font-size:16px;text-align:left'
    b.onclick = () => (location.href = alamatPindah(j.url))
    kotak.append(b)
  }
  const batal = document.createElement('button')
  batal.textContent = 'Cancel'
  batal.style.cssText = 'padding:8px;border:0;background:transparent;color:inherit;font:inherit'
  batal.onclick = () => latar.remove()
  kotak.append(catatan, batal)
  latar.append(kotak)
  latar.onclick = (e) => e.target === latar && latar.remove()
  document.body.append(latar)
}

function pasangLayarPenuh() {
  const tombol = el('tombol-layar-penuh') as HTMLButtonElement
  if (!document.fullscreenEnabled) return
  tombol.hidden = false
  tombol.onclick = () => {
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {})
    else void document.documentElement.requestFullscreen().catch(() => {})
  }
}

/** Bilah bawah bisa disembunyikan; diingat per perangkat. */
function pasangSembunyiBilah() {
  const atur = (sembunyi: boolean) => {
    document.documentElement.classList.toggle('bilah-sembunyi', sembunyi)
    try { localStorage.setItem('exact-bilah-sembunyi', sembunyi ? '1' : '0') } catch { /* penuh/privat */ }
  }
  atur(localStorage.getItem('exact-bilah-sembunyi') === '1')
  el('tombol-sembunyi-bilah').onclick = () => atur(true)
  el('buka-bilah').onclick = () => atur(false)
}

function pasangCoret() {
  el('tombol-coret').onclick = () => {
    if (modeCoret) selesaiCoret()
    else void mulaiCoret()
  }
  const berkasSisip = el('berkas-sisip-foto') as HTMLInputElement
  el('tombol-sisip-foto').onclick = () => berkasSisip.click()
  berkasSisip.onchange = async () => {
    const berkasTerpilih = Array.from(berkasSisip.files ?? [])
    berkasSisip.value = ''
    await sisipFotoKanvas(berkasTerpilih)
  }
  el('coret-selesai').onclick = selesaiCoret
  el('coret-undo').onclick = urungkanKu
  el('coret-bentuk').onclick = () => setBentuk(!bentukAktif)
  el('coret-penggaris').onclick = () => setInstrumenKu(instrumenKu?.jenis === 'penggaris' ? null : 'penggaris')
  el('coret-busur').onclick = () => setInstrumenKu(instrumenKu?.jenis === 'busur' ? null : 'busur')
  el('coret-jangka').onclick = () => setInstrumenKu(instrumenKu?.jenis === 'jangka' ? null : 'jangka')
  el('coret-hapus').onclick = () => setAlatCoret(alatCoret === 'hapus' ? 'pen' : 'hapus')
  el('coret-pen').onclick = () => setAlatCoret('pen')
  const tombolJari = el('coret-jari')
  const tampilJari = () => tombolJari.setAttribute('aria-checked', String(gambarJari))
  tampilJari()
  tombolJari.onclick = () => {
    gambarJari = !gambarJari
    try { localStorage.setItem('exact-gambar-jari', gambarJari ? '1' : '0') } catch { /* penuh/privat */ }
    tampilJari()
    tampilkanStatus(gambarJari ? 'Finger drawing on.' : 'Stylus only — fingers move the canvas.', false)
  }
  const alat = el('alat-coret')
  alat.querySelectorAll<HTMLButtonElement>('button.warna').forEach((b) => {
    b.onclick = () => {
      warnaCoret = b.dataset.warna ?? 'ink'
      setAlatCoret('pen')
      alat.querySelectorAll('button.warna').forEach((x) => x.classList.toggle('aktif', x === b))
    }
  })
  alat.querySelectorAll<HTMLButtonElement>('button.ukuran').forEach((b) => {
    b.onclick = () => {
      ukuranCoret = Number(b.dataset.ukuran) || 5
      setAlatCoret('pen')
      alat.querySelectorAll('button.ukuran').forEach((x) => x.classList.toggle('aktif', x === b))
    }
  })
}

function keDunia(x: number, y: number): [number, number] {
  return [(x - tampilan.x) / tampilan.skala, (y - tampilan.y) / tampilan.skala]
}

function mulaiGoresan(e: PointerEvent) {
  if (!sketsa || !idSketsa) return
  const mentah = keDunia(e.clientX, e.clientY)
  // Dimulai di tepi/lengkung instrumen? Seluruh goresan ini ikut kuncian itu.
  kuncianKu = instrumenKu ? kuncianDi(instrumenKu, mentah, tampilan.skala) : null
  const [x, y] = kuncianKu ? kunciTitik(kuncianKu, mentah).q : mentah
  const tekanan = e.pointerType === 'pen' && e.pressure > 0 ? e.pressure : 0.5
  const c: Coretan = {
    id: `sk_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`,
    tool: 'pen',
    color: warnaCoret,
    size: ukuranCoret,
    layer: 0,
    alpha: 1,
    pola: 'utuh',
    steady: false,
    points: [[x, y, tekanan]],
  }
  goresanSaya = { c, pointer: e.pointerId, terkirim: 0, layar: { x: e.clientX, y: e.clientY } }
  terakhirCoretSendiri = Date.now()
  goresanHidup.set(c.id, c)
  titikDiamKu = { x: e.clientX, y: e.clientY }
  // Tahan-untuk-bentuk tidak berlaku di tepi/lengkung instrumen: bentuknya
  // sudah dijamin instrumen itu.
  if (!kuncianKu) jadwalkanTahanKu()
  kotorAktif = true
  jadwalkanKirimGoresan()
}

/** Mulai hitung mundur diam; dipanggil ulang tiap kali tangan bergerak. */
function jadwalkanTahanKu() {
  batalTahanKu()
  timerTahanKu = window.setTimeout(kunciBentukKu, JEDA_TAHAN)
}

function batalTahanKu() {
  if (timerTahanKu !== null) window.clearTimeout(timerTahanKu)
  timerTahanKu = null
}

/** Pena murid sudah diam cukup lama — coba baca goresannya sebagai bentuk. */
function kunciBentukKu() {
  timerTahanKu = null
  const g = goresanSaya
  if (!g) return
  const tebak = kenaliBentuk(g.c.points, 24 / tampilan.skala)
  if (!tebak) return
  bentukSnapKu = {
    id: newId('obj'),
    jenis: tebak.jenis,
    layer: g.c.layer,
    color: g.c.color,
    size: Math.max(1.5, g.c.size * 0.55),
    titik: tebak.titik,
    putar: tebak.putar,
  }
  kotorAktif = true
}

function lanjutGoresan(e: PointerEvent) {
  if (!goresanSaya) return
  // Bentuk yang sudah terkunci bertahan: tangan yang bergeser sedikit
  // sesudahnya bukan pembatalan, cuma tangan yang bergeser.
  if (bentukSnapKu) return
  goresanSaya.layar = { x: e.clientX, y: e.clientY }
  const c = goresanSaya.c
  const daftar = 'getCoalescedEvents' in e ? e.getCoalescedEvents() : [e]
  for (const ev of daftar.length ? daftar : [e]) {
    const mentah = keDunia(ev.clientX, ev.clientY)
    const [x, y] = kuncianKu ? kunciTitik(kuncianKu, mentah).q : mentah
    const akhir = c.points[c.points.length - 1]
    if (akhir && Math.hypot(akhir[0] - x, akhir[1] - y) * tampilan.skala < 1.2) continue
    c.points.push(titikBulat(x, y, ev.pointerType === 'pen' && ev.pressure > 0 ? ev.pressure : 0.5))
  }
  // Diukur di piksel layar, bukan dunia: yang dinilai adalah tangan yang
  // berhenti, dan itu tidak berubah artinya saat kanvas di-zoom.
  const diam = titikDiamKu
  const bergeser = !diam || Math.hypot(e.clientX - diam.x, e.clientY - diam.y) > AMBANG_DIAM
  if (bergeser && !kuncianKu) {
    titikDiamKu = { x: e.clientX, y: e.clientY }
    jadwalkanTahanKu()
  }
  kotorAktif = true
  jadwalkanKirimGoresan()
}

/** Titik yang belum terkirim dikirim sekali per bingkai, seperti editor. */
function jadwalkanKirimGoresan() {
  if (bingkaiKirim !== null) return
  bingkaiKirim = window.requestAnimationFrame(() => {
    bingkaiKirim = null
    const g = goresanSaya
    if (!g || !idSketsa || g.c.points.length <= g.terkirim) return
    const { points: _abaikan, ...meta } = g.c
    void _abaikan
    kirim({ t: 'titik', idKanvas: idSketsa, id: g.c.id, dari: g.terkirim, titik: g.c.points.slice(g.terkirim), meta })
    g.terkirim = g.c.points.length
  })
}

/** Goresan kasar `c` diganti objek `o` yang sudah rapi: coretan dibuang total. */
function komitBentukKu(c: Coretan, o: Objek) {
  if (!sketsa || !idSketsa) return
  sketsa.objects = [...(sketsa.objects ?? []), o]
  milikKu.add(o.id)
  catatRiwayat({ tambah: [], hapus: [], objek: [o] })
  kotorDasar = true
  kotorAktif = true
  kirim({ t: 'goresan-selesai', idKanvas: idSketsa, id: c.id, batal: true })
  kirimPasti({ t: 'ubah', idKanvas: idSketsa, hapus: { coretan: [], objek: [] }, tambah: { coretan: [], objek: [o] } })
}

function selesaiGoresan() {
  const g = goresanSaya
  goresanSaya = null
  batalTahanKu()
  titikDiamKu = null
  const snap = bentukSnapKu
  bentukSnapKu = null
  // Kuncian penggaris berlaku per goresan; dibaca dulu, baru dilepas.
  const terkunci = kuncianKu !== null
  kuncianKu = null
  if (!g || !sketsa || !idSketsa) return
  goresanHidup.delete(g.c.id)
  // Tahan-untuk-bentuk sudah mengunci pratinjaunya sebelum pena terangkat.
  if (snap) {
    komitBentukKu(g.c, snap)
    return
  }
  if (g.c.points.length < 2) {
    kotorAktif = true
    return
  }
  // Mode bentuk: coretan kasar jadi objek rapi. Yang ditarik di tepi penggaris
  // dibiarkan tinta — kelurusannya sudah dijamin penggarisnya, dan memaksanya
  // jadi bentuk justru membuang maksud si penggaris.
  if (bentukAktif && !terkunci && g.c.points.length >= 8) {
    const tebak = kenaliBentuk(g.c.points, 24 / tampilan.skala)
    if (tebak) {
      const o: Objek = {
        id: newId('obj'),
        jenis: tebak.jenis,
        layer: g.c.layer,
        color: g.c.color,
        size: Math.max(1.5, g.c.size * 0.55),
        titik: tebak.titik,
        putar: tebak.putar,
      }
      komitBentukKu(g.c, o)
      return
    }
  }
  sketsa.strokes.push(g.c)
  milikKu.add(g.c.id)
  catatRiwayat({ tambah: [g.c], hapus: [] })
  kotorDasar = true
  kotorAktif = true
  kirim({ t: 'goresan-selesai', idKanvas: idSketsa, id: g.c.id })
  kirimPasti({ t: 'ubah', idKanvas: idSketsa, hapus: { coretan: [], objek: [] }, tambah: { coretan: [g.c], objek: [] } })
}

/* Penghapus: menyapu membuang goresan saya yang tersentuh, seutuhnya.
   Goresan guru dan teman tidak tersentuh — server pun menolaknya. */

function mulaiHapus(e: PointerEvent) {
  if (!sketsa || !idSketsa) return
  hapusanSaya = { pointer: e.pointerId, dihapus: [], layar: { x: e.clientX, y: e.clientY } }
  hapusDi(e.clientX, e.clientY)
}

function lanjutHapus(e: PointerEvent) {
  if (!hapusanSaya) return
  hapusanSaya.layar = { x: e.clientX, y: e.clientY }
  const daftar = 'getCoalescedEvents' in e ? e.getCoalescedEvents() : [e]
  for (const ev of daftar.length ? daftar : [e]) hapusDi(ev.clientX, ev.clientY)
}

function hapusDi(lx: number, ly: number) {
  if (!hapusanSaya || !sketsa || !idSketsa) return
  const [x, y] = keDunia(lx, ly)
  // Bidang hapus selebar ujung jari di layar, apa pun zoom-nya.
  const radius = 14 / tampilan.skala
  const kena = sketsa.strokes.filter((c) => milikSaya(c) && coretanKena(c, x, y, radius))
  if (kena.length === 0) return
  const ids = new Set(kena.map((c) => c.id))
  sketsa.strokes = sketsa.strokes.filter((c) => !ids.has(c.id))
  hapusanSaya.dihapus.push(...kena)
  kotorDasar = true
  kirimPasti({ t: 'ubah', idKanvas: idSketsa, hapus: { coretan: Array.from(ids), objek: [] }, tambah: { coretan: [], objek: [] } })
}

function selesaiHapus() {
  const h = hapusanSaya
  hapusanSaya = null
  if (h && h.dihapus.length > 0) catatRiwayat({ tambah: [], hapus: h.dihapus })
}

function batalGoresan() {
  kuncianKu = null
  batalTahanKu()
  titikDiamKu = null
  bentukSnapKu = null
  const g = goresanSaya
  goresanSaya = null
  if (!g) return
  goresanHidup.delete(g.c.id)
  kotorAktif = true
  if (idSketsa) kirim({ t: 'goresan-selesai', idKanvas: idSketsa, id: g.c.id, batal: true })
}

async function masukModeTunggu() {
  if (modeTunggu) return
  modeTunggu = true
  el('tunggu').classList.add('tampil')
  el('tunggu-antrean').textContent = tanyaSaya ? `Queue position #${tanyaSaya.urutan ?? '?'}` : 'No question in the queue'
  kirim({ t: 'fokus', aktif: true, tunggu: true })
  await lepasWakeLock()
}

async function keluarModeTunggu(pesan: string, bunyikan = false) {
  if (!modeTunggu) return
  modeTunggu = false
  el('tunggu').classList.remove('tampil')
  laporFokus()
  await mintaWakeLock()
  if (bunyikan) {
    bunyi('bahas')
    try {
      navigator.vibrate?.([120, 60, 120, 60, 200])
    } catch {
      /* tidak didukung */
    }
  }
  tampilkanStatus(pesan)
  kotorDasar = true
  kotorAktif = true
}

/** Pilihan awal di layar tanpa sentuh: murid, atau TV. */
function layarPilih(): Promise<'murid' | 'tv'> {
  return new Promise((selesai) => {
    const kotak = el('pilih')
    kotak.classList.add('tampil')
    el('pilih-murid').onclick = () => {
      kotak.classList.remove('tampil')
      selesai('murid')
    }
    el('pilih-tv').onclick = () => {
      kotak.classList.remove('tampil')
      selesai('tv')
    }
  })
}

// Dipanggil paling akhir: semua const/let modul di atas sudah terisi saat
// layar akun (yang berjalan sinkron sebelum await pertama) memakainya.
void mulai()
