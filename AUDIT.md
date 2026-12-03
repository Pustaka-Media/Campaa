# 🔍 Audit Menyeluruh — KinetikFlow (Pustaka-Media/Campaa)

**Tanggal audit:** 3 Desember 2026
**Branch:** `arena/34a765ca-campaa` (base `a009487`)
**Cakupan:** Sistem & arsitektur, logika backend (DAG engine, scheduler, AI), logika frontend (React), UI/UX, keamanan, kualitas kode, dependensi.

---

## 1. Metodologi & Hasil Verifikasi Objektif

| Pemeriksaan | Perintah | Hasil |
|---|---|---|
| Type-check | `npx tsc --noEmit` (TS 7.0.2) | ✅ Lulus, 0 error |
| Unit test engine | `node --import tsx --test src/utils/workflowEngine.test.ts` | ✅ 7/7 lulus |
| Build produksi | `npm run build` (Vite 8.4.1) | ✅ Lulus (dengan warning ukuran chunk — lihat U3) |
| Smoke test server | `npm run dev`, curl semua endpoint | ✅ API hidup di :3000 |
| Uji DAG + cabang kondisi | POST `/api/workflows/run` (trigger → kondisi → HTTP) | ✅ Eksekusi benar, branch `true` jalan |
| Uji scheduler 24/7 | Tunggu tick 10 detik | ✅ Workflow seed dieksekusi otomatis |
| Uji AI tanpa API key | POST `/api/agent/assemble` & `/assistant` | ✅ Degradasi anggun (fallback keyword) |
| Uji keamanan API | SSRF, unauthenticated CRUD, penanaman job | ⚠️ **Beberapa kerentanan terkonfirmasi** (lihat §4) |
| Verifikasi model AI | Web search | ✅ `gemini-4-hydrogen` adalah model valid (GA Nov 2026) |

---

## 2. Arsitektur (Ringkasan)

```
Browser (React 19 + Vite 8 + Tailwind 4)
 ├─ localStorage  → "mode lokal/offline" (sumber utama UI)
 ├─ Firebase Auth (Google popup) + Cloud Firestore (sync cloud per-user)
 └─ Express server (server.ts, 955 baris, monolith)
     ├─ In-memory store workflows + executions (DIPATIKAN SEMUA USER)
     ├─ DAG engine (eksekusi node: trigger, ai_agent, condition, transform, http_api, connector)
     ├─ Scheduler 24/7 (tick 10 dtk, interval per workflow min 10 dtk)
     ├─ Gemini (@google/genai) — perakitan workflow AI + copilot
     ├─ Proxy HTTP bebas (/api/proxy-http)
     └─ Sandbox API (orders, market-feed, crm-webhook)
```

Dua bidang data dengan model keamanan **berbeda**: Firestore punya rules kepemilikan yang baik, tetapi store in-memory di Express **tidak punya autentikasi sama sekali**.

---

## 3. Nilai Keseluruhan

| Aspek | Nilai | Catatan |
|---|---|---|
| Arsitektur & konsep | 7/10 | Ide bagus & koheren; pemisahan state lokal/cloud membingungkan |
| Logika backend (DAG engine) | 7.5/10 | Engine benar & teruji; semantik error/cabang perlu dipertegas |
| Keamanan | **3/10** | API publik tanpa auth + SSRF + job persisten — blokir deploy publik |
| Logika frontend | 6/10 | Fungsional; beberapa bug sinkronisasi & dead code |
| UI/UX | 7/10 | Rapi, konsisten i18n, a11y cukup baik; beberapa bug CSS |
| Kualitas kode & tooling | 5.5/10 | TS bersih tapi non-strict, npm install gagal, tak ada script test |

---

## 4. Temuan Keamanan (PRIORITAS TERTINGGI)

### 🔴 K1 — Seluruh API Express tanpa autentikasi & store bersama lintas user (CRITICAL)
Semua endpoint (`/api/workflows` CRUD, `/api/workflows/run`, `/api/executions`, `/api/proxy-http`) bisa diakses **siapa pun tanpa login**. Terbukti:

