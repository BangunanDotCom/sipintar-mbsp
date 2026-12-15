# Matriks penerimaan STAYLink MBSP

> **Kemas kini Team 4 (2026-12-15):** Halaman ini mencerminkan keadaan lebih awal. Keadaan semasa cawangan Team 4 (rujukan, SK/SKB/Tangguh/Tolak, surat LATIHAN, penutupan, had jurnal 5,000 acara dan 8 MiB) direkodkan dalam [docs/team4/HANDOVER-STATUS.md](../team4/HANDOVER-STATUS.md). Personal Demo kekal DITANGGUHKAN; Complete Release dan Go Live kekal NO-GO.

Calon PostgreSQL `issue-68-system-consolidation` untuk Issue #68 bermula pada PR #77, SHA `20cf889af36250f9a88e90ee0cfd2b9f6e740ef2`. PR #69, #73, #75 dan #76 berada dalam sejarah Git calon yang sama. Team 2 mengurus kesetaraan Oracle melalui PR #70 dan #74. PR #72 ialah sumber audit. Complete Release dan Go Live kekal **NO-GO**. Personal Demo kekal ditangguhkan. [Issue #68](https://github.com/BangunanDotCom/sipintar-mbsp/issues/68) · [PR #77](https://github.com/BangunanDotCom/sipintar-mbsp/pull/77) · [Spesifikasi K01–K11](https://github.com/BangunanDotCom/sipintar-mbsp/blob/7e4cd53dc3501d809a131bd888d73fd31ea4c450/docs/PHASE1-MBSP-SPECIFICATION.md) · [Daftar keputusan](STAYLINK-OWNER-DECISIONS-CORE.md)

**Diuji sintetik** merujuk skop yang dinyatakan dalam lajur bukti. **Separa** menandakan fungsi latihan atau bukti penerimaan masih kurang. Semua baris memerlukan penerimaan pemilik bagi penggunaan rasmi. Audit PR #72 ialah penilaian terdahulu. Audit bebas Team 3 terhadap P0 pada calon semasa masih terbuka. Kesetaraan fungsi PostgreSQL dalam matriks ini dengan Oracle 19.30 SE2 belum dibuktikan.

