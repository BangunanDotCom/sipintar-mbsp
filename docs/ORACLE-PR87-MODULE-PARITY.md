# Penyatuan Oracle untuk modul latihan PR #87

Kontrak PostgreSQL dirujuk pada PR #87, SHA `101e68b18a2078f898772258205a59fa5c481473`. Pembetulan akses outbox datang daripada Draft PR #88 pada SHA `3095579c87e089c4abd2dce77df890f7860acf4b`. Perubahan modul diasingkan pada branch `integration/oracle-business-modules-pr87`.

| Fungsi | Kontrak PostgreSQL | Oracle |
| --- | --- | --- |
| Refund, dispute, adjustment dan reversal | Laluan draf/semakan `financial-adjustments`. Resit asal, ikatan kes, tiga langkah, pelaku berbeza, baki, idempotensi, audit dan eksport PPSK. | **PASS API makmal.** Kekangan dan API menggunakan migrasi 012 dan laluan dikongsi dengan PostgreSQL. Fixture Completion meliputi refund, reversal, dispute, penolakan, tempahan adjustment, replay serentak, CSV PPSK, penolakan daerah, peranan dan rollback audit. |
| Pemindahan kes dan serah tugas | PPSK daerah asal dan PIC daerah tujuan menggunakan MFA. Versi dan sejarah kekal, pendaftaran disekat sehingga routing teknikal baharu sedia. | **BLOCKED.** Adapter transaksi, pemilikan daerah semasa dan data sejarah belum dipindah. |
| Lampiran BKT | Fail dikuarantin, pengimbas berasingan, muat turun versi dan bukti KP yang masih layak. | **BLOCKED.** Storan, kelayakan muat turun dan akaun pengimbas modul belum dipindah. |
| Kelulusan buka semula | Kelulusan terpaut kepada rekod asal dan sejarah tak boleh ubah. | **PASS storan Oracle Free.** Migrasi 013 mengekalkan satu pautan kepada draf susulan dan melarang kemas kini/padam. Transaksi kelulusan, pengesahan kuasa pegawai dan UI masih **BLOCKED**. |
| Notifikasi pemindahan kes | Peristiwa pemindahan menghasilkan notis terhad kepada penerima asal dan tujuan yang berkenaan. | **BLOCKED.** Mesti mengikat tuntutan outbox kepada keputusan pemindahan dan peranan semasa, dengan skop worker PR #88. |

Oracle 012 bersifat tambahan. Suis makmal owner `ORACLE_LAB_ENABLE_FINANCIAL_ADJUSTMENTS=true` memberi runtime API SELECT serta INSERT terhad lajur. Pengimbas dan worker tidak menerima grant. Suis API `STAYLINK_SYNTHETIC_FINANCIAL_ADJUSTMENTS=true` hanya berfungsi dalam profil Completion latihan. PostgreSQL menggunakan migrasi Team 1 `202611300020_synthetic_financial_adjustments` tanpa perubahan. Oracle tidak menyediakan trigger `BEFORE TRUNCATE` pada jadual; larangan TRUNCATE bagi servis bergantung pada pengasingan owner dan ketiadaan hak DDL merentas schema. Simpan hak owner pada proses migrasi terhad.

Naik taraf 011 ke 012, ulangan, eksport dan restore ke skema yang berasingan menggunakan data sintetik Oracle Free. Jumlah sandaran ialah 34 jadual dan 916 baris dengan checksum sepadan. Ujian kekangan jurnal menggunakan transaksi yang digulung sepenuhnya dan tidak meninggalkan rekod pelarasan. Penerimaan Oracle 19.30 SE2 dan aliran UI kewangan PR #87 masih menunggu pengesahan.

Regresi Completion untuk 012 lulus keempat-empat kes PostgreSQL dan Oracle Free bagi INDIVIDUAL serta COMPANY. Pemulihan data kewangan yang telah dikomit memulihkan 34 jadual dan 393 baris, termasuk 14 peristiwa pelarasan, dengan checksum `4a9a1c8e133548a9422d591afa45ae565d296922888c8fb089c2bcec407c7b2a`.

Dengan 013, naik taraf dan ulangan Oracle lulus serta API Completion lulus semula pada kedua-dua provider. Pemulihan Oracle 013 meliputi 35 jadual data, 918 baris dan satu pautan buka semula dengan checksum `7991d4b3121435965d753cd01c513b11bf44212333a10e412780f6fa864a4137`. Inventori Oracle Free merekod 153 objek STL, 36 jadual termasuk sejarah migrasi, dan sifar ralat kompilasi. 15 indeks LOB `SYS_IL` kekal sebagai pengecualian teknikal yang dicadangkan kepada JTIK. Pemulihan PostgreSQL daripada `pg_dump` turut mengembalikan 14 pelarasan dengan checksum baris yang sepadan.