```
$ curl -X POST /api/workflows -d '{"id":"wf-hack-1","name":"Jahat","nodes":[]}'
{"workflow":{...}}            ← diterima tanpa auth
$ curl -X DELETE /api/workflows/wf-hack-1
{"deleted":true}              ← dihapus tanpa auth
```

Karena `workflowsStore`/`executionsStore` bersifat **global in-memory**, semua user berbagi satu data: user A bisa melihat/menimpa/menghapus workflow user B lewat API ini, dan riwayat eksekusi (berisi data bisnis seperti nama pelanggan & nominal) terbuka publik via `GET /api/executions`.

**Rekomendasi:** tambahkan autentikasi (minimal shared secret / Firebase ID token yang diverifikasi di server dengan `firebase-admin`), namespace store per-user (`Map<uid, Map<id, wf>>`), dan validasi kepemilikan sebelum CRUD/run.

### 🔴 K2 — SSRF terkonfirmasi pada `/api/proxy-http` dan node `http_api` (CRITICAL)
Server mem-fetch URL apa pun dari user, termasuk alamat internal:

```
$ curl -X POST /api/proxy-http -d '{"url":"http://169.254.169.254/latest/meta-data/"}'
{"ok":false,"status":401,...,"server":"Firecracker API","body":"No MMDS token provided..."}
```

- Endpoint metadata cloud **terjangkau** dan responsnya (termasuk pesan error) dikembalikan ke penyerang. Di cloud nyata tanpa pembatasan IMDSv2, ini membocorkan **kredensial instance**.
- Node `http_api`/`connector` dalam workflow punya jalur yang sama (`fetch(resolvedUrl)` di `executeWorkflowDag`), dan responsnya tersimpan di `steps[].output` yang bisa dibaca publik via `/api/executions` → **exfiltrasi penuh**.
- `fetch` default mengikuti **redirect** → server eksternal yang "jujur" bisa dialihkan ke alamat internal.
- Tidak ada **timeout** → endpoint yang hang menahan eksekusi selamanya.

**Rekomendasi:** blocklist/allowlist skema+host (tolak `169.254.*`, `127.*`, `10.*`, `172.16-31.*`, `192.168.*`, `localhost`, `0.0.0.0`, `::1`, dan DNS-rebinding-aware), `redirect: 'manual'`, `AbortSignal.timeout(15000)`, dan hanya izinkan URL absolut dari daftar domain yang diizinkan jika aplikasi akan publik.

### 🔴 K3 — Penanaman job 24/7 persisten oleh pihak tak dikenal (CRITICAL, teruji)
Disiplin serangan yang berhasil dijalankan tanpa auth:

1. `POST /api/workflows` dengan `active24x7: true`, `scheduleIntervalSec: 10`, node HTTP ke `http://169.254.169.254/...`.
2. Scheduler server **otomatis menjalankan** workflow itu tiap tick:
   ```
   run ditemukan: 1
   node HTTP -> error | HTTP 401: No MMDS token provided...   ← respons internal terbaca
   ```
3. `DELETE` untuk menghapus jejak.

Ini vektor **persistence + SSRF + resource abuse** sekaligus (interval minimum dipaksa 10 detik → 6 request/menit per workflow, tanpa batas jumlah workflow).

**Rekomendasi:** sama dengan K1/K2 + batasi jumlah workflow 24/7 global, rate-limit per IP, dan jangan jalankan workflow yang tidak tervalidasi skemanya.

### 🟠 K4 — Tidak ada validasi skema di `/api/workflows`, `/run`, `/agent/*` (HIGH)
Body JSON diterima mentah (`req.body as WorkflowDefinition`) dan disimpan/dieksekusi. `nodes` bisa berisi kategori asing, ID duplikat, URL jahat, payload raksasa (limit hanya 2 MB). Engine hanya `continue` untuk node tak dikenal — sisanya lolos.

**Rekomendasi:** validasi skema runtime (mis. Zod) di semua endpoint tulis: kategori node enum, panjang string, format ID `[a-zA-Z0-9_-]{1,128}` (pola `isValidId` di Firestore rules justru tidak dipakai di server).

