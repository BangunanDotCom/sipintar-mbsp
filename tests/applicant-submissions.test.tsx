import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, it, expect } from "vitest";
import { ApplicantSubmissions, type ApplicantSubmission } from "../apps/web/src/ApplicantSubmissions";
const item: ApplicantSubmission = { draftId: "draft-1", reference: "DEMO-reference", submittedAt: "2026-12-31T07:00:00Z",
  current: true, applicantName: "DATA UJIAN", premisesAddress: "Premis ujian", districtId: "SPT",
  documentCount: 5, verifiedDocumentCount: 2, reviewStatus: "MENUNGGU_PENGESAHAN_PEGAWAI" };
const render = (submissions: ApplicantSubmission[]) => renderToStaticMarkup(<MemoryRouter><ApplicantSubmissions submissions={submissions} /></MemoryRouter>);
describe("applicant submission references", () => {
  it("shows receipt, timestamp, premises, individual verification progress and review link", () => {
    const html = render([item]);
    for (const text of ["DEMO-reference", "Premis ujian", "Menunggu pengesahan pegawai", "2 daripada 5", "/permohonan/draf/draft-1/semakan"])
      expect(html).toContain(text);
    expect(html).not.toContain("Belum dihantar");
  });
  it("distinguishes a changed submission and verified documents from approval", () => {
    expect(render([{ ...item, current: false, reviewStatus: "PERLU_HANTAR_SEMULA" }])).toContain("perlu hantar semula");
    expect(render([{ ...item, reviewStatus: "DOKUMEN_DISAHKAN" }])).toContain("belum kelulusan MBSP");
  });
  it("renders empty history honestly and escapes stored text", () => {
    expect(render([])).toContain("Belum ada penghantaran demo");
    expect(render([{ ...item, applicantName: "<script>alert(1)</script>" }])).not.toContain("<script>");
  });
});
