# Audit bebas PR #86 dan pembetulan P0

**2 Disember 2026 (MYT). Personal Demo pengguna ditangguhkan. Complete Release dan Go Live NO-GO.**

Baseline ialah Draft PR #86 `b3de7680a45c299a01c9cd893bbcca8bf3b3effa`. Laporan ini dibina semula daripada bukti Team 3 yang direkodkan selepas workspace terdahulu tidak tersedia. Objek commit tempatan `b2e9e3c377eb0a54ac7ce1afeff26411f60a7287` tidak dapat diperoleh melalui GitHub. Sejarah jauh PR #72 dikekalkan. [PR #86](https://github.com/BangunanDotCom/sipintar-mbsp/pull/86) · [Catatan Issue #68](https://github.com/BangunanDotCom/sipintar-mbsp/issues/68#issuecomment-7270972794) · [Daftar terdahulu](PENUTUPAN-KECACATAN-PR81-84.md)

## P0-A · Geran akses baca outbox

Gunakan ID **P0-A / pengasingan akaun outbox (P1)** bagi kecacatan geran yang ditemui pada #86. Keputusan P0 A untuk operasi kekal berasingan daripada keputusan pembetulan geran di makmal.

| Provider dan akaun servis | Geran pada SHA penemuan | Kesan |
| --- | --- | --- |
| PostgreSQL 16 · `stl_p0_outbox_worker` | `SELECT` pada jadual `public.delegation_documents`, `public.synthetic_submissions` dan `public.audit_logs`. `SELECT` lajur tertentu pada `public.users` termasuk `identificationHash`. Akses outbox dan sisipan terus notifikasi/audit turut diberikan. | Hak peringkat jadual merangkumi `content`, `snapshot` dan `metadata`. Katalog makmal mengesahkan baca lajur `content` dibenarkan dan UPDATE verdict ditolak. |
| Oracle Free 23.26.4 · worker yang ditetapkan melalui `ORACLE_LAB_TRAINING_WORKER_USER`, diuji sebagai `STL_LAB_P0_W15` pada #86 | `SELECT` seluruh jadual `STL_DELEGATION_DOCUMENTS`, `STL_USERS`, `STL_SYNTHETIC_SUBMISSIONS`, `STL_AUDIT_LOGS` dan jadual domain lain. Akses outbox dan sisipan terus notifikasi/audit turut diberikan. | Grant merangkumi `CONTENT` (BLOB), `PASSWORD_HASH`, `SNAPSHOT` dan `METADATA`. Dalam audit awal, katalog login mengesahkan akses SELECT peringkat jadual dan tiada UPDATE verdict. |

[Sumber geran PostgreSQL #86](https://github.com/BangunanDotCom/sipintar-mbsp/blob/b3de7680a45c299a01c9cd893bbcca8bf3b3effa/scripts/postgres/outbox-lab-grants.sql#L14) · [Sumber geran Oracle #86](https://github.com/BangunanDotCom/sipintar-mbsp/blob/b3de7680a45c299a01c9cd893bbcca8bf3b3effa/scripts/oracle/lab.ts#L241)

1. Dalam DB makmal baharu dengan fixture sintetik, pasang migrasi serta profil geran SHA penemuan. Daftar owner, API, scanner dan outbox sebagai login berasingan.
2. Semak geran efektif untuk setiap login melalui katalog DB, termasuk geran jadual, geran lajur dan akses diwarisi. Untuk ujian penolakan, jalankan probe keistimewaan yang disediakan oleh suite dengan hasil sifar baris. Tiada kandungan PDF diperlukan sebagai bukti.
3. **Dijangka:** outbox boleh menuntut dan menyampaikan notis yang layak melalui antara muka berskop. Akaun outbox tidak mempunyai hak baca kandungan mentah, rahsia kata laluan, snapshot penuh atau audit umum. API dan outbox tidak boleh menulis verdict scanner.
4. **Sebenar pada #86:** akaun outbox mempunyai geran baca lebih luas daripada tugas penghantaran. Bukti awal ialah katalog geran, tanpa pengekstrakan bait. Tiada bukti pada #86 bahawa fungsi worker gagal kerana geran tidak mencukupi.

**Risiko:** kebocoran kredensial worker boleh mendedahkan kandungan surat kuasa dan data kes merentas skop notis. Geran terus memintas semakan kelayakan yang dikenakan oleh laluan muat turun HTTP.

**Pembetulan minimum:** tarik geran baca jadual mentah dan geran diwarisi setara. Susun operasi worker melalui unjuran minimum atau fungsi berskop kepada tuntutan, penerima, jenis notis, draf dan versi sah. Jalankan semakan hash di DB tanpa memulangkan BLOB. Sahkan notis sah masih dihantar dan semak hak API serta scanner kekal terpisah. Jika notis sah gagal selepas perubahan, rekod kehilangan fungsi sebagai geran tidak mencukupi dan betulkan hanya operasi berskop yang diperlukan. [Kontrak pembetulan Team 2](https://github.com/BangunanDotCom/sipintar-mbsp/pull/88)

## Bukti terdahulu pada PR #86

- 30 ujian integrasi P0 lulus pada dua enjin, diikuti 13 ujian unit. Dua ujian A-N03 tambahan lulus, satu bagi setiap enjin. Dashboard menyembunyikan ID dan kandungan PDF, senarai syarikat menapis wakil dan versi, PIC di luar skop atau tanpa MFA menerima 403, sesi luput menerima 401, dan verdict CLEAN luput menghasilkan `DOCUMENT_UPDATE_REQUIRED` dengan muat turun dinyahdayakan.
- Dua ujian pelantikan pelayar lulus pada setiap enjin. Empat perjalanan Completion API lulus. Jurnal bersegmen disemak sehingga 5,000 acara. Retensi Oracle memberi 20/20/10 bagi 50 rekod layak. Pemulihan logik Oracle memadankan checksum 33 jadual dan 20,073 baris.
- Pada 5,000 kes dan tiga permintaan serentak, p95 laporan Oracle ialah 412 ms pada #86 dan 3,322 ms pada #84 menggunakan dataset dan skema 010 yang sama. Ujian ini belum memberi SLO operasi. Perjalanan pelayar kes aktif mencapai penutupan, kemudian terganggu apabila had kadar per alamat menghasilkan HTTP 429. Probe PDF yang dijalankan berasingan memberi HTTP 200 pada kedua-dua enjin.