### 🟠 K5 — Cakupan OAuth Google terlalu luas (MEDIUM)
`WORKSPACE_SCOPES` meminta `auth/drive` (akses **seluruh** Drive, bukan hanya app-created `drive.file`), `gmail.modify`, `gmail.send`, `calendar.events`, `chat.*`. Prinsip least-privilege dilanggar — cukup `drive.file` + scope per fitur yang benar-benar dipakai. Token juga **tidak dipersist** setelah refresh halaman → fitur Workspace wajib popup login ulang meski sudah sign-in Firebase.

### 🟡 K6 — Hygiene konfigurasi (LOW)
- `firebase-applet-config.json` & `oAuthClientId` ter-commit. Untuk Firebase Web ini semi-publik (keamanan harus di rules — dan rules sudah bagus), tetapi sebaiknya sadar risiko + pantau penyalahgunaan kuota.
- Tidak ada helmet/CSP/rate-limit/logging request di Express.
- `GET /api/workflows` membocorkan semua workflow ke publik (lihat K1).

**Yang sudah bagus:** `firestore.rules` menerapkan kepemilikan (`userId == auth.uid`), field whitelist (`hasOnly`), log eksekusi immutable (`update: false`), deny-all catch-all, dan `handleFirestoreError` informatif. `.gitignore` mengecualikan `.env*`. ✅

---

## 5. Temuan Logika Backend

### 🟠 L1 — Node gagal tidak menghentikan alur (MEDIUM)
Saat node AI gagal (mis. tanpa API key), node berikutnya **tetap jalan** dengan konteks basi. Terbukti di log scheduler:
```
Agen AI Klasifikasi | error  | GEMINI_API_KEY belum tersedia...
Filter Nilai Transaksi | success   ← jalan dengan input tanpa hasil AI
Notifikasi WhatsApp VIP | success  ← pesan berisi {{ai.summary}} kosong
```
Dampak: notifikasi VIP terkirim dengan data kosong; `{{ai.*}}` ter-resolve jadi string kosong (perilaku `resolveTemplateString`). Tidak ada semantik *fail-fast* / *skip downstream* / *retry per node*.

**Rekomendasi:** tambah konfigurasi per-node `onError: 'stop' | 'continue' | 'skipDownstream'` (default: skip downstream), dan validasi placeholder wajib sebelum eksekusi.

### 🟠 L2 — `node.config.model` diabaikan; hardcoded (MEDIUM)
UI (NodeInspector) menyediakan pilihan model, tetapi `server.ts` selalu memanggil `model: 'gemini-4-hydrogen'` — pilihan user hanya hiasan di `stepInput`. Samakan: gunakan `node.config.model || 'gemini-4-hydrogen'` di `generateContent`.

### 🟡 L3 — Scheduler menjalankan versi tersimpan, bukan versi editor (MEDIUM)
Agent 24/7 mengeksekusi workflow dari `workflowsStore` server. Edit di editor **belum tersimpan** tidak ikut jalan; sebaliknya `handleToggle24x7` mem-POST versi lama dari closure (`workflows.find` sebelum `setWorkflows` optimistic) → bisa **menimpa store server dengan versi basi** (hilangkan edit yang belum di-save). Perbaiki: baca state terbaru lewat updater fungsional, atau endpoint toggle yang tidak mengirim ulang seluruh workflow.

### 🟡 L4 — `evaluateCondition` sangat terbatas (MEDIUM)
- Tidak mendukung `&&`, `||`, `!`, tanda kurung.
- Operator ` contains ` butuh spasi eksak; ekspresi seperti `input.a > 5 && input.b == "x"` akan salah pecah (indexOf operator pertama menang).
- Urutan cek operator rawan salah split untuk ekspresi berantai.
Engine ini dievaluasi di server dengan input user → bukan eksekusi kode (bagus, aman dari RCE), tapi dokumentasikan batasannya di UI (placeholder NodeInspector sudah contoh sederhana — pertahankan).

### 🟡 L5 — Siklus (cycle) bisa dibuat dari UI (MEDIUM)
`validateWorkflowGraph()` (deteksi cycle, URL kosong, trigger hilang) **tidak pernah dipanggil** dari UI maupun server. `handleConnectNodes` hanya cek duplikat, bukan siklus. Saat cycle terjadi, `getTopologicalOrder` menempelkan sisa node secara urut-urutan lalu engine tetap mengeksekusi — perilaku tak terdefinisi. Panggil `validateWorkflowGraph` di `handleConnectNodes` + sebelum run, dan tampilkan error/warning di banner.

