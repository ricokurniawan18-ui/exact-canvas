//! Migrasi SQLite. Dijalankan tauri-plugin-sql saat koneksi pertama dibuka.
//! Sumber kebenaran sketsa tetap berkas JSON di vault/canvas — tabel di sini
//! hanya indeks (judul & waktu ubah) plus setelan aplikasi.
//!
//! JANGAN mengubah SQL migrasi yang sudah pernah diterapkan: sqlx menyimpan
//! checksum-nya. Tambahkan migrasi baru dengan versi berikutnya.

use tauri_plugin_sql::{Migration, MigrationKind};

pub fn migrations() -> Vec<Migration> {
    vec![
        Migration {
            version: 1,
            description: "skema awal",
            kind: MigrationKind::Up,
            sql: SKEMA_AWAL,
        },
        Migration {
            version: 2,
            description: "kelas langsung: murid, grup, pertanyaan",
            kind: MigrationKind::Up,
            sql: SKEMA_KELAS,
        },
        Migration {
            version: 3,
            description: "kanvas khusus tiap murid",
            kind: MigrationKind::Up,
            sql: "ALTER TABLE students ADD COLUMN sketch_id TEXT;",
        },
        Migration {
            version: 4,
            description: "kanvas bersama tiap grup",
            kind: MigrationKind::Up,
            sql: "ALTER TABLE groups ADD COLUMN sketch_id TEXT;",
        },
        Migration {
            version: 5,
            description: "anti-spam: murid dibisukan sementara",
            kind: MigrationKind::Up,
            sql: "ALTER TABLE students ADD COLUMN muted_until INTEGER;",
        },
        Migration {
            version: 6,
            description: "akun murid & sesi login",
            kind: MigrationKind::Up,
            sql: SKEMA_AKUN,
        },
        Migration {
            version: 7,
            description: "izin murid mencoret kanvasnya sendiri",
            kind: MigrationKind::Up,
            sql: "ALTER TABLE students ADD COLUMN can_draw INTEGER NOT NULL DEFAULT 0;",
        },
        Migration {
            version: 8,
            description: "akun perlu persetujuan guru; grup permanen (jadwal, kanvas per hari)",
            kind: MigrationKind::Up,
            sql: "ALTER TABLE accounts ADD COLUMN approved INTEGER NOT NULL DEFAULT 0;
                  ALTER TABLE groups ADD COLUMN schedule TEXT;
                  ALTER TABLE groups ADD COLUMN sketch_day TEXT;",
        },
        Migration {
            version: 9,
            description: "riwayat kanvas grup: tiap kanvas harian dicap grupnya",
            kind: MigrationKind::Up,
            sql: "ALTER TABLE canvases ADD COLUMN group_id TEXT;
                  CREATE INDEX IF NOT EXISTS idx_canvases_grup ON canvases(group_id);",
        },
        Migration {
            version: 10,
            description: "pertanyaan boleh bawa beberapa foto sekaligus",
            kind: MigrationKind::Up,
            sql: "ALTER TABLE questions ADD COLUMN photos TEXT;",
        },
        Migration {
            version: 11,
            description: "kanvas pribadi murid per hari, seperti kanvas grup",
            kind: MigrationKind::Up,
            sql: "ALTER TABLE students ADD COLUMN sketch_day TEXT;",
        },
        Migration {
            version: 12,
            description: "riwayat kanvas pribadi murid: tiap kanvas harian dicap muridnya (grup sudah punya group_id sejak migrasi 9, tapi tidak pernah benar-benar ditulis — diperbaiki bersamaan)",
            kind: MigrationKind::Up,
            sql: "ALTER TABLE canvases ADD COLUMN student_id TEXT;
                  CREATE INDEX IF NOT EXISTS idx_canvases_murid ON canvases(student_id);",
        },
        Migration {
            version: 13,
            description: "guru pembantu: peran akun, tujuan & penjawab pertanyaan",
            kind: MigrationKind::Up,
            sql: "ALTER TABLE accounts ADD COLUMN role TEXT;
                  ALTER TABLE questions ADD COLUMN for_teacher TEXT;
                  ALTER TABLE questions ADD COLUMN handled_by TEXT;",
        },
        Migration {
            version: 14,
            description: "permintaan murid di antrean yang sama: latihan soal / print",
            kind: MigrationKind::Up,
            sql: "ALTER TABLE questions ADD COLUMN kind TEXT;",
        },
        Migration {
            version: 15,
            description: "laporan harian murid: nilai ulangan (per semester) dan jadwal les",
            kind: MigrationKind::Up,
            sql: "CREATE TABLE IF NOT EXISTS score_reports (
                    id TEXT PRIMARY KEY, student_id TEXT NOT NULL, name TEXT NOT NULL,
                    subject TEXT, test TEXT, score TEXT NOT NULL, test_date TEXT,
                    created_at INTEGER NOT NULL, read_at INTEGER);
                  CREATE INDEX IF NOT EXISTS idx_score_reports ON score_reports(created_at);
                  CREATE TABLE IF NOT EXISTS schedule_updates (
                    id TEXT PRIMARY KEY, student_id TEXT NOT NULL, name TEXT NOT NULL,
                    schedule TEXT NOT NULL, previous TEXT,
                    created_at INTEGER NOT NULL, read_at INTEGER);
                  CREATE INDEX IF NOT EXISTS idx_schedule_updates ON schedule_updates(created_at);
                  ALTER TABLE students ADD COLUMN schedule TEXT;
                  ALTER TABLE students ADD COLUMN checkin_day TEXT;",
        },
        Migration {
            version: 16,
            description: "kanvas tujuan pertanyaan: pribadi atau grup, sesuai yang sedang dilihat murid",
            kind: MigrationKind::Up,
            sql: "ALTER TABLE questions ADD COLUMN target_canvas TEXT;",
        },
        Migration {
            version: 17,
            description: "notifikasi web push: langganan per perangkat dan catatan kiriman (anti-dobel)",
            kind: MigrationKind::Up,
            sql: "CREATE TABLE IF NOT EXISTS push_subscriptions (
                    endpoint TEXT PRIMARY KEY,
                    student_id TEXT,
                    role TEXT NOT NULL DEFAULT 'murid',
                    p256dh TEXT NOT NULL,
                    auth TEXT NOT NULL,
                    created_at INTEGER NOT NULL
                  );
                  CREATE INDEX IF NOT EXISTS idx_push_murid ON push_subscriptions(student_id);
                  CREATE TABLE IF NOT EXISTS push_sent (key TEXT PRIMARY KEY, sent_at INTEGER NOT NULL);",
        },
        Migration {
            version: 18,
            description: "agenda (ulangan/tugas bertanggal, dari murid atau guru) dan catatan murid–guru",
            kind: MigrationKind::Up,
            sql: "CREATE TABLE IF NOT EXISTS agenda (
                    id TEXT PRIMARY KEY,
                    student_id TEXT,
                    group_id TEXT,
                    date TEXT NOT NULL,
                    kind TEXT NOT NULL,
                    subject TEXT,
                    text TEXT,
                    created_by TEXT NOT NULL,
                    author_name TEXT,
                    created_at INTEGER NOT NULL
                  );
                  CREATE INDEX IF NOT EXISTS idx_agenda_tanggal ON agenda(date);
                  CREATE INDEX IF NOT EXISTS idx_agenda_murid ON agenda(student_id);
                  CREATE TABLE IF NOT EXISTS notes (
                    id TEXT PRIMARY KEY,
                    student_id TEXT NOT NULL,
                    author TEXT NOT NULL,
                    author_name TEXT,
                    text TEXT NOT NULL,
                    created_at INTEGER NOT NULL
                  );
                  CREATE INDEX IF NOT EXISTS idx_notes_murid ON notes(student_id, created_at);",
        },
        Migration {
            version: 19,
            description: "proctor per murid: diawasi atau bebas; kunci kanvas & kunci ujian Practice",
            kind: MigrationKind::Up,
            sql: "ALTER TABLE students ADD COLUMN proctored INTEGER NOT NULL DEFAULT 0;
                  ALTER TABLE students ADD COLUMN lock_canvas INTEGER;
                  ALTER TABLE students ADD COLUMN lock_practice INTEGER;",
        },
        Migration {
            version: 20,
            description: "kalkulator di layar murid, dinyalakan guru per murid",
            kind: MigrationKind::Up,
            sql: "ALTER TABLE students ADD COLUMN calculator INTEGER NOT NULL DEFAULT 0;",
        },
    ]
}

