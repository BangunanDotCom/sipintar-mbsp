# Kesetaraan fungsi dan prestasi Oracle

Calon ini bertindan pada PR #84 `1d9ac409ad5526d62c5465d5795ce98d7a79955a`. Perbandingan kod berpandukan kontrak PR #85 `40f03fb2e745550133b50ac56ab58cac167554e7` dan dapatan audit PR #72 `33b962638ab7c62eba084ca948296bf8aa28d794`. [Draft PR #86](https://github.com/BangunanDotCom/sipintar-mbsp/pull/86) · [Audit Team 3](https://github.com/BangunanDotCom/sipintar-mbsp/blob/33b962638ab7c62eba084ca948296bf8aa28d794/docs/audit-pr67/PENUTUPAN-KECACATAN-PR81-84.md)

## Punca dan perubahan prestasi

- Pada 5,000 kes, baseline menjalankan 26 pertanyaan kelayakan termasuk halaman kosong dan 25 pertanyaan audit. Pelan Oracle `2c0gjq4ruumvu` menggunakan imbasan penuh serahan bagi setiap halaman 200 kes. Audit `8318pg3bqz5sz` turut menggunakan imbasan penuh dan evaluasi JSON untuk setiap kumpulan.
- Calon menjalankan satu pertanyaan laporan dengan cursor dan saiz bacaan 750. Pelan `g7kwr0q350cy9` menggunakan `STL_IX_REPORT_SCOPE` untuk julat serahan dan `STL_IX_AUDIT_CASE_LOOKUP` untuk peristiwa audit yang relevan. Medan JSON jurnal hanya dinilai untuk tindakan Completion. Semakan sesi, daerah, kes aktif dan bukti syarikat kekal pada laluan asal. Semakan dokumen syarikat masih melibatkan pembacaan bukti aktif secara berasingan jika diperlukan.
- Membina skema Zod berulang kali untuk 5,000 snapshot mengambil 1,105–1,462 ms dalam probe Node. Calon menggunakan skema yang sama tanpa membina semula per kes. Percubaan antara yang memendekkan atau menggantikan LOB tidak dikekalkan. Snapshot asal tetap dipulangkan daripada Oracle dan disahkan dengan parser yang sama.
- Statistik Oracle daripada `V$SQL` merekodkan 819 eksekusi dan 2,741 fetch tambahan untuk SQL laporan dalam larian calon tiga daerah. Bacaan `V$SESSTAT` mengesan round trip, bait, logical reads dan PGA daripada runtime makmal. Sampel setiap kira-kira 750 ms tidak melihat sesi yang disekat dalam 100 interval baseline dan 60 interval calon. Peak PGA yang disampel meningkat daripada kira-kira 5.0 MiB kepada 40.4 MiB per sesi. Untuk 5,000 kes SPU pada konkurensi tiga, peak RSS proses Node turun daripada 487 MiB kepada 276 MiB. Pool Oracle kekal tiga sambungan, pool PostgreSQL menggunakan sehingga lima.

## Keputusan makmal sebelum dan selepas

Setiap sel mempunyai dua larian dan lima gelombang setiap larian. Konkurensi 1, 3 dan 5 menghasilkan 10, 30 dan 50 respons setiap sel. Fixture mengandungi 5,000 kes individu berdaftar bagi setiap daerah SPU, SPT dan SPS dengan kategori unik, tarikh yang sama, satu peristiwa pendaftaran per kes dan payload tambahan kira-kira 1.3 KiB. Oracle menggunakan semula baris yang sama sebelum dan selepas. PostgreSQL menggunakan fixture dengan bentuk, tarikh dan kardinaliti yang sama. Warm-up dan semua respons berjaya disemak terhadap bilangan kes. Ukuran Fastify inject meliputi API dan pangkalan data lokal tanpa proksi, fail atau beban tulis.

Jadual memaparkan p50/p95/p99 dalam milisaat bagi respons berjaya. 810 permintaan calon Oracle dan 810 PostgreSQL menerima HTTP 200. SPU baseline menggunakan ulangan terkawal berurutan. SPT dan SPS menggunakan pengukuran awal sebelum pengoptimuman, dan sebahagian tempohnya bertindih dengan percubaan pengasingan punca. Perbandingan paling ketat ialah SPU. Sembilan respons 503 pada baseline SPT konkurensi lima kekal direkodkan di luar persentil.

