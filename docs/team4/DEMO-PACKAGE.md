# STAYLink MBSP: Team 4 synthetic demo package (K09, extended for K10–K14 and K21–K22)

**STAYLink MBSP · Digital Services, Practical Solutions**

| Item | Status |
| --- | --- |
| Personal Demo | **DEFERRED** |
| Complete Release / Go Live | **NO-GO** |

This package is for an **isolated demo host** only. The official host requires JTIK approval (K09).

All accounts, companies, premises and payments are synthetic. No real MBSP data, real payment or MBSPPay call is involved. Every letter is marked LATIHAN.

## 1. Accounts (16; K09 requires at least 11)

The kit command creates the accounts. It is run against a Personal Completion fixture database whose name matches `staylink_issue62_personal_completion*_test`.

| Label | Role | District | Used for |
| --- | --- | --- | --- |
| `pemohon` | PEMOHON | — | Individual applicant: draft, premises, units and floors, submission, invoice, response to the decision, refund request |
| `wakil` | WAKIL_SYARIKAT | — | Company representative: company drafts (`company-active`, `company-expired`) |
| `pic-spu` | PIC_KAWASAN | SPU | Precheck, registration, referral, KP, response check, expiry referral (no longer decides reopen: K12) |
| `pic-spt` | PIC_KAWASAN | SPT | Second district: pre-registration transfer target, serves a registered case after K10 transfer, isolation checks |
| `pic-sps` | PIC_KAWASAN | SPS | Third district: isolation checks |
| `ppsk` | PPSK | SPU | Supervision: invoice issue, stage-2 invoice issue, reconsideration, adjustment approval, **requests** holds/reopen (K12), proposes a financial waiver (K14), requests a registered-case transfer (K10) |
| `ppsk-spt` | PPSK | SPT | Destination PPSK: accepts or rejects a registered-case transfer (K10); then holds the case |
| `perancang` | PERANCANG_BANDAR | SPU | Technical comment (Planning) |
| `kejuruteraan` | KEJURUTERAAN | SPU | Technical comment (Engineering) |
| `urus-setia` | URUS_SETIA_JK | SPU | BKT intake, KP return, decision, amendment, re-endorsement |
| `penandatangan` | PEGAWAI_PENANDATANGAN | SPU | Signing, or returning an unsigned decision; alternative exceptional-reopen approver only if configured |
| `kewangan` | KEWANGAN | SPU | Finance (K06): settles and voids stage 1, settles stage 2, reviews adjustments, **reviews** (or rejects) a waiver (K21), settles or cancels a recollection issued by another officer (K21) |
| `kewangan-kanan` | PEGAWAI_KEWANGAN_KANAN | SPU | Default **waiver approver** (K21). Configurable synthetic role pending formal financial delegation |
| `pengarah` | PENGARAH_BANGUNAN | SPU | Default **exceptional-reopen approver** (K22). Synthetic Building Director role; no real legal delegation |
| `rekod` | REKOD | SPU | Records (K06, K12): case closure, register administration, legal holds, ordinary reopen decisions, independent review of exceptional requests (K22) |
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
   | `STAYLINK_SYNTHETIC_REGISTERED_TRANSFERS` | true | Registered-case transfer between PPSKs (K10) |
   | `STAYLINK_SYNTHETIC_REOPEN_EXCEPTION_ROLE` | *(unset → PEGAWAI_PENANDATANGAN)* | Approver role for a 4th or later reopen (K13). Changing it needs a documented formal delegation |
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
    - `rekod`: *Tutup permohonan latihan*. Closure is refused while a financial adjustment or waiver is still pending (F-10, K14). A rejected adjustment does not block. A partial refund does not block when standing remains valid.
    - **Full reversal (K14, K21).** If a stage was fully refunded, closure is refused until the outstanding amount is cleared by recollection or by an authorised waiver. The closure record keeps the net, reversed and recollected amounts per stage.
      - *Recollection (primary path):* `ppsk` *Keluarkan kutipan semula peringkat N*, partial or full, in integer sen up to the outstanding amount, with a reason. One open obligation per stage; expires after 14 days; idempotent by recollection ID. A **different** officer, `kewangan`, records *Rekod bayaran kutipan semula (simulasi)* or *Batalkan kutipan semula* (reason required). Original receipts and reversals are preserved. The table is append-only and its database trigger blocks over-collection and duplicate open obligations. No real payment or MBSPPay call.
      - *Waiver:* `ppsk` proposes → `kewangan` *Sahkan semakan pengecualian* → `kewangan-kanan` *Luluskan pengecualian*. Three distinct officers. No waiver while a recollection is open. The approver role is set by `STAYLINK_SYNTHETIC_WAIVER_APPROVER_ROLE` (`PEGAWAI_KEWANGAN_KANAN` default, or `PENGARAH_BANGUNAN`). Existing K14 waivers (decided by KEWANGAN without review) replay unchanged.
11. **Bayaran balik selepas penutupan (K08)**
    - `pemohon`: request a refund.
    - `kewangan`: review it.
    - `ppsk`: approve it.
    - The case stays **closed**, and no reopen is created automatically.
