/* Kalkulator scientific di layar murid. Guru menyalakannya per murid (atau
 * semua) dari panel Class, supaya anak tidak keluar dari aplikasi mencari
 * kalkulator — yang bagi murid yang diawasi (proctor) berarti kanvasnya
 * terkunci.
 *
 * Panel melayang yang bisa digeser, dengan pengurai ekspresi sendiri (tanpa
 * eval). Tata letak dan urutan operasi mengikuti kalkulator scientific biasa:
 *   sin cos tan (+ invers lewat 2nd), DEG/RAD, ln log, eˣ 10ˣ, √ ∛, x² x³,
 *   xʸ, 1/x, n!, %, π, e, EXP (×10ⁿ), Ans, kurung, perkalian tersirat (2π, 3(4)).
 * Urutan: postfiks (! ² ³ ⁻¹ %) → pangkat (kanan-ke-kiri) → minus depan →
 * × ÷ → + −. Jadi -3² = -9 dan 2^3^2 = 512. */

type Fungsi = 'sin' | 'cos' | 'tan' | 'sin⁻¹' | 'cos⁻¹' | 'tan⁻¹' | 'ln' | 'log'
type Token = { k: 'n'; v: number } | { k: 'op'; v: string } | { k: 'fn'; v: Fungsi }

const FUNGSI: Fungsi[] = ['sin⁻¹', 'cos⁻¹', 'tan⁻¹', 'sin', 'cos', 'tan', 'ln', 'log']

export interface Opsi {
  /** true = sudut dalam derajat (DEG), false = radian. */
  derajat: boolean
  /** Hasil terakhir, untuk "Ans". */
  ans: number
}

function pecah(teks: string, ans: number): Token[] {
  const t: Token[] = []
  let i = 0
  while (i < teks.length) {
    const c = teks[i]
    if (c === ' ') { i++; continue }
    if (/[0-9.]/.test(c)) {
      let j = i
      while (j < teks.length && /[0-9.]/.test(teks[j])) j++
      const s = teks.slice(i, j)
      if ((s.match(/\./g) ?? []).length > 1 || s === '.') throw new Error('angka')
      let v = parseFloat(s)
      // EXP: 3E5, 2.1E-3
      if (teks[j] === 'E') {
        let k = j + 1
        let tanda = 1
        if (teks[k] === '-' || teks[k] === '−') { tanda = -1; k++ }
        else if (teks[k] === '+') k++
        const awal = k
        while (k < teks.length && /[0-9]/.test(teks[k])) k++
        if (k === awal) throw new Error('EXP')
        v *= Math.pow(10, tanda * parseInt(teks.slice(awal, k), 10))
        j = k
      }
      t.push({ k: 'n', v })
      i = j
      continue
    }
    const f = FUNGSI.find((n) => teks.startsWith(n, i))
    if (f) { t.push({ k: 'fn', v: f }); i += f.length; continue }
    if (teks.startsWith('Ans', i)) { t.push({ k: 'n', v: ans }); i += 3; continue }
    if (c === 'π') { t.push({ k: 'n', v: Math.PI }); i++; continue }
    if (c === 'e') { t.push({ k: 'n', v: Math.E }); i++; continue }
    if (teks.startsWith('⁻¹', i)) { t.push({ k: 'op', v: '⁻¹' }); i += 2; continue }
    if ('+-−×÷*/^()√∛%!²³'.includes(c)) {
      const peta: Record<string, string> = { '−': '-', '*': '×', '/': '÷' }
      t.push({ k: 'op', v: peta[c] ?? c })
      i++
      continue
    }
    throw new Error('karakter')
  }
  return t
}

function faktorial(n: number): number {
  if (n < 0 || !Number.isInteger(n) || n > 170) throw new Error('faktorial')
  let h = 1
  for (let i = 2; i <= n; i++) h *= i
  return h
}