| Daerah | Kes | Konkurensi | Oracle #84 | Oracle calon | PostgreSQL rujukan | Respons gagal Oracle #84 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| SPU | 100 | 1 | 147/257/257 | 18/24/24 | 44/52/52 | 0 |
| SPU | 100 | 3 | 196/322/325 | 30/75/139 | 53/74/84 | 0 |
| SPU | 100 | 5 | 202/331/398 | 30/49/56 | 68/100/126 | 0 |
| SPU | 1,000 | 1 | 374/713/713 | 49/153/153 | 73/87/87 | 0 |
| SPU | 1,000 | 3 | 657/733/736 | 74/91/91 | 90/131/131 | 0 |
| SPU | 1,000 | 5 | 689/1181/1237 | 91/171/251 | 129/148/148 | 0 |
| SPU | 5,000 | 1 | 1288/1592/1592 | 150/218/218 | 244/275/275 | 0 |
| SPU | 5,000 | 3 | 2836/3988/4119 | 225/430/465 | 259/326/343 | 0 |
| SPU | 5,000 | 5 | 3058/5299/6120 | 285/530/534 | 379/456/474 | 0 |
| SPT | 100 | 1 | 74/111/111 | 18/22/22 | 43/59/59 | 0 |
| SPT | 100 | 3 | 150/276/352 | 26/83/118 | 56/75/91 | 0 |
| SPT | 100 | 5 | 139/252/286 | 37/62/72 | 76/95/107 | 0 |
| SPT | 1,000 | 1 | 415/548/548 | 42/127/127 | 50/61/61 | 0 |
| SPT | 1,000 | 3 | 940/1013/1016 | 68/81/82 | 81/101/102 | 0 |
| SPT | 1,000 | 5 | 908/1566/1728 | 82/153/181 | 120/196/206 | 0 |
| SPT | 5,000 | 1 | 3071/4899/4899 | 182/456/456 | 122/141/141 | 0 |
| SPT | 5,000 | 3 | 4202/5822/5912 | 217/296/310 | 191/228/233 | 0 |
| SPT | 5,000 | 5 | 5757/7795/7832 | 291/526/545 | 318/423/485 | 9 |
| SPS | 100 | 1 | 199/330/330 | 18/22/22 | 44/82/82 | 0 |
| SPS | 100 | 3 | 460/535/653 | 29/94/128 | 65/81/89 | 0 |
| SPS | 100 | 5 | 563/1062/1108 | 32/131/143 | 84/119/120 | 0 |
| SPS | 1,000 | 1 | 763/1458/1458 | 48/57/57 | 60/103/103 | 0 |
| SPS | 1,000 | 3 | 848/2305/2316 | 72/85/90 | 91/142/143 | 0 |
| SPS | 1,000 | 5 | 971/1559/1750 | 73/138/190 | 123/301/330 | 0 |
| SPS | 5,000 | 1 | 1360/2126/2126 | 147/238/238 | 162/191/191 | 0 |
| SPS | 5,000 | 3 | 2894/5158/5191 | 244/318/372 | 193/242/245 | 0 |
| SPS | 5,000 | 5 | 3055/5368/5507 | 292/507/587 | 315/439/440 | 0 |

Pada 5,000 kes SPU dan konkurensi tiga, p95 3,988 → 430 ms, penurunan 89.2%. Nilai selepas perubahan pada 5,000 kes paling tinggi ialah 530 ms di seluruh sel. Audit bebas terdahulu mengukur Oracle 3,616 ms dan PostgreSQL 238 ms pada fixture lebih pendek. Cadangan awal untuk ujian kapasiti staging ialah p95 laporan di bawah 2 saat pada 5,000 kes setiap daerah dan konkurensi tiga, dengan p99, queue timeout, PGA dan ruang Temp turut diukur. JTIK perlu menetapkan SLO operasi selepas volum campuran syarikat/individu, masa tulis dan scanner serentak, data lama, failover dan beban INDECS diuji.

Jalankan `scripts/benchmark-provider-reports.ts` dengan pemasangan dan akaun makmal sedia ada seperti dokumentasi PR #84. Tetapkan `STAYLINK_BENCH_RUN` kepada ID unik untuk menyemai, `STAYLINK_BENCH_REUSE=true` untuk menggunakan semula fixture dalam perbandingan, dan `STAYLINK_BENCH_WAVES=5` serta `STAYLINK_BENCH_REPEATS=2` bagi protokol di atas. Setiap proses menggunakan PPSK dengan pelantikan sepadan `STAYLINK_SYNTHETIC_DISTRICT`. Jalankan baseline dan calon secara berurutan, simpan status HTTP bersama persentil, dan gunakan akaun pemerhati DBA berasingan untuk pelan dan sesi. Akaun aplikasi kekal tanpa akses pandangan DBA.

## Matriks kontrak PR #85

