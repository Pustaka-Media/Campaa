# Audit Ulang Sistem, Logika, UI, Error & Keamanan — KinetikFlow

**Tanggal:** 3 Desember 2026  
**Branch:** `arena/35d322bc-campaa`  
**Base:** `a1025b8ed415f646fc776c7e3c38f2754a960982`  
**Metode:** review statis, type-check, unit test, build produksi, audit dependensi, dan pengujian runtime API.

> Dokumen ini adalah audit ulang independen. Klaim "SEMUA PERBAIKAN DITERAPKAN" pada `AUDIT.md` tidak lagi dapat dianggap berlaku penuh: beberapa perbaikan sebelumnya masih memiliki celah atau belum mencakup sinkronisasi frontend–backend.

---

## 1. Ringkasan Eksekutif

KinetikFlow sudah memiliki fondasi yang baik: TypeScript strict bersih, DAG bercabang berfungsi, tampilan rapi, modularisasi server lebih baik, Firestore Rules menerapkan ownership, dan guard SSRF dasar bekerja. Namun, aplikasi **belum aman dan belum konsisten untuk production multi-user**.

Masalah terbesar saat ini bukan lagi CSS atau type error, melainkan **kebenaran state dan siklus hidup workflow**:

1. Workflow seed yang `active24x7: true` otomatis dijalankan untuk setiap sesi, bahkan tanpa persetujuan pengguna.
2. Scheduler, localStorage, Firestore, dan state editor tidak memiliki satu sumber kebenaran.
3. Menghapus workflow dari UI tidak menghentikan workflow tersebut di server.
4. Kuota workflow dan kuota agen 24/7 masih dapat dilewati.
5. Scope API masih berupa bearer token browser, belum terikat ke identitas Firebase.

### Penilaian ringkas

| Aspek | Nilai | Catatan |
|---|---:|---|
| Build & tooling | 8/10 | Test, strict type-check, dan build lulus |
| UI visual | 7/10 | Konsisten dan responsif; masih ada masalah state/a11y |
| Engine DAG | 6/10 | Cabang dasar baik; join setelah failure dan validasi server bermasalah |
| Keamanan | 5/10 | Auth scope dan SSRF dasar membaik; isolasi akun dan abuse control belum tuntas |
| Konsistensi data | 3.5/10 | localStorage, Firestore, dan Express dapat saling bertentangan |
| Kesiapan production | **4/10** | Layak demo/internal; belum layak untuk beban dan akun nyata |

---

## 2. Verifikasi Objektif

| Pemeriksaan | Hasil |
|---|---|
| `npm test` | ✅ 7/7 lulus |
| `npm run lint` (`tsc --noEmit`, strict) | ✅ 0 error |
| `npm run build` | ✅ Sukses |
| Ukuran bundle utama | ⚠️ 883,32 kB, gzip 266,20 kB; warning chunk >500 kB |
| `npm audit --omit=dev` | ⚠️ 4 high: `firebase` → `@firebase/firestore` → `@grpc/grpc-js` |
| Runtime Node saat audit | ⚠️ Node 22.22.3; beberapa paket Firebase 13.4 meminta Node >=24.12 |
| SSRF dasar | ✅ Metadata IP, loopback, `file:`, dan path internal ditolak |
| API tanpa scope | ✅ 401 |
| Header keamanan dasar | ✅ `nosniff`, `Referrer-Policy`, `Permissions-Policy` |

### Bukti runtime temuan baru

| Skenario | Hasil aktual |
|---|---|
| Membuat 14 sesi melalui `POST /api/session` | `active24x7Count` menjadi **14**, melewati batas global 12 |
| POST workflow dengan edge `a → b` dan `b → a` | Diterima **200**; manual run menghasilkan `success` |
| Isi scope sampai 50 workflow, lalu POST workflow baru | Ditolak **409** |
| Pada kondisi yang sama, buat workflow baru melalui `PUT /api/workflows/:id` | Diterima **200**; jumlah menjadi **51** |
| Toggle 24/7 dengan body berisi versi editor | Respons dan store tetap memakai nama/node **versi server lama** |
| Dua parent menuju satu join: satu parent gagal, satu sukses | Node join tetap **`success`**, padahal merupakan turunan node gagal |
| Interpolasi `{{input.amount}}` pada konteks AI saat ini | Menghasilkan string kosong (`''`) |

---

## 3. Temuan Kritis

### K-01 — Workflow seed aktif otomatis dan menembus kuota global scheduler

