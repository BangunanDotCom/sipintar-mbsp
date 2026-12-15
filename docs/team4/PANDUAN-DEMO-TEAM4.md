# Panduan latihan demo STAYLink MBSP — Team 4 (16 akaun, K01–K22)

**STAYLink MBSP · Digital Services, Practical Solutions**

| Perkara | Status |
| --- | --- |
| Personal Demo | **DITANGGUHKAN** — panduan ini untuk latihan dalaman pada hos terpencil sahaja |
| Complete Release / Go Live | **NO-GO** |

Semua akaun, syarikat, premis, dokumen, invois dan bayaran adalah **data latihan sintetik**. Tiada data sebenar MBSP, tiada panggilan MBSPPay dan tiada bayaran sebenar. Setiap surat bertanda **LATIHAN**. Panduan ini tidak menerbitkan atau mengaktifkan apa-apa hos.

## 1. Akaun (16)

Kata laluan dan rahsia MFA hanya dalam fail privat `accounts.json` (mod 600). Jangan tampal dalam sembang, tiket atau alat pihak ketiga. Setiap akaun pegawai memerlukan TOTP 6 digit.

| Label | Peranan | Daerah | Tindakan utama dalam latihan |
| --- | --- | --- | --- |
| `pemohon` | Pemohon individu | — | Draf, premis, unit dan tingkat, hantar, respons keputusan, mohon bayaran balik |
| `wakil` | Wakil syarikat | — | Draf syarikat berkuasa aktif; draf berkuasa luput ditolak |
| `pic-spu` | PIC Kawasan | SPU | Pra-semakan (AI nasihat sahaja), daftar, rujuk, KP, semak respons |
| `pic-spt` | PIC Kawasan | SPT | Sasaran pindahan; berkhidmat untuk kes berdaftar selepas pindahan K10 |
| `pic-sps` | PIC Kawasan | SPS | Semakan pengasingan daerah |
| `ppsk` | PPSK | SPU | Invois, pertimbangan semula, kelulusan pelarasan, **memohon** tahanan/buka semula, cadang pengecualian, mohon pindahan kes berdaftar |
| `ppsk-spt` | PPSK | SPT | Terima atau tolak pindahan kes berdaftar (K10) |
| `perancang` | Perancang Bandar | SPU | Ulasan teknikal |
| `kejuruteraan` | Kejuruteraan | SPU | Ulasan teknikal |
| `urus-setia` | Urus Setia JK | SPU | Terimaan BKT, keputusan, pindaan, pengesahan semula |
| `penandatangan` | Pegawai Penandatangan | SPU | Tandatangan atau pulangkan keputusan; pelulus alternatif buka semula luar biasa jika dikonfigurasi |
| `kewangan` | Kewangan | SPU | Rekonsiliasi, batal invois, semak pelarasan, **semak** pengecualian (boleh tolak), jelaskan atau batalkan kutipan semula (K21) |
| `kewangan-kanan` | Pegawai Kewangan Kanan (latihan) | SPU | **Pelulus pengecualian** lalai (K21). Peranan sintetik; delegasi kewangan formal belum wujud |
| `pengarah` | Pengarah Jabatan Bangunan (latihan) | SPU | **Pelulus buka semula luar biasa** lalai (K22). Peranan sintetik; tiada delegasi undang-undang sebenar |
| `rekod` | Rekod | SPU | Tutup permohonan, daftar rekod, tahanan undang-undang, keputusan buka semula biasa (K12), **semakan** permohonan luar biasa (K22) |
| `pentadbir` | Pentadbir ICT | — | Pengguna, peranan, pelantikan, konfigurasi |

**Pegawai latihan mesti mengesahkan setiap hasil pra-semakan AI. Pengesahan pegawai kekal wajib.**

## 2. Skrip latihan (label seperti dalam portal)

