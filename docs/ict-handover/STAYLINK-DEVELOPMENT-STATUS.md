# Status pembangunan keseluruhan STAYLink MBSP

Rekod untuk Issue #68, cabang `issue-68-advanced-functional`, berasaskan Draft PR #75 `78710c16340fa9c3280745b3c2ab2025041b288c`. Pembangunan latihan menggunakan PostgreSQL loopback, data sintetik dan Mailpit. **Complete Release dan Go Live kekal NO-GO. Personal Demo kekal ditangguhkan.** [Issue #68](https://github.com/BangunanDotCom/sipintar-mbsp/issues/68) · [PR #75](https://github.com/BangunanDotCom/sipintar-mbsp/pull/75) · [Audit #72](https://github.com/BangunanDotCom/sipintar-mbsp/pull/72)

## Inventori keseluruhan

| Skop | Dilaksana dan tahap bukti | Baki, risiko atau keputusan |
| --- | --- | --- |
| K01/K02 · Inventori dan kapasiti | Model sintetik bagi premis, identiti UUID unit/tingkat, pautan berbilang tingkat dan kiraan unit fizikal unik. | Pengesahan GIS dan daerah, kes warisan dan penerimaan lapangan. |
| K03/K07 · Wakil dan kuarantin PDF | PR #73 menyediakan ikatan bukti, MFA pegawai, semakan jemputan, kuarantin dan gerbang CLEAN. | P0 A/B memerlukan keputusan audit bebas pada calon yang sama, ClamAV serta proksi yang diluluskan dan Oracle SE2. |
| K04/K05 · Bukti dan akuan | Dokumen dan akuan latihan berversi dengan snapshot dan gerbang bukti. | Polisi dokumen rasmi, stor, AV, teks akuan dan data minimum memerlukan keputusan Jabatan Bangunan dan JTIK. |
| K06 · Draf, pembetulan dan penyerahan | Pemilik boleh menyimpan, menyambung dan membetulkan versi. Pemantauan 60 hari dalam kelompok ini membolehkan PPSK fixture melihat ID/versi/tempoh draf belum dihantar dalam daerah aktif dan menghantar peringatan lazim tanpa mengubah draf. | Skop penyelia bagi draf sebenar, pencetus SLA, aturan peralihan rasmi dan siri nombor rasmi memerlukan kelulusan. |
| K08 · Semakan dokumen, PIC dan PPSK | Sejarah semakan awal dan fallback manual pada PR #75, pengesahan manusia dan pemisahan peranan. | Penyedia AI rasmi dan tujuan pemprosesan; pengukuran prestasi individu memerlukan definisi dan kebenaran. |
| K09 · Kewangan | Invois, resit rekonsiliasi dan replay callback sintetik mengikut peringkat. Bayaran pertama RM50 bagi setiap UUID unit fizikal unik masih menjadi kadar latihan. Laporan menunjukkan kiraan penyelesaian bagi setiap peringkat. | Lejar perakaunan rasmi, transaksi gagal, refund/dispute, pengasingan peranan Kewangan, MBSPPay dan kadar kedua memerlukan kontrak serta kelulusan. |
| K10 · Skop pegawai | Sesi, MFA, pelantikan bertarikh dan kemas kini peranan sedia ada. Akses laporan baharu mematuhi ledger pelantikan fixture bagi daerah aktif. | Pemangku, delegasi sementara berbilang daerah dan pengagihan semula kes memerlukan matriks pemberi kuasa, skop, konflik serta revokasi yang dipersetujui. |
| K11 · Pekerja dan majikan | Ringkasan kapasiti latihan kekal berfungsi apabila data majikan ditinggalkan. | Skop kutipan pilihan dan kapasiti rasmi memerlukan keputusan JB/JTK dan Unit Rekod. |
| Rujukan, SLA dan BKT | Perancang dan Kejuruteraan dirujuk selari, ulasan umum/unit/tingkat dan snapshot KP tersedia. PR #75 mengekalkan snapshot versi KP apabila dipulangkan. Laporan baharu mengagregat rujukan dan kes belum selesai dengan ulasan tertunggak selepas tujuh hari. | Penerimaan dan penugasan BKT, peringatan SLA sebelum/selepas, eskalasi dan konsolidasi berjadual masih terbuka. |
| SK/SKB/Tangguh/Tolak dan surat | Keputusan bercampur, keluaran separa, surat induk dan susulan serta had enam bulan SKB dalam latihan. Surat baharu mengikat templat Unicode v2 pada jurnal SIGN. Preview pengguna Template Manager kekal berasingan daripada pengaktifan versi. Header `Content-Digest` mengesahkan bait PDF. | Fon LATIN/Latin Extended, Yunani, Cyrillic, Vietnam dan Devanagari tersedia. Han, Jawi dan skrip lain di luar fon v2 menggunakan teks asal UTF‑8 sebagai alternatif kepada PDF. Tandatangan rasmi, pengesahan sijil dan peraturan JK belum diterima. |
| Penutupan dan arkib | Aliran penutupan latihan dan had jurnal 499/500/501 pada PR #75. Arkib baharu ialah indeks baca sahaja kes latihan ditutup dengan semakan daerah dan bukti wakil semasa serta halaman SQL. | Legal hold, retensi, pembukaan semula, arkib objek dan pemulihan kunci memerlukan polisi Unit Rekod. Pengekalan dan pelupusan automatik kekal di belakang gerbang rasmi. |
| Dashboard dan laporan | Kiraan pangkalan data merangkumi semua serahan layak dalam daerah aktif dengan penapis tarikh MYT dan jenis bangunan. Status, bayaran, rujukan, SLA tertunggak dan penutupan tersedia dalam JSON/CSV. | Angka ialah ukuran jurnal latihan. Skop merentas daerah, metrik prestasi pegawai dan agregat SKB per unit masih terbuka. Kad kerja sedia ada kekal mempunyai had halaman. |
| Notifikasi dan pentadbiran | Peringatan draf menggunakan notifikasi portal dan transactional outbox latihan dengan satu entri per draf/versi. Worker berlease mempunyai maksimum lima percubaan, backoff bagi kegagalan sementara dan status `UNCERTAIN` tanpa penghantaran semula automatik. ICT boleh melihat agregat status. | Penjadual rasmi, penggantian semua aliran e-mel lama, pemantauan terperinci dan adapter SMTP rasmi belum diterima. SMTP latihan menggunakan Mailpit loopback. |