**Lokasi:** `server/store.ts:25-37`, `server/store.ts:121-145`, `src/data/seedWorkflows.ts:157`.

Setiap scope baru mendapat salinan `SEED_WORKFLOWS`, dan workflow pertama memiliki `active24x7: true`. Scheduler menganggapnya sebagai agen produksi dan menjalankannya setiap 45 detik. Tidak ada persetujuan pengguna, pemeriksaan kuota saat seeding, atau jitter.

Dampak:

- Job berjalan walaupun pengguna tidak pernah mengaktifkan 24/7.
- Jika `GEMINI_API_KEY` tersedia, setiap sesi dapat memicu pemakaian Gemini secara berkala dan menambah biaya.
- Kuota `MAX_ACTIVE_24X7_GLOBAL = 12` tidak berlaku untuk seed.
- Setelah 12 sesi, pengguna sah dapat ditolak mengaktifkan workflow karena kapasitas dianggap penuh.
- Tick serentak tanpa jitter berpotensi造成 lonjakan beban.

**Perbaikan:** seed harus `active24x7: false`; scheduler hanya menjalankan workflow yang secara eksplisit diaktifkan. Terapkan kuota pada semua jalur termasuk seed, tambahkan jitter, dan hentikan job ketika workflow dihapus/nonaktif.

---

## 4. Temuan Tinggi

### T-01 — Scope API tidak terikat ke akun; logout tidak membersihkan data

**Lokasi:** `src/lib/api.ts:13-39`, `src/App.tsx:714-729`.

`X-KF-Scope` adalah bearer token acak di `localStorage`, bukan identitas pengguna. Token yang sama tetap dipakai setelah logout/login akun Google lain. State `workflows`, `executions`, dan `latestRun` juga tidak direset saat logout.

Pada browser bersama, pengguna B dapat mewarisi scope dan melihat riwayat/workflow server pengguna A. Workflow Firestore B juga dapat ditulis ke scope server A. Ini merupakan kebocoran lintas akun, meskipun Firestore Rules sendiri benar.

**Perbaikan:** verifikasi Firebase ID token di server, turunkan scope dari `uid`, rotasi scope saat auth berubah, hapus token dan state saat logout, serta jangan menyimpan data akun cloud ke penyimpanan lokal bersama tanpa namespace per `uid`.

### T-02 — Hapus workflow di UI tidak menghentikan scheduler server

**Lokasi:** `src/App.tsx:526-559`; endpoint server tersedia di `server.ts:182-186`.

`handleDeleteWorkflow` hanya menghapus dari Firestore dan state lokal. Tidak ada panggilan `DELETE /api/workflows/:id`. Workflow aktif yang sudah dihapus masih berada di `scope.workflows` dan tetap dieksekusi scheduler, termasuk mengirim HTTP/Gemini, sampai scope hilang atau server restart.

**Perbaikan:** jadikan penghapusan sebagai operasi lintas-store yang eksplisit: nonaktifkan scheduler dan hapus di server, hapus Firestore, baru bersihkan lokal. Jika salah satu gagal, tampilkan status parsial dan sediakan retry/rekonsiliasi; jangan tampilkan "berhasil dihapus" sebelum job berhenti.

### T-03 — Kuota workflow dapat dilewati melalui PUT

**Lokasi:** `server.ts:162-180`.

`POST /api/workflows` memeriksa batas 50, tetapi `PUT /api/workflows/:id` dapat membuat ID baru tanpa memeriksa apakah workflow sudah ada dan tanpa menghitung kuota. Terbukti: POST ke-51 ditolak, PUT ID baru diterima.

**Perbaikan:** lakukan pemeriksaan kuota pada setiap operasi create/upsert, termasuk PUT, toggle-upsert, run-upsert, AI assembler, dan import. Pisahkan handler `create` dan `update` bila memungkinkan.

### T-04 — Scope dan seluruh datanya tidak pernah kedaluwarsa

**Lokasi:** `server/store.ts:23-38`, `server/security.ts` (`ScopeStore`, token issuance).

`scopes` adalah `Map` tanpa TTL, batas jumlah, eviction, atau penghapusan saat logout. Setiap sesi membawa workflow dan execution demo. Ini adalah memory leak operasional dan vektor DoS; penyerang cukup membuat sesi terus-menerus dari banyak alamat/client.

