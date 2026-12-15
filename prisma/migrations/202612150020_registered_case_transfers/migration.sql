-- K10: transfers of registered cases (additive; synthetic only).
-- A REGISTERED transfer is requested by the source PPSK and accepted by a
-- different PPSK appointed in the destination district. Existing rows keep
-- the pre-registration meaning (accepted by a destination PIC).
ALTER TABLE synthetic_case_transfers
  ADD COLUMN phase text NOT NULL DEFAULT 'PRE_REGISTRATION'
    CHECK (phase IN ('PRE_REGISTRATION', 'REGISTERED'));

-- Historical invoice issuing district. Set when a version is issued and never
-- changed by a later transfer (the version guard keeps the row immutable).
ALTER TABLE synthetic_invoice_versions
  ADD COLUMN "issuingDistrict" text CHECK ("issuingDistrict" IN ('SPU', 'SPT', 'SPS'));
