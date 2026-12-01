# Pelarasan kewangan latihan STAYLink

Ciri ini memerlukan profil Completion PostgreSQL latihan dan `STAYLINK_SYNTHETIC_FINANCIAL_ADJUSTMENTS=true`. Pemohon dan pegawai boleh membuka panel **Permintaan dan penyata pelarasan latihan** di bawah invois yang telah direkonsiliasi. Gerbang menggunakan pelantikan dan sesi yang masih sah, semakan CSRF sedia ada, hak pemohon/wakil kepada versi serahan dan daerah aktif pegawai.

| Peranan latihan | Operasi |
| --- | --- |
| Pemohon serahan / wakil yang kuasanya masih sah | Memohon `REFUND`, `DISPUTE` atau `ADJUSTMENT` untuk satu resit terbayar, dengan amaun integer sen positif dan alasan. Melihat baki dan sejarah kesnya. |
| PIC daerah ditugaskan | Merekod `REVIEWED` dengan alasan selepas semakan. Kelulusan tidak tersedia untuk PIC. |
| PPSK daerah ditugaskan | Menolak dengan `REJECTED` atau meluluskan dengan `REVERSAL` selepas semakan PIC. Melihat baki, sejarah dan eksport CSV terhad kepada kes. |

## Kontrak API dan jurnal

- `GET|POST /api/synthetic-portal/drafts/:id/financial-adjustments` menggunakan ID draf pemohon. POST menerima `requestId` UUID, `stage` 1 atau 2, `kind`, `amountSen` dan `reason`.
- `GET|POST /api/synthetic-portal/reviews/:id/financial-adjustments` menggunakan ID serahan untuk pegawai daerah. POST menerima `requestId`, `action` (`REVIEW`, `APPROVE` atau `REJECT`) dan `reason`. PPSK boleh menggunakan `?format=csv` pada GET.
- Setiap permintaan mempunyai maksimum tiga baris yang menambah sejarah dalam `synthetic_financial_adjustments`. Baris pertama ialah `REQUESTED`, baris kedua `REVIEWED` dan baris terminal ialah `REVERSAL` atau `REJECTED`. Satu pelaku bagi setiap langkah dan seorang pelaku hanya boleh mengambil satu langkah per permintaan.
- Transaksi mengunci rekod serahan sebelum membaca dan menambah peristiwa. Amaun `REQUESTED` atau `REVIEWED` ditempah. `REVERSAL` menurunkan baki penyelesaian latihan, manakala `REJECTED` melepaskan tempahan. Hanya satu permintaan tertunda dibenarkan setiap resit. Rujukan resit merangkumi ID resit, ID serahan dan jenis `RECEIPT`, dengan wang asal kekal dalam jurnal invois/resit.
- Kunci ulangan pemohon terikat kepada ID serahan dan `requestId`. Input sama memulangkan keadaan semasa dan input bercanggah ditolak. Pengesahan kuasa dan penulisan audit kekal dalam transaksi yang sama. CSV memaparkan baki per resit tanpa nama atau alasan bebas.

## Kesetaraan provider dan penerimaan

Team 2 perlu mempertahankan kekangan rujukan resit, sen integer positif, keunikan `(submissionId, requestId, step)` dan `(submissionId, requestId, actorId)`, semantik penguncian pada serahan, percanggahan idempotensi dan append-only termasuk larangan `UPDATE`, `DELETE` serta `TRUNCATE`. Skema ini menggunakan trigger PostgreSQL yang sedia ada. Padanan Oracle perlu membuktikan aturan transaksi, semakan kuasa dan rollback penulisan audit tanpa bergantung pada sintaks PostgreSQL.

Pelarasan dalam profil latihan hanya berlaku terhadap resit asal dan menurunkan baki kewangan simulasi. Status permohonan dan amaun invois asal kekal sebagai fakta sejarah. Kewangan perlu menerima dasar kelayakan, kuasa peranan sebenar, aturan tindakan kes selepas refund atau dispute, dan kontrak MBSPPay sebelum sambungan rasmi boleh dipertimbangkan.