### 🟡 L6 — Riwayat eksekusi front-end basi & campuran sumber (MEDIUM)
`fetchExecutions` hanya mengisi state jika `prev.length === 0` → setelah isi pertama, polling 15 dtk **tidak pernah memperbarui** riwayat dari server. Selain itu state `executions` bisa bercampur antara store server dan Firestore (duplikat run yang sama: satu disimpan ke server, satu ke Firestore). Samakan sumber atau gabungkan dengan dedupe by `id`.

### 🔵 L7 — Detail kecil backend (LOW)
- `runId = run-${Date.now()}-${rand4}` — tabrakan mungkin (kecil), Firestore `setDoc` akan menimpa run lain.
- `void executeWorkflowDag(...)` di scheduler tanpa `.catch` — bila.reject, Node 22 default menghancurkan proses (praktiknya sulit terjadi, tapi tambahkan `void ... .catch(console.error)`).
- `executionsStore.length = 50` — run lama hilang tanpa peringatan; tidak ada paginasi.
- `id: wf-${Date.now()}` di AI assembler → dua perakitan dalam milidetik yang sama bertabrakan.
- Retry Gemini hanya cek string `503/429/UNAVAILABLE` di pesan error — rapikan dengan cek status code resmi SDK.

---

## 6. Temuan Logika Frontend

### 🟠 F1 — Desinkronisasi hapus workflow (MEDIUM)
`handleDeleteWorkflow`: jika `deleteWorkflowFromFirestore` gagal (error hanya di-log), workflow **tetap dihapus dari state lokal** → snapshot `onSnapshot` berikutnya menghidupkannya kembali. Urutkan: hapus dari Firestore dulu, baru lokal saat sukses.

### 🟡 F2 — Node baru selalu tersambung ke node terakhir (MEDIUM)
`handleAddNodeFromPalette` & `handleAddConnectorToWorkflow` menghubungkan node baru dari `nodes[nodes.length-1]`, bukan dari node yang sedang **dipilih**. Setelah beberapa kali menambah node, sambungan menjadi tidak masuk akal (node panjang menjulur). Seharusnya dari `selectedNodeId` atau tanpa sambungan otomatis.

### 🟡 F3 — `handleToggle24x7` menulis ganda (LOW)
Satu toggle memicu `POST /api/workflows` (seluruh body) **dan** `POST /api/workflows/:id/toggle-24x7` — redundan dan berisiko race (lihat L3). Cukup satu endpoint.

### 🔵 F4 — Status "running" untuk semua node (LOW)
Saat run dimulai, semua node diberi status `running` — termasuk yang akhirnya `skipped`. Kosmetik di kanvas.

### 🔵 F5 — `activeWorkflow` bisa `undefined` secara teoretis (LOW)
Banyak akses `activeWorkflow.name` tanpa guard; array tidak bisa kosong karena guard hapus, tapi rapankan dengan `if (!activeWorkflow) return ...` untuk keamanan masa depan (mis. localStorage korup di masa depan).

### 🔵 F6 — Copilot `create_workflow` menyesatkan (LOW)
Action `create_workflow` hanya membuat workflow **kosong** (`handleCreateBlankWorkflow`), padahal balasan chat mengklaim "Alur kerja baru berhasil dibuat" — tidak perakitan AI. Hubungkan ke `/api/agent/assemble` atau ubah teks.

---

## 7. Temuan UI/UX

### 🟠 U1 — Breakpoint `xs:` tidak ada di Tailwind v4 (bug visual terkonfirmasi)
`TopBar.tsx` baris 148–149 memakai `hidden xs:inline` / `xs:hidden`. Tailwind v4 hanya punya `sm md lg xl 2xl` dan tidak ada kustomisasi `xs` di `index.css` → kelas itu **tidak pernah ter-generate**. Akibat: tombol Jalankan **selalu** memakai label pendek "Jalankan" di semua lebar layar; label "Jalankan Alur"/"Menjalankan..." tak pernah tampil. Ganti ke `sm:` atau definisikan breakpoint `xs` via `@theme { --breakpoint-xs: 30rem; }`.