12. **Rekod dan buka semula (F-17, K12, K13)**
    - `rekod`: place or release a legal hold (PPSK may no longer place holds).
    - `ppsk`: request a reopen. `rekod` approves or rejects it. Nobody approves their own request; PIC no longer decides.
    - Up to **three** ordinary reopen requests. The fourth and later are **exceptional** (K22): a written justification is required. `rekod` records an independent review (*Semak dan sokong* / *Semak dan tidak sokong permohonan luar biasa*). `pengarah` then decides from *Tugasan pegawai berkuasa latihan*. Requester, reviewer and approver must be three different officers. MFA, appointment and district scope are rechecked against database time, and a revocation during the action rolls it back. The role is set by `STAYLINK_SYNTHETIC_REOPEN_EXCEPTION_ROLE` (`PENGARAH_BANGUNAN` default, or `PEGAWAI_PENANDATANGAN`). Pre-K22 exceptional decisions by URUS_SETIA_JK replay unchanged. The register and dashboard show ordinary, exceptional and reviewed counts.
13. **Pindahan daerah (U14)**
    - On a case **before registration**, `pic-spu` offers a transfer and `pic-spt` accepts it.
    - Review follows SPT: `pic-spt` sees the case and `pic-spu` no longer does. Registration of a moved case stays with the source-district PPSK.
    - Billing, referral and closure also follow SPT. On this single-district (SPU) demo host they are therefore refused for the moved case. That is the expected result, not a defect. Showing the later stages needs a second, SPT-configured isolated host (see `HANDOVER-STATUS.md` §4).
14. **Pindahan kes berdaftar (K10)** — needs a second, SPT-configured host for the destination side (see §4).
    - On a **registered** case, `ppsk` offers the transfer to `ppsk-spt` (tick *Kes berdaftar*). Blocked with a reason when the case is closed (use reopen), a technical referral awaits comments, a decision is unsigned or returned, or an adjustment/waiver is pending.
    - `ppsk-spt` accepts on the SPT host (MFA required). The reference number, history and SLA clocks are kept; the invoice keeps its original issuing district; `pic-spt` now serves the case and `ppsk` (SPU) no longer sees it.
    - If the destination PPSK loses the appointment before acceptance, acceptance is refused and nothing changes.
15. **Invois berversi (K11).** The invoice history shows each version (v1 voided, v2 active). Only one active invoice per stage; a receipt against a voided invoice is refused by the database.
16. **Dashboard.** `pic-spu` or `ppsk`: the case-status totals cover every eligible case, not only the 50 listed (F-07). CSV export.

## 4. Multi-district rehearsal design (K10)

The completion engine binds one district per application instance (`STAYLINK_SYNTHETIC_DISTRICT`). A cross-district rehearsal therefore uses **two isolated app instances on the same fixture database**, exactly as the automated journey does:

| Instance | `STAYLINK_SYNTHETIC_DISTRICT` | Port (suggested) | Accounts used |
| --- | --- | --- | --- |
| A | SPU (from `portal.env`) | 5444 | `ppsk`, `pic-spu`, `kewangan`, `rekod`, `urus-setia`, `penandatangan`, `perancang`, `kejuruteraan` |
| B | SPT (override only this variable) | 5445 | `ppsk-spt`, `pic-spt` |

Both instances use the same kit, the same fixture database and the same local callback key. Both stay on loopback behind the same TLS stand-in or Nginx. Neither is exposed to the internet. A third (SPS) instance is optional and only demonstrates isolation. This design has been executed automatically (journey test, two `buildApp()` instances); a **manual** two-instance walkthrough has not been executed.

## 5. What this package does not do

- No real submission. The "Hantar Permohonan (belum tersedia)" button stays disabled deliberately.
- No MBSPPay or real payment. All billing is simulated and HMAC-signed with a local key.
- No upload of applicant documents or personal data to third-party AI services.
- No deployment and no change to the Cloudflare Worker `dashboard-bangunan-mbsp`.
- E-mail reminders and BKT attachment scanning are off unless Mailpit, the outbox worker and the scanner run on the isolated host.

## 6. Evidence

| Check | Result |
| --- | --- |
| Kit generation | 16 accounts, 7 scenarios, plus `portal.env`, `demo.env` and `preflight.json`. Verified locally |
| Preflight | `uat-preflight.mjs kit` passes |
| API boot with `portal.env` and `demo.env` | Health 200; protected routes 401 when signed out |
| Completion journey (API, 16-account kit) | Passes at `916fabb`/`ca61a25`. Covers steps 3–15 at the HTTP level, including K10 (two district instances), K11–K14, K21 recollection/waiver and K22 exceptional review |
| Automated browser suites (`browser`, `kit`, `completion`, `demo`, `personal`) | All passed locally with a **TLS stand-in** for Nginx and an **SMTP stand-in** for Mailpit (`local-rehearsal/README.md`). Not CI evidence |
| Automated browser suites at `97e8743` (2026-12-15) | `browser` 27 passed / 6 skipped (HTTPS-only specs); `kit` (CI scope) 1 passed; HTTPS `demo` 5 passed; `personal` 1 passed; `completion` 2 passed. Stand-ins as above |
| Manual walkthrough of this 16-step script | **Not executed by Team 4.** Run it as UAT U01–U18 on the isolated host |