## Operasi latihan dan kontrak Team 2

- `STAYLINK_SYNTHETIC_REMINDERS=true` ialah opt-in latihan. `npm run training:reminders` mengimbas sehingga 25 draf layak, menjurnal portal dan outbox secara atomik, dan cuba menghantar kelompok e-mel. Ia memerlukan nama pangkalan data latihan yang sepadan, polisi semakan latihan, Mailpit `127.0.0.1:1025` dan SMTP produksi dimatikan. Calon modul perniagaan bertindan pada PR #85 menggunakan [login outbox latihan khusus](STAYLINK-TRAINING-OUTBOX-PROVIDER.md). Fasilitator boleh menjalankan perintah pada sela yang dipersetujui. Rekod `UNCERTAIN` perlu diperiksa dalam Mailpit sebelum pengendalian manual. Perubahan versi, pemilikan tidak layak atau akaun tidak aktif membatalkan penghantaran e-mel menunggu. Satu SMTP hantar dan komit DB tidak membentuk transaksi rentas sistem.
- `GET /api/synthetic-portal/reports/applications` menyediakan `from`, `to`, `category`, `district` dan `format`. `GET /api/synthetic-portal/reports/archive?page=n` menyediakan sehingga 20 kes ditutup per halaman. Agregat dan arkib menilai hubungan wakil aktif, ikatan ID/versi/hash, verdict CLEAN dan integriti bait sebelum mengira atau memaparkan kes. Pengukuran beban serta index/tuning untuk volume sebenar tertakluk JTIK.
- Team 2 perlu menyelaraskan `training_reminder_outbox` dengan penamaan Oracle `STL_`, kunci unik draf/versi, cap waktu UTC, semantik claim/lease, retry dan pembatalan. Penapis agregat memerlukan JSON_VALUE, tarikh MYT dan padanan hash BLOB dengan keistimewaan yang diluluskan. `SYNTHETIC-DECISION-LETTER-v1` kekal untuk acara lama; `v2` diperlukan bagi SIGN baharu. Kesetaraan Oracle belum diuji bagi kontrak ini. [Calon Oracle PR #74](https://github.com/BangunanDotCom/sipintar-mbsp/pull/74)

## Kriteria bukti

- Ujian API meliputi lebih 50 serahan, penolakan daerah lain dan penapis tarikh MYT, rollback ketika notifikasi gagal, pemprosesan serentak, retry dan pembatalan selepas perubahan draf. Semakan PDF meliputi versi, determinisme, digest dan akses pengurus templat.
- Ujian Completion meliputi arkib mengikut skop, bayaran tiruan, keputusan dan surat. Rehearsal restore menyemak fingerprint outbox dan status penghantaran bagi migrasi ini.
- Gunakan [Actions cabang](https://github.com/BangunanDotCom/sipintar-mbsp/actions/workflows/staylink-synthetic-uat.yml?query=branch%3Aissue-68-advanced-functional) untuk memadankan keputusan dengan SHA terkini. Penerimaan bebas masih diperlukan bagi P0 dan gerbang operasi sebenar.


## Jejak binaan

- Komit fungsi `8fdced3` dan komit ujian/matriks `8e3964e` berada dalam cabang semakan yang berlapis pada PR #75. Saluran penciptaan Draft PR melalui API memulangkan HTTP 403 dalam persekitaran semasa. [Bandingkan calon dengan PR #75](https://github.com/BangunanDotCom/sipintar-mbsp/compare/issue-68-functional-development...issue-68-advanced-functional?expand=1)
- Regresi tempatan untuk calon ini merekod 358 Vitest lulus, 98 API PostgreSQL lulus, satu aliran Completion berpaket lulus, TypeScript, lint dan build lulus serta `npm audit` melaporkan 0 kelemahan. Ujian CLI Mailpit menghantar sekali sahaja dalam dua larian. Semak CI pada SHA semasa untuk regresi pelayar dan keputusan penerimaan akhir.

## Calon core berasaskan PR #76

Cabang `issue-68-core-functional-completion` bermula pada Draft PR #76 `945645449aa15ed2b95e9dd53325c7884ba5eddd`. Status di bawah digunakan mengikut skop fungsi. `SIAP DIUJI` merujuk bukti sintetik pada calon dan `SIMULASI` merujuk proses makmal yang menggantikan sistem rasmi. [PR #76](https://github.com/BangunanDotCom/sipintar-mbsp/pull/76) · [Perbandingan calon](https://github.com/BangunanDotCom/sipintar-mbsp/compare/issue-68-advanced-functional...issue-68-core-functional-completion?expand=1)

| Keperluan | Lokasi dan bukti PostgreSQL | Status | Oracle, risiko dan baki |
| --- | --- | --- | --- |
| K01 premis, fi dan GIS | `premises.ts`, K02 Vitest, PostgreSQL dan Playwright menguji inventori dan fi unik | SIMULASI | GIS dan sempadan berkuasa menunggu integrasi. |
| K02 identiti unit/tingkat | `premise-{floors,units}.ts`, ujian UUID, pautan dan save serentak | SIAP DIUJI | Semantik warisan dan parity Oracle tertakluk Team 2. |
| K03 wakil dan K07 kuarantin | `delegation-*`, PR #73 dan matriks A/B | SEPARA SIAP | Team 3, ClamAV/proksi dan Oracle SE2 masih gerbang P0. |
| K04 bukti dan K05 akuan | `synthetic-submissions.ts` dan ujian versi, scope, rollback serta idempotensi | SIMULASI | Polisi bukti, stor dan akuan rasmi tersekat pada keputusan. |
| K06 permohonan/draf/pembetulan | `application-drafts.ts`, `synthetic-portal-review.ts`, outbox PR #76 | SIAP DIUJI | Skop draf sebenar dan penomboran rasmi menunggu penerimaan. |
| K08 AI dan semakan manusia | `synthetic-precheck.ts` dan sejarah manual PR #75 | SIMULASI | Penyedia AI sebenar menunggu integrasi dan kelulusan tujuan. |
| K09 jurnal bayaran | `synthetic-financial-journal.ts`, `synthetic-portal-billing.ts`, migrasi `202611260002_core_training_journals`. Ujian Completion meliputi kedua-dua invois/resit dalam integer sen, rollback resit, replay dan penolakan UPDATE/DELETE. PPSK fixture mempunyai CSV berskop. | SIMULASI | Lejar baharu merakam transaksi baharu. Rekod invois lama kekal pada jurnal terdahulu; belum ada backfill. Refund/dispute, pelarasan dan MBSPPay rasmi masih `BELUM MULA` atau `MENUNGGU INTEGRASI`. |
| K10 pegawai | `routes.ts`, semakan bertindih fixture pada peranan/skop sama, pelantikan/pembatalan dan audit atomik. Ujian API menguji dua permintaan bersaing, skop berlainan dan sesi dipadam selepas revokasi. | SEPARA SIAP | Pemangku dan serahan tugas pelbagai daerah memerlukan matriks kuasa dan parity Oracle. |
| K11 majikan | Fixture kapasiti dan surat latihan berfungsi tanpa data majikan. | SIAP DIUJI | Kutipan pilihan rasmi dan asas kuasa masih menunggu pemilik. |
| BKT, pemulangan ulasan dan KP | `synthetic-completion.ts` dan `SyntheticCompletion.tsx`. Intake Urus Setia, penerimaan oleh jabatan ditugaskan, pemulangan oleh PIC, resubmission, jejak versi, snapshot KP dan tujuh hari diuji PostgreSQL. | SIMULASI | Lampiran BKT, konsolidasi berjadual dan kontrak rasmi tersekat. |
| Notifikasi dan SLA | Outbox PR #76 diperluas oleh `training-technical-reminders.ts`. Peringatan sebelum/selepas SLA dan eskalasi dijadualkan pada REFER/REREFER. Worker mengesahkan pelantikan, daerah, epoch rujukan, kelayakan wakil dan ulasan tertunggak. Ujian mengesahkan dua worker menghasilkan satu penghantaran dan kes ditutup membatalkan acara tertunda. | SIMULASI | Acara pembetulan, SKB, invois, keputusan dan penutupan belum dipindah ke outbox baharu. Kontrak SMTP rasmi menunggu integrasi. |
| Penutupan/arkib | `synthetic-record-overlay.ts`, `SyntheticCompletionTools.tsx`. PPSK fixture boleh merekod tahanan, pelepasan dan permohonan buka semula dengan sebab, versi dan audit capaian. Ujian mengekalkan keputusan asal serta penutupan. Had 499/500/501 diuji semula. | SIMULASI | Dasar retensi, pelupusan, kelulusan buka semula dan pemulihan fail rasmi masih tersekat. |
| Templat dan PDF | `synthetic-letter-pdf.ts` dan PR #76. v1/v2, preview dan digest dikekalkan. Ujian Completion menyemak surat induk/susulan. | SEPARA SIAP | Han/Jawi dan aliran kelulusan empat mata masih terbuka. |
| Dashboard dan adapter rasmi | `synthetic-analytics.ts` daripada PR #76 serta pemantauan worker latihan dan lejar baharu. | SEPARA SIAP | Statistik rentas daerah, SKB terperinci dan prestasi rasmi terbuka; adapter sebenar `MENUNGGU INTEGRASI`. |

Gerbang opt-in ialah `STAYLINK_SYNTHETIC_BKT=true`, `STAYLINK_SYNTHETIC_RECORDS=true`, `STAYLINK_SYNTHETIC_APPOINTMENT_CONFLICTS=true` dan `STAYLINK_SYNTHETIC_REMINDERS=true`. Worker latihan hanya menggunakan Mailpit loopback. Tetingkap lalai peringatan teknikal ialah 24 jam sebelum SLA, ketika SLA tamat, dan eskalasi 24 jam selepasnya. `STAYLINK_SYNTHETIC_TECH_PRE_HOURS`, `STAYLINK_SYNTHETIC_TECH_LATE_HOURS` dan `STAYLINK_SYNTHETIC_TECH_ESCALATION_HOURS` menerima integer terbatas. Rekod tidak pasti kekal `UNCERTAIN`.

Team 2 perlu menyelaraskan i) jadual lejar append-only dengan keunikan `submission/stage/event` dan `invoice/event`, ii) deduplikasi outbox baharu serta backfill kunci `draft:<id>:<version>` bagi rekod lama, iii) replay untuk `RECEIVE_BKT`, `ACK_REFERRAL`, `RETURN_COMMENT`, epoch rujukan dan had Completion 500, dan iv) peralihan audit rekod yang bebas daripada snapshot keputusan. Oracle belum diuji bagi perubahan ini.