| Fungsi | PostgreSQL | Oracle Free | Had kontrak |
| --- | --- | --- | --- |
| Pemangku dan pelantikan sementara | PASS makmal | PASS makmal | Pelantikan sintetik berbatas masa, konflik tempoh dan revokasi sesi. |
| Penugasan beberapa daerah | PASS makmal | PASS makmal | Satu baris per peranan dan daerah. Ujian silang daerah memeriksa pemisahan kuasa. |
| Notifikasi pelantikan dan revokasi | PASS makmal | PASS makmal | Outbox START/REVOKE pada transaksi sama, tuntutan dan penyerahan tertakluk syarat penerima. |
| Jurnal Completion melebihi 500 acara | PASS makmal | PASS makmal | Replay 499/500/501/1,000/5,000, segmen 250, maksimum 5,000 acara dan 8 MiB. Ujian menolak 5,001, duplikasi, peranan salah dan payload melebihi had. |
| Pemindahan kes dan serah tugas | BLOCKED | BLOCKED | PR #85 menyediakan pelantikan. Kontrak pemilik kes, kebenaran pindah dan audit serah tugas masih diperlukan. |
| Lampiran BKT | BLOCKED | BLOCKED | Menunggu kontrak versi lampiran, kuarantin, skop dan rekod audit. |
| Refund | BLOCKED | BLOCKED | Menunggu lifecycle pembayaran dan kuasa kelulusan yang dipersetujui. |
| Dispute | BLOCKED | BLOCKED | Menunggu peristiwa pertikaian, status dan penyelesaian. |
| Reversal | BLOCKED | BLOCKED | Menunggu semantik transaksi balikan dan idempotensi. |
| Pelarasan | BLOCKED | BLOCKED | Menunggu jurnal pelarasan dan pemisahan pelulus Kewangan. |
| Kelulusan buka semula | BLOCKED | BLOCKED | Permintaan dan penapisan retensi sudah ada. Kelulusan bebas dan versi baharu masih menunggu kontrak. |
| Notifikasi pindah kes | BLOCKED | BLOCKED | Bergantung kepada kontrak pemindahan, penerima dan deduplikasi. |

## Kuasa akhir dan outbox SKB

- FA-02 menyemak semula pengguna aktif, sesi, MFA, role dan pelantikan dengan masa pangkalan data selepas penulisan sementara. Gerbang terpakai pada jemputan pegawai, penggantungan dan pengaktifan semula, reset MFA, pelantikan dan revokasi role, kawasan, templat dan konfigurasi. Ujian PostgreSQL dan Oracle menunjukkan luput semasa transaksi menggulung status, pemadaman sesi, audit dan notifikasi. Kegagalan disebabkan oleh revokasi pada sela autorisasi turut diuji.
- Pengesahan surat kuasa oleh PIC menyemak semula pelantikan, verdict CLEAN dan kaitan bukti asal selepas penulisan sementara. 30 ujian fokus P0 lulus merentas kedua-dua penyedia. Empat daripadanya menguji luput pelantikan atau verdict selepas perubahan pengesahan dan audit sementara. Ujian memastikan versi, bukti, audit kejayaan dan notifikasi tidak berubah.
- Oracle Free dan Mailpit mengesahkan enam senario SKB. SIGN menjadualkan satu rekod untuk tengah malam MYT pada hari selepas tarikh tamat. Jam SQL fixture menguji tepat sebelum, pada dan selepas sempadan. Dua worker menghasilkan satu mesej SMTP sebenar dan satu notifikasi. Ujian berasingan dengan `SYSTIMESTAMP` biasa mengesahkan penghantaran bagi datum luput lampau. Ini membuktikan semantik masa sempadan dan penghantaran SMTP secara berasingan tanpa menunggu tengah malam sebenar.
- Penerima tidak disahkan dan keputusan yang diganti menghasilkan `CANCELLED`. SMTP 421 menghasilkan `FAILED` dan satu penghantaran Mailpit selepas backoff. Sambungan terputus selepas `DATA` menghasilkan `UNCERTAIN` tanpa cubaan automatik. Ujian membezakan ID mesej yang disahkan oleh Mailpit daripada status baris penjadualan.
- Pemulihan logik Oracle 010 memadankan checksum 33 jadual data dengan 12,943 baris. Probe mengesahkan SHA-256 untuk 252 dokumen, 11 ketidakpadanan warisan kekal dengan verdict LEGACY, 164 catatan lejar, 372 item outbox dan satu faktor MFA sintetik dengan kunci lab yang sepadan. Pemulihan 007 berasingan memadankan checksum 33 jadual dan 7,545 rekod baseline. Sejarah migrasi dipasang semula untuk versi sasaran dan dikira secara berasingan.

## Regresi semakan retensi

Semakan arkib Oracle selepas perubahan legal hold pernah memulangkan HTTP 500 kerana Oracle mengembalikan `ORA-08177`. Calon mengulang transaksi bersiri yang telah digulung, bersama bacaan dan audit pada snapshot baharu. Percubaan dihadkan kepada lima. Konflik yang berterusan dipulangkan sebagai 409. Ralat sambungan dan bacaan arkib biasa tidak diulang. Tiga ujian fokus dan keempat-empat perjalanan API Completion lulus pada pangkalan data sintetik baharu selepas pembetulan ini.

## Gerbang operasi

Kelulusan P0 operasi dan pengesahan FA-02 secara bebas kekal terbuka. Oracle Free menyediakan bukti makmal bagi enjin 23.26.4. JTIK masih perlu mengesahkan Oracle 19.30 SE2 dalam PDB terasing, integrasi INDECS, pengecualian SYS_IL, grants operasi, ClamAV, proksi TLS, redaksi/cache, RMAN, RPO/RTO, pemulihan bencana dan cutover. Complete Release dan Go Live kekal **NO-GO**. [Checklist JTIK](ORACLE-JTIK-CHECKLIST.md)