### 🟡 U2 — Kelas animasi tanpa plugin (LOW)
`animate-in slide-in-from-right`, `animate-in fade-in zoom-in-95` (AiAssistantDrawer & modal GoogleWorkspaceHub) berasal dari `tailwindcss-animate`/`tw-animate-css` yang **tidak terpasang** → drawer & modal muncul tanpa animasi (kelas diabaikan, tidak error). Pasang plugin atau hapus kelasnya.

### 🟡 U3 — Bundle tunggal 935 kB (gzip 273 kB) (MEDIUM untuk performa)
Semua view (GoogleWorkspaceHub 1.304 baris, katalog API, dsb.) ter-bundel satu chunk. Vite sudah memberi warning >500 kB. Gunakan `React.lazy` + `import()` per view (editor/integrations/agents/history/drive) — akan memotong initial load drastis.

### 🔵 U4 — Drag kanvas tanpa pointer capture (LOW)
`WorkflowCanvas` tidak memakai `setPointerCapture`; jika pointer dilepas di luar kontainer, state `draggingNode/panning` tertinggal dan node "menempel" mengikuti gerakan berikutnya. Tambahkan capture pada `onPointerDown`.

### 🔵 U5 — Mode gelap tidak persisten (LOW)
`darkMode` tidak disimpan ke localStorage → selalu reset tiap reload.

### 🔵 U6 — Klaim teks menyesatkan di tab Notes (LOW)
UI menyatakan catatan "disimpan secara persisten ke Cloud Firestore", padahal implementasinya `localStorage` (`kf_workspace_notes`). Selaraskan teks atau benar-benar simpan ke Firestore.

### 🔵 U7 — A11i (umumnya BAIK, beberapa catatan)
✅ `aria-label` lengkap, `role="status"` banner, `focus-visible` ring, `prefers-reduced-motion` di CSS, `aria-pressed` toggle 24/7.
❌ Drag/connect node tidak bisa via keyboard; modal konfirmasi (`pendingConfirmAction`) tanpa `role="dialog"`/focus trap/Escape; ikon chat-space bisa diklik tanpa elemen button semantik (`div onClick`).

### 🔵 U8 — Detail (LOW)
- Tidak ada favicon (404 di console) & meta theme-color.
- `<html lang="id">` sudah benar ✅.
- Google Fonts dimuat external (pertimbangkan `font-display: swap` sudah otomatis dari params, oke).

---

## 8. Kualitas Kode, Tooling & Dependensi

### 🟠 Q1 — `npm install` GAGAL untuk kontributor baru (MEDIUM)
Konflik peer dependency nyata (teruji):
```
vite@8.4.1 → peerOptional esbuild@^0.27.0 || ^0.28.0
root       → devDependencies esbuild@^0.25.0
```
Proyek ini hanya bisa terinstal dengan **bun** (ada `bun.lock`, bun toleran peer) atau `npm --legacy-peer-deps`. Perbaiki: naikkan `esbuild` devDependency ke `^0.28.0` (atau hapus sama sekali — vite sudah membawanya), dan commit `package-lock.json` bila mendukung npm.

### 🟠 Q2 — Tidak ada script `test` (MEDIUM)
Tes engine ada (`workflowEngine.test.ts`, 7 tes lulus) tapi `package.json` tidak punya script `test` → `npm test` gagal. Tambahkan:
```json
"test": "node --import tsx --test src/utils/*.test.ts"
```
Dan jalankan di CI. Cakupan tes baru di engine saja (0% untuk server/API & komponen) — pertimbangkan `supertest`-style integration test untuk endpoint.

### 🟡 Q3 — TypeScript non-strict (MEDIUM)
`tsconfig.json` **tidak** mengaktifkan `strict`, `noUnusedLocals`, `noUncheckedIndexedAccess`. Untuk proyek yang claim "enterprise", nyalakan `strict: true` bertahap (mulai dari `noImplicitAny` + `strictNullChecks`).

### 🟡 Q4 — Dead code & dependensi tak terpakai (LOW)
- `src/components/GoogleDriveSync.tsx` (393 baris) — **tidak diimpor siapa pun** (fitur duplikat dari GoogleWorkspaceHub).
- `motion` (dependensi runtime) — tidak pernah diimpor.
- `@firebase/eslint-plugin-security-rules` — tidak ada konfigurasi ESLint sama sekali.
- `validateWorkflowGraph` — diekspor & diuji, tapi tak dipakai aplikasi (lihat L5).
- `package.json` name masih `"react-example"`; script `lint` sebenarnya type-check, bukan lint.

