# Panduan latihan demo STAYLink MBSP — Team 4 (14 akaun, K01–K14)

**STAYLink MBSP · Digital Services, Practical Solutions**

| Perkara | Status |
| --- | --- |
| Personal Demo | **DITANGGUHKAN** — panduan ini untuk latihan dalaman pada hos terpencil sahaja |
| Complete Release / Go Live | **NO-GO** |

Semua akaun, syarikat, premis, dokumen, invois dan bayaran adalah **data latihan sintetik**. Tiada data sebenar MBSP, tiada panggilan MBSPPay dan tiada bayaran sebenar. Setiap surat bertanda **LATIHAN**. Panduan ini tidak menerbitkan atau mengaktifkan apa-apa hos.

## 1. Akaun (14)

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
| `penandatangan` | Pegawai Penandatangan | SPU | Tandatangan atau pulangkan keputusan; pelulus lalai buka semula **luar biasa** (K13) |
| `kewangan` | Kewangan | SPU | Rekonsiliasi, batal invois, semak pelarasan, **luluskan/tolak pengecualian** (K14) |
| `rekod` | Rekod | SPU | Tutup permohonan, daftar rekod, tahanan undang-undang, keputusan buka semula biasa (K12) |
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
   - **Reversal penuh:** penutupan ditolak sehingga ada pengecualian yang diluluskan. `ppsk` *Cadangkan pengecualian peringkat N* (catatan bertulis) → pegawai `kewangan` **yang lain** *Luluskan pengecualian*. PPSK tidak mempunyai kuasa melulus pengecualian. Kutipan semula belum dilaksanakan dalam portal latihan.
   - Rekod penutupan menyimpan amaun bersih dan amaun reversal bagi setiap peringkat.
7. **Bayaran balik selepas tutup (K08).** `pemohon` mohon; `kewangan` semak; `ppsk` lulus. Kes **kekal ditutup**; tiada buka semula automatik.
8. **Rekod dan buka semula (K12, K13).**
   - `rekod` letak atau lepaskan tahanan undang-undang.
   - `ppsk` mohon buka semula → `rekod` lulus atau tolak. Tiada pegawai meluluskan permohonan sendiri. PIC tidak lagi membuat keputusan.
   - Maksimum **3** permohonan biasa. Permohonan ke-4 dan seterusnya ialah **luar biasa**: justifikasi bertulis wajib, diputuskan oleh pegawai lain yang lebih kanan (lalai `penandatangan`; boleh dikonfigurasi melalui `STAYLINK_SYNTHETIC_REOPEN_EXCEPTION_ROLE`. Perubahan peranan memerlukan delegasi formal bertulis).
9. **Pindahan kes berdaftar (K10)** — memerlukan dua instans (lihat §3).
   - Pada instans SPU, `ppsk` buka *Serah tugas kes latihan*, tanda *Kes berdaftar*, pilih `ppsk-spt`, tulis sebab, kemudian *Tawar serah tugas*.
   - Ditolak dengan sebab jika: kes ditutup (*Gunakan proses buka semula*), rujukan teknikal menunggu ulasan, keputusan belum ditandatangani atau dipulangkan, atau pelarasan/pengecualian belum selesai.
   - Pada instans SPT, `ppsk-spt` (MFA aktif) *Terima serah tugas*. Nombor rujukan, sejarah dan jam SLA kekal. Invois lama kekal dengan daerah pengeluar asal. `pic-spt` kini menyemak kes; `ppsk` SPU tidak lagi melihatnya.
10. **Papan pemuka.** `ppsk` atau `pic-spu` tapis *Status kes latihan*. Lihat §4.

## 3. Latihan berbilang daerah (reka bentuk)

Satu instans aplikasi melayani satu daerah. Untuk K10, jalankan **dua instans pada pangkalan data fikstur yang sama**, kedua-duanya pada loopback di belakang proksi TLS yang sama:

| Instans | Daerah | Akaun |
| --- | --- | --- |
| A | SPU (`portal.env`) | `ppsk`, `pic-spu`, `kewangan`, `rekod`, `urus-setia`, `penandatangan`, `perancang`, `kejuruteraan` |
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
| *Lejar kewangan latihan* | Invois berversi, resit, bayaran balik dan pengecualian; amaun dalam sen |
| *Muat turun ringkasan daerah CSV* | Eksport ringkasan bagi status yang dipilih |

## 5. Bukti

Ujian automatik dijalankan pada 2026-12-15 pada komit `97e8743` dengan **pengganti TLS** (bukan Nginx) dan **pengganti SMTP** (bukan Mailpit). Ini bukan bukti CI dan bukan penerimaan operasi. Butiran: `DEMO-PACKAGE.md` §6.
