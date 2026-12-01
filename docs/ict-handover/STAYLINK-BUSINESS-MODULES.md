# Penerimaan modul perniagaan latihan STAYLink MBSP

Calon `issue-68-business-module-completion` bertindan pada PR #85, SHA `40f03fb2e745550133b50ac56ab58cac167554e7`. Perbincangan PR #86 pada `b3de7680a45c299a01c9cd893bbcca8bf3b3effa` menjadi rujukan pengasingan akaun outbox. Dapatan P0 keseluruhan tertakluk kepada semakan bebas Team 3. Complete Release dan Go Live kekal **NO-GO**. Personal Demo kekal ditangguhkan. [Issue #68](https://github.com/BangunanDotCom/sipintar-mbsp/issues/68) · [PR #85](https://github.com/BangunanDotCom/sipintar-mbsp/pull/85) · [PR #86](https://github.com/BangunanDotCom/sipintar-mbsp/pull/86)

| Modul | Skop calon PostgreSQL sintetik | Bukti untuk semakan |
| --- | --- | --- |
| Serah tugas dan pertukaran daerah | PPSK sumber menawarkan penyerahan. PIC sasaran yang aktif memutuskan dengan MFA. Sejarah dan versi kekal. Penerimaan mengalihkan semakan kepada PIC sasaran dan PPSK daerah semasa serta merentasi versi pembetulan. Pelantikan yang luput atau dibatalkan tidak memberikan kuasa. Pendaftaran selepas pertukaran daerah kekal ditutup sehingga pelantikan teknikal hiliran dapat disalurkan dengan selamat. | `tests/api.test.ts`, `tests/e2e/case-transfers.spec.ts`. Ulang tawaran serentak, penolakan silang skop, pertukaran pelantikan dan kegagalan menulis audit. |
| Lampiran BKT | Muat naik PDF berhad dan kuarantin; kandungan dan SHA-256 terikat kepada versi dan slot. Muat turun memerlukan CLEAN yang sah untuk bait yang sama. Snapshot KP mengikat ID dan hash lampiran; penggantian tidak mengubah snapshot terdahulu. | `tests/synthetic-completion-api.test.ts`, `tests/e2e/synthetic-completion.spec.ts`, `scripts/rehearse-synthetic-restore.sh`. Bezakan verdict fixture daripada daemon pengimbas yang diluluskan. |
| Refund, dispute dan pelarasan | Permintaan pemohon, semakan PIC, keputusan PPSK bebas, pelarasan baki integer sen atas resit dan eksport per kes. Jurnal adalah append-only. Resit dan invois asal kekal. | `tests/synthetic-completion-api.test.ts`, `tests/e2e/synthetic-completion.spec.ts`, [kontrak kewangan](STAYLINK-SYNTHETIC-FINANCIAL-ADJUSTMENTS.md). Dasar serta pembayaran sebenar kekal dilumpuhkan. |
| Pembukaan semula | Permintaan dan keputusan bebas, legal hold, hubungan draf penerus kepada rekod asal, surat asal dan sejarah versi kekal. Kelulusan tidak mewariskan kuasa wakil. Pelupusan kekal ditutup. | `tests/synthetic-record-reopen.test.ts`, `tests/synthetic-completion-api.test.ts`, `tests/e2e/synthetic-completion.spec.ts`. Ulang legal hold, luput kuasa dan kelulusan serentak. |
| Notis serah tugas | Outbox berkongsi worker latihan. Penerima dipastikan semula daripada acara dan pelantikan sebelum penghantaran loopback Mailpit. Notis lapuk boleh dibatalkan. Penghantaran SMTP yang meragukan kekal UNCERTAIN. | `tests/api.test.ts` meliputi deduplikasi dua worker, tawaran dan penerimaan, pembatalan selepas perubahan penerima, serta ketidakpastian SMTP. |
| FA-02 dan keselamatan | Perubahan pegawai menggunakan gerbang transaksi yang menyemak sesi, MFA, peranan, skop dan tempoh kuasa. Akses dokumen menyemak hash dan kelayakan sebelum mula menghantar bait. | Inventori di bawah melanjutkan [inventori PR #85](STAYLINK-FEATURE-COMPLETION.md#inventori-gerbang-mutasi-pegawai). Semakan bebas Team 3 dan padanan Oracle masih terbuka. |

## Inventori HTTP yang menulis data

Laluan di bawah menggunakan awalan `/api`. Laluan `/synthetic-portal` merupakan latihan. GET muat turun yang mencatat audit ditandakan secara berasingan.

| Kumpulan | Laluan | Kawalan penulisan |
| --- | --- | --- |
| Identiti dan sesi | POST `/auth/register`, `/auth/login`, `/auth/logout`, `/auth/role`, `/auth/activate`, `/auth/recover`, `/auth/password`, `/auth/mfa/setup`, `/auth/mfa/verify`, `/auth/mfa/recovery` | Sesi, token terhad, MFA, Origin/CSRF dan had permintaan mengikut laluan. Laluan pra-sesi mempunyai bukti token atau pengesahan sendiri. |
| Profil, notifikasi dan organisasi | POST `/profile/identification`, `/notifications/:id/read`, `/companies`, `/companies/:id/representatives`; PATCH `/profile`, `/companies/:id` | Pemilik, akses syarikat atau tindakan pengurusan syarikat yang dibenarkan. |
| Jemputan | POST `/companies/:id/invitations`, `/company-invitations/accept` | Keahlian atau mandat sah, token terikat, bukti terkini dalam transaksi. POST `/company-invitations/preview` ialah bacaan token. |
| Bukti wakil | POST `/companies/:id/documents`, `/companies/:id/documents/:documentId/revoke`, `/representations/:id/verify` | Akses syarikat, pengesah bebas, gerbang P0 dan semakan kuasa akhir mengikut tindakan. |
| Draf permohonan | POST `/application-drafts`, `/application-drafts/:id/submit`; PATCH `/application-drafts/:id`; PUT `/application-drafts/:id/premises`, `/floors` dan `/units` di bawah ID draf | Skop draf, versi optimistik dan kuasa wakil pada gerbang penyerahan. |
| Pentadbiran | POST `/admin/officers`, `/admin/users/:id/mfa-reset`, `/admin/users/:id/roles`, `/areas`, `/areas/assign`, `/templates`, `/templates/:id/versions`, `/template-versions/:id/activate`, `/config/:scope`; PATCH `/admin/users/:id/status`; DELETE `/admin/appointments/:id` | Kebenaran spesifik, MFA, kunci pelaku/penerima dan pengesahan kuasa akhir seperti matriks PR #85. |
| Permohonan latihan | POST `/synthetic-portal/drafts/:id/evidence`, `/submit`, `/completion`, `/financial-adjustments` di bawah ID draf | Pemilik atau wakil sah, versi dan bukti terkini; transaksi menjurnal keputusan yang berkaitan. |
| Semakan dan lejar latihan | POST `/synthetic-portal/reviews/:id`, `/precheck`, `/billing`, `/financial-adjustments` di bawah ID serahan | Pengesahan pegawai dalam transaksi dan aturan pemisahan peranan. Ujian silang daerah dan luput pelantikan perlu ikut laluan. |
| Completion, rekod dan BKT | POST `/synthetic-portal/completion/:id`, `/records`, `/financial-ledger/reconciliation`, `/bkt-attachments` di bawah ID serahan; GET `/bkt-attachments/:attachment` di bawah ID serahan mencatat audit muat turun | Kuasa transaksi dan versi kes; laluan baca bait menyemak peranan, kuarantin, hash dan luput. |
| Serah tugas dan peringatan | POST `/synthetic-portal/case-transfers`, `/case-transfers/:id/decision`, `/inactive-drafts/:id/remind` | Kuasa PPSK/PIC mengikut tindakan, MFA, skop, lock dan versi; audit dan acara outbox dikomit bersama. |
| Audit akses | GET `/audit` bagi ICT, muat turun surat kuasa dan lampiran BKT | Semakan skop berkuasa sebelum merekodkan capaian atau penolakan dan sebelum menghantar bait. |
| Mesin | POST `/synthetic-portal/callbacks/payment/:id`, `/payment-second/:id` di bawah awalan callback | Tandatangan sintetik, semakan skop dan idempotensi; SMTP, pengimbas dan worker dilaksana melalui titik masuk tersendiri. |

## Kontrak penyelarasan

1. Serah tugas. Kekalkan ID serahan asal dan daerah sejarah snapshot. Migrasi `202611300010_case_transfers` dan `202611300011_case_transfer_history_guard` menetapkan satu tawaran tertunda bagi setiap serahan, versi berturutan, peranan yang berasingan dan keputusan atomik. Padankan semantik keunikan tawaran aktif dan kunci kes pada Oracle.
2. Lampiran. Migrasi `202611300040_training_bkt_attachments` mengikat slot, versi dan digest immutable kepada pemilikan kes dan versi KP. Padankan BLOB, keadaan kuarantin, lease pengimbas dan padanan digest sebelum penghantaran. Sahkan sempadan skop dan pemulihan payload secara terasing.
3. Kewangan. Migrasi `202611300020_synthetic_financial_adjustments` menambah jurnal terhadap resit tepat; lihat kontrak khusus. Padankan lock, kuota integer sen, idempotensi dan larangan mengubah rekod.
4. Rekod. Migrasi `202611300030_record_reopen_links` menggunakan pasangan unik serahan asal dan draf penerus. Kelulusan, log audit dan draf ditulis serentak. Ulang keadaan legal hold dan larangan mengubah rekod asal selepas restore.
5. Notis. Migrasi `202611300009_transfer_notices` menambah jenis acara yang terikat kepada ID serah tugas dan penerima. UTC di pangkalan data, tempoh lease, serta `UNCERTAIN` perlu sepadan. Pemasangan Oracle perlu membuktikan akaun worker tersendiri dengan akses minimum kepada keputusan kelayakan. Jangan beri baca terus kepada dokumen, snapshot atau audit mentah.

Team 3 boleh mengulang setiap baris matriks pada SHA calon dan membezakan bukti API, pelayar, data dipulihkan dan keistimewaan sesi fizikal. Penerimaan JTIK/Jabatan Bangunan tertakluk pada hos dan pengimbas diluluskan, akses rasmi pertukaran daerah, dasar legal hold/retensi dan keselamatan lampiran. Kewangan bertanggungjawab menerima kuasa operator, kesan refund/dispute terhadap kes dan perjanjian integrasi bayaran.

## Larian tempatan calon

- TypeScript, ESLint dan binaan Vite lulus. Binaan mengekalkan amaran saiz chunk peta sedia ada. Vitest biasa merekod 369 lulus dan tiga ujian yang memerlukan fixture khusus dilangkau pada konfigurasi biasa.
- API PostgreSQL merekod 106 lulus dan satu senario fixture warisan dilangkau. Senario warisan lulus dalam pangkalan data berasingan. Aliran Completion lulus dengan fixture SKB/Mailpit, retensi berisipadu dan modul perniagaan.
- Latihan pulih sandaran berasingan untuk data API dan Completion memadankan payload BKT, pautan KP, rekod kewangan dan buka semula, sejarah serah tugas, audit serta outbox. Pangkalan data sintetik sahaja digunakan.
- Kemas kini transitif `cross-spawn` daripada 7.0.6 kepada 7.1.2 menangani dapatan audit kritikal pada laluan pemasangan Windows. `npm audit` ulangan menemui sifar kelemahan. Latihan sempadan proksi TLS tempatan lulus.
- Ujian akaun worker PostgreSQL berasingan lulus. Penyambungan sebenar mengesahkan penolakan SELECT terhadap bait dokumen, snapshot penuh, audit mentah dan hash kata laluan, di samping penyampaian latihan oleh dua worker. [Kontrak pengasingan outbox](STAYLINK-TRAINING-OUTBOX-PROVIDER.md)