| Modul | Kod, API dan UI | Status dan bukti automatik | Jejak perubahan | Oracle, audit dan baki penerimaan |
| --- | --- | --- | --- | --- |
| K01 premis dan unit bercaj | `premises.ts`, draf premis dan bil | Diuji sintetik. API dan Completion memadankan RM50 kepada satu UUID unit walaupun pada dua tingkat | #69, #77 | Sempadan daerah dan GIS autoritatif memerlukan JTIK dan JB |
| K02 unit dan tingkat | `premise-floors.ts`, `premise-units.ts`, editor draf | Diuji sintetik. API, Vitest dan Playwright menyemak identiti, pautan pelbagai tingkat dan kes kemas kini serentak | #69 | Team 2 perlu membuktikan kekangan FK dan pengasingan skop serta kes warisan |
| K03 wakil syarikat | `delegation-*`, API syarikat, wakil dan bukti | Separa. Regresi jemputan, kuasa, versi, revokasi dan skop melalui `tests/api.test.ts` | #73 | Audit A/B bebas Team 3, had kuasa, polisi warisan dan kontrak Oracle |
| K04 bukti dan K05 akuan | `synthetic-submissions.ts`, `application-documents.ts`, penyerahan pemohon | Diuji sintetik. Bukti tiada, sesi, kapasiti, CSRF dan rollback diuji dalam API | #69, #73 | JTIK/JB perlu mengesahkan stor, senarai bukti dan versi teks akuan |
| K06 draf, pembetulan dan penyerahan | `application-drafts.ts`, `synthetic-portal-review.ts`, draf, tugasan PIC/PPSK | Diuji sintetik pada aliran draf, konflik versi, pemulangan, penyerahan semula dan semakan ketidakaktifan | #69, #75, #76 | Polisi tindakan selepas 60 hari dan penomboran rasmi masih terbuka |
| K07 kuarantin dan audit | `delegation-*`, `application-documents.ts`, muat turun melalui gerbang | Separa. Regresi status, luput, hash dan sekatan metadata. Pulih sandaran DB menyemak rekod bukti serta ciphertext MFA | #73, #77, calon ini | Team 3, ClamAV/proksi yang diluluskan, stor objek, kunci dekripsi dan pemulihan bahan bukti sebenar |
| K08 Pre-Check | `synthetic-precheck.ts`, tugasan semakan | Separa. API menguji fallback manual dan pegawai bertanggungjawab. Penyedia AI rasmi tertutup | #75 | Tujuan pemprosesan, data minimum, adapter, model dan penerimaan JB/JTIK |
| K09 kewangan | `synthetic-portal-billing.ts`, `synthetic-financial-reconciliation.ts`, `GET /api/synthetic-portal/completion/:id/financial-ledger/reconciliation`, panel lejar PPSK | Separa. Dua bayaran tiruan, replay, padanan sumber, konflik, ulangan dan rollback sebelum komit diuji dalam Completion API. HTTPS menguji paparan padanan | #77, calon ini | Gagal/tertunda, refund/dispute, reversal, pelarasan, kelulusan bebas, laporan pukal dan adapter MBSPPay terbuka |
| K10 pelantikan | `routes.ts`, API pelantikan pentadbir dan dashboard peranan | Separa. MFA, pertindihan, revokasi sesi, skop dan penolakan tindakan diuji | #77 | Pemangku, pelbagai daerah, serah tugas dan pengagihan semula masih terbuka. Matriks pemberi kuasa perlu pengesahan |
| K11 kapasiti dan majikan | Draf inventori, PDF keputusan latihan | Separa. Medan majikan boleh ditinggalkan. Regresi fixture kapasiti tersedia | #69, #77 | Jabatan Bangunan/JTK perlu menerima format kapasiti dan tujuan data |
| BKT, SLA dan Kertas Pertimbangan | `synthetic-completion.ts`, `synthetic-technical-consolidation.ts`, `GET /api/synthetic-portal/completion/:id`, jadual konsolidasi | Separa. Intake Urus Setia, dua jabatan serentak, SLA, pemulangan, perbandingan versi, skop dan snapshot diuji dalam Completion API. HTTPS menguji paparan | #77, calon ini | Lampiran BKT melalui gerbang dokumen, konsolidasi berjadual, pemilikan lampiran dan kontrak rasmi masih terbuka |
| SK, SKB, Tangguh dan Tolak | `synthetic-completion.ts`, halaman keputusan dan surat pemohon | Diuji sintetik untuk keputusan bercampur, SKB dan keputusan/stage susulan. Ujian Completion API meliputi penutupan selepas bayaran kedua | #69, #77 | Kes keputusan dan surat memerlukan penerimaan operasi, termasuk tandatangan rasmi |
| PDF dan Template Manager | `synthetic-letter-pdf.ts`, pratonton templat dan laluan surat | Separa. v1/v2, digest, dokumen asal, surat induk/susulan diuji. Han/Jawi belum lulus prototaip | #76, #77 | Semak embedding, shaping, RTL, ekstraksi, halaman, lesen dan kelulusan empat mata |
| Penutupan dan rekod | `synthetic-record-overlay.ts`, papan pemuka PPSK dan arkib berskop | Separa. Letak/lepas legal hold dan permintaan buka semula latihan; pelupusan disabled. Ujian 499, 500 dan 501 masih menguatkuasakan had | #77 | Kelulusan buka semula bebas, versi baharu, retensi, senarai semakan pelupusan dan sejarah melebihi 500 belum tersedia |
| Notifikasi | `training-reminders.ts`, `training-technical-reminders.ts`, status worker | Separa. Outbox draf dan SLA teknikal, lease, retry, deduplikasi, pembatalan selepas perubahan versi/skop, dan UNCERTAIN | #76, #77 | Pembetulan, tunggakan, tamat SKB, keputusan, surat, penutupan dan penugasan belum menggunakan satu enjin outbox |
| Dashboard dan pengalaman pengguna | `synthetic-analytics.ts`, dashboard, lejar, konsolidasi dan arkib | Separa. Penapis, eksport, responsif asas, kes selepas had halaman dan akses mengikut daerah diliputi regresi API/Playwright | #76, calon ini | Audit navigasi semua peranan, skop rentas daerah, statistik SKB dan ukuran prestasi dashboard masih terbuka |
| Adapter dan identiti rasmi | `synthetic-owner-policy.ts`, modul billing, pre-check, surat dan notifikasi | Separa. Callback tiruan dan kegagalan pintu gerbang ada. Laluan rasmi kekal tertutup | #69–#77 | Mock dan kontrak lengkap bagi MBSPPay, AI, tandatangan, SMTP, GIS dan SSO masih diperlukan |
| Migrasi, indeks dan pemulihan | `202611260003_audit_case_lookup`, `rehearse-synthetic-restore.sh` | Indeks tambahan untuk carian audit berskop. Rehearsal SQL membandingkan serahan, pautan, audit, lejar, peringatan, dokumen DB dan faktor MFA disulitkan | calon ini | Ukuran SQL terasing; ujian beban dashboard, pemulihan stor objek dan kunci rasmi masih terbuka |