### 🔵 Q5 — Monolith `server.ts` 955 baris (LOW)
Pisahkan: `server/routes/*` (workflows, executions, agent, proxy), `server/dagExecutor.ts`, `server/scheduler.ts`, `server/gemini.ts`. Memudahkan test & audit keamanan per-modul.

### 🔵 Q6 — Firestore rules: `isValidId` tidak dipakai & id dokumen ≠ id field (LOW)
Fungsi `isValidId` didefinisikan tapi tak dirujuk; create/update tidak mewajibkan `request.resource.data.id == workflowId` dokumen → dokumen dengan id dokumen dan field `id` berbeda bisa dibuat. Tambahkan pemeriksaan itu + pakai `isValidId(workflowId)`.

---

## 9. Hal-hal yang Sudah Bagus 👍

1. **DAG engine benar & teruji** — topological sort, deteksi siklus aman, cabang kondisi true/false berfungsi (terverifikasi runtime).
2. **Degradasi anggun tanpa API key** — fallback keyword copilot + pesan error Indonesia yang jelas; app tetap berguna tanpa Gemini.
3. **Firestore rules kuat** — kepemilikan per-user, whitelist field, log immutable, deny-all.
4. **Retry transient untuk Gemini** (503/429) dengan backoff linear.
5. **Lokalisasi konsisten** Bahasa Indonesia di seluruh UI & pesan error.
6. **A11y dasar serius** — aria-label, focus ring, reduced-motion.
7. **Modal konfirmasi** untuk operasi destruktif/permutasi Workspace — pola yang tepat.
8. **Sandbox API bawaan** sehingga workflow seed bisa diuji end-to-end tanpa layanan luar.
9. Model `gemini-4-hydrogen` valid (diverifikasi ke dokumentasi resmi).
10. Type-check & build bersih tanpa error.

---

## 10. Rencana Perbaikan Prioritas

### P0 — sebelum deploy publik (keamanan)
1. Autentikasi API Express + store per-user (K1).
2. Guard SSRF: blocklist IP internal/metadata, `redirect:'manual'`, timeout fetch (K2, K3).
3. Validasi skema body di semua endpoint tulis (K4).
4. Rate-limit + batas jumlah workflow 24/7 (K3).

### P1 — minggu ini (logika & bug nyata)
5. Perbaiki `xs:` di TopBar → `sm:` (U1).
6. Naikkan `esbuild` ke ^0.28 / tambahkan `package-lock.json` (Q1) + script `test` (Q2).
7. Semantik error node: `skipDownstream` (L1) + pakai `node.config.model` (L2).
8. Panggil `validateWorkflowGraph` saat connect & run (L5); sambungkan node baru dari node terpilih (F2).
9. Perbaiki desinkron hapus workflow (F1) & bug riwayat basi (L6).
10. Sempitkan OAuth scopes → `drive.file` dsb. (K5).

### P2 — kualitas jangka menengah
11. Code-splitting view (U3); `strict: true` bertahap (Q3).
12. Hapus dead code: GoogleDriveSync, `motion`, plugin eslint tanpa konfigurasi (Q4).
13. Refactor `server.ts` per-modul + integration tests (Q5).
14. Pointer capture drag, persist dark mode, role/focus-trap modal (U4–U7).
15. Samakan teks Notes–Firestore (U6), satu endpoint toggle (F3).

---

## Lampiran — Perubahan kecil yang sudah dilakukan saat audit
- `vite.config.ts`: menambah `server.allowedHosts: ['.e2b.app', 'localhost', '127.0.0.1']` — diperlukan agar dev server tidak menolak host preview sandbox (HTTP 403 "Blocked request"). Bukan perubahan fungsional aplikasi.
- File ini (`AUDIT.md`).

*Seluruh temuan keamanan pada §4 diverifikasi langsung terhadap server yang berjalan (bukan spekulasi statis), lalu dibersihkan setelah proof-of-concept.*