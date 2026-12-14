import { describe, expect, it, vi } from "vitest";

vi.mock("./client", () => ({ supabase: {} }));

import { customFormCopyInput, type CustomForm } from "./customForms";
import type { CustomFormField } from "@/lib/formElements";

const field = (over: Partial<CustomFormField>): CustomFormField =>
  ({ id: "f1", type: "text", name: "full_name", label: "Full Name", required: true, hidden: false, readonly: false, ...over }) as CustomFormField;

const form: CustomForm = {
  id: "form-1",
  companyId: "co",
  title: "Offer of Employment — Jane Doe",
  description: "Offer letter",
  access: "public",
  status: "published",
  publicSlug: "offer-of-employment-abc12345",
  fields: [field({ defaultValue: "Jane Doe" } as Partial<CustomFormField>), field({ id: "f2", name: "ceo_sig", label: "CEO Signature", type: "signature", fillBy: "company" })],
  documentTemplate: { blocks: [{ id: "b1" } as never] },
  driveUploadEnabled: false,
  notifyFirebaseUids: ["uid-1"],
  discordWebhookUrl: "https://discord.example/hook",
  createdBy: "p1",
  createdAt: "2026-12-11T00:00:00Z",
  updatedAt: "2026-12-11T00:00:00Z",
};

describe("customFormCopyInput", () => {
  it("copies the form under a '(copy)' title with the same fields, template and settings", () => {
    const input = customFormCopyInput(form);
    expect(input.title).toBe("Offer of Employment — Jane Doe (copy)");
    expect(input.description).toBe("Offer letter");
    expect(input.access).toBe("public");
    expect(input.fields).toEqual(form.fields);
    expect(input.fields.map((f) => f.id)).toEqual(["f1", "f2"]);
    expect(input.documentTemplate).toEqual(form.documentTemplate);
    expect(input.notifyFirebaseUids).toEqual(["uid-1"]);
    expect(input.discordWebhookUrl).toBe("https://discord.example/hook");
    // The original's public link and status never carry over.
    expect(input).not.toHaveProperty("publicSlug");
    expect(input).not.toHaveProperty("status");
  });

  it("deep-copies, so editing the copy can't change the original", () => {
    const input = customFormCopyInput(form);
    input.fields[0].label = "Changed";
    input.notifyFirebaseUids.push("uid-2");
    (input.documentTemplate!.blocks as unknown[]).push({ id: "b2" });
    expect(form.fields[0].label).toBe("Full Name");
    expect(form.notifyFirebaseUids).toEqual(["uid-1"]);
    expect(form.documentTemplate!.blocks).toHaveLength(1);
  });

  it("keeps a form without a template or description as such", () => {
    const input = customFormCopyInput({ ...form, description: null, documentTemplate: null });
    expect(input.description).toBe("");
    expect(input.documentTemplate).toBeNull();
  });
});