**Perbaikan:** TTL idle + maksimum scope global, eviction LRU, pembersihan workflow/execution, batas session per identitas/IP, dan penyimpanan persisten bila memang dibutuhkan. Jangan seed data demo sebelum sesi benar-benar digunakan.

### T-05 — Toggle 24/7 mengabaikan versi editor untuk workflow yang sudah ada

**Lokasi:** `server.ts:193-210`, `src/App.tsx:603-609`.

Frontend mengirim `workflow: target`, tetapi server hanya memakai body tersebut jika ID belum ada. Jika ID sudah ada, node/name dari editor tidak diperbarui. Akibatnya scheduler dapat menjalankan definisi lama.

Bukti runtime: server menyimpan `Versi Server` / node `t`; body berisi `Versi Editor` / `Node Editor`; respons toggle tetap `Versi Server` / `t`.

**Perbaikan:** upsert harus memperbarui field definisi untuk ID yang sama, sambil mempertahankan `active24x7` dari store sampai guard kuota selesai. Lebih baik lagi, buat draft dan versi terpublikasi secara eksplisit agar "Run" tidak diam-diam mengubah workflow scheduler.

### T-06 — Validasi graf tidak diterapkan di server; siklus diterima dan dijalankan

**Lokasi:** `server/validate.ts`, `server/dag.ts:61`, `src/App.tsx:631`.

`validateWorkflowGraph()` hanya dipanggil di browser sebelum manual run. API, scheduler, dan import tidak dilindungi. Server menerima graph siklik; `getTopologicalOrder()` mengisi sisa node secara linear dan engine tetap mengeksekusi tanpa error.

**Perbaikan:** tolak cycle di validasi server untuk semua create/update/run/toggle/AI output. Untuk scheduler, pertahankan invariant bahwa hanya graph valid yang dapat aktif.

### T-07 — Output AI Assembler tidak melewati skema yang sama

**Lokasi:** `server/assembler.ts:107-195`, `server.ts:332-340`, `server.ts:467-480`.

Output Gemini disimpan langsung. ID dapat duplikat/mengandung karakter terlarang, nama/deskripsi dapat melewati batas, jumlah node tidak dibatasi, method/interval dapat tidak valid, dan edge dapat membentuk cycle. Workflow tersebut mungkin tampil di UI tetapi ditolak kemudian oleh endpoint run/save.

**Perbaikan:** normalisasi ID, batasi jumlah node/edge, lalu panggil validator yang sama sebelum menyimpan. Jika tidak valid, minta AI memperbaiki atau kembalikan error tanpa menyimpan.

### T-08 — Semantik "skip downstream" tidak berlaku untuk join multi-parent

**Lokasi:** `server/dag.ts:79-111`.

Node dengan beberapa edge masuk dieksekusi selama **satu** parent masih aktif. Jika parent lain gagal, join dan turunannya tetap berjalan. Ini bertentangan dengan klaim bahwa seluruh turunan node gagal akan di-skip dan dapat mengirim notifikasi memakai konteks parsial/basi.

Bukti runtime: `ai` gagal, `ok` sukses, dan node `join` yang memiliki parent `ai` + `ok` tetap `success`.

**Perbaikan:** definisikan semantik join secara eksplisit. Untuk kebijakan "semua parent wajib sehat", batalkan node jika ada parent gagal/skipped; untuk branch alternatif, gunakan node merge khusus. Tambahkan propagasi kegagalan leluhur, bukan hanya parent langsung.

### T-09 — Login cloud menimpa pekerjaan lokal tanpa merge

**Lokasi:** `src/App.tsx:208-230`.

Saat snapshot Firestore berisi data, `setWorkflows(cloudWorkflows)` langsung mengganti state. Saat cloud kosong, aplikasi menulis seed dan snapshot berikutnya juga mengganti state. Workflow tamu yang dibuat sebelum login tidak diunggah atau digabung dan dapat hilang dari tampilan/localStorage.

**Perbaikan:** tampilkan dialog migrasi/merge, union berdasarkan ID dengan resolusi konflik `updatedAt`, dan jangan pernah mengganti state lokal sebelum pekerjaan lokal diamankan.

### T-10 — Fitur yang tampil sebagai fungsional belum benar-benar terimplementasi

1. **Webhook:** tidak ada route ingress webhook berbasis `webhookPath`; hanya manual run dan scheduler. `triggerType/webhookPath` tidak menciptakan endpoint webhook.
2. **Autentikasi HTTP:** `authType` dan `authHeaderName` tidak dipakai di `server/dag.ts`; tidak ada field token/secret. Pilihan Bearer/API Key tidak menambahkan header apa pun.
3. **Jadwal:** `scheduleIntervalSec` tidak dapat diedit dari UI, sedangkan `intervalSeconds` pada node trigger tidak dipakai scheduler.