/** Hitung ekspresi; melempar galat bila tidak sah. */
export function hitung(teks: string, opsi: Opsi = { derajat: true, ans: 0 }): number {
  const t = pecah(teks, opsi.ans)
  let i = 0
  const lihat = () => t[i]
  const op = (v: string) => t[i]?.k === 'op' && t[i].v === v
  const ambil = () => t[i++]
  const keRad = (x: number) => (opsi.derajat ? (x * Math.PI) / 180 : x)
  const dariRad = (x: number) => (opsi.derajat ? (x * 180) / Math.PI : x)

  const terapkan = (f: Fungsi, x: number): number => {
    switch (f) {
      case 'sin': return Math.sin(keRad(x))
      case 'cos': return Math.cos(keRad(x))
      case 'tan':
        // tan 90°, 270°, … tidak terdefinisi (bukan angka raksasa).
        if (opsi.derajat && Math.abs(((x % 180) + 180) % 180 - 90) < 1e-9) throw new Error('tan')
        return Math.tan(keRad(x))
      case 'sin⁻¹': if (x < -1 || x > 1) throw new Error('domain'); return dariRad(Math.asin(x))
      case 'cos⁻¹': if (x < -1 || x > 1) throw new Error('domain'); return dariRad(Math.acos(x))
      case 'tan⁻¹': return dariRad(Math.atan(x))
      case 'ln': if (x <= 0) throw new Error('domain'); return Math.log(x)
      case 'log': if (x <= 0) throw new Error('domain'); return Math.log10(x)
    }
  }

  const ekspresi = (): number => {
    let a = suku()
    while (op('+') || op('-')) a = ambil().v === '+' ? a + suku() : a - suku()
    return a
  }
  const awalFaktor = () => {
    const x = lihat()
    return !!x && (x.k === 'n' || x.k === 'fn' || (x.k === 'op' && (x.v === '(' || x.v === '√' || x.v === '∛')))
  }
  const suku = (): number => {
    let a = faktor()
    for (;;) {
      if (op('×')) { ambil(); a *= faktor() }
      else if (op('÷')) { ambil(); const b = faktor(); if (b === 0) throw new Error('bagi nol'); a /= b }
      // Perkalian tersirat: 2(3), 2π, 3sin(30), (1+2)(3)
      else if (awalFaktor()) a *= faktor()
      else return a
    }
  }
  // Minus di depan lebih lemah dari pangkat: -3^2 = -(3^2) = -9.
  const faktor = (): number => {
    if (op('-')) { ambil(); return -faktor() }
    if (op('+')) { ambil(); return faktor() }
    const a = postfiks()
    if (op('^')) { ambil(); return Math.pow(a, faktor()) }
    return a
  }
  const postfiks = (): number => {
    let v = depan()
    for (;;) {
      if (op('!')) { ambil(); v = faktorial(v) }
      else if (op('²')) { ambil(); v = v * v }
      else if (op('³')) { ambil(); v = v * v * v }
      else if (op('⁻¹')) { ambil(); if (v === 0) throw new Error('bagi nol'); v = 1 / v }
      else if (op('%')) { ambil(); v /= 100 }
      else return v
    }
  }
  const depan = (): number => {
    const x = lihat()
    if (x?.k === 'fn') { ambil(); return terapkan(x.v, argumen()) }
    if (op('√')) {
      ambil()
      const v = argumen()
      if (v < 0) throw new Error('akar negatif')
      return Math.sqrt(v)
    }
    if (op('∛')) { ambil(); return Math.cbrt(argumen()) }
    return dasar()
  }
  /** Argumen fungsi. "(…)" berhenti di kurung tutup, jadi postfiks sesudahnya
   *  berlaku pada hasil fungsi (sin(30)² = 0.25, √(9)! = 6), seperti Casio.
   *  Tanpa kurung: satu nilai beserta postfiksnya (sin 30). */
  const argumen = (): number => {
    if (op('-')) { ambil(); return -argumen() }
    if (op('(')) return dasar()
    return postfiks()
  }
  const dasar = (): number => {
    const x = ambil()
    if (!x) throw new Error('kurang')
    if (x.k === 'n') return x.v
    if (x.k === 'op' && x.v === '(') {
      const v = ekspresi()
      if (op(')')) ambil() // kurung tutup boleh lupa di akhir
      else if (i < t.length) throw new Error('kurung')
      return v
    }
    throw new Error('tak terduga')
  }

  const hasil = ekspresi()
  if (i < t.length) throw new Error('sisa')
  if (!Number.isFinite(hasil)) throw new Error('tak hingga')
  return hasil
}

