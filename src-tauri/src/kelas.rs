//! Kelas langsung: murid masuk dengan nama dari HP, angkat tangan atau kirim
//! pertanyaan berfoto, guru membahasnya dari Mac atau tablet.
//!
//! Semua data di SQLite vault (tabel `students`, `groups`, `questions`); foto
//! di `vault/tanya/`. Server hanya menulis dan menyiarkan kabar `data:kelas`
//! supaya panel di Mac/tablet dan layar HP menyegarkan diri. Foto dan
//! pertanyaan dihapus otomatis setelah 24 jam — ini antrian, bukan arsip.

use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

use axum::{
    body::Body,
    extract::{Path, Query, State},
    http::{header, HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use serde::Deserialize;
use serde_json::{json, Value};

use crate::server::{sah, tolak, Hub, QueryPin};
use crate::vault;

const UMUR_FOTO_MS: i64 = 24 * 60 * 60 * 1000;

/* ── Anti-spam ─────────────────────────────────────────────────────── */

/// Jeda minimum antar pertanyaan dari satu murid.
const JEDA_TANYA_MS: i64 = 20_000;
/// Paling banyak sekian pertanyaan per murid dalam sepuluh menit.
const KUOTA_TANYA: i64 = 6;
const JENDELA_KUOTA_MS: i64 = 10 * 60 * 1000;
/// Permintaan endpoint kelas per alamat per menit; di atas ini ditolak.
const BATAS_PER_ALAMAT: u32 = 90;

static HITUNG_ALAMAT: std::sync::Mutex<Option<std::collections::HashMap<String, (u32, std::time::Instant)>>> =
    std::sync::Mutex::new(None);

pub fn alamat_klien(headers: &HeaderMap) -> String {
    for nama in ["cf-connecting-ip", "x-forwarded-for", "x-real-ip", "x-exact-asal"] {
        if let Some(v) = headers.get(nama).and_then(|v| v.to_str().ok()) {
            let pertama = v.split(',').next().unwrap_or("").trim();
            if !pertama.is_empty() {
                return pertama.to_string();
            }
        }
    }
    "lokal".into()
}

/// Terlalu sering dari satu alamat → 429. Satu HP normal mengirim beberapa
/// permintaan per menit; skrip yang membanjiri mengirim ratusan.
pub fn kebanjiran(headers: &HeaderMap) -> bool {
    let asal = alamat_klien(headers);
    let mut g = HITUNG_ALAMAT.lock().unwrap_or_else(|e| e.into_inner());
    let peta = g.get_or_insert_with(std::collections::HashMap::new);
    let kini = std::time::Instant::now();
    let jumlah = {
        let masuk = peta.entry(asal).or_insert((0, kini));
        if kini.duration_since(masuk.1).as_secs() >= 60 {
            *masuk = (0, kini);
        }
        masuk.0 += 1;
        masuk.0
    };
    if peta.len() > 5000 {
        peta.retain(|_, (_, t)| kini.duration_since(*t).as_secs() < 60);
    }
    jumlah > BATAS_PER_ALAMAT
}

fn terlalu_sering() -> Response {
    (StatusCode::TOO_MANY_REQUESTS, "Too many requests — slow down.").into_response()
}

fn sekarang() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

fn id_baru(awalan: &str) -> String {
    let n = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
    format!("{awalan}_{:x}", n)
}

pub fn koneksi() -> Result<rusqlite::Connection, String> {
    let c = rusqlite::Connection::open(vault::db_path()).map_err(|e| e.to_string())?;
    c.busy_timeout(std::time::Duration::from_millis(15000)).map_err(|e| e.to_string())?;
    Ok(c)
}

/// Kabari semua klien bahwa data kelas berubah (bentuknya sama dengan siaran
/// `pancarkan('kelas')` dari sisi depan, jadi pendengar yang sama yang menangkap).
fn kabari(hub: &Hub, apa: &str, payload: Value) {
    let _ = hub.tx.send(json!({ "t": "data", "kanal": "kelas", "payload": { "apa": apa, "isi": payload } }).to_string());
}

/* ── Murid masuk ───────────────────────────────────────────────────── */

#[derive(Deserialize)]
pub struct Masuk {
    pub murid: String,
    pub nama: String,
}

pub async fn api_masuk(State(hub): State<Arc<Hub>>, headers: HeaderMap, Json(m): Json<Masuk>) -> Response {
    if !sah(&hub, &headers, None) {
        return tolak();
    }
    if kebanjiran(&headers) {
        return terlalu_sering();
    }
    let nama = m.nama.trim().chars().take(40).collect::<String>();
    if nama.is_empty() || m.murid.is_empty() {
        return (StatusCode::BAD_REQUEST, "Name is required.").into_response();
    }
    let hasil = tokio::task::spawn_blocking(move || -> Result<(), String> {
        let c = koneksi()?;
        let kini = sekarang();
        c.execute(
            "INSERT INTO students (id, name, room, first_seen, last_seen) VALUES (?1, ?2, 1, ?3, ?3)
             ON CONFLICT(id) DO UPDATE SET name = excluded.name, last_seen = excluded.last_seen",
            rusqlite::params![m.murid, nama, kini],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    })
    .await;
    match hasil {
        Ok(Ok(())) => {
            kabari(&hub, "masuk", Value::Null);
            StatusCode::NO_CONTENT.into_response()
        }
        Ok(Err(e)) => (StatusCode::BAD_REQUEST, e).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}

/* ── Apa yang harus diikuti murid ini ──────────────────────────────── */

#[derive(Deserialize)]
pub struct QuerySaya {
    pub murid: String,
    pub pin: Option<String>,
    pub sesi: Option<String>,
}

/// Grup tempat murid ini berada (kalau ada) beserta targetnya, dan
/// pertanyaannya yang masih terbuka — semua yang dibutuhkan HP untuk
/// memutuskan siapa yang diikuti dan apa yang ditampilkan di bilah bawah.
pub async fn api_saya(State(hub): State<Arc<Hub>>, headers: HeaderMap, Query(q): Query<QuerySaya>) -> Response {
    if !crate::server::sah_lengkap(&hub, &headers, q.pin.as_deref(), q.sesi.as_deref(), None) {
        return tolak();
    }
    let murid = q.murid.clone();
    let hasil = tokio::task::spawn_blocking(move || -> Result<(Value, Option<String>), String> {
        let c = koneksi()?;
        let _ = c.execute("UPDATE students SET last_seen = ?1 WHERE id = ?2", rusqlite::params![sekarang(), murid]);
        let grup: Option<(String, String, Option<String>)> = c
            .query_row(
                "SELECT g.id, g.name, g.target FROM groups g JOIN group_members m ON m.group_id = g.id WHERE m.student_id = ?1 ORDER BY g.sort_order LIMIT 1",
                rusqlite::params![murid],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .ok();
        let tanya: Option<(String, String, i64, Option<String>)> = c
            .query_row(
                "SELECT id, status, created_at, text FROM questions WHERE student_id = ?1 AND status != 'selesai' AND kind IS NULL ORDER BY created_at DESC LIMIT 1",
                rusqlite::params![murid],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .ok();
        // Nomor antrean: berapa yang menunggu lebih dulu.
        let urutan: Option<i64> = tanya.as_ref().and_then(|t| {
            c.query_row(
                "SELECT COUNT(*) FROM questions WHERE status = 'menunggu' AND created_at < ?1",
                rusqlite::params![t.2],
                |r| r.get(0),
            )
            .ok()
        });
        let (boleh, sketsa) = izin_murid(&c, &murid);
        // Kanvas yang harus ditampilkan (grup kalau bergrup, sendiri kalau
        // tidak) — beda dari `sketsa` di atas yang cuma terisi kalau boleh
        // mencoret. Ini dipakai HP untuk selalu memaku diri ke kanvasnya
        // sendiri, apa pun yang sedang dibuka guru di tempat lain.
        // Dibuatkan di sini kalau belum ada: begitu masuk, anak langsung
        // berada di kanvasnya sendiri (atau kanvas grupnya hari ini), bukan
        // di sketsa terakhir yang kebetulan dibuka guru — dulu kanvas baru
        // lahir saat guru memberi izin coret atau membuka pertanyaannya.
        let (kanvas, kanvas_baru) = pastikan_sketsa_murid(&c, &murid).unwrap_or((None, None));
        // Setiap murid punya kanvas pribadi DAN (kalau bergrup) kanvas grup;
        // HP memilih mana yang ditampilkan.
        let (pribadi, pribadi_baru) = pastikan_pribadi(&c, &murid).unwrap_or((None, None));
        let (kanvas_grup, _) = pastikan_grup(&c, &murid).unwrap_or((None, None));
        let kanvas_baru = kanvas_baru.or(pribadi_baru);
        // Berapa persen layar HP diisi wilayah guru (mode "penuh" di layar
        // sempit) — bawaan 88, guru bisa mengecilkannya dari Settings kalau
        // masih terasa terlalu dekat, terutama di HP tegak (potret).
        let zoom: i64 = c
            .query_row("SELECT value FROM settings WHERE key = 'murid_zoom'", [], |r| r.get::<_, String>(0))
            .ok()
            .and_then(|v| v.parse().ok())
            .filter(|z| (50..=100).contains(z))
            .unwrap_or(88);
        // Ketukan dua jari = undo — bisa dimatikan guru dari panel Goresan
        // kalau lebih sering salah pencet daripada dipakai betulan.
        let dua_jari_undo: bool = c
            .query_row("SELECT value FROM settings WHERE key = 'dua_jari_undo_kanvas'", [], |r| r.get::<_, String>(0))
            .ok()
            .map(|v| v != "false")
            .unwrap_or(true);
        let (proktor, kunci_kanvas, _) = status_proktor(&c, &murid);
        let kalkulator: bool = c
            .query_row("SELECT calculator FROM students WHERE id = ?1", rusqlite::params![murid], |r| r.get::<_, i64>(0))
            .map(|v| v != 0)
            .unwrap_or(false);
        Ok((json!({
            "proktor": proktor,
            "kalkulator": kalkulator,
            "kunciKanvas": kunci_kanvas,
            "grup": grup.map(|(id, nama, target)| json!({ "id": id, "nama": nama, "target": target })),
            "tanya": tanya.map(|(id, status, dibuat, teks)| json!({ "id": id, "status": status, "dibuat": dibuat, "teks": teks, "urutan": urutan.map(|u| u + 1) })),
            "boleh": boleh,
            "sketsa": sketsa,
            "kanvas": kanvas,
            "kanvasPribadi": pribadi,
            "kanvasGrup": kanvas_grup,
            "zoom": zoom,
            "duaJariUndo": dua_jari_undo,
        }), kanvas_baru))
    })
    .await;
    match hasil {
        Ok(Ok((v, baru))) => {
            // Kanvas yang baru lahir dikabarkan ke editor guru supaya muncul
            // di daftar sketsanya tanpa perlu memuat ulang.
            if let Some(id) = &baru {
                let _ = hub.tx.send(json!({ "t": "data", "kanal": "canvas", "payload": { "id": id, "src": "server" } }).to_string());
            }
            Json(v).into_response()
        }
        Ok(Err(e)) => (StatusCode::BAD_REQUEST, e).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}

/* ── Izin mencoret ─────────────────────────────────────────────────── */

/// Kanvas tempat murid ini boleh menulis: kanvas grupnya kalau ia bergrup,
/// kalau tidak kanvas pribadinya — aturan yang sama dengan "Open on canvas".
/// Hanya kanvas yang masih ada yang dikembalikan.
fn sketsa_murid(c: &rusqlite::Connection, murid: &str) -> Option<String> {
    let ada = |id: &str| -> bool {
        c.query_row("SELECT 1 FROM canvases WHERE id = ?1", rusqlite::params![id], |_| Ok(()))
            .is_ok()
            && vault::canvas_read(id.to_string()).ok().flatten().is_some()
    };
    // Kanvas grup berlaku satu hari: besok grup yang sama mulai di kanvas
    // baru, materi kemarin tetap bisa dibuka dari daftar sketsa.
    let grup: Option<(Option<String>, Option<String>)> = c
        .query_row(
            "SELECT g.sketch_id, g.sketch_day FROM groups g JOIN group_members m ON m.group_id = g.id WHERE m.student_id = ?1 ORDER BY g.sort_order LIMIT 1",
            rusqlite::params![murid],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .ok();
    if let Some((sketsa, hari)) = grup {
        return sketsa.filter(|s| hari.as_deref() == Some(hari_ini().as_str()) && ada(s));
    }
    // Kanvas pribadi pun satu per hari: besok anak yang sama mulai di kanvas
    // baru, coretan kemarin tetap ada di daftar sketsa dengan tanggalnya.
    let sendiri: Option<(Option<String>, Option<String>)> = c
        .query_row("SELECT sketch_id, sketch_day FROM students WHERE id = ?1", rusqlite::params![murid], |r| Ok((r.get(0)?, r.get(1)?)))
        .ok();
    sendiri.and_then(|(s, hari)| s.filter(|s| hari.as_deref() == Some(hari_ini().as_str()) && ada(s)))
}

/// Kanvas murid ini, dibuatkan kalau belum ada — kembaliannya
/// `(kanvas, baru_dibuat)`.
///
/// Dulu pembuatan ini hanya terjadi di endpoint izin, jadi sekali berkas
/// kanvasnya lenyap (terhapus, atau kanvas grup kemarin yang sudah lewat hari)
/// `sketsa_murid` mengembalikan `None` selamanya. Akibatnya di HP murid tidak
/// tampak sebagai galat: `coretan_murid` membuang goresannya tanpa suara —
/// tidak disiarkan ke layar lain, tidak pula disimpan — jadi tulisannya seolah
/// hilang begitu halaman dimuat ulang. Memulihkannya di sini membuat jalur
/// menggambar sembuh sendiri.
fn pastikan_sketsa_murid(c: &rusqlite::Connection, murid: &str) -> Result<(Option<String>, Option<String>), String> {
    if let Some(id) = sketsa_murid(c, murid) {
        return Ok((Some(id), None));
    }
    let nama: String = c
        .query_row("SELECT name FROM students WHERE id = ?1", rusqlite::params![murid], |r| r.get(0))
        .map_err(|_| "Student not found.".to_string())?;
    // Bergrup → kanvas grup hari ini; sendiri → kanvas pribadi.
    let grup: Option<(String, String)> = c
        .query_row(
            "SELECT g.id, g.name FROM groups g JOIN group_members m ON m.group_id = g.id WHERE m.student_id = ?1 ORDER BY g.sort_order LIMIT 1",
            rusqlite::params![murid],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .ok();
    let id = match &grup {
        Some((gid, gnama)) => {
            let id = buat_sketsa_kosong(c, &format!("Grup · {gnama} · {}", tanggal_pendek()), Some(gid.as_str()), None)?;
            c.execute("UPDATE groups SET sketch_id = ?1, sketch_day = ?2 WHERE id = ?3", rusqlite::params![id, hari_ini(), gid])
                .map_err(|e| e.to_string())?;
            id
        }
        None => {
            let id = buat_sketsa_kosong(c, &format!("Tanya · {nama} · {}", tanggal_pendek()), None, Some(murid))?;
            c.execute("UPDATE students SET sketch_id = ?1, sketch_day = ?2 WHERE id = ?3", rusqlite::params![id, hari_ini(), murid])
                .map_err(|e| e.to_string())?;
            id
        }
    };
    Ok((Some(id.clone()), Some(id)))
}

fn kanvas_ada(c: &rusqlite::Connection, id: &str) -> bool {
    c.query_row("SELECT 1 FROM canvases WHERE id = ?1", rusqlite::params![id], |_| Ok(())).is_ok()
        && vault::canvas_read(id.to_string()).ok().flatten().is_some()
}

/// Kanvas PRIBADI murid hari ini, dibuatkan kalau belum ada — selalu ada,
/// juga untuk murid bergrup (kanvas grup dan kanvas pribadi bisa dipilih
/// bergantian di HP). Kembalian `(kanvas, baru_dibuat)`.
pub fn pastikan_pribadi(c: &rusqlite::Connection, murid: &str) -> Result<(Option<String>, Option<String>), String> {
    let sendiri: Option<(Option<String>, Option<String>, String)> = c
        .query_row("SELECT sketch_id, sketch_day, name FROM students WHERE id = ?1", rusqlite::params![murid], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
        .ok();
    let Some((sketsa, hari, nama)) = sendiri else { return Ok((None, None)) };
    if let Some(s) = sketsa.filter(|s| hari.as_deref() == Some(hari_ini().as_str()) && kanvas_ada(c, s)) {
        return Ok((Some(s), None));
    }
    let id = buat_sketsa_kosong(c, &format!("Tanya · {nama} · {}", tanggal_pendek()), None, Some(murid))?;
    c.execute("UPDATE students SET sketch_id = ?1, sketch_day = ?2 WHERE id = ?3", rusqlite::params![id, hari_ini(), murid])
        .map_err(|e| e.to_string())?;
    Ok((Some(id.clone()), Some(id)))
}

/// Kanvas GRUP murid hari ini (dibuatkan kalau belum ada); `(None, None)` kalau tidak bergrup.
pub fn pastikan_grup(c: &rusqlite::Connection, murid: &str) -> Result<(Option<String>, Option<String>), String> {
    let grup: Option<(String, String, Option<String>, Option<String>)> = c
        .query_row(
            "SELECT g.id, g.name, g.sketch_id, g.sketch_day FROM groups g JOIN group_members m ON m.group_id = g.id WHERE m.student_id = ?1 ORDER BY g.sort_order LIMIT 1",
            rusqlite::params![murid],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .ok();
    let Some((gid, gnama, sketsa, hari)) = grup else { return Ok((None, None)) };
    if let Some(s) = sketsa.filter(|s| hari.as_deref() == Some(hari_ini().as_str()) && kanvas_ada(c, s)) {
        return Ok((Some(s), None));
    }
    let id = buat_sketsa_kosong(c, &format!("Grup · {gnama} · {}", tanggal_pendek()), Some(gid.as_str()), None)?;
    c.execute("UPDATE groups SET sketch_id = ?1, sketch_day = ?2 WHERE id = ?3", rusqlite::params![id, hari_ini(), gid])
        .map_err(|e| e.to_string())?;
    Ok((Some(id.clone()), Some(id)))
}

/// Kanvas pribadi hari ini untuk pemeriksaan izin coret di WebSocket (cache per hari).
static PRIBADI: std::sync::Mutex<Option<std::collections::HashMap<String, (String, Option<String>)>>> = std::sync::Mutex::new(None);
pub fn kanvas_pribadi_terkini(murid: &str) -> Option<String> {
    let hari = hari_ini();
    if let Some((h, id)) = PRIBADI.lock().ok().and_then(|g| g.as_ref().and_then(|p| p.get(murid).cloned())) {
        if h == hari {
            return id;
        }
    }
    let id = koneksi().ok().and_then(|c| pastikan_pribadi(&c, murid).ok()).and_then(|(id, _)| id);
    if let Ok(mut g) = PRIBADI.lock() {
        g.get_or_insert_with(Default::default).insert(murid.to_string(), (hari, id.clone()));
    }
    id
}

/// (boleh mencoret?, kanvas yang boleh dicoret).
pub fn izin_murid(c: &rusqlite::Connection, murid: &str) -> (bool, Option<String>) {
    let boleh: bool = c
        // Kanvas yang dikunci proctor tidak boleh dicoret sampai guru membukanya.
        .query_row("SELECT can_draw FROM students WHERE id = ?1 AND lock_canvas IS NULL", rusqlite::params![murid], |r| r.get::<_, i64>(0))
        .map(|n| n != 0)
        .unwrap_or(false);
    let sketsa = if boleh { pastikan_sketsa_murid(c, murid).map(|(s, _)| s).unwrap_or(None) } else { None };
    (boleh && sketsa.is_some(), sketsa)
}

/// Izin terkini per murid, dibagi semua koneksi WebSocket. Diisi saat koneksi
/// pertama murid itu dan ditulis ulang oleh `api_izin` sebelum siarannya —
/// jadi pencabutan berlaku seketika, bukan setelah siaran sampai ke koneksi.
static IZIN: std::sync::Mutex<Option<std::collections::HashMap<String, (bool, Option<String>)>>> = std::sync::Mutex::new(None);

/// Izin murid untuk koneksi WebSocket: dari cache bersama, atau dari database
/// kalau belum pernah dibaca.
pub fn izin_murid_terkini(murid: &str) -> (bool, Option<String>) {
    if let Some(z) = IZIN.lock().ok().and_then(|g| g.as_ref().and_then(|p| p.get(murid).cloned())) {
        return z;
    }
    let z = match koneksi() {
        Ok(c) => izin_murid(&c, murid),
        Err(_) => (false, None),
    };
    if let Ok(mut g) = IZIN.lock() {
        g.get_or_insert_with(Default::default).insert(murid.to_string(), z.clone());
    }
    z
}

fn catat_izin(murid: &str, boleh: bool, sketsa: Option<String>) {
    if let Ok(mut g) = IZIN.lock() {
        g.get_or_insert_with(Default::default).insert(murid.to_string(), (boleh, sketsa));
    }
}

/// Sketsa kosong A4 buatan server, sama bentuknya dengan `buatKanvas` di sisi depan.
/// `grup`/`murid` mencap kanvas ini SUPAYA riwayatnya bisa ditemukan lagi
/// lewat `api_grup_riwayat` (kolom `group_id`/`student_id` di tabel
/// `canvases`) — dulu kolomnya ada tapi tidak pernah benar-benar ditulis di
/// sini, jadi riwayat grup MAUPUN pribadi selalu kembali kosong. `None, None`
/// untuk kanvas biasa yang guru buat sendiri lewat editor (tidak tercatat
/// riwayat murid/grup).
fn buat_sketsa_kosong(c: &rusqlite::Connection, judul: &str, grup: Option<&str>, murid: Option<&str>) -> Result<String, String> {
    let kini = sekarang();
    let acak: String = format!("{:x}", SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0));
    let id = format!("cnv_{}{}", radix36(kini as u128), &acak[acak.len().saturating_sub(5)..]);
    let lapisan = |n: u32| json!({ "nama": format!("Layer {n}"), "tampak": true, "kunci": false });
    let berkas = json!({
        "id": id, "title": judul, "strokes": [], "images": [], "objects": [], "texts": [],
        "layers": [lapisan(1), lapisan(2), lapisan(3)], "paper": "a4", "pages": 1, "updated_at": kini,
    });
    vault::canvas_write(id.clone(), berkas.to_string(), None)?;
    c.execute(
        "INSERT OR REPLACE INTO canvases (id, title, updated_at, group_id, student_id) VALUES (?1, ?2, ?3, ?4, ?5)",
        rusqlite::params![id, judul, kini, grup, murid],
    )
    .map_err(|e| e.to_string())?;
    Ok(id)
}

/* ── Hapus otomatis kanvas lama ────────────────────────────────────── */

/// Berapa hari kanvas dibiarkan tidak tersentuh sebelum disingkirkan
/// (pengaturan `hapus_kanvas_hari`; 0 = tidak pernah). Bawaan seminggu.
const HAPUS_KANVAS_HARI_BAWAAN: i64 = 7;
/// Kanvas yang disingkirkan tidak langsung lenyap: berkasnya dipindah ke
/// `vault/sampah/` dulu, dan baru dibuang betulan setelah sekian hari.
const UMUR_SAMPAH_HARI: i64 = 30;

/// Singkirkan kanvas yang sudah lama tidak disentuh — kanvas anak, kanvas
/// grup, maupun sketsa guru sendiri. Mengembalikan id yang disingkirkan.
///
/// Umur dihitung dari yang paling akhir antara `updated_at` di database dan
/// waktu ubah berkasnya, supaya coretan murid yang hanya lewat server (tanpa
/// editor guru) tetap terhitung sebagai aktivitas. Berkas di folder canvas
/// yang barisnya sudah hilang ikut diperiksa, jadi tidak ada yang menumpuk
/// diam-diam.
pub fn hapus_kanvas_lama() -> Vec<String> {
    let Ok(c) = koneksi() else { return Vec::new() };
    let hari: i64 = c
        .query_row("SELECT value FROM settings WHERE key = 'hapus_kanvas_hari'", [], |r| r.get::<_, String>(0))
        .ok()
        .and_then(|v| v.trim().parse().ok())
        .unwrap_or(HAPUS_KANVAS_HARI_BAWAAN);
    if hari <= 0 {
        return Vec::new();
    }
    let kini = sekarang();
    let batas = kini - hari * 86_400_000;
    let sampah = vault::root().join("sampah");
    let mut dihapus = Vec::new();
    for id in vault::canvas_list() {
        let Ok(path) = vault::resolve_within(&vault::canvas_dir(), &format!("{id}.json")) else { continue };
        let mtime = std::fs::metadata(&path)
            .and_then(|m| m.modified())
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as i64)
            .unwrap_or(i64::MAX);
        let baris: i64 = c
            .query_row("SELECT updated_at FROM canvases WHERE id = ?1", rusqlite::params![id], |r| r.get::<_, Option<i64>>(0))
            .ok()
            .flatten()
            .unwrap_or(0);
        if mtime.max(baris) >= batas {
            continue;
        }
        if std::fs::create_dir_all(&sampah).is_err() {
            break;
        }
        // Nama berkas di sampah membawa waktu disingkirkannya, jadi umur di
        // sampah dihitung dari saat itu — bukan dari kapan terakhir dicoret.
        if std::fs::rename(&path, sampah.join(format!("{kini}_{id}.json"))).is_err() {
            continue;
        }
        let _ = std::fs::remove_dir_all(vault::backup_dir().join(&id));
        let _ = c.execute("DELETE FROM canvases WHERE id = ?1", rusqlite::params![id]);
        let _ = c.execute("UPDATE students SET sketch_id = NULL, sketch_day = NULL WHERE sketch_id = ?1", rusqlite::params![id]);
        let _ = c.execute("UPDATE groups SET sketch_id = NULL, sketch_day = NULL WHERE sketch_id = ?1", rusqlite::params![id]);
        dihapus.push(id);
    }
    // Baris lama yang berkasnya sudah tidak ada: di daftar sketsa ia tampak
    // tapi tidak bisa dibuka — bersihkan sekalian.
    if let Ok(mut st) = c.prepare("SELECT id FROM canvases WHERE updated_at < ?1") {
        let ids: Vec<String> = st
            .query_map(rusqlite::params![batas], |r| r.get::<_, String>(0))
            .map(|rows| rows.flatten().collect())
            .unwrap_or_default();
        for id in ids {
            let ada = vault::resolve_within(&vault::canvas_dir(), &format!("{id}.json")).map(|p| p.exists()).unwrap_or(false);
            if !ada {
                let _ = c.execute("DELETE FROM canvases WHERE id = ?1", rusqlite::params![id]);
                dihapus.push(id);
            }
        }
    }
    // Sampah yang sudah cukup lama dibuang betulan.
    let batas_sampah = kini - UMUR_SAMPAH_HARI * 86_400_000;
    if let Ok(entries) = std::fs::read_dir(&sampah) {
        for e in entries.flatten() {
            let stempel: Option<i64> = e
                .file_name()
                .to_str()
                .and_then(|n| n.split('_').next())
                .and_then(|n| n.parse().ok());
            if stempel.map(|t| t < batas_sampah).unwrap_or(false) {
                let _ = std::fs::remove_file(e.path());
            }
        }
    }
    dihapus
}

/// 'YYYY-MM-DD' waktu lokal Mac — sama dengan `kunciTanggal` di sisi depan.
pub fn hari_ini() -> String {
    chrono::Local::now().format("%Y-%m-%d").to_string()
}

/// "6 Sep" — sama dengan `tanggalPendek` di sisi depan.
fn tanggal_pendek() -> String {
    const BULAN: [&str; 12] = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    let kini = chrono::Local::now();
    use chrono::Datelike;
    format!("{} {}", kini.day(), BULAN[(kini.month0() as usize).min(11)])
}

fn radix36(mut n: u128) -> String {
    const D: &[u8] = b"0123456789abcdefghijklmnopqrstuvwxyz";
    if n == 0 {
        return "0".into();
    }
    let mut s = Vec::new();
    while n > 0 {
        s.push(D[(n % 36) as usize]);
        n /= 36;
    }
    s.reverse();
    String::from_utf8(s).unwrap_or_default()
}

#[derive(Deserialize)]
pub struct Izin {
    pub murid: String,
    pub boleh: bool,
}

/// Guru mengizinkan (atau mencabut izin) seorang murid mencoret kanvasnya
/// sendiri. Kanvasnya dibuat di sini kalau belum ada, supaya HP murid punya
/// tempat menulis seketika. Siarannya dipakai server sendiri (koneksi WS
/// murid itu) dan HP-nya (tombol Draw muncul/hilang).
pub async fn api_izin(State(hub): State<Arc<Hub>>, headers: HeaderMap, Json(z): Json<Izin>) -> Response {
    if !sah(&hub, &headers, None) {
        return tolak();
    }
    // Murid sendiri juga boleh menyalakan/mematikan coret di kanvasnya
    // (tombol ✏️ di HP) — kecuali kanvasnya sedang dikunci proctor.
    let sendiri = !crate::server::guru_sah(&hub, &headers, None, None);
    if sendiri && !murid_sendiri(&headers, &z.murid) {
        return (StatusCode::UNAUTHORIZED, "Admin password required.").into_response();
    }
    let murid = z.murid.clone();
    let boleh = z.boleh;
    let hasil = tokio::task::spawn_blocking(move || -> Result<(Option<String>, Option<String>), String> {
        let c = koneksi()?;
        // Namanya kini dipakai `pastikan_sketsa_murid`; di sini cukup pagar
        // bahwa muridnya memang ada sebelum izinnya diubah.
        let terkunci: Option<i64> = c
            .query_row("SELECT lock_canvas FROM students WHERE id = ?1", rusqlite::params![murid], |r| r.get(0))
            .map_err(|_| "Student not found.".to_string())?;
        if sendiri && boleh && terkunci.is_some() {
            return Err("Your canvas is locked by the teacher.".to_string());
        }
        c.execute("UPDATE students SET can_draw = ?1 WHERE id = ?2", rusqlite::params![boleh as i64, murid]).map_err(|e| e.to_string())?;
        if !boleh {
            return Ok((None, None));
        }
        let (sketsa, baru) = pastikan_sketsa_murid(&c, &murid)?;
        Ok((sketsa, baru))
    })
    .await;
    match hasil {
        Ok(Ok((sketsa, baru))) => {
            catat_izin(&z.murid, boleh && sketsa.is_some(), sketsa.clone());
            if let Some(id) = &baru {
                let _ = hub.tx.send(json!({ "t": "data", "kanal": "canvas", "payload": { "id": id, "src": "server" } }).to_string());
            }
            let _ = hub.tx.send(json!({ "t": "izin", "murid": z.murid, "boleh": boleh && sketsa.is_some(), "sketsa": sketsa }).to_string());
            kabari(&hub, "izin", json!({ "murid": z.murid, "boleh": boleh }));
            Json(json!({ "sketsa": sketsa })).into_response()
        }
        Ok(Err(e)) => (StatusCode::BAD_REQUEST, e).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}

/* ── Proctor ───────────────────────────────────────────────────────── */
//
// Guru memilih dari panel Class → Students siapa yang diawasi (proctor) dan
// siapa yang bebas. Murid yang diawasi dan meninggalkan halaman lebih dari
// BATAS_PERGI_MS terkunci: kanvasnya (layar murid Canvas) atau ujiannya
// (Exact Practice, yang memakai akun Canvas yang sama). Hanya guru yang bisa
// membuka kuncinya lagi. Murid yang bebas tidak pernah terkunci.

/// Lama boleh meninggalkan halaman sebelum terkunci.
pub const BATAS_PERGI_MS: i64 = 30_000;

/// (diawasi?, kunci kanvas sejak, kunci Practice sejak).
pub fn status_proktor(c: &rusqlite::Connection, murid: &str) -> (bool, Option<i64>, Option<i64>) {
    c.query_row(
        "SELECT proctored, lock_canvas, lock_practice FROM students WHERE id = ?1",
        rusqlite::params![murid],
        |r| Ok((r.get::<_, i64>(0)? != 0, r.get::<_, Option<i64>>(1)?, r.get::<_, Option<i64>>(2)?)),
    )
    .unwrap_or((false, None, None))
}

fn kolom_kunci(apa: &str) -> Option<&'static str> {
    match apa {
        "canvas" => Some("lock_canvas"),
        "practice" => Some("lock_practice"),
        _ => None,
    }
}

/// Kunci (atau buka) kanvas / ujian Practice seorang murid. Mengunci hanya
/// berlaku untuk murid yang diawasi. Ok(true) = ada yang berubah.
pub fn tulis_kunci(murid: &str, apa: &str, kunci: bool) -> Result<bool, String> {
    let kolom = kolom_kunci(apa).ok_or("Unknown lock.")?;
    let c = koneksi()?;
    let n = if kunci {
        c.execute(
            &format!("UPDATE students SET {kolom} = ?1 WHERE id = ?2 AND proctored = 1 AND {kolom} IS NULL"),
            rusqlite::params![sekarang(), murid],
        )
    } else {
        c.execute(&format!("UPDATE students SET {kolom} = NULL WHERE id = ?1 AND {kolom} IS NOT NULL"), rusqlite::params![murid])
    }
    .map_err(|e| e.to_string())?;
    if n > 0 && apa == "canvas" {
        // Kanvas terkunci = tidak boleh mencoret; dibuka = izin semula kembali.
        let (boleh, sketsa) = if kunci { (false, None) } else { izin_murid(&c, murid) };
        catat_izin(murid, boleh, sketsa);
    }
    Ok(n > 0)
}

fn kabari_proktor(hub: &Hub, murid: &str) {
    let (aktif, kanvas, practice) = koneksi().map(|c| status_proktor(&c, murid)).unwrap_or((false, None, None));
    let _ = hub.tx.send(
        json!({ "t": "proktor", "murid": murid, "aktif": aktif, "kunciKanvas": kanvas, "kunciPractice": practice }).to_string(),
    );
    kabari(hub, "proktor", json!({ "murid": murid }));
}

/// Dipanggil server saat murid yang diawasi tidak kembali ke halaman kanvas
/// dalam BATAS_PERGI_MS.
pub async fn kunci_otomatis(hub: Arc<Hub>, murid: String, apa: &'static str) {
    let m = murid.clone();
    if let Ok(Ok(true)) = tokio::task::spawn_blocking(move || tulis_kunci(&m, apa, true)).await {
        let h = hub.clone();
        let _ = tokio::task::spawn_blocking(move || kabari_proktor(&h, &murid)).await;
    }
}

/// Murid yang dimaksud permintaan ini sendiri (lewat sesi akunnya)?
fn murid_sendiri(headers: &HeaderMap, murid: &str) -> bool {
    crate::akun::sesi_dari(headers, None)
        .and_then(|t| crate::akun::akun_dari_sesi(&t))
        .is_some_and(|a| a == murid)
}

/// Permintaan dari server Exact Practice di Mac yang sama (header PIN kelas).
fn dari_practice(hub: &Hub, headers: &HeaderMap) -> bool {
    headers.get("x-exact-pin").and_then(|v| v.to_str().ok()).is_some_and(|p| p == hub.pin)
}

/// Server Exact Practice di Mac yang sama atas nama guru yang sudah masuk
/// di Practice (tab Pantau langsung). PIN kelas saja tidak cukup — murid bisa
/// tahu PIN-nya — jadi harus juga sambungan loopback TANPA header proxy
/// (permintaan lewat Cloudflare juga tiba dari 127.0.0.1 tetapi selalu
/// membawa cf-connecting-ip), sama seperti api_sesi_akun.
fn practice_lokal(hub: &Hub, headers: &HeaderMap) -> bool {
    let lewat_proxy = ["cf-connecting-ip", "x-forwarded-for", "x-real-ip"].iter().any(|h| headers.contains_key(*h));
    let asal = headers.get("x-exact-asal").and_then(|v| v.to_str().ok()).unwrap_or("");
    !lewat_proxy && (asal == "127.0.0.1" || asal == "::1") && dari_practice(hub, headers)
}

#[derive(Deserialize)]
pub struct SetelProktor {
    pub murid: String,
    pub aktif: bool,
}

/// Guru menyalakan/mematikan proctor untuk seorang murid. Mematikan juga
/// membuka semua kuncinya — murid yang bebas tidak pernah terkunci.
pub async fn api_proktor(State(hub): State<Arc<Hub>>, headers: HeaderMap, Json(s): Json<SetelProktor>) -> Response {
    if !practice_lokal(&hub, &headers) {
        if !sah(&hub, &headers, None) {
            return tolak();
        }
        if !crate::server::guru_sah(&hub, &headers, None, None) {
            return (StatusCode::UNAUTHORIZED, "Admin password required.").into_response();
        }
    }
    let h = hub.clone();
    let hasil = tokio::task::spawn_blocking(move || -> Result<(), String> {
        let c = koneksi()?;
        let n = c
            .execute("UPDATE students SET proctored = ?1 WHERE id = ?2", rusqlite::params![s.aktif as i64, s.murid])
            .map_err(|e| e.to_string())?;
        if n == 0 {
            return Err("Student not found.".into());
        }
        if !s.aktif {
            tulis_kunci(&s.murid, "canvas", false)?;
            tulis_kunci(&s.murid, "practice", false)?;
        }
        kabari_proktor(&h, &s.murid);
        Ok(())
    })
    .await;
    match hasil {
        Ok(Ok(())) => StatusCode::NO_CONTENT.into_response(),
        Ok(Err(e)) => (StatusCode::BAD_REQUEST, e).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}

#[derive(Deserialize)]
pub struct Kunci {
    pub murid: String,
    /// 'canvas' | 'practice'
    pub apa: String,
    pub kunci: bool,
}

/// Mengunci: oleh HP murid itu sendiri (pulang ke halaman setelah > 30 detik),
/// oleh server Practice (ujian ditinggal), atau oleh guru. Membuka: hanya guru.
pub async fn api_kunci(State(hub): State<Arc<Hub>>, headers: HeaderMap, Json(k): Json<Kunci>) -> Response {
    if kolom_kunci(&k.apa).is_none() {
        return (StatusCode::BAD_REQUEST, "Unknown lock.").into_response();
    }
    let guru = crate::server::guru_sah(&hub, &headers, None, None) || practice_lokal(&hub, &headers);
    let boleh = if k.kunci { guru || dari_practice(&hub, &headers) || murid_sendiri(&headers, &k.murid) } else { guru };
    if !boleh {
        return if k.kunci { tolak() } else { (StatusCode::UNAUTHORIZED, "Only the teacher can unlock.").into_response() };
    }
    let h = hub.clone();
    let hasil = tokio::task::spawn_blocking(move || -> Result<(), String> {
        if tulis_kunci(&k.murid, &k.apa, k.kunci)? {
            kabari_proktor(&h, &k.murid);
        }
        Ok(())
    })
    .await;
    match hasil {
        Ok(Ok(())) => StatusCode::NO_CONTENT.into_response(),
        Ok(Err(e)) => (StatusCode::BAD_REQUEST, e).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}

#[derive(Deserialize)]
pub struct QueryProktor {
    pub murid: String,
}

/// Status proctor seorang murid — untuk Exact Practice (PIN), HP murid itu
/// sendiri, atau guru.
pub async fn api_status_proktor(State(hub): State<Arc<Hub>>, headers: HeaderMap, Query(q): Query<QueryProktor>) -> Response {
    if !(dari_practice(&hub, &headers) || murid_sendiri(&headers, &q.murid) || crate::server::guru_sah(&hub, &headers, None, None)) {
        return tolak();
    }
    let hasil = tokio::task::spawn_blocking(move || koneksi().map(|c| status_proktor(&c, &q.murid))).await;
    match hasil {
        Ok(Ok((aktif, kanvas, practice))) => Json(json!({
            "aktif": aktif, "kunciKanvas": kanvas, "kunciPractice": practice, "batasDetik": BATAS_PERGI_MS / 1000,
        }))
        .into_response(),
        Ok(Err(e)) => (StatusCode::INTERNAL_SERVER_ERROR, e).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}

/* ── Kalkulator ────────────────────────────────────────────────────── */
//
// Guru menyalakan kalkulator di layar murid (per murid atau semua sekaligus)
// supaya anak tidak keluar aplikasi mencari kalkulator — yang bagi murid
// yang diawasi berarti terkunci.

#[derive(Deserialize)]
pub struct SetelKalkulator {
    /// id murid, atau "*" = semua murid.
    pub murid: String,
    pub aktif: bool,
}

pub async fn api_kalkulator(State(hub): State<Arc<Hub>>, headers: HeaderMap, Json(s): Json<SetelKalkulator>) -> Response {
    if !crate::server::guru_sah(&hub, &headers, None, None) {
        return (StatusCode::UNAUTHORIZED, "Admin password required.").into_response();
    }
    let h = hub.clone();
    let hasil = tokio::task::spawn_blocking(move || -> Result<(), String> {
        let c = koneksi()?;
        let ids: Vec<String> = if s.murid == "*" {
            c.execute("UPDATE students SET calculator = ?1", rusqlite::params![s.aktif as i64]).map_err(|e| e.to_string())?;
            let mut st = c.prepare("SELECT id FROM students").map_err(|e| e.to_string())?;
            let v = st.query_map([], |r| r.get::<_, String>(0)).map_err(|e| e.to_string())?.flatten().collect();
            v
        } else {
            let n = c
                .execute("UPDATE students SET calculator = ?1 WHERE id = ?2", rusqlite::params![s.aktif as i64, s.murid])
                .map_err(|e| e.to_string())?;
            if n == 0 {
                return Err("Student not found.".into());
            }
            vec![s.murid.clone()]
        };
        for id in &ids {
            let _ = h.tx.send(json!({ "t": "kalkulator", "murid": id, "aktif": s.aktif }).to_string());
        }
        kabari(&h, "kalkulator", json!({ "murid": s.murid }));
        Ok(())
    })
    .await;
    match hasil {
        Ok(Ok(())) => StatusCode::NO_CONTENT.into_response(),
        Ok(Err(e)) => (StatusCode::BAD_REQUEST, e).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}

/* ── Menyimpan coretan murid ───────────────────────────────────────── */

/// Perubahan dari HP murid yang belum ditulis ke berkas, per sketsa. Ditulis
/// sekaligus sekitar 1,2 detik setelah goresan terakhir: puluhan goresan
/// berturut-turut jadi satu kali baca-tulis, bukan puluhan.
static TERTUNDA: std::sync::Mutex<Option<std::collections::HashMap<String, Vec<Value>>>> = std::sync::Mutex::new(None);

pub fn antre_coretan_murid(hub: Arc<Hub>, id_kanvas: String, ubah: Value) {
    let pertama = {
        let mut g = TERTUNDA.lock().unwrap_or_else(|e| e.into_inner());
        let peta = g.get_or_insert_with(Default::default);
        let daftar = peta.entry(id_kanvas.clone()).or_default();
        daftar.push(ubah);
        daftar.len() == 1
    };
    if pertama {
        tokio::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_millis(1200)).await;
            let ops = {
                let mut g = TERTUNDA.lock().unwrap_or_else(|e| e.into_inner());
                g.as_mut().and_then(|p| p.remove(&id_kanvas)).unwrap_or_default()
            };
            if ops.is_empty() {
                return;
            }
            let id2 = id_kanvas.clone();
            let hasil = tokio::task::spawn_blocking(move || tulis_coretan_murid(&id2, &ops)).await;
            match hasil {
                Ok(Ok(())) => {
                    // `langsung`: semua isinya sudah tersiar sebagai pesan `ubah`
                    // ke setiap layar — HP tidak perlu mengunduh ulang kanvasnya.
                    let _ = hub.tx.send(json!({ "t": "data", "kanal": "canvas", "payload": { "id": id_kanvas, "src": "server", "langsung": true } }).to_string());
                }
                Ok(Err(e)) => eprintln!("[kelas] coretan murid tidak tersimpan ({id_kanvas}): {e}"),
                Err(e) => eprintln!("[kelas] coretan murid: {e}"),
            }
        });
    }
}

/// Terapkan pesan-pesan `ubah` (hanya coretan) ke berkas sketsa, lalu tulis.
/// Id goresan bercap `murid` ini di berkas kanvas — yang boleh ia hapus lagi
/// sesudah HP-nya memuat ulang. Berkas yang hilang atau rusak berarti kosong.
pub fn goresan_milik(id_kanvas: &str, murid: &str) -> std::collections::HashSet<String> {
    let Ok(Some(teks)) = vault::canvas_read(id_kanvas.to_string()) else { return Default::default() };
    let Ok(d) = serde_json::from_str::<Value>(&teks) else { return Default::default() };
    // Coretan dan bentuk sama-sama bercap `murid`: keduanya perlu dikenali,
    // kalau tidak bentuk yang ia buat kemarin tak bisa ia hapus hari ini.
    let bercap = |kunci: &str| -> Vec<String> {
        d[kunci]
            .as_array()
            .map(|s| {
                s.iter()
                    .filter(|c| c["murid"].as_str() == Some(murid))
                    .filter_map(|c| c["id"].as_str().map(|i| i.to_string()))
                    .collect()
            })
            .unwrap_or_default()
    };
    bercap("strokes").into_iter().chain(bercap("objects")).collect()
}

fn tulis_coretan_murid(id: &str, ops: &[Value]) -> Result<(), String> {
    // Baca–gabung–tulis di bawah kunci yang sama dengan simpanan editor.
    let _g = vault::kunci_tulis();
    let teks = vault::canvas_read(id.to_string())?.ok_or_else(|| "Sketch is gone.".to_string())?;
    let mut d: Value = serde_json::from_str(&teks).map_err(|e| e.to_string())?;
    if !d.is_object() {
        return Err("Sketch file is not an object.".into());
    }
    if !d["strokes"].is_array() {
        d["strokes"] = Value::Array(vec![]);
    }
    {
        let strokes = d["strokes"].as_array_mut().expect("array");
        for op in ops {
            if let Some(hapus) = op["hapus"]["coretan"].as_array() {
                let ids: std::collections::HashSet<&str> = hapus.iter().filter_map(|x| x.as_str()).collect();
                if !ids.is_empty() {
                    strokes.retain(|s| !s["id"].as_str().map(|i| ids.contains(i)).unwrap_or(false));
                }
            }
            if let Some(tambah) = op["tambah"]["coretan"].as_array() {
                for c in tambah {
                    let Some(cid) = c["id"].as_str() else { continue };
                    if let Some(ada) = strokes.iter_mut().find(|s| s["id"].as_str() == Some(cid)) {
                        *ada = c.clone();
                    } else {
                        strokes.push(c.clone());
                    }
                }
            }
        }
    }
    // Foto yang murid tempel sendiri ke kanvasnya (lihat sisip foto di HP) —
    // sama seperti coretan, disatukan ke `images` supaya tetap ada sesudah
    // muat ulang, tidak cuma nyiar sekali lewat websocket.
    if !d["images"].is_array() {
        d["images"] = Value::Array(vec![]);
    }
    {
        let images = d["images"].as_array_mut().expect("array");
        for op in ops {
            if let Some(tambah) = op["tambah"]["gambar"].as_array() {
                for g in tambah {
                    let Some(gid) = g["id"].as_str() else { continue };
                    if let Some(ada) = images.iter_mut().find(|x| x["id"].as_str() == Some(gid)) {
                        *ada = g.clone();
                    } else {
                        images.push(g.clone());
                    }
                }
            }
        }
    }
    // Bentuk dari mode shape murid — disatukan ke `objects`, sama seperti
    // coretan ke `strokes` dan foto ke `images`.
    if !d["objects"].is_array() {
        d["objects"] = Value::Array(vec![]);
    }
    {
        let objects = d["objects"].as_array_mut().expect("array");
        for op in ops {
            if let Some(hapus) = op["hapus"]["objek"].as_array() {
                let ids: std::collections::HashSet<&str> = hapus.iter().filter_map(|x| x.as_str()).collect();
                if !ids.is_empty() {
                    objects.retain(|o| !o["id"].as_str().map(|i| ids.contains(i)).unwrap_or(false));
                }
            }
            if let Some(tambah) = op["tambah"]["objek"].as_array() {
                for o in tambah {
                    let Some(oid) = o["id"].as_str() else { continue };
                    if let Some(ada) = objects.iter_mut().find(|x| x["id"].as_str() == Some(oid)) {
                        *ada = o.clone();
                    } else {
                        objects.push(o.clone());
                    }
                }
            }
        }
    }
    let kini = sekarang();
    d["updated_at"] = json!(kini);
    vault::tulis_berkas_terkunci(id, &d.to_string())?;
    let c = koneksi()?;
    // Upsert, bukan UPDATE: baris yang hilang membuat `sketsa_murid` menganggap
    // kanvasnya tidak ada lagi, dan sejak itu goresan murid dibuang diam-diam.
    // Judulnya dipertahankan kalau barisnya memang sudah ada.
    let judul = d["title"].as_str().unwrap_or("Sketch");
    let _ = c.execute(
        "INSERT INTO canvases (id, title, updated_at) VALUES (?1, ?2, ?3)
         ON CONFLICT(id) DO UPDATE SET updated_at = excluded.updated_at",
        rusqlite::params![id, judul, kini],
    );
    Ok(())
}

/* ── Pertanyaan ────────────────────────────────────────────────────── */

/// Paling banyak sekian lampiran (foto atau satu PDF) per pertanyaan.
const MAKS_LAMPIRAN: usize = 11;

#[derive(Deserialize)]
pub struct Tanya {
    pub murid: String,
    pub nama: String,
    #[serde(default)]
    pub teks: String,
    /// Data URL tiap lampiran (JPEG yang sudah diperkecil di HP, atau satu
    /// PDF); boleh kosong (angkat tangan), boleh beberapa (galeri, pilih banyak).
    #[serde(default)]
    pub fotos: Vec<String>,
    /// Guru yang dituju: 'utama', id akun guru pembantu, atau kosong = siapa saja.
    #[serde(default)]
    pub guru: Option<String>,
    /// Permintaan, bukan pertanyaan: 'latihan' (minta soal latihan),
    /// 'print', atau 'hasil' (pengerjaan Practice). Kosong = pertanyaan biasa.
    #[serde(default)]
    pub jenis: Option<String>,
    /// Kanvas yang sedang dilihat murid (pribadi atau grup) — pertanyaan
    /// dibahas di sana. Kosong = aturan lama (grup kalau bergrup).
    #[serde(default)]
    pub kanvas: Option<String>,
}

pub async fn api_tanya(State(hub): State<Arc<Hub>>, headers: HeaderMap, Json(t): Json<Tanya>) -> Response {
    if !sah(&hub, &headers, None) {
        return tolak();
    }
    if kebanjiran(&headers) {
        return terlalu_sering();
    }
    let hasil = tokio::task::spawn_blocking(move || -> Result<Value, String> {
        let c = koneksi()?;
        let id = id_baru("tny");
        let kini = sekarang();

        // ── anti-spam per murid
        let dibisukan: Option<i64> = c
            .query_row("SELECT muted_until FROM students WHERE id = ?1", rusqlite::params![t.murid], |r| r.get(0))
            .ok()
            .flatten();
        if let Some(sampai) = dibisukan {
            if sampai > kini {
                let menit = ((sampai - kini) as f64 / 60_000.0).ceil() as i64;
                return Err(format!("MUTED:The teacher muted questions from you for {menit} more min."));
            }
        }
        let terakhir: Option<i64> = c
            .query_row("SELECT MAX(created_at) FROM questions WHERE student_id = ?1", rusqlite::params![t.murid], |r| r.get(0))
            .ok()
            .flatten();
        if let Some(tk) = terakhir {
            if kini - tk < JEDA_TANYA_MS {
                let sisa = ((JEDA_TANYA_MS - (kini - tk)) as f64 / 1000.0).ceil() as i64;
                return Err(format!("TUNGGU:{sisa}:Please wait {sisa} s before asking again."));
            }
        }
        let dalam_10_menit: i64 = c
            .query_row(
                "SELECT COUNT(*) FROM questions WHERE student_id = ?1 AND created_at > ?2",
                rusqlite::params![t.murid, kini - JENDELA_KUOTA_MS],
                |r| r.get(0),
            )
            .unwrap_or(0);
        if dalam_10_menit >= KUOTA_TANYA {
            return Err("TUNGGU:120:That's a lot of questions in a row — take a breath and try again in a couple of minutes.".into());
        }
        // Sudah antre tanpa membawa hal baru: jangan tambah antrean, cukup katakan posisinya.
        let terbuka: Option<(String, i64)> = c
            .query_row(
                "SELECT status, created_at FROM questions WHERE student_id = ?1 AND status != 'selesai' AND kind IS NULL ORDER BY created_at DESC LIMIT 1",
                rusqlite::params![t.murid],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .ok();
        if let Some((status, dibuat)) = &terbuka {
            if status == "menunggu" && t.teks.trim().is_empty() && t.fotos.is_empty() {
                let urutan: i64 = c
                    .query_row("SELECT COUNT(*) FROM questions WHERE status = 'menunggu' AND created_at < ?1", rusqlite::params![dibuat], |r| r.get(0))
                    .unwrap_or(0);
                return Err(format!("ANTRE:You're already in the queue, #{}. The teacher will get to you.", urutan + 1));
            }
        }
        if t.fotos.len() > MAKS_LAMPIRAN {
            return Err(format!("Too many attachments — max {MAKS_LAMPIRAN} at a time."));
        }
        let mut nama_foto: Vec<String> = Vec::new();
        if !t.fotos.is_empty() {
            std::fs::create_dir_all(vault::tanya_dir()).map_err(|e| e.to_string())?;
            for (i, data_url) in t.fotos.iter().enumerate() {
                let (mime, bytes) = crate::server::dekode_data_url(data_url).ok_or("Attachment is not a data URL.")?;
                let pdf = mime.contains("pdf");
                // Foto sudah diperkecil di HP; PDF boleh lebih besar, tapi tetap ada pagarnya.
                if bytes.len() > if pdf { 40 * 1024 * 1024 } else { 4 * 1024 * 1024 } {
                    return Err(if pdf { "PDF is too large (max 40 MB)." } else { "One of the photos is too large." }.into());
                }
                let ext = if pdf { "pdf" } else if mime.contains("png") { "png" } else { "jpg" };
                let nama = format!("{id}-{i}.{ext}");
                std::fs::write(vault::tanya_dir().join(&nama), bytes).map_err(|e| e.to_string())?;
                nama_foto.push(nama);
            }
        }
        let teks = t.teks.trim().chars().take(1000).collect::<String>();
        let foto_json = if nama_foto.is_empty() { None } else { Some(serde_json::to_string(&nama_foto).unwrap()) };
        // Satu murid satu pertanyaan terbuka: yang lama ditutup dulu.
        // Permintaan (latihan/print) dan pertanyaan tidak saling menutup.
        let jenis: Option<&str> = match t.jenis.as_deref() {
            Some("latihan") => Some("latihan"),
            Some("print") => Some("print"),
            Some("hasil") => Some("hasil"),
            _ => None,
        };
        // Kanvas tujuan: hasil Practice selalu ke kanvas PRIBADI; selain itu
        // kanvas yang sedang dilihat murid, asal memang miliknya.
        let (pribadi, _) = pastikan_pribadi(&c, &t.murid).unwrap_or((None, None));
        let (grup_k, _) = pastikan_grup(&c, &t.murid).unwrap_or((None, None));
        let target: Option<String> = if jenis == Some("hasil") {
            pribadi.clone()
        } else {
            t.kanvas.clone().filter(|k| Some(k) == pribadi.as_ref() || Some(k) == grup_k.as_ref())
        };
        let _ = c.execute(
            "UPDATE questions SET status = 'selesai', handled_at = ?1 WHERE student_id = ?2 AND status != 'selesai' AND COALESCE(kind, '') = COALESCE(?3, '')",
            rusqlite::params![kini, t.murid, jenis],
        );
        // Tujuan yang tidak dikenal (guru sudah dicabut perannya) jatuh ke "siapa saja".
        let tujuan: Option<String> = match t.guru.as_deref().map(str::trim).filter(|g| !g.is_empty()) {
            Some("utama") => Some("utama".into()),
            Some(g) => c
                .query_row("SELECT id FROM accounts WHERE id = ?1 AND role = 'guru'", rusqlite::params![g], |r| r.get(0))
                .ok(),
            None => None,
        };
        c.execute(
            "INSERT INTO questions (id, student_id, name, room, text, photos, status, created_at, for_teacher, kind, target_canvas) VALUES (?1, ?2, ?3, 1, ?4, ?5, 'menunggu', ?6, ?7, ?8, ?9)",
            rusqlite::params![id, t.murid, t.nama.trim().chars().take(40).collect::<String>(), if teks.is_empty() { None } else { Some(teks.clone()) }, foto_json, kini, tujuan, jenis, target],
        )
        .map_err(|e| e.to_string())?;
        Ok(json!({ "id": id, "nama": t.nama, "teks": teks, "foto": !nama_foto.is_empty(), "guru": tujuan, "jenis": jenis }))
    })
    .await;
    match hasil {
        Ok(Ok(v)) => {
            kabari(&hub, "tanya", v.clone());
            Json(v).into_response()
        }
        // Penolakan anti-spam dibedakan kodenya supaya HP bisa menampilkan
        // hitung mundur, bukan sekadar "gagal".
        Ok(Err(e)) if e.starts_with("TUNGGU:") => (StatusCode::TOO_MANY_REQUESTS, e).into_response(),
        Ok(Err(e)) if e.starts_with("ANTRE:") => (StatusCode::CONFLICT, e).into_response(),
        Ok(Err(e)) if e.starts_with("MUTED:") => (StatusCode::FORBIDDEN, e).into_response(),
        Ok(Err(e)) => (StatusCode::BAD_REQUEST, e).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}

#[derive(Deserialize)]
pub struct UbahTanya {
    pub id: String,
    /// 'dibahas' | 'selesai'
    pub status: String,
    /// Id klien editor yang membahas — HP murid langsung mengikutinya.
    #[serde(default)]
    pub editor: Option<String>,
    /// Kanvas tempat pertanyaan ini dibahas; HP murid dipaku ke sana.
    #[serde(default)]
    pub sketsa: Option<String>,
}

/// Guru membuka ("dibahas") atau menutup pertanyaan. Saat dibuka, HP murid
/// itu — dan anggota grupnya — diberi kabar supaya berbunyi.
pub async fn api_ubah_tanya(State(hub): State<Arc<Hub>>, headers: HeaderMap, Json(u): Json<UbahTanya>) -> Response {
    if !sah(&hub, &headers, None) {
        return tolak();
    }
    if !crate::server::guru_sah(&hub, &headers, None, None) {
        return (StatusCode::UNAUTHORIZED, "Admin password required.").into_response();
    }
    if u.status != "dibahas" && u.status != "selesai" {
        return (StatusCode::BAD_REQUEST, "Unknown status.").into_response();
    }
    // Siapa yang membahas — supaya antrean guru lain tahu pertanyaan ini sudah diambil.
    let oleh = crate::server::penjawab(&hub, &headers);
    let hasil = tokio::task::spawn_blocking(move || -> Result<Value, String> {
        let c = koneksi()?;
        let kini = sekarang();
        if u.status == "dibahas" {
            c.execute(
                "UPDATE questions SET status = ?1, handled_at = ?2, handled_by = COALESCE(?4, handled_by) WHERE id = ?3",
                rusqlite::params![u.status, kini, u.id, oleh],
            )
        } else {
            c.execute(
                "UPDATE questions SET status = ?1, handled_at = ?2 WHERE id = ?3",
                rusqlite::params![u.status, kini, u.id],
            )
        }
        .map_err(|e| e.to_string())?;
        let (murid, nama): (String, String) = c
            .query_row("SELECT student_id, name FROM questions WHERE id = ?1", rusqlite::params![u.id], |r| Ok((r.get(0)?, r.get(1)?)))
            .map_err(|e| e.to_string())?;
        // Anggota grup yang sama ikut dikabari: "pertanyaan Dina sedang dibahas" —
        // kecuali dibahas di kanvas PRIBADI murid itu: grupnya tidak ikut dipindah.
        let mut anggota: Vec<String> = Vec::new();
        let mut grup: Option<String> = None;
        let di_pribadi = u.sketsa.as_ref().is_some_and(|s| {
            c.query_row("SELECT 1 FROM students WHERE id = ?1 AND sketch_id = ?2", rusqlite::params![murid, s], |_| Ok(())).is_ok()
        });
        if let (false, Ok((gid, gnama))) = (di_pribadi, c.query_row(
            "SELECT g.id, g.name FROM groups g JOIN group_members m ON m.group_id = g.id WHERE m.student_id = ?1 LIMIT 1",
            rusqlite::params![murid],
            |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
        )) {
            grup = Some(gnama);
            let mut st = c.prepare("SELECT student_id FROM group_members WHERE group_id = ?1").map_err(|e| e.to_string())?;
            anggota = st
                .query_map(rusqlite::params![gid], |r| r.get::<_, String>(0))
                .map_err(|e| e.to_string())?
                .flatten()
                .collect();
        }
        Ok(json!({ "id": u.id, "status": u.status, "murid": murid, "nama": nama, "grup": grup, "anggota": anggota, "editor": u.editor, "sketsa": u.sketsa }))
    })
    .await;
    match hasil {
        Ok(Ok(v)) => {
            if v["status"] == "dibahas" {
                let _ = hub.tx.send(json!({ "t": "bahas", "tanya": v }).to_string());
                if let (Some(m), Some(id)) = (v["murid"].as_str(), v["id"].as_str()) {
                    crate::push::kirim_bahas(m.to_string(), id.to_string());
                }
            }
            kabari(&hub, "ubah", v.clone());
            Json(v).into_response()
        }
        Ok(Err(e)) => (StatusCode::BAD_REQUEST, e).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}

/// Foto pertanyaan, untuk panel guru dan untuk ditempel ke sketsa.
pub async fn api_foto(State(hub): State<Arc<Hub>>, headers: HeaderMap, Query(q): Query<crate::server::QueryAdmin>, Path(nama): Path<String>) -> Response {
    if !sah(&hub, &headers, q.pin.as_deref()) {
        return tolak();
    }
    // Foto pertanyaan anak hanya untuk guru.
    if !crate::server::guru_sah(&hub, &headers, q.admin.as_deref(), q.sesi.as_deref()) {
        return (StatusCode::UNAUTHORIZED, "Admin password required.").into_response();
    }
    let Ok(p) = vault::resolve_within(&vault::tanya_dir(), &nama) else {
        return StatusCode::BAD_REQUEST.into_response();
    };
    match std::fs::read(&p) {
        Ok(bytes) => {
            let mime = if nama.ends_with(".pdf") {
                "application/pdf"
            } else if nama.ends_with(".png") {
                "image/png"
            } else {
                "image/jpeg"
            };
            let mut r = Response::new(Body::from(bytes));
            r.headers_mut().insert(header::CONTENT_TYPE, mime.parse().unwrap());
            r.headers_mut().insert(header::CACHE_CONTROL, "private, max-age=86400".parse().unwrap());
            r
        }
        Err(_) => StatusCode::NOT_FOUND.into_response(),
    }
}

#[derive(Deserialize)]
pub struct FotoDataMinta {
    pub nama: Vec<String>,
}

/// Data URL + lebar/tinggi tiap foto pertanyaan, dibaca dan dikodekan di sini
/// (server) alih-alih oleh klien yang membuka panel Class — tablet/browser
/// yang mengambil fotonya lewat jaringan lalu mendekode ulang sendiri
/// berkali-kali terbukti tidak stabil (createImageBitmap gagal diam-diam di
/// sebagian perangkat). Dengan ini klien tinggal menaruh hasilnya ke kanvas,
/// tanpa fetch atau dekode gambar sama sekali. Urutan hasil sama dengan
/// urutan `nama`; entri yang gagal dibaca/diurai jadi null.
pub async fn api_foto_data(State(hub): State<Arc<Hub>>, headers: HeaderMap, Json(m): Json<FotoDataMinta>) -> Response {
    if !sah(&hub, &headers, None) {
        return tolak();
    }
    if !crate::server::guru_sah(&hub, &headers, None, None) {
        return (StatusCode::UNAUTHORIZED, "Admin password required.").into_response();
    }
    let hasil = tokio::task::spawn_blocking(move || -> Vec<Value> {
        m.nama
            .iter()
            .map(|n| {
                let Ok(p) = vault::resolve_within(&vault::tanya_dir(), n) else { return Value::Null };
                let Ok(bytes) = std::fs::read(&p) else { return Value::Null };
                let Some((w, h)) = image::ImageReader::new(std::io::Cursor::new(&bytes))
                    .with_guessed_format()
                    .ok()
                    .and_then(|r| r.into_dimensions().ok())
                else {
                    return Value::Null;
                };
                let mime = if n.ends_with(".png") { "image/png" } else { "image/jpeg" };
                use base64::Engine;
                let b64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
                json!({ "src": format!("data:{mime};base64,{b64}"), "w": w, "h": h })
            })
            .collect()
    })
    .await
    .unwrap_or_default();
    Json(hasil).into_response()
}

#[derive(Deserialize)]
pub struct Paham {
    pub murid: String,
}

/// Murid menutup pertanyaannya sendiri ("Got it") — tanpa hak admin.
pub async fn api_paham(State(hub): State<Arc<Hub>>, headers: HeaderMap, Json(p): Json<Paham>) -> Response {
    if !sah(&hub, &headers, None) {
        return tolak();
    }
    let murid = p.murid.clone();
    let hasil = tokio::task::spawn_blocking(move || -> Result<usize, String> {
        let c = koneksi()?;
        c.execute(
            "UPDATE questions SET status = 'selesai', handled_at = ?1 WHERE student_id = ?2 AND status != 'selesai' AND kind IS NULL",
            rusqlite::params![sekarang(), murid],
        )
        .map_err(|e| e.to_string())
    })
    .await;
    match hasil {
        Ok(Ok(n)) => {
            if n > 0 {
                kabari(&hub, "ubah", json!({ "murid": p.murid, "status": "selesai" }));
            }
            StatusCode::NO_CONTENT.into_response()
        }
        Ok(Err(e)) => (StatusCode::BAD_REQUEST, e).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}

#[derive(Deserialize)]
pub struct QueryGrupRiwayat {
    pub murid: String,
    pub pin: Option<String>,
    pub sesi: Option<String>,
}

/// Riwayat kanvas murid ini — satu per hari, terbaru dulu. Bergrup → riwayat
/// kanvas GRUPnya (semua anggota melihat yang sama); sendiri → riwayat kanvas
/// PRIBADInya. Kanvas yang dibuat sebelum kolom `group_id`/`student_id` ini
/// benar ditulis (lihat `buat_sketsa_kosong`) tidak tercap apa pun dan tidak
/// akan pernah muncul di sini — riwayat baru mulai tercatat sejak perbaikan
/// itu, bukan mundur ke kanvas lama.
pub async fn api_grup_riwayat(State(hub): State<Arc<Hub>>, headers: HeaderMap, Query(q): Query<QueryGrupRiwayat>) -> Response {
    if !crate::server::sah_lengkap(&hub, &headers, q.pin.as_deref(), q.sesi.as_deref(), None) {
        return tolak();
    }
    let murid = q.murid.clone();
    let hasil = tokio::task::spawn_blocking(move || -> Result<Vec<Value>, String> {
        let c = koneksi()?;
        let grup: Option<String> = c
            .query_row(
                "SELECT g.id FROM groups g JOIN group_members m ON m.group_id = g.id WHERE m.student_id = ?1 LIMIT 1",
                rusqlite::params![murid],
                |r| r.get(0),
            )
            .ok();
        let mut st = c
            .prepare(if grup.is_some() {
                "SELECT id, title, updated_at FROM canvases WHERE group_id = ?1 ORDER BY updated_at DESC"
            } else {
                "SELECT id, title, updated_at FROM canvases WHERE student_id = ?1 ORDER BY updated_at DESC"
            })
            .map_err(|e| e.to_string())?;
        let kunci = grup.unwrap_or(murid);
        let baris = st
            .query_map(rusqlite::params![kunci], |r| {
                Ok(json!({ "id": r.get::<_, String>(0)?, "judul": r.get::<_, String>(1)?, "diubah": r.get::<_, i64>(2)? }))
            })
            .map_err(|e| e.to_string())?
            .flatten()
            .collect();
        Ok(baris)
    })
    .await;
    match hasil {
        Ok(Ok(v)) => Json(v).into_response(),
        Ok(Err(e)) => (StatusCode::BAD_REQUEST, e).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}

/// Sketsa yang terakhir disentuh — untuk layar pengikut yang baru menyala.
pub async fn api_terbaru(State(hub): State<Arc<Hub>>, headers: HeaderMap, Query(q): Query<QueryPin>) -> Response {
    if !crate::server::sah_lengkap(&hub, &headers, q.pin.as_deref(), q.sesi.as_deref(), None) {
        return tolak();
    }
    let hasil = tokio::task::spawn_blocking(|| -> Result<Option<String>, String> {
        let c = koneksi()?;
        Ok(c.query_row("SELECT id FROM canvases ORDER BY updated_at DESC LIMIT 1", [], |r| r.get::<_, String>(0)).ok())
    })
    .await;
    match hasil {
        Ok(Ok(id)) => Json(json!({ "id": id })).into_response(),
        Ok(Err(e)) => (StatusCode::BAD_REQUEST, e).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}

/* ── Pembersihan ───────────────────────────────────────────────────── */

/// Buang pertanyaan dan fotonya yang lebih tua dari sehari. Dipanggil saat
/// server menyala dan tiap jam sesudahnya.
pub fn bersihkan() {
    let Ok(c) = koneksi() else { return };
    let batas = sekarang() - UMUR_FOTO_MS;
    // `photo` (lama, satu nama) dan `photos` (JSON array) dibersihkan berdua —
    // baris lama yang belum sempat kedaluwarsa saat fitur ini dipasang tetap kebersih.
    if let Ok(mut st) = c.prepare("SELECT photo, photos FROM questions WHERE created_at < ?1 AND (photo IS NOT NULL OR photos IS NOT NULL)") {
        let baris = st.query_map(rusqlite::params![batas], |r| Ok((r.get::<_, Option<String>>(0)?, r.get::<_, Option<String>>(1)?)));
        if let Ok(baris) = baris {
            for (lama, daftar_json) in baris.flatten() {
                if let Some(nama) = lama {
                    if let Ok(p) = vault::resolve_within(&vault::tanya_dir(), &nama) {
                        let _ = std::fs::remove_file(p);
                    }
                }
                if let Some(daftar_json) = daftar_json {
                    if let Ok(daftar) = serde_json::from_str::<Vec<String>>(&daftar_json) {
                        for nama in daftar {
                            if let Ok(p) = vault::resolve_within(&vault::tanya_dir(), &nama) {
                                let _ = std::fs::remove_file(p);
                            }
                        }
                    }
                }
            }
        }
    }
    let _ = c.execute("DELETE FROM questions WHERE created_at < ?1", rusqlite::params![batas]);
    // Berkas yatim (baris sudah hilang, berkas tertinggal) ikut dibuang kalau tua.
    if let Ok(entries) = std::fs::read_dir(vault::tanya_dir()) {
        for e in entries.flatten() {
            let tua = e
                .metadata()
                .and_then(|m| m.modified())
                .map(|t| t.elapsed().map(|d| d.as_millis() as i64 > UMUR_FOTO_MS).unwrap_or(false))
                .unwrap_or(false);
            if tua {
                let _ = std::fs::remove_file(e.path());
            }
        }
    }
}

/* ── Grup belajar mandiri ──────────────────────────────────────────── */
//
// Guru masih bisa mengatur grup dari panel (lewat SQL admin), tapi murid
// juga boleh membentuk atau bergabung ke grup belajarnya sendiri dari HP —
// satu murid satu grup, sama seperti yang guru atur.

const WARNA_GRUP: [&str; 6] = ["#b4531a", "#1f6f5c", "#1d4ed8", "#7c3aed", "#d97706", "#0891b2"];

#[derive(Deserialize)]
pub struct BuatGrup {
    pub murid: String,
    pub nama: String,
}

/// Murid membuat grup belajarnya sendiri dan langsung jadi anggotanya.
pub async fn api_grup_buat(State(hub): State<Arc<Hub>>, headers: HeaderMap, Json(g): Json<BuatGrup>) -> Response {
    if !sah(&hub, &headers, None) {
        return tolak();
    }
    if kebanjiran(&headers) {
        return terlalu_sering();
    }
    let nama = g.nama.trim().chars().take(40).collect::<String>();
    if nama.is_empty() || g.murid.is_empty() {
        return (StatusCode::BAD_REQUEST, "A group name is required.").into_response();
    }
    let hasil = tokio::task::spawn_blocking(move || -> Result<(String, String), String> {
        let mut c = koneksi()?;
        let jumlah: i64 = c.query_row("SELECT COUNT(*) FROM groups", [], |r| r.get(0)).unwrap_or(0);
        let warna = WARNA_GRUP[(jumlah as usize) % WARNA_GRUP.len()];
        let id = id_baru("grp");
        let tx = c.transaction().map_err(|e| e.to_string())?;
        tx.execute(
            "INSERT INTO groups (id, name, color, target, sort_order) VALUES (?1, ?2, ?3, NULL, ?4)",
            rusqlite::params![id, nama, warna, sekarang()],
        )
        .map_err(|e| e.to_string())?;
        tx.execute("DELETE FROM group_members WHERE student_id = ?1", rusqlite::params![g.murid]).map_err(|e| e.to_string())?;
        tx.execute("INSERT INTO group_members (group_id, student_id) VALUES (?1, ?2)", rusqlite::params![id, g.murid])
            .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
        Ok((id, nama))
    })
    .await;
    match hasil {
        Ok(Ok((id, nama))) => {
            kabari(&hub, "grup", Value::Null);
            Json(json!({ "id": id, "nama": nama })).into_response()
        }
        Ok(Err(e)) => (StatusCode::BAD_REQUEST, e).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}

/// Daftar grup yang bisa digabung murid — nama, warna, jumlah anggota saja.
pub async fn api_grup_daftar(State(hub): State<Arc<Hub>>, headers: HeaderMap, Query(q): Query<QueryPin>) -> Response {
    if !crate::server::sah_lengkap(&hub, &headers, q.pin.as_deref(), q.sesi.as_deref(), None) {
        return tolak();
    }
    let hasil = tokio::task::spawn_blocking(move || -> Result<Vec<Value>, String> {
        let c = koneksi()?;
        let mut st = c
            .prepare(
                "SELECT g.id, g.name, g.color, COUNT(m.student_id) FROM groups g \
                 LEFT JOIN group_members m ON m.group_id = g.id \
                 GROUP BY g.id ORDER BY g.sort_order, g.name COLLATE NOCASE",
            )
            .map_err(|e| e.to_string())?;
        let baris = st
            .query_map([], |r| {
                Ok(json!({
                    "id": r.get::<_, String>(0)?,
                    "nama": r.get::<_, String>(1)?,
                    "warna": r.get::<_, Option<String>>(2)?,
                    "anggota": r.get::<_, i64>(3)?,
                }))
            })
            .map_err(|e| e.to_string())?
            .flatten()
            .collect();
        Ok(baris)
    })
    .await;
    match hasil {
        Ok(Ok(v)) => Json(v).into_response(),
        Ok(Err(e)) => (StatusCode::BAD_REQUEST, e).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}

#[derive(Deserialize)]
pub struct GabungGrup {
    pub murid: String,
    pub grup: String,
}

/// Murid bergabung ke grup yang sudah ada, keluar dari grup lamanya kalau ada.
pub async fn api_grup_gabung(State(hub): State<Arc<Hub>>, headers: HeaderMap, Json(g): Json<GabungGrup>) -> Response {
    if !sah(&hub, &headers, None) {
        return tolak();
    }
    if g.murid.is_empty() || g.grup.is_empty() {
        return (StatusCode::BAD_REQUEST, "Missing student or group.").into_response();
    }
    let hasil = tokio::task::spawn_blocking(move || -> Result<(), String> {
        let mut c = koneksi()?;
        let ada: bool = c.query_row("SELECT 1 FROM groups WHERE id = ?1", rusqlite::params![g.grup], |_| Ok(())).is_ok();
        if !ada {
            return Err("That group no longer exists.".into());
        }
        let tx = c.transaction().map_err(|e| e.to_string())?;
        tx.execute("DELETE FROM group_members WHERE student_id = ?1", rusqlite::params![g.murid]).map_err(|e| e.to_string())?;
        tx.execute(
            "INSERT OR IGNORE INTO group_members (group_id, student_id) VALUES (?1, ?2)",
            rusqlite::params![g.grup, g.murid],
        )
        .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
        Ok(())
    })
    .await;
    match hasil {
        Ok(Ok(())) => {
            kabari(&hub, "grup", Value::Null);
            StatusCode::NO_CONTENT.into_response()
        }
        Ok(Err(e)) => (StatusCode::BAD_REQUEST, e).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}

#[derive(Deserialize)]
pub struct KeluarGrup {
    pub murid: String,
}

/// Murid keluar dari grupnya, kembali sendirian di kanvas pribadinya.
pub async fn api_grup_keluar(State(hub): State<Arc<Hub>>, headers: HeaderMap, Json(g): Json<KeluarGrup>) -> Response {
    if !sah(&hub, &headers, None) {
        return tolak();
    }
    let hasil = tokio::task::spawn_blocking(move || -> Result<(), String> {
        let c = koneksi()?;
        c.execute("DELETE FROM group_members WHERE student_id = ?1", rusqlite::params![g.murid]).map_err(|e| e.to_string())?;
        Ok(())
    })
    .await;
    match hasil {
        Ok(Ok(())) => {
            kabari(&hub, "grup", Value::Null);
            StatusCode::NO_CONTENT.into_response()
        }
        Ok(Err(e)) => (StatusCode::BAD_REQUEST, e).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}

/// Daftar guru yang bisa dipilih murid saat bertanya: guru utama, lalu semua
/// akun ber-peran guru. `online` = sedang membuka editor sekarang.
pub async fn api_daftar_guru(State(hub): State<Arc<Hub>>, headers: HeaderMap) -> Response {
    if !sah(&hub, &headers, None) {
        return tolak();
    }
    let (utama_online, online): (bool, Vec<String>) = {
        let k = hub.klien.lock().unwrap_or_else(|e| e.into_inner());
        (
            k.iter().any(|x| x.peran == "editor" && x.guru.is_empty()),
            k.iter().filter(|x| x.peran == "editor" && !x.guru.is_empty()).map(|x| x.guru.clone()).collect(),
        )
    };
    let hasil = tokio::task::spawn_blocking(move || -> Result<Value, String> {
        let c = koneksi()?;
        let nama_utama: String = c
            .query_row("SELECT value FROM settings WHERE key = 'nama_guru'", [], |r| r.get::<_, Option<String>>(0))
            .ok()
            .flatten()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| "Mr. Rico".into());
        let mut daftar = vec![json!({ "id": "utama", "nama": nama_utama, "online": utama_online })];
        let mut st = c
            .prepare("SELECT id, name FROM accounts WHERE role = 'guru' AND approved = 1 ORDER BY name COLLATE NOCASE")
            .map_err(|e| e.to_string())?;
        for b in st
            .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
            .map_err(|e| e.to_string())?
            .flatten()
        {
            let on = online.contains(&b.0);
            daftar.push(json!({ "id": b.0, "nama": b.1, "online": on }));
        }
        Ok(Value::Array(daftar))
    })
    .await;
    match hasil {
        Ok(Ok(v)) => Json(v).into_response(),
        Ok(Err(e)) => (StatusCode::BAD_REQUEST, e).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}

#[derive(Deserialize)]
pub struct Panggil {
    /// Id pertanyaan yang dijawab dengan memanggil muridnya ke meja guru.
    #[serde(default)]
    pub id: String,
    /// Panggil seorang murid langsung (tanpa pertanyaan), dari kartu datanya di panel Class.
    #[serde(default)]
    pub murid: Option<String>,
}

/// Guru memanggil murid ke mejanya: HP murid berbunyi dan menampilkan nama
/// guru pemanggil; pertanyaannya ditutup (dicatat siapa yang memanggil)
/// karena dibahas langsung di meja, bukan di kanvas.
pub async fn api_panggil(State(hub): State<Arc<Hub>>, headers: HeaderMap, Json(p): Json<Panggil>) -> Response {
    if !sah(&hub, &headers, None) {
        return tolak();
    }
    if !crate::server::guru_sah(&hub, &headers, None, None) {
        return (StatusCode::UNAUTHORIZED, "Teacher sign-in required.").into_response();
    }
    let oleh = crate::server::penjawab(&hub, &headers);
    let guru_pembantu = crate::akun::guru_dari_headers(&headers, None);
    let hasil = tokio::task::spawn_blocking(move || -> Result<Value, String> {
        let c = koneksi()?;
        let nama_guru = match guru_pembantu {
            Some((_, nama)) => nama,
            None => c
                .query_row("SELECT value FROM settings WHERE key = 'nama_guru'", [], |r| r.get::<_, Option<String>>(0))
                .ok()
                .flatten()
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| "Mr. Rico".into()),
        };
        if p.id.is_empty() {
            // Panggilan langsung dari kartu murid: tidak ada pertanyaan yang ditutup.
            let id_murid = p.murid.clone().filter(|m| !m.is_empty()).ok_or_else(|| "Student not specified.".to_string())?;
            let nama: String = c
                .query_row("SELECT name FROM students WHERE id = ?1", rusqlite::params![id_murid], |r| r.get(0))
                .map_err(|_| "Student not found.".to_string())?;
            return Ok(json!({ "id": "", "murid": id_murid, "nama": nama, "guru": nama_guru, "status": "dipanggil" }));
        }
        let (murid, nama): (String, String) = c
            .query_row("SELECT student_id, name FROM questions WHERE id = ?1", rusqlite::params![p.id], |r| Ok((r.get(0)?, r.get(1)?)))
            .map_err(|_| "Question not found.".to_string())?;
        c.execute(
            "UPDATE questions SET status = 'selesai', handled_at = ?1, handled_by = COALESCE(?2, handled_by) WHERE id = ?3",
            rusqlite::params![sekarang(), oleh, p.id],
        )
        .map_err(|e| e.to_string())?;
        Ok(json!({ "id": p.id, "murid": murid, "nama": nama, "guru": nama_guru, "status": "selesai" }))
    })
    .await;
    match hasil {
        Ok(Ok(v)) => {
            let _ = hub.tx.send(json!({ "t": "panggil", "murid": v["murid"], "guru": v["guru"] }).to_string());
            // HP terkunci pun tahu: notifikasi push.
            if let Some(m) = v["murid"].as_str() {
                let guru = v["guru"].as_str().unwrap_or("the teacher").to_string();
                crate::push::kirim_latar(Some(m.to_string()), "🙋 Dipanggil ke meja guru".into(), format!("{guru} memanggilmu — datang ke mejanya ya."), "panggil".into(), "/tv?murid=1".into());
            }
            kabari(&hub, "ubah", v.clone());
            Json(v).into_response()
        }
        Ok(Err(e)) => (StatusCode::BAD_REQUEST, e).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}

#[derive(Deserialize)]
pub struct BukaPermintaan {
    pub id: String,
    /// 'gemini' = berkas ke folder Desktop + buka Gemini; 'print' = PDF ke Desktop lalu dibuka.
    pub aksi: String,
}

/// Nama berkas yang aman dari nama murid (tanpa / : dan karakter kendali).
fn nama_aman(s: &str) -> String {
    let bersih: String = s
        .chars()
        .map(|c| if c == '/' || c == ':' || c == '\\' || c.is_control() { ' ' } else { c })
        .collect();
    let bersih = bersih.split_whitespace().collect::<Vec<_>>().join(" ");
    if bersih.is_empty() { "Murid".into() } else { bersih.chars().take(40).collect() }
}

/// Jalur yang belum dipakai: "x.pdf", lalu "x (2).pdf", "x (3).pdf", ...
fn jalur_bebas(folder: &std::path::Path, dasar: &str, ext: &str) -> std::path::PathBuf {
    let mut n = 1;
    loop {
        let nama = if n == 1 { format!("{dasar}{ext}") } else { format!("{dasar} ({n}){ext}") };
        let p = folder.join(nama);
        if !p.exists() {
            return p;
        }
        n += 1;
    }
}

/// Permintaan murid di antrean: salin lampirannya ke Desktop Mac ini dan buka.
/// Latihan → folder "Nama - tanggal" (foto, PDF, keperluan.txt) dibuka di
/// Finder dan Gemini dibuka di Chrome; print → "Print - Nama - tanggal.pdf"
/// dibuka di Preview. Selalu di Mac yang menjalankan Canvas, dari mana pun
/// tombolnya ditekan.
pub async fn api_buka_permintaan(State(hub): State<Arc<Hub>>, headers: HeaderMap, Json(b): Json<BukaPermintaan>) -> Response {
    if !sah(&hub, &headers, None) {
        return tolak();
    }
    if !crate::server::guru_sah(&hub, &headers, None, None) {
        return (StatusCode::UNAUTHORIZED, "Teacher sign-in required.").into_response();
    }
    let hasil = tokio::task::spawn_blocking(move || -> Result<Value, String> {
        let c = koneksi()?;
        let (nama, teks, photos): (String, Option<String>, Option<String>) = c
            .query_row("SELECT name, text, photos FROM questions WHERE id = ?1", rusqlite::params![b.id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
            .map_err(|_| "Request not found.".to_string())?;
        let lampiran: Vec<String> = photos.as_deref().and_then(|p| serde_json::from_str(p).ok()).unwrap_or_default();
        let ada: Vec<std::path::PathBuf> = lampiran.iter().map(|n| vault::tanya_dir().join(n)).filter(|p| p.exists()).collect();
        let desktop = std::path::PathBuf::from(std::env::var("HOME").map_err(|e| e.to_string())?).join("Desktop");
        let cap = chrono::Local::now().format("%Y-%m-%d %H.%M").to_string();
        let nama = nama_aman(&nama);
        let buka = |args: &[&str]| std::process::Command::new("open").args(args).status().map(|s| s.success()).unwrap_or(false);
        match b.aksi.as_str() {
            "print" => {
                let pdf = ada.iter().find(|p| p.extension().is_some_and(|e| e == "pdf")).ok_or("This request has no PDF to print.")?;
                let tujuan = jalur_bebas(&desktop, &format!("Print - {nama} - {cap}"), ".pdf");
                std::fs::copy(pdf, &tujuan).map_err(|e| e.to_string())?;
                buka(&[tujuan.to_string_lossy().as_ref()]);
                Ok(json!({ "berkas": tujuan.to_string_lossy() }))
            }
            "gemini" => {
                let folder = jalur_bebas(&desktop, &format!("{nama} - {cap}"), "");
                std::fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
                let (mut f, mut d) = (0, 0);
                for p in &ada {
                    let ext = p.extension().and_then(|e| e.to_str()).unwrap_or("jpg").to_string();
                    let dasar = if ext == "pdf" { d += 1; format!("Dokumen {d}") } else { f += 1; format!("Foto {f:02}") };
                    std::fs::copy(p, folder.join(format!("{dasar}.{ext}"))).map_err(|e| e.to_string())?;
                }
                if let Some(t) = teks.filter(|t| !t.trim().is_empty()) {
                    let _ = std::fs::write(folder.join("Keperluan.txt"), format!("{nama}\n\n{t}\n"));
                }
                buka(&[folder.to_string_lossy().as_ref()]);
                if !buka(&["-a", "Google Chrome", "https://gemini.google.com/app"]) {
                    buka(&["https://gemini.google.com/app"]);
                }
                Ok(json!({ "folder": folder.to_string_lossy(), "berkas": ada.len() }))
            }
            _ => Err("Unknown action.".into()),
        }
    })
    .await;
    match hasil {
        Ok(Ok(v)) => Json(v).into_response(),
        Ok(Err(e)) => (StatusCode::BAD_REQUEST, e).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}

/* ── Laporan harian: nilai ulangan & jadwal les ──────────────────────── */

/// Awal semester berjalan (1 Januari atau 1 Juli, waktu lokal) dalam ms —
/// nilai dari semester sebelumnya dihapus.
fn awal_semester_ms() -> i64 {
    use chrono::{Datelike, TimeZone};
    let kini = chrono::Local::now();
    let bulan = if kini.month() <= 6 { 1 } else { 7 };
    chrono::Local
        .with_ymd_and_hms(kini.year(), bulan, 1, 0, 0, 0)
        .single()
        .map(|t| t.timestamp_millis())
        .unwrap_or(0)
}

#[derive(Deserialize)]
pub struct QueryHarian {
    pub murid: String,
    pub pin: Option<String>,
    pub sesi: Option<String>,
}

/// Murid membuka kelas: perlukah isian harian hari ini, dan jadwal les yang
/// tersimpan (ditampilkan supaya tinggal dikonfirmasi atau diubah).
pub async fn api_harian(State(hub): State<Arc<Hub>>, headers: HeaderMap, Query(q): Query<QueryHarian>) -> Response {
    if !crate::server::sah_lengkap(&hub, &headers, q.pin.as_deref(), q.sesi.as_deref(), None) {
        return tolak();
    }
    let hasil = tokio::task::spawn_blocking(move || -> Result<Value, String> {
        let c = koneksi()?;
        let (jadwal, hari): (Option<String>, Option<String>) = c
            .query_row("SELECT schedule, checkin_day FROM students WHERE id = ?1", rusqlite::params![q.murid], |r| Ok((r.get(0)?, r.get(1)?)))
            .unwrap_or((None, None));
        let jadwal: Value = jadwal.as_deref().and_then(|j| serde_json::from_str(j).ok()).unwrap_or(Value::Null);
        Ok(json!({ "perlu": hari.as_deref() != Some(hari_ini().as_str()), "jadwal": jadwal }))
    })
    .await;
    match hasil {
        Ok(Ok(v)) => Json(v).into_response(),
        Ok(Err(e)) => (StatusCode::BAD_REQUEST, e).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}

#[derive(Deserialize)]
pub struct NilaiBaru {
    #[serde(default)]
    pub mapel: String,
    #[serde(default)]
    pub ujian: String,
    pub nilai: String,
    #[serde(default)]
    pub tanggal: String,
}

#[derive(Deserialize)]
pub struct IsiHarian {
    pub murid: String,
    pub nama: String,
    #[serde(default)]
    pub nilai: Vec<NilaiBaru>,
    /// Jadwal baru, mis. {"Mon":"16:00","Wed":"16:00"}; null = tidak diubah.
    #[serde(default)]
    pub jadwal: Option<Value>,
}

/// Isian harian murid: nilai ulangan baru (boleh beberapa) dan/atau jadwal
/// les. Jadwal yang berubah dicatat bersama jadwal lamanya untuk guru.
/// Tanpa bunyi — guru membacanya sesudah mengajar.
pub async fn api_isi_harian(State(hub): State<Arc<Hub>>, headers: HeaderMap, Json(h): Json<IsiHarian>) -> Response {
    if !sah(&hub, &headers, None) {
        return tolak();
    }
    if kebanjiran(&headers) {
        return terlalu_sering();
    }
    let hasil = tokio::task::spawn_blocking(move || -> Result<Value, String> {
        let c = koneksi()?;
        let kini = sekarang();
        let nama: String = h.nama.trim().chars().take(40).collect();
        // Nilai semester lalu tidak disimpan lagi (Januari–Juni, Juli–Desember).
        let _ = c.execute("DELETE FROM score_reports WHERE created_at < ?1", rusqlite::params![awal_semester_ms()]);
        let _ = c.execute("DELETE FROM schedule_updates WHERE created_at < ?1", rusqlite::params![awal_semester_ms()]);
        let mut n_nilai = 0;
        for n in h.nilai.iter().take(10) {
            let skor = n.nilai.trim().chars().take(12).collect::<String>();
            if skor.is_empty() {
                continue;
            }
            c.execute(
                "INSERT INTO score_reports (id, student_id, name, subject, test, score, test_date, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                rusqlite::params![
                    id_baru("nil"), h.murid, nama,
                    n.mapel.trim().chars().take(40).collect::<String>(),
                    n.ujian.trim().chars().take(60).collect::<String>(),
                    skor, n.tanggal.trim().chars().take(10).collect::<String>(), kini
                ],
            )
            .map_err(|e| e.to_string())?;
            n_nilai += 1;
        }
        let mut jadwal_berubah = false;
        if let Some(j) = h.jadwal.as_ref().filter(|j| j.is_object()) {
            let baru = j.to_string();
            if baru.len() > 1000 {
                return Err("Schedule is too long.".into());
            }
            let lama: Option<String> = c
                .query_row("SELECT schedule FROM students WHERE id = ?1", rusqlite::params![h.murid], |r| r.get(0))
                .ok()
                .flatten();
            let sama = lama.as_deref().and_then(|l| serde_json::from_str::<Value>(l).ok()).as_ref() == Some(j);
            if !sama {
                c.execute("UPDATE students SET schedule = ?1 WHERE id = ?2", rusqlite::params![baru, h.murid]).map_err(|e| e.to_string())?;
                c.execute(
                    "INSERT INTO schedule_updates (id, student_id, name, schedule, previous, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                    rusqlite::params![id_baru("jdw"), h.murid, nama, baru, lama, kini],
                )
                .map_err(|e| e.to_string())?;
                jadwal_berubah = true;
            }
        }
        let _ = c.execute("UPDATE students SET checkin_day = ?1 WHERE id = ?2", rusqlite::params![hari_ini(), h.murid]);
        Ok(json!({ "nilai": n_nilai, "jadwal": jadwal_berubah }))
    })
    .await;
    match hasil {
        Ok(Ok(v)) => {
            if v["nilai"].as_i64().unwrap_or(0) > 0 || v["jadwal"] == true {
                // Hanya menyegarkan panel guru; sengaja tanpa bunyi.
                kabari(&hub, "laporan", v.clone());
            }
            Json(v).into_response()
        }
        Ok(Err(e)) => (StatusCode::BAD_REQUEST, e).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}

/// 32 karakter heks acak untuk tiket masuk Practice.
pub fn acak_tiket() -> String {
    let mut b = [0u8; 16];
    let _ = getrandom::getrandom(&mut b);
    b.iter().map(|x| format!("{x:02x}")).collect()
}
