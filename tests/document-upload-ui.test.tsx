import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { draftDocumentUploadPolicy } from "../apps/api/src/draft-document-upload-policy.js";
const f = vi.hoisted(() => ({ query: {} as any }));
vi.mock("@tanstack/react-query", () => ({ useQuery: () => f.query }));
import { PreliminaryDocumentChecklist } from "../apps/web/src/PreliminaryDocumentChecklist";
const draftId = "550e8400-e29b-41d4-a716-446655440000";
function render() {
  return renderToStaticMarkup(
    <MemoryRouter>
      <PreliminaryDocumentChecklist
        draftId={draftId}
        capacity="INDIVIDUAL"
        userId="synthetic"
      />
    </MemoryRouter>,
  );
}
beforeEach(() => {
  f.query = {
    isSuccess: true,
    isError: false,
    isFetching: false,
    data: {
      draftId,
      capacity: "INDIVIDUAL",
      documents: [],
      uploadPolicy: draftDocumentUploadPolicy("INDIVIDUAL"),
      uploadEnabled: true,
      submissionEnabled: false,
    },
  };
});
describe("applicant upload controls", () => {
  it("shows applicable file controls only when the server explicitly enables upload", () => {
    const html = render();
    expect(html).toContain('type="file"');
    expect(html).toContain('accept="application/pdf"');
    expect(html).toContain("kuarantin persendirian");
    expect(html).not.toContain("Fail untuk Surat kuasa wakil syarikat");
    f.query.data.uploadEnabled = false;
    expect(render()).not.toContain('type="file"');
  });
  it("hides controls after authorization failure even if previous successful data is cached", () => {
    f.query.isSuccess = false;
    f.query.isError = true;
    f.query.error = new Error("Denied");
    expect(render()).not.toContain('type="file"');
  });
  it("hides controls for mismatched draft or malformed flags", () => {
    f.query.data.draftId = "550e8400-e29b-41d4-a716-446655440001";
    expect(render()).not.toContain('type="file"');
    f.query.data.draftId = draftId;
    f.query.data.uploadEnabled = "true";
    expect(render()).not.toContain('type="file"');
  });
});