/// Akun murid: nomor HP sebagai nama pengguna, sandi disimpan sebagai hash
/// PBKDF2 bergaram. Sesi adalah token acak yang dipegang browser; satu akun
/// boleh punya beberapa sesi (HP dan laptop).
const SKEMA_AKUN: &str = r#"
CREATE TABLE IF NOT EXISTS accounts (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  phone      TEXT NOT NULL UNIQUE,
  pass_hash  TEXT NOT NULL,
  salt       TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token      TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  device     TEXT,
  created_at INTEGER NOT NULL,
  last_seen  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_akun ON sessions(account_id);
"#;

/// Kelas langsung: murid yang masuk lewat HP, grup buatan guru, dan antrian
/// pertanyaan. Foto pertanyaan tinggal di `vault/tanya/` dan dihapus bersama
/// barisnya setelah sehari — ini antrian, bukan arsip.
const SKEMA_KELAS: &str = r#"
CREATE TABLE IF NOT EXISTS students (
  id         TEXT PRIMARY KEY,   -- id perangkat, dibuat HP sekali lalu diingat
  name       TEXT NOT NULL,
  room       INTEGER NOT NULL DEFAULT 1,
  first_seen INTEGER NOT NULL,
  last_seen  INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS groups (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  color      TEXT,
  -- Apa yang diikuti anggota grup: NULL = ruangannya sendiri,
  -- 'ruang:2' = editor aktif di ruangan 2, 'editor:<id>' = satu editor
  -- tertentu, 'sketsa:<id>' = satu sketsa tetap (satu halaman penuh).
  target     TEXT,
  sort_order REAL
);

CREATE TABLE IF NOT EXISTS group_members (
  group_id   TEXT NOT NULL,
  student_id TEXT NOT NULL,
  PRIMARY KEY (group_id, student_id)
);

CREATE TABLE IF NOT EXISTS questions (
  id         TEXT PRIMARY KEY,
  student_id TEXT NOT NULL,
  name       TEXT NOT NULL,
  room       INTEGER NOT NULL,
  text       TEXT,
  photo      TEXT,               -- nama berkas di vault/tanya, NULL kalau tanpa foto
  status     TEXT NOT NULL,      -- 'menunggu' | 'dibahas' | 'selesai'
  created_at INTEGER NOT NULL,
  handled_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_questions_status ON questions(status, created_at);
"#;

const SKEMA_AWAL: &str = r#"
CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT
);

-- Kanvas (metadata; stroke ada di vault/canvas/*.json)
CREATE TABLE IF NOT EXISTS canvases (
  id         TEXT PRIMARY KEY,
  title      TEXT,
  updated_at INTEGER
);

INSERT OR IGNORE INTO settings (key, value) VALUES ('theme', 'kaca');
"#;