/** Tampilkan angka tanpa ekor pembulatan biner (0.1+0.2 → 0.3, sin 180° → 0). */
export function tampil(n: number): string {
  if (Math.abs(n) < 1e-12) return '0'
  if (Number.isInteger(n) && Math.abs(n) < 1e15) return String(n)
  const s = String(parseFloat(n.toPrecision(12)))
  if (!s.includes('e')) return s
  // Notasi ilmiah gaya kalkulator: 1.23E-7
  const [m, p] = n.toExponential(9).split('e')
  return `${String(parseFloat(m))}E${p.replace('+', '')}`
}

/* ── Panel ─────────────────────────────────────────────────────────── */

/** [label, kode, label 2nd, kode 2nd] — kode = teks yang ditambahkan, atau perintah. */
type Tombol = [string, string, string?, string?]
const TOMBOL: Tombol[][] = [
  [['2nd', '#2nd'], ['DEG', '#sudut'], ['(', '('], [')', ')'], ['AC', '#hapus']],
  [['sin', 'sin(', 'sin⁻¹', 'sin⁻¹('], ['cos', 'cos(', 'cos⁻¹', 'cos⁻¹('], ['tan', 'tan(', 'tan⁻¹', 'tan⁻¹('], ['π', 'π'], ['⌫', '#mundur']],
  [['ln', 'ln(', 'eˣ', 'e^('], ['log', 'log(', '10ˣ', '10^('], ['√', '√(', '∛', '∛('], ['x²', '²', 'x³', '³'], ['xʸ', '^']],
  [['7', '7'], ['8', '8'], ['9', '9'], ['÷', '÷'], ['n!', '!']],
  [['4', '4'], ['5', '5'], ['6', '6'], ['×', '×'], ['1/x', '⁻¹']],
  [['1', '1'], ['2', '2'], ['3', '3'], ['−', '-'], ['e', 'e']],
  [['0', '0'], ['.', '.'], ['EXP', 'E'], ['+', '+'], ['=', '#sama']],
]
const BARIS_TAMBAHAN: Tombol[] = [['%', '%'], ['Ans', 'Ans']]