Ini menyebabkan kegagalan integrasi nyata, terutama untuk konektor WhatsApp, Gmail, Sheets, dan API eksternal lain.

**Perbaikan:** implementasikan fitur end-to-end atau sembunyikan/beri label "konfigurasi saja/belum aktif". Jangan tampilkan status sukses untuk konfigurasi yang tidak dipakai engine.

---

## 5. Temuan Sedang

### S-01 — Interpolasi nested path rusak khusus di node AI

**Lokasi:** `server/dag.ts:132-137`.

Konteks `input` dan `lastOutput` diubah menjadi string JSON sebelum `resolveTemplateString`. Akibatnya `{{input.amount}}` menjadi kosong, walaupun `{{input}}` tampak benar. `resolveTemplateString` sebenarnya sudah otomatis men-stringify object.

Bukti runtime: konteks normal menghasilkan `6250000 / CV Karya`; konteks versi AI menghasilkan ` / `.

**Perbaikan:** interpolasi dengan object context asli; jangan pre-stringify `input`/`lastOutput`.

### S-02 — Import Drive dan localStorage tidak memiliki validasi skema

**Lokasi:** `src/components/GoogleWorkspaceHub.tsx:284-292`, `src/App.tsx:111-121`, `src/components/GoogleWorkspaceHub.tsx:137-145`.

Import hanya memeriksa keberadaan properti `nodes` dan `edges`. File malformed dapat menyebabkan `activeWorkflow.nodes.find is not a function`, kategori tak dikenal, atau render error. JSON localStorage juga langsung dipercaya. Tidak ada React Error Boundary, sehingga satu data rusak dapat mengosongkan seluruh aplikasi.

**Perbaikan:** gunakan schema validator bersama untuk import/localStorage/Firestore, normalisasi data, dan pasang Error Boundary dengan tombol reset data.

### S-03 — Sinkronisasi Firestore dan error handling masih rapuh

- Banyak `void saveWorkflowToFirestore(...)` dan `void saveExecutionToFirestore(...)` tanpa `catch` (`src/App.tsx:522, 671, 739, 1181`). Kegagalan menjadi unhandled rejection.
- Toggle dapat berhasil di server lalu gagal di Firestore; UI rollback, tetapi server tetap aktif.
- `handleSignOut` tidak membersihkan data dan `syncStatus` tidak selalu mencerminkan kegagalan.
- Snapshot Firestore dapat menimpa edit lokal yang belum disimpan tanpa conflict resolution.

**Perbaikan:** await semua operasi penting, tangani error per operasi, gunakan rollback terkompensasi, dan tambahkan strategi konflik.

### S-04 — Beberapa integrasi Google memiliki bug perilaku

- `createGoogleDoc()` tidak memeriksa `response.ok` pada `batchUpdate`; UI dapat menyatakan dokumen berisi konten padahal hanya judul yang terbuat (`src/lib/firebase.ts:384-405`).
- Nilai awal `datetime-local` dibuat dengan `toISOString()` sehingga dikonversi ke UTC lalu diperlakukan sebagai waktu lokal (`GoogleWorkspaceHub.tsx:111-115`). Ini dapat menggeser jadwal beberapa jam.
- `fetchDriveFiles()` menelan error/401 dan dapat menampilkan "belum ada file" ketika token kedaluwarsa (`GoogleWorkspaceHub.tsx:204-219`).
- Token akses hanya di memori; indikator "Workspace Terhubung" hanya berdasarkan token non-null, bukan validitas token.
- Scope Workspace diminta saat login umum, bukan incremental saat fitur dipakai. Pengguna yang hanya ingin Firestore tetap melihat consent Gmail/Chat/Docs/Calendar/Drive.

### S-05 — Teks UI masih menyesatkan

- Badge `Cloud Firestore Aktif` tampil bahkan saat pengguna belum login (`GoogleWorkspaceHub.tsx:607-609`).
- Pesan simpan catatan masih menyebut "Cloud Firestore/lokal" (`GoogleWorkspaceHub.tsx:585`), padahal hanya localStorage.
- Panel informasi masih menyatakan catatan otomatis dialihkan ke Cloud Firestore (`GoogleWorkspaceHub.tsx:1280`).
- Placeholder catatan menganjurkan menulis "kredensial sandbox" di localStorage; ini berisiko dan sebaiknya diganti dengan peringatan jangan menyimpan secret.