1. **Permohonan.** `pemohon` lengkapkan draf `single-unit`, kemudian, di *Akuan dan serahan latihan*, *Serah permohonan sintetik*.
2. **Pra-semakan dan pendaftaran.** `pic-spu` jalankan pra-semakan AI, sahkan lengkap, kemudian daftar.
3. **Invois peringkat 1 (K05, K11).** `ppsk` *Jana invois tiruan*. Jika tamat tempoh: `kewangan` *Batalkan invois tamat tempoh* dengan sebab, kemudian `ppsk` *Jana invois ganti*. Sejarah menunjukkan v1 dibatalkan dan v2 aktif. Hanya satu invois aktif bagi setiap peringkat; resit terhadap invois dibatalkan ditolak. `kewangan` *Rekonsiliasi tiruan*.
4. **Rujukan teknikal (K07).** `urus-setia` rekod terimaan BKT. `pic-spu` *Rujuk*. Tarikh akhir ialah 23:59 MYT pada hari ke-7 (hari 0 = tarikh rujukan). `perancang` dan `kejuruteraan` beri ulasan.
5. **KP dan keputusan (K03, K04).** `pic-spu` hantar KP. `urus-setia` putuskan bagi setiap unit dan tingkat. `penandatangan` boleh pulangkan keputusan yang belum ditandatangani; pindaan substantif memerlukan minit pengesahan semula JK sebelum ditandatangani.
6. **Peringkat 2 dan penutupan (K06, K14).** `ppsk` *Jana invois kedua tiruan*; `kewangan` *Simulasi rekonsiliasi kedua*; `rekod` *Tutup permohonan latihan*.
   - Penutupan ditolak jika pelarasan atau pengecualian masih belum selesai. Pelarasan yang ditolak tidak menghalang. Bayaran balik separa dibenarkan jika kedudukan bayaran masih sah.
   - **Reversal penuh (K21):** penutupan ditolak sehingga baki tertunggak diselesaikan melalui **kutipan semula** (laluan utama) atau **pengecualian yang diluluskan**.
     - *Kutipan semula:* `ppsk` isi *Amaun kutipan semula (sen)* dan *Sebab kutipan semula*, kemudian *Keluarkan kutipan semula peringkat N*. Amaun boleh separa atau penuh tetapi tidak melebihi baki tertunggak. Hanya satu obligasi terbuka bagi setiap peringkat; tempoh 14 hari. `kewangan` (bukan pengeluar) *Rekod bayaran kutipan semula (simulasi)* atau *Batalkan kutipan semula* dengan sebab. Resit asal dan reversal **kekal**; tiada invois atau bayaran pendua. Tiada bayaran MBSPPay sebenar.
     - *Pengecualian:* `ppsk` *Cadangkan pengecualian peringkat N* (catatan bertulis) → `kewangan` *Sahkan semakan pengecualian* (atau *Tolak pengecualian*) → `kewangan-kanan` *Luluskan pengecualian* atau *Tolak pengecualian*. Ketiga-tiga pegawai mesti berbeza. Pengecualian tidak boleh dicadangkan semasa kutipan semula masih terbuka. Peranan pelulus boleh ditukar melalui `STAYLINK_SYNTHETIC_WAIVER_APPROVER_ROLE` (`PEGAWAI_KEWANGAN_KANAN` atau `PENGARAH_BANGUNAN`) setelah delegasi kewangan formal wujud.
     - `kewangan-kanan` melihat tugasan di *Tugasan pegawai berkuasa latihan*.
   - Rekod penutupan menyimpan amaun bersih dan amaun reversal bagi setiap peringkat.
7. **Bayaran balik selepas tutup (K08).** `pemohon` mohon; `kewangan` semak; `ppsk` lulus. Kes **kekal ditutup**; tiada buka semula automatik.
8. **Rekod dan buka semula (K12, K13).**
   - `rekod` letak atau lepaskan tahanan undang-undang.
   - `ppsk` mohon buka semula → `rekod` lulus atau tolak. Tiada pegawai meluluskan permohonan sendiri. PIC tidak lagi membuat keputusan.
   - Maksimum **3** permohonan biasa. Permohonan ke-4 dan seterusnya ialah **luar biasa** (K22): justifikasi bertulis wajib.
     - `rekod` *Semak dan sokong* atau *Semak dan tidak sokong permohonan luar biasa* (cadangan sahaja).
     - `pengarah` membuat keputusan dari *Tugasan pegawai berkuasa latihan*.
     - Pemohon, penyemak dan pelulus mesti tiga pegawai berbeza. MFA, lantikan dan skop daerah disemak semula pada masa pangkalan data. Jika kuasa ditarik balik semasa tindakan, tindakan dibatalkan sepenuhnya.
     - Peranan pelulus boleh ditukar melalui `STAYLINK_SYNTHETIC_REOPEN_EXCEPTION_ROLE` (`PENGARAH_BANGUNAN` lalai, atau `PEGAWAI_PENANDATANGAN`). Pertukaran memerlukan delegasi formal bertulis.