## Perjalanan pengguna dan jurang penerimaan

| Peranan | Bukti mesin | Baki perjalanan |
| --- | --- | --- |
| A Pemohon individu | Playwright pendaftaran, draf, mobiliti dan HTTPS surat; Completion API daripada serahan ke penutupan | Satu aliran pelayar tunggal merangkumi semua langkah dari pendaftaran |
| B Wakil syarikat | API bukti dan jemputan, fixture HTTPS syarikat, penolakan akses | Journey syarikat lengkap hingga penutupan dengan bukti semasa |
| C PIC SPU/SPT/SPS | PIC SPU proses dan PIC SPT ditolak di luar skop dalam Completion API; tiga daerah berasingan dalam kit latihan | Ulang perjalanan lengkap sebagai pegawai bertugas bagi setiap daerah |
| D PPSK | MFA, completion, padanan, arkib dan eksport dalam API/HTTPS | UAT pegawai dan kuasa sebenar |
| E Perancang, F Kejuruteraan | Completion API menguji penerimaan dan ulasan daripada dua log masuk berasingan | UI peranan lengkap dalam satu perjalanan pelayar dan lampiran BKT |
| G Urus Setia JK, H Penandatangan | Completion API menguji penerimaan, snapshot, pemulangan dan penandatangan berasingan; PDF HTTPS | Delegasi dan tandatangan berkuasa |
| I Pentadbir | Playwright MFA pentadbir serta regresi pelantikan API | Audit akses dan UAT konfigurasi rasmi |
| J Kewangan dan rekod | PPSK fixture menyemak padanan dan permohonan buka semula | Peranan Kewangan dan Rekod berasingan serta kelulusan empat mata |

