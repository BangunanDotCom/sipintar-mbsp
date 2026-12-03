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

## Pengesahan bebas pembetulan

| Calon | SHA tepat | Skop |
| --- | --- | --- |
| PR #88 | `3095579c87e089c4abd2dce77df890f7860acf4b` | Pembetulan geran outbox kedua-dua provider di atas PR #86 |
| PR #87 | `101e68b18a2078f898772258205a59fa5c481473` | Penyatuan fungsi latihan baharu pada garis PostgreSQL PR #85 |

[PR #88](https://github.com/BangunanDotCom/sipintar-mbsp/pull/88) · [PR #87](https://github.com/BangunanDotCom/sipintar-mbsp/pull/87)

### P0 A, A-N03 dan outbox

| Kriteria | PostgreSQL 16 | Oracle Free 23.26.4 |
| --- | --- | --- |
| Dua laluan muat turun PDF, verdict, padanan hash dan versi, kuasa semasa, gagal baca stor, audit dan revokasi semasa imbasan | **PASS makmal.** 16 kes integrasi P0 A/B, termasuk A-N01–05 dan A-P01. | **PASS makmal.** 16 kes integrasi yang sama. |
| A-N03 secara khusus | **PASS makmal.** Dashboard menapis metadata. Senarai syarikat mengehadkan versi aktif kepada wakil yang layak. PIC luar skop atau tanpa MFA ditolak. Sesi luput ditolak. Apabila CLEAN luput, tindakan muat turun hilang. | **PASS makmal.** Asersi yang sama dijalankan terhadap penyedia Oracle. |
| Akses akaun berasingan | **PASS makmal.** Dua ujian keistimewaan menggunakan login owner, API, scanner dan outbox berasingan. Probe baca kandungan, kunci stor, hash kata laluan, snapshot dan audit mentah ditolak. Probe DDL termasuk TEMP dan pertukaran peranan ditolak. API serta worker tidak boleh menulis verdict. | **PASS makmal.** Lapan ujian SKB/Mailpit termasuk pengasingan empat login. Penggunaan antara muka berskop lulus. Akses kepada jadual mentah, penulisan merentas akaun dan DDL ditolak. Akaun scanner diasingkan daripada owner, API dan outbox. |
| Outbox sah, deduplikasi dan pembatalan | **PASS makmal** bagi tuntutan dan kes penghantaran dalam suite geran. Ujian tambahan mengesahkan akaun `SUSPENDED` dibatalkan tanpa notifikasi atau penghantaran. SMTP putus selepas DATA menghasilkan `UNCERTAIN` dengan satu percubaan dan tiada penghantaran semula. Bukti rollback dan sifar notifikasi kejayaan datang daripada suite P0 B/FA-02. | **PASS makmal.** Dua worker menghantar sekali pada sempadan MYT. Kelayakan penerima yang hilang dan keputusan SKB yang diganti membatalkan notis. Kelayakan yang hilang diuji melalui perubahan `EMAIL_VERIFIED` untuk SKB dan melalui status akaun `SUSPENDED` untuk outbox pelantikan. Kedua-duanya dibatalkan tanpa notifikasi atau penghantaran. SMTP 421 dicuba semula dan satu penghantaran direkodkan. Sambungan putus selepas DATA menghasilkan `UNCERTAIN` tanpa penghantaran automatik semula. |
| Operasi P0 A | **BLOCKED JTIK.** Perlu profil geran staging, ClamAV terurus, proksi, cache silang sesi, redaksi log dan latihan kegagalan DB serta stor. | **BLOCKED JTIK.** Perlu bukti yang sama pada Oracle 19.30 SE2 dan profil akaun rasmi. |

`delegation-provider-parity.test.ts`, `delegation-evidence.test.ts` dan `staff-mutation-authority.test.ts` memberi **51/51 PASS** pada SHA #88 termasuk 32 integrasi dwienjin, 13 unit dan enam FA-02. Ujian keistimewaan PostgreSQL **2/2 PASS** dan Oracle SKB/Mailpit **8/8 PASS** ialah larian berasingan dengan akaun perkhidmatan sebenar di loopback. Suite notis pelantikan memberi **2/2 PASS** menggunakan worker terhad sebenar, satu ujian setiap enjin. Asersi mengesahkan penghantaran tunggal, pembatalan pelantikan ditarik, luput, penerima luar skop serta penangguhan untuk pelantikan akan datang. [Outbox pelantikan #88](https://github.com/BangunanDotCom/sipintar-mbsp/blob/3095579c87e089c4abd2dce77df890f7860acf4b/tests/staffing-outbox-parity.test.ts) Probe mengesahkan penolakan tanpa mengeluarkan kandungan PDF. [A/B #88](https://github.com/BangunanDotCom/sipintar-mbsp/blob/3095579c87e089c4abd2dce77df890f7860acf4b/tests/delegation-provider-parity.test.ts) · [Geran PostgreSQL #88](https://github.com/BangunanDotCom/sipintar-mbsp/blob/3095579c87e089c4abd2dce77df890f7860acf4b/tests/training-outbox-postgres-privileges.test.ts) · [Geran dan SMTP Oracle #88](https://github.com/BangunanDotCom/sipintar-mbsp/blob/3095579c87e089c4abd2dce77df890f7860acf4b/tests/oracle-skb-mailpit.test.ts)

**Probe tambahan Team 3 pada SHA #88 · 3/3 PASS.** Jalankan variasi fixture `staffing-outbox-parity.test.ts` dengan satu penerima yang mempunyai pelantikan aktif dan e-mel disahkan tetapi status akaun `SUSPENDED`. Pada setiap provider, worker terhad merekod `CANCELLED`, satu percubaan, sifar notifikasi dan sifar penghantaran untuk penerima ini. Untuk PostgreSQL, hantar notis pelantikan yang sah melalui pelayan SMTP loopback yang menutup soket selepas menerima akhir DATA. Worker merekod `UNCERTAIN`, `SMTP_UNCERTAIN`, `attempts=1` dan `sentAt=null`. Selepas jadual penghantaran dialihkan ke masa lalu, tiada panggilan penghantar baharu dan status kekal. Probe sementara menggunakan helper suite Oracle dan login worker sedia ada. [Fixture asal notis pelantikan](https://github.com/BangunanDotCom/sipintar-mbsp/blob/3095579c87e089c4abd2dce77df890f7860acf4b/tests/staffing-outbox-parity.test.ts) · [Fixture SMTP](https://github.com/BangunanDotCom/sipintar-mbsp/blob/3095579c87e089c4abd2dce77df890f7860acf4b/tests/oracle-skb-mailpit.test.ts)

### P0 B dan FA-02

- **P0 B · PASS makmal pada kedua-dua enjin dalam SHA #88.** Semua B-N01–05 dan B-P01 diliputi. Jemputan kekal terikat pada bukti asal. Ujian menerima mandat langsung yang sah dan menolak bukti diganti, diimbas semula atau luput, serta revokasi yang sudah dikomit. Ujian luput selepas empat penulisan dan kegagalan audit mengesahkan rollback tuntutan jemputan, keahlian, kuasa, audit kejayaan dan notifikasi. Jika penerimaan sudah dikomit, revokasi berikutnya tidak menulis semula sejarah. **BLOCKED keputusan pemilik** untuk sempadan kelayakan pada semakan SQL terakhir berbanding commit fizikal. **BLOCKED JTIK** untuk penerimaan operasi termasuk SE2. [Suite P0 B #88](https://github.com/BangunanDotCom/sipintar-mbsp/blob/3095579c87e089c4abd2dce77df890f7860acf4b/tests/delegation-provider-parity.test.ts)
- **FA-02 / P1 · PASS bagi laluan diuji, terbuka untuk liputan menyeluruh.** Tiga ujian pada setiap provider mengesahkan perubahan status pengguna dan rollback apabila pelaku luput atau kuasa ditarik selepas semakan awal, dan transaksi pelantikan berbilang daerah termasuk pertindihan, skop perubahan peranan serta pembatalan satu skop dengan outbox deduplikasi. Empat ujian API PostgreSQL #87 menambah bukti penulisan yang beratur apabila daerah, peranan atau revokasi berubah. Team 1/2 perlu memetakan setiap mutasi sensitif kepada gerbang akhir dan asersi rollback setara, termasuk fungsi baharu di bawah. [Regresi FA-02 #88](https://github.com/BangunanDotCom/sipintar-mbsp/blob/3095579c87e089c4abd2dce77df890f7860acf4b/tests/staff-mutation-authority.test.ts) · [Integrasi #87](https://github.com/BangunanDotCom/sipintar-mbsp/blob/101e68b18a2078f898772258205a59fa5c481473/tests/api.test.ts)

### Daftar kecacatan kumulatif

ID dan keputusan lain diteruskan daripada daftar #81–#84. Lajur pembetulan menunjukkan SHA calon yang diuji untuk skop berkenaan. [Daftar induk](PENUTUPAN-KECACATAN-PR81-84.md)

| ID dan prioriti | SHA penemuan → calon pembetulan | Keputusan dan tanggungjawab |
| --- | --- | --- |
| P0-A | `8ecd1e5`, `4af4851` → `3095579` | **PASS makmal, BLOCKED operasi.** Pengasingan dan dua laluan PDF disahkan semula. Team 1/2 dan JTIK. |
| P0-A / pengasingan akaun outbox · P1 | `b3de768` → `3095579` | **Pembetulan kod disahkan dalam profil makmal.** Kedua-dua enjin menolak akses baca berlebihan. Operasi sah lulus dalam skop suite. Penerapan geran minimum pada profil rasmi kekal **BLOCKED JTIK**. Team 2 dan JTIK. |
| P0-B | `e43fbe8`, `4af4851` → `4679fe9`, `3095579` | **PASS makmal**, **BLOCKED keputusan pemilik dan penerimaan JTIK**. Team 1/2, Jabatan Bangunan dan JTIK. |
| FA-01 / P1 | `4af4851` → `3095579`, `101e68b` | Skop setara pada SHA #88 bagi P0 dan geran worker. Penyatuan modul #87 bersama pembetulan #88 pada kedua-dua provider belum tersedia. Team 1/2 dan JTIK. |
| FA-02 / P1 | `20cf889` → `3095579`, `101e68b` | **Terbuka.** Asersi transaksi bagi laluan yang diuji lulus. Inventori endpoint dan ujian negatif yang belum dipetakan memerlukan tindakan Team 1/2. |

## Modul baharu PR #87

Pemeriksaan merentas UI, handler, skema dan audit dibuat pada `101e68b18a2078f898772258205a59fa5c481473`. Larian PostgreSQL memberi **108 PASS, 1 SKIP** untuk integrasi API dan replay buka semula. SKIP ialah fixture opsyenal Issue #24. Satu ujian worker terhad, satu perjalanan API Completion menggunakan kit 11 akaun, serta dua ujian pelayar HTTPS untuk PDF keputusan pemohon dan ringkasan PPSK turut lulus. Satu ujian pelayar tambahan lulus bagi tawaran SPU oleh PPSK dan penerimaan SPT oleh PIC menggunakan sesi sintetik berasingan. Percubaan awal terhenti sebelum tawaran kerana fixture tiada snapshot. Percubaan kedua menghasilkan HTTP 500 dengan FK pegawai sumber apabila ID PIC latihan tiada dalam DB. Larian berjaya selepas menggunakan snapshot serta ID PIC yang wujud. Larian awal Completion juga ditolak oleh guard asal HTTPS atau faktor MFA dengan kunci fixture berbeza. Kit bersih dengan asal dan kunci sepadan lulus. Pemulihan ke DB kosong menghasilkan padanan rekod, cap jari dan keadaan trigger, termasuk 29 PDF delegasi, 12 rekod metadata dokumen dan satu faktor MFA disulitkan. Pemulihan turut membandingkan BKT, pemindahan, pelarasan, pautan buka semula dan keadaan outbox. Ujian menggunakan Mailpit loopback dengan data sintetik. [Suite API](https://github.com/BangunanDotCom/sipintar-mbsp/blob/101e68b18a2078f898772258205a59fa5c481473/tests/api.test.ts) · [Completion API](https://github.com/BangunanDotCom/sipintar-mbsp/blob/101e68b18a2078f898772258205a59fa5c481473/tests/synthetic-completion-api.test.ts) · [Pelayar Completion](https://github.com/BangunanDotCom/sipintar-mbsp/blob/101e68b18a2078f898772258205a59fa5c481473/tests/e2e/synthetic-completion.spec.ts) · [Pelayar serah tugas](https://github.com/BangunanDotCom/sipintar-mbsp/blob/101e68b18a2078f898772258205a59fa5c481473/tests/e2e/case-transfers.spec.ts) · [Skrip pemulihan](https://github.com/BangunanDotCom/sipintar-mbsp/blob/101e68b18a2078f898772258205a59fa5c481473/scripts/rehearse-synthetic-restore.sh)

| Fungsi | Status dan bukti #87 | Baki penerimaan |
| --- | --- | --- |
| Pemindahan kes dan serah tugas | **PARTIALLY IMPLEMENTED.** Tawaran PPSK dan penerimaan PIC lulus pada pelayar. API menguji PPSK/PIC, pengasingan daerah, tawaran serentak, versi lapuk, perubahan laluan semakan, peristiwa audit tunggal serta rollback tawaran dan penerimaan apabila audit gagal. | Selepas pemindahan silang daerah, pendaftaran dan routing hiliran masih disekat sehingga kontrak setara. Perlukan calon Oracle dan perjalanan lengkap hingga penutupan. |
| Notifikasi pemindahan | **SIMULATION ONLY.** Penghantaran latihan, deduplikasi, pembatalan tawaran lapuk dan pemulihan status outbox disahkan pada PostgreSQL. | Oracle, integrasi bersama geran #88 dan saluran operasi masih perlu pengesahan. |
| Lampiran BKT | **SIMULATION ONLY.** Completion API menyimpan PDF sintetik dan menolak fail bukan PDF, muat turun sebelum kelayakan, peranan tidak dibenarkan dan daerah salah. Ujian penerimaan BKT turut mengesahkan rollback apabila peranan luput. Pemulihan membandingkan bait, verdict dan ikatan versi kertas. | Laluan UI lengkap lampiran belum diuji. Tunggu calon Oracle, kelulusan dokumen dan scanner rasmi. |
| Refund, dispute, reversal dan pelarasan | **SIMULATION ONLY.** Completion API mengesahkan akses pemohon/PIC/PPSK, idempotensi, konflik dengan transaksi serentak, pemisahan kelulusan, rollback reversal apabila audit gagal dan CSV berbanding lejar. | Perjalanan UI, provider Oracle, semakan peranan bebas Kewangan serta transaksi dan integrasi rasmi. |
| Kelulusan buka semula | **SIMULATION ONLY.** API menolak kelulusan sendiri, pegawai luar daerah dan versi lapuk. Ujian rollback, keputusan ditolak dan kelulusan serentak melindungi pautan draf pengganti. | Perjalanan UI kelulusan, provider Oracle, mandat Unit Rekod serta keputusan legal hold/peranan bebas. |

Peta K01–K11 dan Issue #68 kekal dalam matriks audit induk. Bukti baharu di sini melanjutkan skop syarikat dan surat kuasa, workflow pegawai, kewangan dan rekod pada SHA yang dinyatakan. Modul lain mengekalkan status penerimaan pada penilaian terdahulu. [Matriks K01–K11](PENERIMAAN-SISTEM-PR75-77.md) · [Baki pelepasan](BAKI-PEMBANGUNAN-PELEPASAN.md) · [Issue #68](https://github.com/BangunanDotCom/sipintar-mbsp/issues/68)

## Keputusan dan tindakan

**Personal Demo pengguna kekal ditangguhkan. Complete Release dan Go Live kekal NO-GO.** Penyatuan modul #87 dengan pembetulan keselamatan #88 memerlukan satu SHA calon yang boleh diuji pada kedua-dua provider. Bukti semasa menyokong latihan makmal dalam skop di atas.

| Pihak | Tindakan dan bukti penerimaan |
| --- | --- |
| Team 1 | Lengkapkan routing hiliran selepas pindah daerah dan perjalanan peranan melalui UI. Peta semua mutasi sensitif kepada ujian revokasi/luput dan rollback FA-02. |
| Team 2 | Sediakan calon penyatuan Oracle dan PostgreSQL dengan geran minimum #88. Ulang suite dua enjin pada SHA penyatuan. Kekalkan regresi `UNCERTAIN` dan akaun `SUSPENDED` dalam suite kedua-dua provider. |
| JTIK | Terima profil akaun sebenar, ClamAV, kawalan proksi dan cache, redaksi log, serta pemulihan pangkalan data dan stor. Jalankan matriks semula pada Oracle 19.30 SE2. |
| Jabatan Bangunan / pemilik | Putuskan sempadan masa P0 B dan skop kuasa pemindahan. Terima skop Personal Demo dan latihan pegawai selepas calon disepadukan. |
| Kewangan dan Unit Rekod | Terima pemisahan tugas kewangan, pengecualian lejar, refund/dispute/reversal serta kuasa buka semula, legal hold dan retensi dalam proses operasi masing-masing. |

## Susulan calon penyatuan Oracle dan PostgreSQL

**2 Disember 2026 (MYT).** Calon branch `integration/oracle-business-modules-pr87` dipinkan pada `cac5a260a797b1cd5c038e71526518cc4567f1dd`. Git mengesahkan ia mewarisi PR #88 `3095579c87e089c4abd2dce77df890f7860acf4b`. SHA PR #87 `101e68b18a2078f898772258205a59fa5c481473` berada pada garis berasingan. Bukti modul pada #87 tidak secara automatik terpakai pada calon penyatuan. [Calon penyatuan](https://github.com/BangunanDotCom/sipintar-mbsp/commit/cac5a260a797b1cd5c038e71526518cc4567f1dd) · [Perbandingan dengan #88](https://github.com/BangunanDotCom/sipintar-mbsp/compare/3095579c87e089c4abd2dce77df890f7860acf4b...cac5a260a797b1cd5c038e71526518cc4567f1dd)

| Skop | Bukti bebas pada SHA penyatuan | Status |
| --- | --- | --- |
| P0 A dan A-N03 | 16 kes integrasi A/B PostgreSQL, 16 Oracle Free dan 13 ujian unit bukti. Kedua-dua laluan PDF, skop metadata syarikat/PIC/MFA, hash, versi, stor gagal, revokasi ketika imbasan dan audit diliputi. Probe Oracle tanpa baris mengesahkan worker masih ditolak daripada BLOB surat kuasa, hash kata laluan, snapshot dan metadata audit. | **PASS makmal. BLOCKED JTIK** untuk kawalan dan profil rasmi. |
| P0 B | Integrasi yang sama mengesahkan bukti asal, revokasi, luput pada pengesahan akhir dan rollback penulisan jemputan, keahlian, kuasa, audit dan notifikasi. | **PASS makmal. BLOCKED keputusan pemilik dan JTIK.** |
| FA-02 | Enam ujian bersasar lulus, tiga pada setiap provider, termasuk luput selepas penulisan, revokasi selepas semakan awal dan pelantikan berbilang daerah. | **Terbuka.** Liputan semua mutasi sensitif belum disahkan. |
| Pelarasan kewangan latihan | Completion API lulus untuk INDIVIDUAL dan COMPANY pada PostgreSQL serta Oracle Free. Asersi meliputi refund, reversal, dispute, pelarasan, idempotensi, konflik, peranan, CSV dan rollback. Probe Oracle menunjukkan API dapat membaca jurnal berkenaan, manakala scanner dan worker ditolak. | **PASS API makmal.** Perjalanan UI kewangan dan kesediaan operasi belum disahkan. |
| Storan Oracle dan buka semula | Fresh install mengguna migrasi melalui 013. 14 ujian storan dan kontrak lulus termasuk kekangan jurnal, sifar rekod selepas rollback, pautan buka semula tunggal dan tidak boleh diubah. API, scanner dan worker tidak mendapat capaian baca terus ke jadual pautan buka semula. | **PASS storan makmal.** Workflow kelulusan buka semula Oracle belum tersedia. |
| Modul lain dan pariti | Kod dan matriks penyatuan menunjukkan pemindahan/serah tugas silang daerah, lampiran BKT dan notifikasi pemindahan belum dipindah ke Oracle. Penerimaan BKT biasa dalam Completion tidak membuktikan lampiran BKT. | **PARTIALLY IMPLEMENTED.** Belum ada calon dwienjin yang memuatkan keseluruhan skop #87. |

Fixture dijalankan pada PostgreSQL 16, Oracle Free 23.26.4 dan Mailpit loopback. Percubaan awal PostgreSQL Completion menggunakan origin HTTP dan ditolak oleh pengadang latihan; dua kes lulus selepas larian semula dengan origin HTTPS. Ujian FA-02 Oracle memerlukan suis profil sintetik; selepas diaktifkan, keenam-enam kes lulus. Ujian jurnal Oracle lulus selepas dua serahan sintetik tanpa entri lejar dibekalkan kepada suite. [A/B](https://github.com/BangunanDotCom/sipintar-mbsp/blob/cac5a260a797b1cd5c038e71526518cc4567f1dd/tests/delegation-provider-parity.test.ts) · [FA-02](https://github.com/BangunanDotCom/sipintar-mbsp/blob/cac5a260a797b1cd5c038e71526518cc4567f1dd/tests/staff-mutation-authority.test.ts) · [Completion](https://github.com/BangunanDotCom/sipintar-mbsp/blob/cac5a260a797b1cd5c038e71526518cc4567f1dd/tests/completion-provider-parity.test.ts) · [Matriks penyatuan](https://github.com/BangunanDotCom/sipintar-mbsp/blob/cac5a260a797b1cd5c038e71526518cc4567f1dd/docs/ORACLE-PR87-MODULE-PARITY.md)

### DEP-01 · Kebergantungan npm kritikal · P1

| SHA diperiksa | `cross-spawn` dalam lockfile | `npm audit --json` | `npm audit --omit=dev --json` |
| --- | --- | --- | --- |
| `cac5a260a797b1cd5c038e71526518cc4567f1dd` | 7.0.6 | **FAIL**, satu kritikal, exit 1 | **FAIL**, satu kritikal, exit 1 |
| `3095579c87e089c4abd2dce77df890f7860acf4b` | 7.0.6 | **FAIL**, satu kritikal, exit 1 | **FAIL**, satu kritikal, exit 1 |
| `101e68b18a2078f898772258205a59fa5c481473` | 7.1.2 | **PASS**, sifar, exit 0 | **PASS**, sifar, exit 0 |

Larian bebas menggunakan npm 11.19.1 dan registry awam npm. ID advisory npm ialah `1250823`. Laluan yang kekal apabila kebergantungan pembangunan dikecualikan ialah `argon2@0.44.0 → cross-env@10.1.0 → cross-spawn@7.0.6` di `node_modules/cross-spawn`. ESLint ialah laluan pembangunan tambahan kepada nod yang sama. Laporan Issue #68 menyebut 10 kritikal dan tiga tanpa kebergantungan pembangunan; kiraan itu tidak dapat diulang pada SHA dan registry di atas. Advisori mengesahkan risiko command injection bersyarat pada Windows apabila argumen tidak dipercayai dihantar kepada arahan batch. Kehadiran pakej dalam graf runtime disahkan. Laluan aplikasi yang memenuhi syarat itu belum dibuktikan. [Advisori GHSA dan CVE](https://github.com/advisories/GHSA-ghv9-86vm-4v8m) · [Lockfile calon](https://github.com/BangunanDotCom/sipintar-mbsp/blob/cac5a260a797b1cd5c038e71526518cc4567f1dd/package-lock.json) · [Laporan Issue #68](https://github.com/BangunanDotCom/sipintar-mbsp/issues/68#issuecomment-7337717468)

**Status DEP-01 terbuka pada calon penyatuan.** SHA penemuan `cac5a260a797b1cd5c038e71526518cc4567f1dd`. SHA dengan versi ditampal yang telah disahkan `101e68b18a2078f898772258205a59fa5c481473` pada garis Team 1. Team 1/2 perlu membawa resolusi 7.1.2 atau versi serasi yang telah ditampal ke SHA penyatuan dan mengulangi kedua-dua audit npm. Ulang pemasangan lockfile pada platform sasaran, binaan, login/MFA dan regresi P0 serta Completion sebelum menutup DEP-01. Penerimaan makmal pada Oracle Free kekal berasingan daripada Oracle 19.30 SE2, ClamAV terurus, proksi dan bukti operasi JTIK.

**Personal Demo pengguna kekal ditangguhkan. Complete Release dan Go Live kekal NO-GO.**

## Susulan 3 Disember 2026 · DEP-01 dan peluasan FA-02

SHA calon Team 1 ialah PR #87 `101e68b18a2078f898772258205a59fa5c481473`. SHA penyatuan Team 2 kekal `cac5a260a797b1cd5c038e71526518cc4567f1dd`. Tiada SHA penyatuan dengan pembetulan DEP-01 tersedia semasa semakan ini. Semua bukti terdahulu kekal dikaitkan dengan SHA asal. [PR #87](https://github.com/BangunanDotCom/sipintar-mbsp/pull/87) · [Calon Team 2](https://github.com/BangunanDotCom/sipintar-mbsp/commit/cac5a260a797b1cd5c038e71526518cc4567f1dd) · [Keputusan Issue #68](https://github.com/BangunanDotCom/sipintar-mbsp/issues/68#issuecomment-7370441795)

**DEP-01 / P1 · Terbuka pada calon Team 2.** Ulangan bebas `npm audit --omit=dev --json` pada 3 Disember memberi satu kritikal dan exit 1 pada `cac5a260`, berbanding sifar dan exit 0 pada `101e68b`. Calon Team 2 masih memuatkan `cross-spawn@7.0.6`. Team 2 perlu mengemukakan SHA penyatuan dengan versi ditampal. Team 3 boleh mengesahkan penutupan dengan audit penuh dan tanpa kebergantungan pembangunan, pemasangan daripada lockfile serta regresi binaan dan autentikasi. [Advisori](https://github.com/advisories/GHSA-ghv9-86vm-4v8m)

### FA-02 · Bukti tambahan pada SHA penyatuan

| Kumpulan | PostgreSQL 16 | Oracle Free 23.26.4 |
| --- | --- | --- |
| Jemputan pegawai, reset MFA, penugasan dan revokasi peranan, penciptaan kawasan, penugasan PIC, penciptaan templat, versi templat dan pengaktifan | **9/9 PASS.** Revokasi selepas bacaan autorisasi ditolak oleh gerbang transaksi dengan HTTP 403 dan tiada audit kejayaan baharu. Ulangan menggunakan kuasa sah berjaya dan menghasilkan satu audit. | **9/9 PASS** dengan asersi yang sama dan akaun API berasingan. |
| Konfigurasi teknikal dan operasi | **2/2 PASS.** Revokasi selepas bacaan awal ditolak. Apabila peranan luput selepas penulisan dan sebelum semakan akhir, perubahan semasa, sejarah versi dan audit digulung. Ulangan sah memutakhirkan ketiga-tiga rekod. | **2/2 PASS** dengan asersi yang sama dan akaun API berasingan. |
| Peringatan manual PPSK bagi draf tidak aktif | **FAIL.** Permintaan pertama HTTP 200 apabila pelantikan luput dalam transaksi. Satu rekod outbox, satu notifikasi dan satu audit kekal. Permintaan baharu selepas luput ditolak HTTP 403. | **FAIL.** Hasil sama pada laluan HTTP Oracle Free. Respons pertama turut merekod `queued: true`. |

Probe sementara menggunakan fixture setempat PostgreSQL, Oracle Free dan Mailpit. Larian pertama konfigurasi memakai kunci fixture yang tidak sah pada kedua-dua enjin. Dua skop pada setiap enjin lulus selepas kunci diperbetul. Percubaan awal Oracle untuk peringatan tertahan oleh setup fixture. Larian lengkap menggunakan skema dan akaun API terasing mencapai laluan HTTP dan mengesahkan hasil di atas. Bukti keselamatan P0 A/B daripada semakan terdahulu tidak berubah. [Gerbang PostgreSQL](https://github.com/BangunanDotCom/sipintar-mbsp/blob/cac5a260a797b1cd5c038e71526518cc4567f1dd/apps/api/src/staff-mutation-authority.ts) · [Gerbang Oracle](https://github.com/BangunanDotCom/sipintar-mbsp/blob/cac5a260a797b1cd5c038e71526518cc4567f1dd/apps/api/src/oracle/staff-mutation-authority.ts)

**FA-02 / P1 kekal terbuka.** Untuk `POST /api/synthetic-portal/inactive-drafts/:id/remind`, kedua-dua adapter menyemak kuasa sebelum penulisan. Dalam ujian sintetik, transaksi ditahan semasa penulisan audit sehingga waktu DB mengesahkan pelantikan PPSK sudah luput. Kontrak gerbang akhir menghendaki HTTP 403 bersama sifar rekod outbox, notifikasi dan audit kejayaan. Bukti menunjukkan ketiga-tiga rekod dikomit. Team 1/2 perlu menggunakan semakan kuasa akhir berasaskan waktu DB dalam transaksi yang sama pada kedua-dua adapter dan mengulangi ujian rollback serta penghantaran sah pada satu SHA. Ujian batas masa bagi setiap mutasi sensitif masih belum lengkap. [Peringatan PostgreSQL](https://github.com/BangunanDotCom/sipintar-mbsp/blob/cac5a260a797b1cd5c038e71526518cc4567f1dd/apps/api/src/training-reminders.ts#L410) · [Peringatan Oracle](https://github.com/BangunanDotCom/sipintar-mbsp/blob/cac5a260a797b1cd5c038e71526518cc4567f1dd/apps/api/src/oracle/training-reminders.ts#L211)

### Baki keputusan dan pemilikan

- **Team 1/2:** selesaikan DEP-01 dan FA-02 pada calon penyatuan. Lengkapkan aliran Oracle bagi pemindahan silang daerah, lampiran BKT, notifikasi pemindahan dan kelulusan buka semula. Bukti storan buka semula Oracle dan API kewangan kedua-dua enjin kekal lulus dalam skop terdahulu. UI kewangan masih perlu pengesahan.
- **Pemilik sistem:** putuskan sempadan masa kuasa P0 B serta mandat pemisahan peranan Kewangan dan Unit Rekod. JTIK masih perlu mengesahkan profil rasmi Oracle 19.30 SE2 dan kawalan P0 A.
- **Persekitaran:** Daybreak kekal ditangguhkan sementara isu kredit diselesaikan. Semua probe susulan menggunakan makmal sintetik yang tersedia.

**Personal Demo kekal ditangguhkan. Complete Release dan Go Live kekal NO-GO.**
