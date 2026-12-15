# STAYLink MBSP: Team 4 synthetic demo package (Phase D, K09)

**STAYLink MBSP · Digital Services, Practical Solutions**

| Item | Status |
| --- | --- |
| Personal Demo | **DEFERRED** |
| Complete Release / Go Live | **NO-GO** |

This package is for an **isolated demo host** only. The official host requires JTIK approval (K09).

All accounts, companies, premises and payments are synthetic. No real MBSP data, real payment or MBSPPay call is involved. Every letter is marked LATIHAN.

## 1. Accounts (13; K09 requires at least 11)

The kit command creates the accounts. It is run against a Personal Completion fixture database whose name matches `staylink_issue62_personal_completion*_test`.

| Label | Role | District | Used for |
| --- | --- | --- | --- |
| `pemohon` | PEMOHON | — | Individual applicant: draft, premises, units and floors, submission, invoice, response to the decision, refund request |
| `wakil` | WAKIL_SYARIKAT | — | Company representative: company drafts (`company-active`, `company-expired`) |
| `pic-spu` | PIC_KAWASAN | SPU | Precheck, registration, referral, KP, response check, expiry referral, reopen decision |
| `pic-spt` | PIC_KAWASAN | SPT | Second district: transfer target, isolation checks |
| `pic-sps` | PIC_KAWASAN | SPS | Third district: isolation checks |
| `ppsk` | PPSK | SPU | Supervision: invoice issue, stage-2 invoice issue, reconsideration, adjustment approval, records register |
| `perancang` | PERANCANG_BANDAR | SPU | Technical comment (Planning) |
| `kejuruteraan` | KEJURUTERAAN | SPU | Technical comment (Engineering) |
| `urus-setia` | URUS_SETIA_JK | SPU | BKT intake, KP return, decision, amendment, re-endorsement |
| `penandatangan` | PEGAWAI_PENANDATANGAN | SPU | Signing, or returning an unsigned decision |
| `kewangan` | KEWANGAN | SPU | Finance (K06): settles and voids stage 1, settles stage 2, reviews adjustments |
| `rekod` | REKOD | SPU | Records (K06): case closure |
| `pentadbir` | PENTADBIR_ICT | — | Users, roles, staffing appointments, configuration |

Each officer account has its own TOTP secret, and MFA is required. Passwords and TOTP secrets exist only in the private kit file `accounts.json` (mode 600). Do not paste them into chat, tickets or third-party tools.

The kit has seven draft scenarios:

- `single-unit`
- `multiple-units`
- `failed-evidence`
- `company-active`
- `company-expired`
- `district-spt`
- `district-sps`

## 2. Preparing the isolated host (operator)

Run each step on the demo host itself, from the repository root, against the fixture database only.

1. Install dependencies, generate the Prisma client, migrate and seed:

   ```bash
   npm ci
   ```

   ```bash
   npm run db:generate
   ```

   ```bash
   npm run db:test:migrate
   ```

   ```bash
   npm run db:seed
   ```

2. Create the kit. It prints the kit directory:

   ```bash
   npm run --silent db:uat-demo
   ```

3. Check the kit against the portal configuration:

   ```bash
   node --env-file="$KIT/portal.env" scripts/uat-preflight.mjs kit --kit "$KIT"
   ```

4. Start the API and web with both kit files loaded:
   - `portal.env` holds the verified bindings: the six Completion appointments, PIC, PPSK, district and callback key.
   - `demo.env` holds the feature flags needed for an end-to-end journey (new in Team 4).

   | Flag | Value | Reason |
   | --- | --- | --- |
   | `STAYLINK_SYNTHETIC_BKT` | true | JK BKT intake |
   | `STAYLINK_SYNTHETIC_BKT_ATTACHMENTS` | **false** | Needs the scan worker and ClamAV. Enable only where they run |
   | `STAYLINK_SYNTHETIC_RECORDS`, `_REOPEN` | true | Records register, reopen |
   | `STAYLINK_SYNTHETIC_FINANCIAL_ADJUSTMENTS` | true | Refund, dispute, adjustment |
   | `STAYLINK_SYNTHETIC_CASE_TRANSFERS` | true | District transfer (U14) |
   | `STAYLINK_SYNTHETIC_REMINDERS` | **false** | Needs SMTP (Mailpit) and the outbox worker |
   | `STAYLINK_SYNTHETIC_SECOND_UNIT_FEE_SEN` | 5000 | Simulated stage-2 fee. **Not** an MBSP tariff |

The host must also satisfy the existing demo-host gate:

- `STAYLINK_DEMO_HOST=true`;
- `STAYLINK_SYNTHETIC_COMPLETION=true`;
- `NODE_ENV` set to `development` or `test`;
- a fixture database name.

## 3. Demonstration script (Bahasa Melayu labels as shown in the portal)

Each step names the account to sign in with. Steps 4–9 use the `single-unit` scenario unless stated.