### S-06 — Rate limiting dan hardening production belum lengkap

- `app.set('trust proxy', ...)` tidak dikonfigurasi. Di Cloud Run/reverse proxy, `req.ip` dapat menjadi alamat proxy yang sama untuk banyak pengguna sehingga rate limit global/10 sesi per menit menjadi terlalu ketat; konfigurasi proxy yang salah juga dapat memungkinkan spoofing IP.
- `readBodyCapped()` memanggil `resp.text()` terlebih dahulu baru memotong string. Ini tidak membatasi memori/bandwidth saat respons jahat sangat besar.
- Validasi DNS lalu fetch melakukan resolusi ulang; DNS rebinding/TOCTOU masih menjadi risiko residual. Idealnya koneksi dipin ke alamat yang sudah divalidasi.
- CSP, HSTS, dan frame-ancestors belum dipasang. Ini mungkin disengaja untuk preview, tetapi harus diselesaikan saat deployment production karena token berada di localStorage.
- Method proxy tidak memiliki allowlist seperti validator workflow.

### S-07 — Dependensi memiliki temuan high dan mismatch runtime

`npm audit --omit=dev` menemukan 4 high melalui `@grpc/grpc-js` (`GHSA-m9gg-hp2v-232j` dan `GHSA-f596-whhp-79r4`). Jangan langsung downgrade Firebase ke versi yang disarankan npm tanpa pengujian. Evaluasi override `@grpc/grpc-js` ke versi patched yang kompatibel dan jalankan regression test Firestore.

Selain itu, Firebase 13.4 menarik paket dengan engine Node >=24.12 sedangkan audit berjalan pada Node 22.22.3. Tambahkan `engines`, gunakan Node 24 di CI/production, atau pin versi Firebase yang kompatibel.

### S-08 — Error API belum seragam

Body JSON malformed, payload >2 MB, dan route API tidak dikenal dapat jatuh ke respons HTML Express/SPA. Klien `apiJson` hanya bisa memberi pesan generik. Tambahkan JSON error middleware untuk `/api/*`, handler 404 API, dan jangan biarkan wildcard production menyembunyikan endpoint API yang salah.

---

## 6. Temuan UI/UX dan Low Priority

| ID | Temuan | Lokasi / saran |
|---|---|---|
| U-01 | Quick Test konektor memakai default `GET`, sedangkan engine konektor selalu `POST`; body test juga tidak sama dengan `messageTemplate` | `NodeInspector.tsx:58-76`; samakan payload test dengan executor |
| U-02 | Port koneksi tidak memakai pointer capture; release di luar kanvas dapat meninggalkan garis koneksi | `WorkflowCanvas.tsx:503-565`; capture pointer dan sediakan cancel via Escape |
| U-03 | Tombol hapus workflow hanya muncul saat hover; sulit ditemukan pada touch device dan keyboard | `App.tsx:899-910`; selalu tampilkan pada mobile atau sediakan menu aksi |
| U-04 | Canvas drag/connect belum operable via keyboard; drawer copilot dan inspector mobile belum memiliki focus trap penuh | Tambahkan alternatif daftar koneksi, focus trap, dan restore focus |
| U-05 | Bundle utama masih 883 kB dan memicu warning Vite | Pisahkan Firebase/Auth dari initial path atau lazy-load sinkronisasi cloud |
| U-06 | Subtitle method HTTP tidak diperbarui saat dropdown method berubah | `NodeInspector.tsx:229-250`; update subtitle bersama method |
| U-07 | `scheduleIntervalSec` toggle hanya memeriksa `>=10`, tanpa batas atas | `server.ts:236-239`; gunakan rentang 10–86400 seperti validator |
| U-08 | `triggerType: manual` ditampilkan sebagai "Jadwal Berkala" | `Agents24x7View.tsx:72`; buat label tiga cabang |
| U-09 | `serviceName` "Google Workspace" tidak tersedia di opsi select inspector | `NodeInspector.tsx:419-437`; tambahkan opsi atau gunakan input bebas |
| U-10 | State kosong/korup menampilkan "Memuat studio…" tanpa recovery | Tambahkan validasi awal, tombol reset, dan empty state yang dapat membuat workflow |

---

## 7. Hal yang Sudah Baik