Multiunit/multitingkat, pembetulan, majikan kosong, keputusan bercampur dan bayaran kedua mempunyai bukti berasingan pada suite. Senario negatif meliputi silang daerah, kekurangan MFA, CSRF, bukti luput, revokasi, versi lapuk, pertindihan transaksi, callback ulang dan rollback. Bukti ini belum memenuhi penerimaan setiap laluan pengguna. [CI calon dan SHA larian](https://github.com/BangunanDotCom/sipintar-mbsp/actions/workflows/staylink-synthetic-uat.yml?query=branch%3Aissue-68-system-consolidation)

## Operasi padanan latihan dan kesetaraan Team 2

- `GET` ialah dry-run per serahan. Laporan menunjukkan jumlah invois, resit dan baki dalam sen daripada sumber serta lejar, slot hilang, percanggahan dan bilangan ditambah. Sumber rosak menghasilkan HTTP 409. Akses kekal pada PPSK latihan, MFA, daerah dan kuasa serahan semasa.
- `POST` menerima `{"confirm":true}` dan memerlukan `STAYLINK_SYNTHETIC_LEDGER_BACKFILL=true` dalam Completion sandbox. Sesi, CSRF dan lock serahan dikuatkuasakan. Catatan yang sah ditambah bersama audit dalam satu transaksi. Jalankan dry-run sebelum dan selepas. Jika terdapat konflik, operasi ditolak. Pengujian rollback berkenaan transaksi sebelum komit. Catatan yang sudah dikomit kekal append-only. Sebarang pembetulan selepas komit memerlukan kontrak pelarasan Kewangan.
- Team 2 perlu mengekalkan keunikan `submission/stage/event` dan `invoice/event`, integer sen, sejarah versi, urutan source replay dan lock semasa pemeriksaan kuasa. Padankan pelan indeks Oracle pada carian `target/action/outcome` dan semantik timestamp UTC. API konsolidasi ialah unjuran jurnal sedia ada.
- Migrasi indeks menambah satu indeks PostgreSQL. Nilai impak lock pembinaan indeks pada data dengan saiz operasi sebelum pemasangan yang dibenarkan. Restore membandingkan bait PDF delegasi yang disimpan dalam DB dan faktor MFA disulitkan. Ujian dekripsi dengan kunci pemulihan serta pemulihan objek luaran masih berasingan.

[Perbandingan commit calon dengan PR #77](https://github.com/BangunanDotCom/sipintar-mbsp/compare/issue-68-core-functional-completion...issue-68-system-consolidation?expand=1) · [Audit #72](https://github.com/BangunanDotCom/sipintar-mbsp/pull/72) · [Team 2 PR #74](https://github.com/BangunanDotCom/sipintar-mbsp/pull/74)

## Ukuran migrasi dan carian jurnal

Pada salinan PostgreSQL latihan PR #77, 50,000 baris audit sintetik ditambah untuk ukuran `EXPLAIN (ANALYZE, BUFFERS)` carian replay yang mengembalikan 25 acara. Imbasan berurutan mengambil 4.178 ms dengan 865 blok buffer. Selepas migrasi, imbasan indeks mengambil 0.301 ms dengan 3 blok dalam cache dan 3 dibaca. Empat catatan lejar kekal selepas migrasi. Larian migrasi kedua tiada perubahan. Ukuran satu query setempat ini tidak menetapkan SLA untuk beban serentak, memori aplikasi atau dashboard.

## Baki fungsi selepas PR #79

Cabang `issue-68-remaining-functional-completion` bermula pada SHA `4af4851428be5265aae09bc404c38b417eac79af`. Jadual ini mengemas kini bukti bagi skop kerja seterusnya. Audit bebas Team 3 dan kesetaraan Oracle 19.30 SE2 kekal terbuka untuk setiap perubahan baharu. [PR #79](https://github.com/BangunanDotCom/sipintar-mbsp/pull/79) · [Issue #68](https://github.com/BangunanDotCom/sipintar-mbsp/issues/68)

| Baki fungsi dan status | Kod, skema, API dan UI | Bukti dan kebergantungan |
| --- | --- | --- |
| Kuasa sebelum komit · diuji sintetik | `synthetic-portal-session.ts` melalui tindakan semakan, pembayaran PPSK dan mutasi Completion. Gunakan rekod pelantikan/sesi yang sama sebelum transaksi tamat. | Completion API meluputkan pelantikan semasa audit intake BKT menunggu. HTTP 403 dan audit peralihan rollback. Team 2 perlu membuktikan semantik jam nyata serta penguncian Oracle. |
| Pemangku, pelbagai daerah, pertukaran dan pemindahan · separa | `routes.ts`, `user_role_assignments`, laluan semakan dan dashboard sedia ada. | API sedia ada meliputi akses silang daerah dan revokasi sesi. Baki ialah pemberi kuasa, hubungan pegawai-kes berversi, penugasan berbilang daerah dan serahan. |
| Lampiran BKT · terbuka | Gerbang `private-document-store.ts` dan `application-documents.ts` serta snapshot `synthetic-completion.ts`. | Kontrak transaksi untuk pemilikan lampiran, binding verdict, penggantian dan snapshot KP perlu dibuktikan sebelum akses lampiran ditambah. Klasifikasi dan peranan perlu penerimaan JB/JTIK. |
| Refund/dispute, reversal dan pelarasan · terbuka | `synthetic-financial-reconciliation.ts`, lejar append-only dan panel PPSK. | Sumber asas dua peringkat telah diuji. Perlu model permohonan dan pemisahan tiga peranan, had refund, audit, eksport dan bukti serentak. Tiada penulisan bayaran atau reversal baharu. |
| Retensi latihan · diuji sintetik | `synthetic-record-overlay.ts`, `synthetic-analytics.ts`, `GET /api/synthetic-portal/reports/archive?review=retention`, penapis arkib PPSK. Gunakan `STAYLINK_SYNTHETIC_RECORDS=true` dan `STAYLINK_SYNTHETIC_RETENTION_DAYS` antara 1–3650 dalam Completion sandbox. | Ujian PostgreSQL menunjukkan penapisan sebelum tempoh, skop, audit akses, legal hold dan pelepasan. Kes dengan permohonan buka semula kekal dikecualikan. Halaman menilai hingga 20 kes cukup umur sebelum menolak rekod bertahanan, jadi halaman kosong masih boleh mempunyai halaman seterusnya. Unit Rekod perlu terima jadual rasmi. |
| Buka semula · separa | Daftar `/completion/:id/records` menerima permohonan. | Versi kes baharu, semakan dan keputusan oleh pegawai berasingan serta sejarah keputusan masih perlu direka dan diuji. Pelupusan kekal disabled. |
| Had 500 · tersekat pada penyelarasan | `synthetic-completion-journal.ts` dan migrasi indeks `202611260003`. Team 2 perlu menyepakati kunci unik versi per serahan, checkpoint dengan cap jari, replay segmen, penomboran berterusan dan kesan pada restore. | Ujian 499/500/501 mengekalkan had. Bukti migrasi dan replay 1,000 acara masih perlu disediakan. |
| Outbox pemohon · simulasi | `training-case-reminders.ts`, `training-reminders.ts`, migrasi `202611260004`. Pembetulan, invois pertama luput, peringatan bayaran kedua 24 jam selepas terbit, SKB tamat pada hujung hari Malaysia, keputusan/surat bertandatangan dan penutupan. | Ujian API mengesahkan pembetulan lewat dibatalkan selepas serahan semula, surat dan penutupan dihantar sekali, bil selesai membatalkan peringatan, serta lease/retry/UNCERTAIN sedia ada. Cabang SKB masih memerlukan senario integrasi masa penuh. |
| Outbox penugasan · terbuka | `training-reminders.ts` dan `routes.ts`. | Perlu versi pelantikan/penugasan, peraturan penerima dan pembatalan acara selepas pemindahan. Penghantaran latihan menggunakan Mailpit. |
| PDF Han/Jawi · prototaip | Chromium luar laluan renderer aplikasi. Noto Sans CJK SC dan Noto Naskh Arabic, CSS `dir=rtl`, Poppler. | 120 baris merentas enam halaman kekal mengikut turutan. Han dan amaun diekstrak pada semua baris. Fon tertanam dengan peta Unicode. Poppler mod lalai dan layout memulihkan 120 frasa Jawi dalam tertib logik selepas penanda bidirectional dibuang. Mod raw menyimpan tertib visual. Keserasian merentas pembaca masih terbuka. v1/v2 dan alternatif UTF-8 kekal. |
| Adapter dan mock · separa | `synthetic-billing.ts`, `synthetic-precheck.ts`, renderer dan penghantar Mailpit. | Padanan callback dan replay, semakan manusia dan penghantaran latihan wujud. Kontrak tambahan bagi timeout/pemulihan, pembekal tanda tangan, GIS serta SSO dan semakan sekatan penyedia belum lengkap. |
| Perjalanan E2E · separa | Suite API dan Playwright per peranan dalam matriks di atas. | Refund, buka semula, penyerahan lampiran dan peranan kewangan/rekod bebas belum mempunyai perjalanan lengkap. K11 majikan pilihan, RM50 setiap unit fizikal unik dan SLA tujuh hari kekal pada regresi sedia ada. |

Team 2 perlu memadankan jenis konteks outbox, masa semakan kuasa, ID kes/penerima dan kunci deduplikasi dengan kontrak Oracle. Penyusunan semula perlu menguji luput kuasa selepas kerja transaksi, ketika lock menunggu dan semasa tuntutan outbox, serta pemulihan selepas penghantaran tidak pasti. [CI calon dan SHA larian](https://github.com/BangunanDotCom/sipintar-mbsp/actions/workflows/staylink-synthetic-uat.yml?query=branch%3Aissue-68-remaining-functional-completion)


### Ukuran laporan latihan dan integriti pemulihan

Laporan agregat `GET /api/synthetic-portal/reports/applications` diuji melalui suntikan Fastify terhadap PostgreSQL loopback. Akaun PPSK latihan menggunakan MFA dan skop SPU. Setiap volum menerima 50 permintaan pada konkurensi lima selepas satu permintaan pemanasan. Kes tambahan menyalin snapshot pemohon individu dalam fixture berasingan. Bukti ini terhad pada satu daerah dan satu bentuk snapshot.

| Kes | Median | p95 | RSS proses sebelum–selepas |
| --- | ---: | ---: | ---: |
| 1 | 34.31 ms | 80.20 ms | 176–186 MiB |
| 100 | 31.06 ms | 51.15 ms | 186–186 MiB |
| 1,000 | 376.99 ms | 470.00 ms | 186–186 MiB |

Semua kiraan respons sepadan dengan volum. Latensi meningkat pada 1,000 kes. Beban hos penerimaan, data pelbagai daerah dan Oracle memerlukan pengukuran berasingan. Sandar dan pulih PostgreSQL membandingkan fingerprint lejar, outbox, PDF delegasi, metadata dokumen dan sembilan faktor MFA disulitkan. Naik taraf salinan PR #79 menambah jenis outbox sekali dan larian ulangan tiada perubahan.

## Pembetulan daripada PR #82

Calon `issue-68-final-functional-closure` bermula pada SHA `a4916a5adc0c2ff620f7bd40875372fafef35976`. [PR #82](https://github.com/BangunanDotCom/sipintar-mbsp/pull/82) · [Issue #68](https://github.com/BangunanDotCom/sipintar-mbsp/issues/68)

| Skop | Penerimaan dan bukti sintetik | Kontrak Team 2 dan semakan Team 3 |
| --- | --- | --- |
| P1 SLA | Sebelum pembetulan, Completion menunjukkan satu jabatan lewat selepas RETURN_COMMENT, sementara laporan masih mencatat sifar. Kini detail, queue, laporan JSON dan CSV menggunakan semantik perujukan yang sama. Regresi PostgreSQL mengesahkan sebelum, tepat dan selepas tamat SLA. | Tujuh hari daripada cap waktu milisaat UTC bagi REFER/REREFER semasa. Selepas versi epoch, tindakan terakhir per jabatan ialah COMMENT atau RETURN_COMMENT. ACK tidak melengkapkan ulasan. Penutupan membatalkan status lewat. Oracle perlu mengulang kontrak dan ukuran. |
| Retensi | Penapisan umur, daerah, legal hold dan permintaan buka semula dibuat sebelum pagination. Replay dan kuasa dikaji semula sebelum rekod dipaparkan. Fixture 120 rekod menghasilkan 50 calon pada halaman 20, 20 dan 10. | Team 2 perlu memadankan urutan tarikh tutup dan ID serta keutuhan versi overlay. Pemeriksaan audit meliputi larangan pelupusan dan akses silang daerah. |
| Jemputan P0 B | Integrasi terpilih daripada PR #80 menilai bukti, penerima, pemberi, sesi dan tempoh sah pada pagar pangkalan data sebelum komit. Ujian mengesahkan rollback apabila verdict luput selepas penulisan penerimaan. | Pagar menggunakan jam nyata PostgreSQL. Team 3 perlu menyemak replikasi Oracle dan PostgreSQL pada calon yang sama sebelum menutup P0. |
| Principal scanner | Integrasi terpilih daripada PR #81 menambah fungsi lock tetap, tanpa akses ubah jadual kuasa untuk pengimbas. Skrip grant hanya untuk pangkalan data ujian khusus. | Model keistimewaan hos produksi dan penerimaan penyedia kuarantin kekal pada JTIK. Uji semula pemisahan peranan migrasi, API dan pengimbas dalam penerimaan. |

Pemangku dan penyerahan, lampiran BKT, refund/dispute dan pelarasan, kelulusan buka semula serta replay melebihi 500 acara masih terbuka. Outbox SKB diuji melalui penerbitan SKB sebenar dalam aliran latihan. Satu milisaat sebelum tengah malam Malaysia, baris masih menunggu. Tepat pada sempadan, dua worker menghasilkan satu penghantaran Mailpit dan larian ulangan tidak menghantar semula. Kontrak dan mock integrasi lengkap serta keserasian PDF Han/Jawi merentas pembaca masih belum diterima. Tiada perubahan pada renderer surat. Jadual kuasa dan polisi rasmi kekal dalam [daftar keputusan](STAYLINK-OWNER-DECISIONS-CORE.md).

### Ujian prestasi P1 dan pengesahan PDF

Laporan PPSK SPU diuji pada PostgreSQL sintetik, 25 permintaan untuk setiap kombinasi volum dan konkurensi melalui suntikan Fastify. Status dan kiraan respons disahkan. Ukuran p95 dalam ms:

| Kes | PR #82, konkurensi 1 / 5 | Calon, konkurensi 1 / 5 |
| --- | --- | --- |
| 100 | 21.94 / 56.83 | 47.74 / 78.69 |
| 1,000 | 373.23 / 497.33 | 58.73 / 70.66 |
| 5,000 | HTTP 500 P2028 pada larian konkurensi 1; konkurensi 5 tidak diteruskan | 92.33 / 139.79 |

Analisis interim pada 5,000 kes menunjukkan join anti berulang dengan 25 juta penolakan padanan, serta kos JIT 1,059 ms. Calon membentuk set pembetulan sekali dan melumpuhkan JIT hanya bagi transaksi laporan PostgreSQL. Pada pelan akhir 5,000 kes, SQL mengambil 32.184 ms tanpa JIT. Larian dibuat secara berasingan pada hos ujian bersama. Prestasi untuk volum kecil tidak bertambah baik pada larian ini. Bukti belum meliputi campuran semua daerah, syarikat dan dokumen sebenar.

PDF prototaip enam halaman disemak secara terasing menggunakan Ghostscript, MuPDF, pypdf dan bukti Poppler terdahulu. Ghostscript memproses semua halaman. MuPDF dan pypdf mengekstrak 120 baris Han dan amaun mengikut turutan. MuPDF mengembalikan 120 frasa Jawi mengikut tertib logik, tetapi pypdf gagal mengembalikan sebarang frasa Jawi lengkap. Renderer v1/v2 dan alternatif UTF-8 kekal pada laluan aplikasi.

### Kontrak penyedia latihan

`apps/api/src/synthetic-provider-fixture.ts` menentukan enam kontrak luar talian untuk MBSPPay, AI Pre-Check, tandatangan, SMTP, GIS dan SSO. Setiap respons mesti sepadan dengan ID permintaan, jenis penyedia dan medan korelasi yang berkaitan. Ujian mengesahkan hasil sah, replay tanpa memanggil pengangkutan lagi, penolakan replay dengan input berubah, timeout dengan abort, pemulihan selepas kegagalan, respons tidak sah dan gerbang tertutup di luar `NODE_ENV=test`. Bukti untuk AI kekal terikat kepada semakan manusia. SMTP fixture hanya menerima alamat `@example.test`. Modul kontrak digunakan oleh suite ujian. Penyambungan kepada workflow produksi, spesifikasi penyedia sebenar, audit bebas dan penerimaan integrasi masih terbuka.

## Calon modul perniagaan berasaskan PR #85

Cabang `issue-68-business-module-completion` meneruskan serah tugas, lampiran BKT, pelarasan kewangan, pembukaan semula dan notis outbox untuk data sintetik. [Matriks penerimaan, inventori FA-02 dan kontrak Team 2](STAYLINK-BUSINESS-MODULES.md)