1. **Pendaftaran dan perwakilan syarikat**
   - `pemohon`: register or sign in, then open the individual draft.
   - `wakil`: open the `company-active` draft and show the company representation and the verified delegation.
   - `company-expired` shows the refused case.
2. **Draf dan premis.** `pemohon`: fill in premises, units and floors (accommodation details vary by unit and floor), then submit the training submission.
3. **Semakan PIC.** `pic-spu`: run the AI pre-check (advisory only), then confirm completeness. **Officer validation remains mandatory.** Register the case.
4. **Invois peringkat 1 (K05, K06)**
   - `ppsk`: *Jana invois tiruan*.
   - If the invoice expires, `kewangan`: *Batalkan invois tamat tempoh* (reason required). Then `ppsk`: *Jana invois ganti*. The invoice history shows the cancelled invoice.
   - `kewangan`: *Rekonsiliasi tiruan*. A second payment is refused.
5. **BKT dan rujukan teknikal**
   - `urus-setia`: record BKT intake.
   - `pic-spu`: *Rujuk*. Each department is due by 23:59 MYT on day 7, where day 0 is the referral date (K07).
6. **Ulasan teknikal.** `perancang` and `kejuruteraan`: acknowledge and comment. `pic-spu` may return a comment; the KP then shows **Ulasan dikembalikan untuk pembetulan**, not "Tiada ulasan dalam tempoh SLA" (F-06).
7. **Kertas Pertimbangan.** `pic-spu`: submit the KP. Overdue flags clear (F-16).
8. **Keputusan JK (K03, K04)**
   - `urus-setia`: decide per unit and floor (SK, SKB up to 6 months from the original approval, Tangguh with a period set by the JK, or Tolak).
   - `penandatangan`: return the unsigned decision with a reason.
   - `urus-setia`: amend it. A substantive change needs a JK re-endorsement minute (*Rujukan minit pengesahan semula Jawatankuasa*) before signing.
   - `penandatangan`: sign. The LATIHAN letter is available to the applicant.
9. **Selepas keputusan**
   - Applicant response.
   - `pic-spu`: check the response.
   - `ppsk`: allow reconsideration where needed.
   - For an expired SKB or Tangguh, `pic-spu` records *Catatan rujukan SKB atau Tangguh tamat tempoh*. The case is never closed automatically.
10. **Peringkat 2 dan penutupan (K06)**
    - `ppsk`: *Jana invois kedua tiruan*.
    - `kewangan`: *Simulasi rekonsiliasi kedua*.
    - `rekod`: *Tutup permohonan latihan*. Closure is refused while a financial adjustment is still requested or under review (F-10).
11. **Bayaran balik selepas penutupan (K08)**
    - `pemohon`: request a refund.
    - `kewangan`: review it.
    - `ppsk`: approve it.
    - The case stays **closed**, and no reopen is created automatically.
12. **Rekod dan buka semula (F-17)**
    - `ppsk`: register a hold or a reopen request.
    - `pic-spu`: approve or reject it. A rejected request may be followed by a new one (up to three).
13. **Pindahan daerah (U14)**
    - On a case **before registration**, `pic-spu` offers a transfer and `pic-spt` accepts it.
    - Review follows SPT: `pic-spt` sees the case and `pic-spu` no longer does. Registration of a moved case stays with the source-district PPSK.
    - Billing, referral and closure also follow SPT. On this single-district (SPU) demo host they are therefore refused for the moved case. That is the expected result, not a defect. Showing the later stages needs a second, SPT-configured isolated host (see `HANDOVER-STATUS.md` §4).
14. **Dashboard.** `pic-spu` or `ppsk`: the case-status totals cover every eligible case, not only the 50 listed (F-07). CSV export.

## 4. What this package does not do

- No real submission. The "Hantar Permohonan (belum tersedia)" button stays disabled deliberately.
- No MBSPPay or real payment. All billing is simulated and HMAC-signed with a local key.
- No upload of applicant documents or personal data to third-party AI services.
- No deployment and no change to the Cloudflare Worker `dashboard-bangunan-mbsp`.
- E-mail reminders and BKT attachment scanning are off unless Mailpit, the outbox worker and the scanner run on the isolated host.

## 5. Evidence

| Check | Result |
| --- | --- |
| Kit generation | 13 accounts, 7 scenarios, plus `portal.env`, `demo.env` and `preflight.json`. Verified locally |
| Preflight | `uat-preflight.mjs kit` passes |
| API boot with `portal.env` and `demo.env` | Health 200; protected routes 401 when signed out |
| Completion journey (API, 13-account kit) | Passes. Covers steps 3–12 at the HTTP level |
| Automated browser suites (`browser`, `kit`, `completion`, `demo`, `personal`) | All passed locally with a **TLS stand-in** for Nginx and an **SMTP stand-in** for Mailpit (`local-rehearsal/README.md`). Not CI evidence |
| Manual walkthrough of this 14-step script | **Not executed by Team 4.** Run it as UAT U01–U18 on the isolated host |