1. Type-check strict, unit test, dan production build bersih.
2. Engine topological sort dan cabang true/false dasar bekerja.
3. Guard SSRF menolak metadata IP, loopback, skema non-HTTP, dan path internal non-sandbox pada pengujian runtime.
4. Endpoint data tanpa scope mengembalikan 401.
5. Firestore Rules sudah menerapkan ownership, whitelist field, ID dokumen yang cocok, dan log immutable.
6. Modularisasi `server/{security,validate,store,dag,assembler,gemini}.ts` jauh lebih mudah diaudit.
7. Tidak ditemukan sink berbahaya seperti `dangerouslySetInnerHTML`, `eval`, atau `new Function` pada source frontend.
8. UI memiliki dark mode persisten, reduced-motion, lazy loading view, label aksesibel, dan responsivitas yang umumnya baik.
9. Validasi payload workflow standar cukup ketat: ID, kategori, method, field config, duplikasi ID, dan referensi edge.
10. Ada rate limit, timeout fetch, batas redirect, kuota per scope, dan anti-overlap scheduler—meski masih ada jalur bypass yang dibahas di atas.

---

## 8. Urutan Perbaikan yang Disarankan

### P0 — sebelum dipakai pengguna nyata

1. Ubah seed menjadi nonaktif dan hentikan semua job yang tidak di-opt-in.
2. Ikat scope ke identitas Firebase (`uid`) dan bersihkan state/token saat logout.
3. Perbaiki delete agar menonaktifkan dan menghapus workflow server.
4. Tutup bypass kuota PUT/upsert serta tambahkan TTL dan batas global scope.
5. Terapkan validasi cycle di server dan pada output AI Assembler.

### P1 — konsistensi dan kebenaran eksekusi

6. Satukan sumber kebenaran workflow; tentukan peran draft, server aktif, dan Firestore.
7. Perbaiki toggle agar memakai versi editor terbaru dan rollback lintas-store.
8. Perbaiki semantik join/failure serta tambahkan integration test DAG.
9. Perbaiki interpolasi nested path pada node AI.
10. Implementasikan atau nonaktifkan klaim webhook dan autentikasi HTTP.
11. Tambahkan schema validation untuk import/localStorage dan Error Boundary.

### P2 — kualitas production

12. Audit dan patch dependensi Firebase/gRPC; samakan versi Node.
13. Konfigurasi trusted proxy, streaming body cap, CSP/HSTS production, dan JSON API errors.
14. Perbaiki bug Google Workspace, teks Firestore yang keliru, dan quick test connector.
15. Tambahkan integration test API/scheduler serta E2E untuk login, logout, delete, toggle, dan import.
16. Kecilkan initial bundle dan lengkapi aksesibilitas keyboard/focus management.

---

## 9. Cakupan Test yang Sebaiknya Ditambahkan

Minimal test berikut perlu masuk CI:

- Seed scope tidak menghasilkan job aktif.
- 13 sesi tidak dapat melewati kuota global 12.
- POST/PUT/toggle/run/AI import semuanya menegakkan kuota yang sama.
- Workflow siklik ditolak oleh semua endpoint tulis dan run.
- Toggle memakai versi editor terbaru.
- Delete workflow menghentikan scheduler dan menolak eksekusi berikutnya.
- Dua parent dengan satu kegagalan tidak menjalankan join di bawah kebijakan fail-fast.
- `{{input.amount}}` dan `{{lastOutput.data.id}}` bekerja pada node AI.
- Scope akun A tidak dapat dibaca setelah login akun B pada browser yang sama.
- File Drive/localStorage malformed tidak menjatuhkan aplikasi.
- `scheduleIntervalSec` menolak nilai di luar 10–86400.
- Body respons besar dipotong secara streaming, bukan setelah diunduh penuh.

---

## 10. Kesimpulan

Proyek ini sudah jauh lebih baik daripada monolit awal dan layak sebagai **demo visual workflow AI**. Namun, klaim remediasi menyeluruh pada audit sebelumnya belum menutup beberapa jalur penting. Prioritas utama bukan menambah fitur baru, melainkan memastikan bahwa **job yang berjalan benar-benar diinginkan pengguna, memakai versi workflow yang benar, terisolasi per akun, dan berhenti saat dihapus**.

Setelah P0 dan P1 selesai, barulah aplikasi masuk akal untuk diuji sebagai layanan production terbatas dengan monitoring, persistence, dan identitas pengguna yang benar.
