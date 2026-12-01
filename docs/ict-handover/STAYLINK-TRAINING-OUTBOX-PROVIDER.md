# Kontrak akaun outbox latihan STAYLink MBSP

## PostgreSQL

Worker `npm run training:reminders` memerlukan akaun berasingan dalam `STAYLINK_TRAINING_OUTBOX_DATABASE_URL`. URL ini mesti merujuk pangkalan data sintetik loopback yang sama seperti kedua-dua URL latihan. Worker menyemak penyambungan dan menolak keistimewaan baca snapshot penuh, kandungan PDF delegasi/BKT, hash kata laluan atau keistimewaan baca/tulis metadata audit sebelum menjalankan kerja. Mailpit loopback dan gerbang sedia ada masih diperlukan.

`prisma/migrations/202611300070_training_outbox_scope/migration.sql` mentakrifkan fungsi milik pemasang dengan `search_path` tetap kepada `pg_catalog`, nama objek berkelayakan, dan `EXECUTE` yang ditarik daripada `PUBLIC`. `scripts/postgresql/grant-training-outbox.sql` ialah semakan pemberian hak untuk akaun latihan yang diwujudkan ICT. Semak pemilikan fungsi serta hak diwarisi sebelum memberi akses. Skrip latihan `scripts/rehearse-training-outbox-role.sh` mewujudkan login PostgreSQL sementara dalam kluster ujian, menjalankan ujian dan membuang hanya peranan yang dijananya.

| Operasi | Kontrak yang terhad |
| --- | --- |
| Peringatan draf | Maksimum 25 calon, `FOR UPDATE SKIP LOCKED`, kunci deduplikasi draf/versi, acara audit dijurnal bersama baris outbox. |
| Kelayakan kes | Ikat pada ID outbox `SENDING`, lease aktif, jenis acara, penerima `@example.test`, draf/versi semasa dan district. Bukti wakil diperiksa dalam DB terhadap ID, versi, SHA-256, bait dan verdict CLEAN. Bait dan snapshot penuh tidak dikembalikan. |
| Sejarah untuk penghantaran | Fungsi acara tuntutan hanya mendedahkan rekod invois pertama atau Completion yang berjaya untuk kes dan jenis notis yang dituntut. Audit umum tidak boleh dibaca oleh worker. |
| Penghantaran | Worker membaca baris antrean dan menulis hanya status/lease/percubaan/masa ralat pada outbox. Ia boleh menyisip pemberitahuan portal dan merekod ringkasan kendalian melalui fungsi tetap. Kawalan ini digunakan pada DB latihan. |
| Pengendalian kegagalan | Kontrak `CANCELLED`, `FAILED`, `UNCERTAIN` dan deduplikasi kekal. Semakan skop dibuat semasa transaksi tuntutan. Penyampaian SMTP berlaku selepas commit dan mempunyai sempadan kegagalan sendiri. |

## Serahan kepada Team 2 dan Team 3

Untuk calon Oracle dalam PR #86, sediakan padanan bagi penguncian, waktu DB UTC, pemadanan versi, bukti `STANDARD_HASH` atau mekanisme BLOB yang disokong Oracle 19c, serta bacaan acara terhad kepada tuntutan. Padankan kegagalan sebagai fail-closed. Cadangkan pakej hak definer melalui `EXECUTE` dan minta semakan keistimewaan jika pemasangan Oracle 19c gunasama belum membenarkannya. Kekalkan pemilik schema berasingan daripada login worker. Tiada `SELECT` umum bagi BLOB, snapshot penuh, rahsia atau sejarah audit.

Ujian PostgreSQL menggunakan dua sambungan fizikal berbeza bagi pemilik ujian dan worker terhad. Ia memeriksa penolakan akses bait, snapshot, audit, kata laluan, pindaan pengguna dan pengubahan penerima outbox, serta penghantaran peringatan draf, pembetulan dan invois pertama dengan dua worker. Bukti Oracle untuk akaun worker terhad masih belum disahkan. [PR Oracle #86](https://github.com/BangunanDotCom/sipintar-mbsp/pull/86)
