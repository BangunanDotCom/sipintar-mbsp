# Pengasingan akaun outbox latihan

Baseline Draft PR #86 ialah `b3de7680a45c299a01c9cd893bbcca8bf3b3effa`. Bukti A-N03 yang terhad dan penemuan akses baca diperoleh daripada komen Team 3. Commit laporan tempatan `b2e9e3c` belum tersedia melalui PR #72 ketika disemak. Bacaan berikut direproduksi daripada kod dan login makmal sebenar. [Penemuan Team 3](https://github.com/BangunanDotCom/sipintar-mbsp/pull/86#issuecomment-7270971247) · [Kontrak Team 1 PR #87](https://github.com/BangunanDotCom/sipintar-mbsp/pull/87)

| Operasi | Sebelum | Selepas |
| --- | --- | --- |
| Oracle baca PDF, hash kata laluan, snapshot dan audit | Login worker yang sama berjaya memilih `CONTENT`, `PASSWORD_HASH`, `SNAPSHOT` dan `METADATA`. Worker PostgreSQL baseline mempunyai SELECT pada jadual PDF, snapshot dan audit, serta SELECT terhad pada pengguna. | Oracle worker kehilangan SELECT pada semua jadual domain. PostgreSQL worker kehilangan SELECT pada PDF dan audit serta semua lajur snapshot dan rahsia pengguna. |
| Semak kelayakan kes | Aplikasi worker memuatkan snapshot penuh, metadata surat kuasa dan kandungan BLOB untuk memeriksa hash. | Pakej hak definer Oracle dan fungsi hak definer PostgreSQL mengikat bacaan kepada ID outbox, status SENDING, lease, jenis notis, penerima, draf/versi semasa, skop peranan dan bukti. BLOB disemak secara dalaman dengan SHA-256. Bait, kata laluan dan snapshot penuh tidak dikembalikan. |
| Semak sejarah notis | Worker mempunyai bacaan umum pada jadual audit. | Hanya rekod semakan, invois pertama atau jurnal Completion yang diperlukan jenis notis dipulangkan bagi kes yang dituntut. Bacaan Completion dibatasi pada 5,000 rekod dan had replay 8 MiB. |
| Jadual dan notifikasi | Worker boleh menyisip terus ke outbox, notifikasi dan audit. | Fungsi menjadualkan draf layak dan merekod audit tetap. Penulisan notifikasi hanya menggunakan penerima tuntutan aktif, sekali bagi setiap baris. Worker boleh memilih baris outbox dan menulis lajur status, percubaan, lease, ralat serta masa penghantaran. Worker tidak boleh mencipta tuntutan sebarangan melalui sisipan atau menukar penerima dan konteks. |
| Peranan lain | Skop API dan scanner berasingan. | Pemeriksaan bukti kekal pada transaksi dan peranan berkenaan. API dan scanner tidak mewarisi hak pakej worker. |

## Pemasangan dan undur makmal

- Oracle 011 menambah satu view dan pakej hak definer dengan panggilan statik. Checksum 001–010 kekal. Owner pemasangan yang diluluskan memerlukan `CREATE PROCEDURE` dan grant terus `EXECUTE ON SYS.DBMS_CRYPTO`. Akaun API, scanner dan worker tidak memerlukan grant itu. Instalasi memeriksa kebergantungan sebelum DDL.
- Worker Oracle memerlukan `CREATE SESSION`, `SELECT` pada `STL_OUTBOX_DUE_DRAFTS` dan outbox serta `EXECUTE` pada `STL_OUTBOX_SCOPE`. Gunakan skrip seed makmal untuk menyingkirkan grant terus lama, termasuk audit dan PDF, kemudian semak grant diwarisi. CLI worker menolak role tambahan, keistimewaan sistem tambahan dan akses baca mentah yang diuji.
- PostgreSQL menggunakan migrasi `202611300005_training_outbox_security`, fungsi berkelayakan dengan `search_path` tetap dan EXECUTE ditarik daripada PUBLIC. `scripts/postgres/outbox-lab-grants.sql` menyelaraskan login lab. CLI memerlukan `STAYLINK_TRAINING_OUTBOX_DATABASE_URL` dengan pengguna berasingan dan pangkalan data latihan loopback yang sama.
- Gunakan titik sandaran sebelum Oracle 011 dan binari PR #86 dalam skema undur berasingan. Kekalkan worker dimatikan sehingga grants dan versi binari sepadan. Simpan rekod `SENT`, `FAILED` dan `UNCERTAIN` bagi menyelaras penghantaran semula. Gerbang SQL terakhir menguji pelantikan dan verdict menggunakan jam pangkalan data semasa transaksi. Masa fizikal COMMIT dan penerimaan SMTP menyusul selepas semakan. Dasar penerimaan sela tersebut kekal pada pemilik proses.

Penerimaan P0 operasi dan Oracle 19.30 SE2 kekal terbuka sehingga semakan JTIK. Complete Release dan Go Live kekal **NO-GO**.