/** Potongan yang dihapus utuh oleh ⌫. */
const POTONGAN = /(sin⁻¹\(|cos⁻¹\(|tan⁻¹\(|sin\(|cos\(|tan\(|ln\(|log\(|Ans|√\(|∛\(|e\^\(|10\^\(|⁻¹)$/

let panel: HTMLDivElement | null = null
let ekspr = ''
let barusan = false // baru menekan "=": angka berikutnya memulai hitungan baru
let ans = 0
let derajat = true
let kedua = false
const tombolEl: { b: HTMLButtonElement; t: Tombol }[] = []

const opsi = (): Opsi => ({ derajat, ans })

function perbarui() {
  if (!panel) return
  const atas = panel.querySelector<HTMLDivElement>('.kk-ekspr')!
  const bawah = panel.querySelector<HTMLDivElement>('.kk-hasil')!
  const mode = panel.querySelector<HTMLSpanElement>('.kk-mode')!
  atas.textContent = ekspr || '0'
  let pratinjau = ''
  if (ekspr && !barusan) {
    try { pratinjau = '= ' + tampil(hitung(ekspr, opsi())) } catch { pratinjau = '' }
  }
  bawah.textContent = pratinjau
  mode.textContent = (derajat ? 'DEG' : 'RAD') + (kedua ? ' · 2nd' : '')
  atas.scrollLeft = atas.scrollWidth
  for (const { b, t } of tombolEl) {
    if (t[1] === '#sudut') b.textContent = derajat ? 'DEG' : 'RAD'
    else if (t[1] === '#2nd') b.style.background = kedua ? '#1f6f5c' : '#3a3e47'
    else if (t[2]) b.textContent = kedua ? t[2] : t[0]
  }
}

function tekan(t: Tombol) {
  const kode = kedua && t[3] ? t[3] : t[1]
  if (kode === '#2nd') { kedua = !kedua; perbarui(); return }
  if (kode === '#sudut') { derajat = !derajat; perbarui(); return }
  if (kedua && t[3]) kedua = false
  if (kode === '#hapus') { ekspr = ''; barusan = false }
  else if (kode === '#mundur') {
    if (barusan) ekspr = ''
    else { const m = ekspr.match(POTONGAN); ekspr = m ? ekspr.slice(0, -m[0].length) : ekspr.slice(0, -1) }
    barusan = false
  } else if (kode === '#sama') {
    if (!ekspr) return
    try { ans = hitung(ekspr, opsi()); ekspr = tampil(ans); barusan = true }
    catch { flash(); return }
  } else {
    // Setelah "=": angka/fungsi baru memulai hitungan baru; operator melanjutkan hasilnya.
    if (barusan && /^[0-9.(√∛πeA]|^(sin|cos|tan|ln|log|10)/.test(kode)) ekspr = ''
    barusan = false
    ekspr += kode
  }
  perbarui()
}

function flash() {
  const b = panel?.querySelector<HTMLDivElement>('.kk-hasil')
  if (!b) return
  b.textContent = 'Math ERROR'
  b.style.color = '#f87171'
  setTimeout(() => { b.style.color = ''; perbarui() }, 1000)
}

function onKey(e: KeyboardEvent) {
  if (!panel || panel.hidden) return
  const t = e.target as HTMLElement | null
  if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return
  const k = e.key
  let kode: string | null = null
  if (/^[0-9.()^%!]$/.test(k)) kode = k
  else if (k === '+') kode = '+'
  else if (k === '-') kode = '-'
  else if (k === '*' || k === 'x') kode = '×'
  else if (k === '/') kode = '÷'
  else if (k === 'p') kode = 'π'
  else if (k === 'Enter' || k === '=') kode = '#sama'
  else if (k === 'Backspace') kode = '#mundur'
  else if (k === 'Escape' || k === 'Delete') kode = '#hapus'
  if (!kode) return
  e.preventDefault()
  e.stopPropagation()
  tekan(['', kode])
}

function warna(kode: string): string {
  if (kode === '#sama') return '#1f6f5c'
  if (kode === '#hapus' || kode === '#mundur') return '#6b3a3a'
  if (/^[0-9.]$/.test(kode)) return '#2c2f36'
  if (/^[÷×+\-]$/.test(kode)) return '#45495a'
  return '#3a3e47'
}

function buat(): HTMLDivElement {
  const p = document.createElement('div')
  p.id = 'kalkulator-murid'
  p.hidden = true
  p.style.cssText =
    'position:fixed;right:12px;bottom:84px;z-index:2147482000;width:min(300px,calc(100vw - 24px));border-radius:16px;padding:10px;' +
    'background:#1f2126;color:#fff;box-shadow:0 12px 40px rgba(0,0,0,.45);font:500 15px/1.2 system-ui,-apple-system,sans-serif;' +
    'touch-action:none;user-select:none;-webkit-user-select:none;max-height:calc(100vh - 24px);overflow:auto'
  p.innerHTML =
    '<div class="kk-kepala" style="display:flex;align-items:center;gap:6px;margin:-2px 0 6px;cursor:move">' +
    '<span style="flex:1;font-size:12px;opacity:.7">🧮 Scientific calculator</span>' +
    '<button class="kk-tutup" aria-label="Close calculator" style="border:0;background:transparent;color:#fff;font-size:18px;padding:0 4px;cursor:pointer">×</button></div>' +
    '<div style="background:#111316;border-radius:10px;padding:6px 10px 8px;margin-bottom:8px;text-align:right">' +
    '<div style="text-align:left;font-size:10px;opacity:.55;letter-spacing:.04em" class="kk-mode">DEG</div>' +
    '<div class="kk-ekspr" style="font-size:22px;white-space:nowrap;overflow-x:auto;min-height:26px">0</div>' +
    '<div class="kk-hasil" style="font-size:14px;opacity:.7;min-height:17px;margin-top:2px"></div></div>' +
    '<div class="kk-tombol" style="display:grid;grid-template-columns:repeat(5,1fr);gap:5px"></div>'
  const grid = p.querySelector<HTMLDivElement>('.kk-tombol')!
  const tambah = (t: Tombol) => {
    const b = document.createElement('button')
    b.type = 'button'
    b.textContent = t[0]
    const angka = /^[0-9.]$/.test(t[1])
    b.style.cssText =
      `height:38px;border:0;border-radius:9px;cursor:pointer;color:#fff;background:${warna(t[1])};` +
      `font:${angka || /^[÷×+\-=]$/.test(t[0]) || t[0] === '−' ? '600 17px' : '600 13px'} system-ui,-apple-system,sans-serif`
    b.addEventListener('click', () => tekan(t))
    grid.appendChild(b)
    tombolEl.push({ b, t })
  }
  for (const baris of TOMBOL) for (const t of baris) tambah(t)
  // % dan Ans di baris terakhir, lebar penuh dua tombol.
  const sisa = document.createElement('div')
  sisa.style.cssText = 'display:grid;grid-template-columns:1fr 1fr;gap:5px;margin-top:5px'
  for (const t of BARIS_TAMBAHAN) {
    const b = document.createElement('button')
    b.type = 'button'
    b.textContent = t[0]
    b.style.cssText = 'height:32px;border:0;border-radius:9px;cursor:pointer;color:#fff;background:#3a3e47;font:600 13px system-ui,-apple-system,sans-serif'
    b.addEventListener('click', () => tekan(t))
    sisa.appendChild(b)
  }
  grid.after(sisa)
  p.querySelector('.kk-tutup')!.addEventListener('click', () => { p.hidden = true; sinkronTombol() })

  // Sentuhan di panel tidak boleh sampai ke kanvas di belakangnya.
  for (const ev of ['pointerdown', 'pointermove', 'pointerup', 'touchstart', 'touchmove', 'touchend', 'wheel'])
    p.addEventListener(ev, (e) => e.stopPropagation())

  // Geser lewat kepalanya.
  const kepala = p.querySelector<HTMLDivElement>('.kk-kepala')!
  kepala.addEventListener('pointerdown', (e) => {
    if ((e.target as HTMLElement).closest('.kk-tutup')) return
    const r = p.getBoundingClientRect()
    const dx = e.clientX - r.left
    const dy = e.clientY - r.top
    kepala.setPointerCapture(e.pointerId)
    const gerak = (m: PointerEvent) => {
      const x = Math.max(0, Math.min(window.innerWidth - r.width, m.clientX - dx))
      const y = Math.max(0, Math.min(window.innerHeight - r.height, m.clientY - dy))
      p.style.left = x + 'px'
      p.style.top = y + 'px'
      p.style.right = 'auto'
      p.style.bottom = 'auto'
    }
    const lepas = () => {
      kepala.removeEventListener('pointermove', gerak)
      kepala.removeEventListener('pointerup', lepas)
      kepala.removeEventListener('pointercancel', lepas)
    }
    kepala.addEventListener('pointermove', gerak)
    kepala.addEventListener('pointerup', lepas)
    kepala.addEventListener('pointercancel', lepas)
  })
  document.addEventListener('keydown', onKey, true)
  document.body.appendChild(p)
  return p
}

let tombol: HTMLButtonElement | null = null
let boleh = false

function sinkronTombol() {
  if (tombol) tombol.classList.toggle('aktif', !!panel && !panel.hidden)
}

/** Pasang tombol 🧮 di bilah murid (sekali). */
export function pasangTombolKalkulator(t: HTMLButtonElement | null) {
  tombol = t
  if (!t) return
  t.hidden = !boleh
  t.addEventListener('click', () => {
    if (!boleh) return
    panel ??= buat()
    panel.hidden = !panel.hidden
    if (!panel.hidden) perbarui()
    sinkronTombol()
  })
}

/** Guru menyalakan/mematikan kalkulator murid ini. */
export function terapkanKalkulator(aktif: boolean): boolean {
  const berubah = aktif !== boleh
  boleh = aktif
  if (tombol) tombol.hidden = !aktif
  if (!aktif && panel) panel.hidden = true
  sinkronTombol()
  return berubah
}
