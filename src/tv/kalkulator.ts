/* Kalkulator di layar murid. Guru menyalakannya per murid (atau semua) dari
 * panel Class, supaya anak tidak keluar dari aplikasi mencari kalkulator —
 * yang bagi murid yang diawasi (proctor) berarti kanvasnya terkunci.
 *
 * Panel melayang yang bisa digeser, dengan pengurai ekspresi sendiri (tanpa
 * eval): + − × ÷, pangkat ^, √, %, kurung, dan perkalian tersirat "2(3)". */

type Token = { k: 'n'; v: number } | { k: 'op'; v: string }

function pecah(teks: string): Token[] {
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
      t.push({ k: 'n', v: parseFloat(s) })
      i = j
      continue
    }
    if ('+-−×÷*/^()√%'.includes(c)) {
      const peta: Record<string, string> = { '−': '-', '*': '×', '/': '÷' }
      t.push({ k: 'op', v: peta[c] ?? c })
      i++
      continue
    }
    throw new Error('karakter')
  }
  return t
}

/** Hitung ekspresi; melempar galat bila tidak sah. */
export function hitung(teks: string): number {
  const t = pecah(teks)
  let i = 0
  const lihat = () => t[i]
  const op = (v: string) => t[i]?.k === 'op' && t[i].v === v
  const ambil = () => t[i++]

  const ekspresi = (): number => {
    let a = suku()
    while (op('+') || op('-')) a = ambil().v === '+' ? a + suku() : a - suku()
    return a
  }
  const suku = (): number => {
    let a = faktor()
    for (;;) {
      if (op('×')) { ambil(); a *= faktor() }
      else if (op('÷')) { ambil(); const b = faktor(); if (b === 0) throw new Error('bagi nol'); a /= b }
      // Perkalian tersirat: 2(3), 2√9, (1+2)(3)
      else if (lihat() && (lihat().k === 'n' || op('(') || op('√'))) a *= faktor()
      else return a
    }
  }
  // Tanda minus di depan lebih lemah dari pangkat: -3^2 = -(3^2) = -9.
  const faktor = (): number => {
    if (op('-')) { ambil(); return -faktor() }
    if (op('+')) { ambil(); return faktor() }
    const a = tunggal()
    if (op('^')) { ambil(); return Math.pow(a, faktor()) }
    return a
  }
  const tunggal = (): number => {
    if (op('-')) { ambil(); return -tunggal() }
    if (op('√')) {
      ambil()
      const v = tunggal()
      if (v < 0) throw new Error('akar negatif')
      return Math.sqrt(v)
    }
    let v = dasar()
    while (op('%')) { ambil(); v /= 100 }
    return v
  }
  const dasar = (): number => {
    const x = ambil()
    if (!x) throw new Error('kurang')
    if (x.k === 'n') return x.v
    if (x.v === '(') {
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

/** Tampilkan angka tanpa ekor pembulatan biner (0.1+0.2 → 0.3). */
export function tampil(n: number): string {
  if (Number.isInteger(n) && Math.abs(n) < 1e15) return String(n)
  const s = String(parseFloat(n.toPrecision(12)))
  return s.includes('e') ? n.toPrecision(8) : s
}

const TOMBOL: [string, string][][] = [
  [['C', 'hapus'], ['⌫', 'mundur'], ['(', '('], [')', ')']],
  [['√', '√'], ['x²', '^2'], ['%', '%'], ['÷', '÷']],
  [['7', '7'], ['8', '8'], ['9', '9'], ['×', '×']],
  [['4', '4'], ['5', '5'], ['6', '6'], ['−', '-']],
  [['1', '1'], ['2', '2'], ['3', '3'], ['+', '+']],
  [['^', '^'], ['0', '0'], ['.', '.'], ['=', 'sama']],
]

let panel: HTMLDivElement | null = null
let ekspr = ''
let barusan = false // baru menekan "=": angka berikutnya memulai hitungan baru

function perbarui() {
  if (!panel) return
  const atas = panel.querySelector<HTMLDivElement>('.kk-ekspr')!
  const bawah = panel.querySelector<HTMLDivElement>('.kk-hasil')!
  atas.textContent = ekspr || '0'
  let pratinjau = ''
  if (ekspr && !barusan) {
    try { pratinjau = '= ' + tampil(hitung(ekspr)) } catch { pratinjau = '' }
  }
  bawah.textContent = pratinjau
  atas.scrollLeft = atas.scrollWidth
}

function tekan(kode: string) {
  if (kode === 'hapus') { ekspr = ''; barusan = false }
  else if (kode === 'mundur') { ekspr = barusan ? '' : ekspr.slice(0, -1); barusan = false }
  else if (kode === 'sama') {
    if (!ekspr) return
    try { ekspr = tampil(hitung(ekspr)); barusan = true }
    catch { flash(); return }
  } else {
    // Setelah "=", angka baru memulai hitungan baru; operator melanjutkan hasilnya.
    if (barusan && /^[0-9.(√]/.test(kode)) ekspr = ''
    barusan = false
    ekspr += kode
  }
  perbarui()
}

function flash() {
  const b = panel?.querySelector<HTMLDivElement>('.kk-hasil')
  if (!b) return
  b.textContent = 'Error'
  b.style.color = '#f87171'
  setTimeout(() => { b.style.color = ''; perbarui() }, 900)
}

function onKey(e: KeyboardEvent) {
  if (!panel || panel.hidden) return
  const t = e.target as HTMLElement | null
  if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return
  const k = e.key
  let kode: string | null = null
  if (/^[0-9.()^%]$/.test(k)) kode = k
  else if (k === '+') kode = '+'
  else if (k === '-') kode = '-'
  else if (k === '*' || k === 'x') kode = '×'
  else if (k === '/') kode = '÷'
  else if (k === 'Enter' || k === '=') kode = 'sama'
  else if (k === 'Backspace') kode = 'mundur'
  else if (k === 'Escape' || k === 'Delete') kode = 'hapus'
  if (!kode) return
  e.preventDefault()
  e.stopPropagation()
  tekan(kode)
}

function buat(): HTMLDivElement {
  const p = document.createElement('div')
  p.id = 'kalkulator-murid'
  p.hidden = true
  p.style.cssText =
    'position:fixed;right:12px;bottom:84px;z-index:2147482000;width:248px;border-radius:16px;padding:10px;' +
    'background:#1f2126;color:#fff;box-shadow:0 12px 40px rgba(0,0,0,.45);font:500 15px/1.2 system-ui,-apple-system,sans-serif;' +
    'touch-action:none;user-select:none;-webkit-user-select:none'
  p.innerHTML =
    '<div class="kk-kepala" style="display:flex;align-items:center;gap:6px;margin:-2px 0 6px;cursor:move">' +
    '<span style="flex:1;font-size:12px;opacity:.7">🧮 Calculator</span>' +
    '<button class="kk-tutup" aria-label="Close calculator" style="border:0;background:transparent;color:#fff;font-size:18px;padding:0 4px;cursor:pointer">×</button></div>' +
    '<div style="background:#111316;border-radius:10px;padding:8px 10px;margin-bottom:8px;text-align:right">' +
    '<div class="kk-ekspr" style="font-size:22px;white-space:nowrap;overflow-x:auto;min-height:26px">0</div>' +
    '<div class="kk-hasil" style="font-size:13px;opacity:.65;min-height:16px;margin-top:2px"></div></div>' +
    '<div class="kk-tombol" style="display:grid;grid-template-columns:repeat(4,1fr);gap:6px"></div>'
  const grid = p.querySelector<HTMLDivElement>('.kk-tombol')!
  for (const baris of TOMBOL)
    for (const [label, kode] of baris) {
      const b = document.createElement('button')
      b.type = 'button'
      b.textContent = label
      const operator = /^[÷×\-+=^%√()]$|^x²$/.test(label) || label === '−'
      b.style.cssText =
        'height:40px;border:0;border-radius:10px;font:600 16px system-ui,-apple-system,sans-serif;cursor:pointer;color:#fff;' +
        (kode === 'sama' ? 'background:#1f6f5c' : kode === 'hapus' || kode === 'mundur' ? 'background:#5b3b3b' : operator ? 'background:#3a3e47' : 'background:#2c2f36')
      b.addEventListener('click', () => tekan(kode))
      grid.appendChild(b)
    }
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