9. **Pindahan kes berdaftar (K10)** — memerlukan dua instans (lihat §3).
   - Pada instans SPU, `ppsk` buka *Serah tugas kes latihan*, tanda *Kes berdaftar*, pilih `ppsk-spt`, tulis sebab, kemudian *Tawar serah tugas*.
   - Ditolak dengan sebab jika: kes ditutup (*Gunakan proses buka semula*), rujukan teknikal menunggu ulasan, keputusan belum ditandatangani atau dipulangkan, atau pelarasan/pengecualian belum selesai.
   - Pada instans SPT, `ppsk-spt` (MFA aktif) *Terima serah tugas*. Nombor rujukan, sejarah dan jam SLA kekal. Invois lama kekal dengan daerah pengeluar asal. `pic-spt` kini menyemak kes; `ppsk` SPU tidak lagi melihatnya.
10. **Papan pemuka.** `ppsk` atau `pic-spu` tapis *Status kes latihan*. Lihat §4.

## 3. Latihan berbilang daerah (reka bentuk)

Satu instans aplikasi melayani satu daerah. Untuk K10, jalankan **dua instans pada pangkalan data fikstur yang sama**, kedua-duanya pada loopback di belakang proksi TLS yang sama:

| Instans | Daerah | Akaun |
| --- | --- | --- |
| A | SPU (`portal.env`) | `ppsk`, `pic-spu`, `kewangan`, `kewangan-kanan`, `rekod`, `pengarah`, `urus-setia`, `penandatangan`, `perancang`, `kejuruteraan` |
| B | SPT (tukar `STAYLINK_SYNTHETIC_DISTRICT=SPT` sahaja) | `ppsk-spt`, `pic-spt` |

Reka bentuk ini telah diuji secara automatik (ujian perjalanan API). Latihan **manual** dua instans belum dijalankan.

## 4. Penerangan papan pemuka

| Paparan | Maksud |
| --- | --- |
| *N kes dalam ringkasan* | Semua kes dalam skop daerah, bukan hanya 50 yang disenaraikan |
| *N melepasi SLA ulasan* | Rujukan teknikal yang melepasi 23:59 MYT hari ke-7 tanpa ulasan |
| *N ditutup* | Kes yang ditutup dalam simulasi dalam daerah ini |
| *N menunggu rekonsiliasi kedua* | Invois peringkat 2 yang belum direkonsiliasi (PIC/PPSK sahaja) |
| *Daftar kawalan rekod latihan* | Tahanan, permohonan buka semula biasa dan luar biasa, serta keputusan Rekod |
| *Lejar kewangan latihan* | Invois berversi, resit, bayaran balik, kutipan semula dan pengecualian; amaun dalam sen. *Tertunggak* = reversal − kutipan semula dijelaskan |
| *Tugasan pegawai berkuasa latihan* | Bagi `kewangan-kanan`/`pengarah` sahaja: pengecualian yang telah disemak dan permohonan buka semula luar biasa yang telah disemak Rekod |
| *Muat turun ringkasan daerah CSV* | Eksport ringkasan bagi status yang dipilih |

## 5. Bukti

Ujian automatik dijalankan pada 2026-12-15 pada komit `97e8743` (K01–K14) dan `ca61a25` (K21/K22) dengan **pengganti TLS** (bukan Nginx) dan **pengganti SMTP** (bukan Mailpit). Ini bukan bukti CI dan bukan penerimaan operasi. Butiran: `DEMO-PACKAGE.md` §6.