A. Fungsi sintetik yang disenaraikan boleh disemak pada cabang calon. B. Penerimaan makmal merujuk ujian PostgreSQL, Playwright dan CI yang sepadan dengan SHA. C. Audit bebas P0 kekal terbuka. D. Penerimaan integrasi rasmi bergantung pada penyedia dan hos yang diluluskan. E. Complete Release, Go Live dan Personal Demo kekal tertakluk pada gerbang operasi pemilik. [Daftar keputusan pemilik](STAYLINK-OWNER-DECISIONS-CORE.md) · [CI cabang](https://github.com/BangunanDotCom/sipintar-mbsp/actions/workflows/staylink-synthetic-uat.yml?query=branch%3Aissue-68-core-functional-completion)

Jejak calon ini merangkumi komit fungsi `6aeef89`, ujian dan matriks `da6e285`, pengesahan semula worker `a5bcba2`, dan barisan intake BKT `96c27aa`. Regresi tempatan merekod 358 Vitest lulus, 99 API PostgreSQL lulus, satu aliran API Completion dan dua aliran HTTPS lulus. Ujian naik taraf salinan PR #76 mengekalkan ketiga-tiga rekod outbox dengan kunci deduplikasi yang dijangka. Pulih sandaran calon menyamai fingerprint lejar, audit rekod dan outbox. `npm audit` melaporkan 0 kelemahan. GitHub API memulangkan HTTP 403 ketika Draft PR diminta melalui GraphQL dan REST. [Semak calon dibandingkan dengan PR #76](https://github.com/BangunanDotCom/sipintar-mbsp/compare/issue-68-advanced-functional...issue-68-core-functional-completion?expand=1)

## Calon penyatuan berasaskan PR #77

Cabang `issue-68-system-consolidation` mengekalkan sejarah PostgreSQL PR #69, #73, #75, #76 dan #77. Ia menambah dry-run padanan lejar, backfill per serahan melalui opt-in latihan dan jadual konsolidasi BKT/Kertas Pertimbangan berskop. Indeks audit baharu menyokong carian jurnal berdasarkan kes, tindakan dan hasil. [Matriks penerimaan sistem dan bukti](STAYLINK-SYSTEM-ACCEPTANCE-MATRIX.md)

## Calon baki fungsi berasaskan PR #79

Calon `issue-68-remaining-functional-completion` menambah peringatan kes pemohon dalam outbox tunggal, semakan akhir kuasa bagi tindakan semakan, bil dan Completion serta penapis retensi latihan PPSK yang mengambil kira legal hold dan permohonan buka semula. Audit P0 bebas, penerimaan integrasi rasmi dan kesetaraan Oracle masih terbuka. Complete Release dan Go Live kekal NO-GO. [Matriks dan baki fungsi](STAYLINK-SYSTEM-ACCEPTANCE-MATRIX.md)

## Calon pembetulan akhir daripada PR #82

Cabang `issue-68-final-functional-closure` menyelesaikan ketidakpadanan SLA selepas pemulangan ulasan dan pagination retensi. Ia turut membawa pagar waktu penerimaan jemputan dan pengasingan pengimbas PostgreSQL daripada perubahan terpilih PR #80/#81. Audit bebas dan kesetaraan provider masih terbuka. [Matriks penerimaan](STAYLINK-SYSTEM-ACCEPTANCE-MATRIX.md)

Kontrak ujian luar talian untuk enam penyedia kini tersedia dengan audit korelasi respons, replay dan timeout. Perjalanan workflow melalui adapter rasmi masih belum diterima. [Bukti kontrak penyedia](STAYLINK-SYSTEM-ACCEPTANCE-MATRIX.md#kontrak-penyedia-latihan)

## Pelantikan latihan dan replay bersegmen daripada PR #83

Calon `issue-68-complete-remaining-features` meliputi pelantikan pemangku/sementara, notis bermula dan revokasi, gerbang mutasi pegawai, replay PostgreSQL sehingga 5,000 acara serta regresi HTTPS dua konteks syarikat. [Matriks kelompok dan gerbang FA-02](STAYLINK-FEATURE-COMPLETION.md)

## Calon modul perniagaan berasaskan PR #85

Cabang `issue-68-business-module-completion` meneruskan serah tugas, lampiran BKT, pelarasan kewangan, pembukaan semula dan notis outbox untuk data sintetik. [Matriks penerimaan, inventori FA-02 dan kontrak Team 2](STAYLINK-BUSINESS-MODULES.md)
