/**
 * External Sign Manager's Action Plan Form — the no-login counterpart to
 * SignActionPlanFormPage.tsx, mirroring ExternalSignPromotionFormPage.tsx
 * (talks only to /api/signable-documents, since an anonymous visitor has
 * no Supabase session for RLS to scope to). Also carries the "manager"
 * slot's editable plan-section fields, same as the logged-in version — see
 * actionPlanFormTemplate.ts's header comment for why this form differs
 * from the Warning/Promotion forms.
 */
import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import logo from "@/assets/Admin Hub Solutions Logo no Text.png";
import { captureHtmlToPdfBlob, loadAssetDataUrl, resolveSignaturesForCapture } from "@/lib/pdfCapture";
import { buildActionPlanFormBodyMarkup, actionPlanFormStyles, type ActionPlanFormData, type ActionPlanSignatureSlot } from "@/lib/actionPlanFormTemplate";
import { useSignaturePad } from "@/hooks/useSignaturePad";
import { SignaturePadControls } from "@/components/SignaturePad";

interface Props {
  docId: string;
}

interface ExternalDoc {
  id: string;
  documentType: string;
  formData: ActionPlanFormData;
  signatures: Partial<Record<ActionPlanSignatureSlot, { name: string; url: string; signedAt: string }>>;
  status: string;
  recipientSlot: ActionPlanSignatureSlot;
  recipientName: string | null;
}

const SLOT_LABEL: Record<string, string> = {
  manager: "Manager",
  senior_manager: "Senior Manager",
  hr_staff: "HR/Management",
  executive: "CEO",
  employee: "Employee",
};

const PLAN_FIELDS = [
  { key: "coachingPlan", label: "1. Coaching Plan" },
  { key: "monitoringPlan", label: "2. Monitoring Plan" },
  { key: "additionalTraining", label: "3. Additional Training or Support" },
  { key: "performanceExpectations", label: "4. Performance Expectations and Timeline" },
  { key: "consequences", label: "5. Consequences if Improvement Is Not Achieved" },
] as const;

export function ExternalSignActionPlanFormPage({ docId }: Props) {
  const [doc, setDoc] = useState<ExternalDoc | null>(null);
  const [images, setImages] = useState({ logo: "", ribbon: "", footer: "" });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [signing, setSigning] = useState(false);
  const [signed, setSigned] = useState(false);

  const [planFields, setPlanFields] = useState({
    coachingPlan: "",
    monitoringPlan: "",
    additionalTraining: "",
    performanceExpectations: "",
    consequences: "",
    managerComments: "",
  });

  const sigPad = useSignaturePad({ width: 500, height: 150 });

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoading(true);
      setError(null);
      try {
        const [logoUrl, ribbonUrl, footerUrl, res] = await Promise.all([
          loadAssetDataUrl(() => import("@/assets/us-in-home-services-logo.png")),
          loadAssetDataUrl(() => import("@/assets/us-in-home-services-ribbon.png")),
          loadAssetDataUrl(() => import("@/assets/us-in-home-services-footer.png")),
          fetch(`/api/signable-documents?id=${encodeURIComponent(docId)}`),
        ]);
        if (cancelled) return;
        setImages({ logo: logoUrl, ribbon: ribbonUrl, footer: footerUrl });
        if (!res.ok) {
          const body = await res.json().catch(() => ({}));
          setError(res.status === 404 ? "This link isn't valid, or the document doesn't use link-based signing." : (body.error || "Failed to load document."));
          return;
        }
        const d = (await res.json()) as ExternalDoc;
        setDoc(d);
        setPlanFields({
          coachingPlan: d.formData.coachingPlan || "",
          monitoringPlan: d.formData.monitoringPlan || "",
          additionalTraining: d.formData.additionalTraining || "",
          performanceExpectations: d.formData.performanceExpectations || "",
          consequences: d.formData.consequences || "",
          managerComments: d.formData.managerComments || "",
        });
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : "Failed to load document.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [docId]);

  // Same permission rules as SignActionPlanFormPage.tsx — see
  // ActionPlanFormData.employeeIsManager's doc comment.
  const employeeIsManager = !!doc?.formData.employeeIsManager;
  // Who the plan is about — shown under the title.
  const planFor = doc?.formData;
  const canEditPlanItems = doc?.recipientSlot === "manager" || doc?.recipientSlot === "senior_manager";
  const canEditManagerComments =
    doc?.recipientSlot === "senior_manager" ||
    doc?.recipientSlot === "executive" ||
    (doc?.recipientSlot === "manager" && !employeeIsManager);
  const canEditAnything = canEditPlanItems || canEditManagerComments;

  const handleConfirmSign = async () => {
    if (!doc) return;
    if (!sigPad.hasContent()) {
      setError("Please add your signature first.");
      return;
    }
    const dataUrl = sigPad.toDataURL();
    if (!dataUrl) {
      setError("Please add your signature first.");
      return;
    }
    setSigning(true);
    setError(null);
    try {
      const formData: ActionPlanFormData = canEditAnything ? { ...doc.formData, ...planFields } : doc.formData;

      const signatureBlob = await (await fetch(dataUrl)).blob();
      const signedAt = new Date().toISOString();
      // Every signature (not just this one) needs to be a local data: URL
      // for capture — see resolveSignaturesForCapture's doc comment for
      // why an earlier signer's already-uploaded Firebase URL alone
      // silently fails to render into the composited PDF even though it
      // displays fine in the live browser preview.
      const captureSignatures = await resolveSignaturesForCapture(
        { ...doc.signatures, [doc.recipientSlot]: { name: doc.recipientName ?? "Signed", url: dataUrl, signedAt } },
        doc.recipientSlot,
        dataUrl,
      );
      const pdfBlob = await captureHtmlToPdfBlob(buildActionPlanFormBodyMarkup(formData, images.logo, images.ribbon, images.footer, captureSignatures), actionPlanFormStyles);

      const body = new FormData();
      body.set("signatureFile", signatureBlob, "signature.png");
      body.set("pdfFile", pdfBlob, "signed.pdf");
      if (canEditAnything) body.set("formData", JSON.stringify(formData));
      const res = await fetch(`/api/signable-documents?id=${encodeURIComponent(docId)}&action=sign`, { method: "POST", body });
      if (!res.ok) {
        const errBody = await res.json().catch(() => ({}));
        throw new Error(errBody.error || "Failed to submit signature.");
      }

      setDoc({ ...doc, status: "signed", formData, signatures: captureSignatures });
      setSigned(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to submit signature.");
    } finally {
      setSigning(false);
    }
  };

  return (
    <div className="min-h-screen bg-background">
      <div className="max-w-3xl mx-auto p-4">
        <div className="flex justify-center mb-4">
          <img src={logo} alt="Admin Hub Solutions" className="h-10 w-auto opacity-80" />
        </div>

        {loading ? (
          <div className="panel p-8 text-center text-sm text-muted-foreground flex items-center justify-center gap-2">
            <Loader2 className="h-4 w-4 animate-spin" /> Loading document…
          </div>
        ) : error && !doc ? (
          <div className="panel p-6 text-sm text-red-300">{error}</div>
        ) : !doc ? null : signed || doc.status === "signed" ? (
          <div className="panel p-6 text-center">
            <p className="text-sm font-semibold mb-2">✅ Signed{signed ? " and sent back to HR" : ""}.</p>
            <p className="text-xs text-muted-foreground">You can close this page now.</p>
          </div>
        ) : (
          <div className="panel p-0 overflow-hidden">
            <div className="px-4 py-4 border-b border-white/10">
              <h2 className="font-semibold text-sm">Manager's Action Plan Form — {canEditAnything ? "Input & Signature Requested" : "Signature Requested"}</h2>
              {planFor?.employeeName ? (
                <p className="mt-1 text-sm">
                  Employee: <span className="font-semibold">{planFor.employeeName}</span>
                  {[planFor.position, planFor.branch].some(Boolean) ? (
                    <span className="text-muted-foreground"> · {[planFor.position, planFor.branch].filter(Boolean).join(" · ")}</span>
                  ) : null}
                </p>
              ) : null}
              <p className="text-[10px] text-muted-foreground mt-0.5">
                {canEditPlanItems && canEditManagerComments
                  ? `Fill in the action plan and comments below, then sign as ${SLOT_LABEL[doc.recipientSlot] ?? doc.recipientSlot}${doc.recipientName ? ` (${doc.recipientName})` : ""}.`
                  : canEditPlanItems
                  ? `Fill in the action plan below, then sign as ${SLOT_LABEL[doc.recipientSlot] ?? doc.recipientSlot}${doc.recipientName ? ` (${doc.recipientName})` : ""}.`
                  : canEditManagerComments
                  ? `Add your comments below, then sign as ${SLOT_LABEL[doc.recipientSlot] ?? doc.recipientSlot}${doc.recipientName ? ` (${doc.recipientName})` : ""}.`
                  : `Review the plan below, then sign as ${SLOT_LABEL[doc.recipientSlot] ?? doc.recipientSlot}${doc.recipientName ? ` (${doc.recipientName})` : ""}.`}
              </p>
            </div>

            {canEditAnything ? (
              <div className="p-4 space-y-3">
                {PLAN_FIELDS.map(({ key, label }) =>
                  canEditPlanItems ? (
                    <div key={key} className="flex flex-col gap-1">
                      <label className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wide">{label}</label>
                      <textarea
                        value={planFields[key]}
                        onChange={(e) => setPlanFields((prev) => ({ ...prev, [key]: e.target.value }))}
                        rows={2}
                        className="glass-input text-sm py-1.5 px-3 rounded-md resize-y"
                      />
                    </div>
                  ) : (
                    <div key={key} className="flex flex-col gap-1">
                      <label className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wide">{label}</label>
                      <p className="text-sm bg-white/5 border border-white/10 rounded-md px-3 py-1.5 whitespace-pre-wrap">{planFields[key] || "—"}</p>
                    </div>
                  )
                )}
                <div className="flex flex-col gap-1">
                  <label className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wide">Manager Comments</label>
                  {canEditManagerComments ? (
                    <textarea
                      value={planFields.managerComments}
                      onChange={(e) => setPlanFields((prev) => ({ ...prev, managerComments: e.target.value }))}
                      rows={3}
                      className="glass-input text-sm py-1.5 px-3 rounded-md resize-y"
                    />
                  ) : (
                    <p className="text-sm bg-white/5 border border-white/10 rounded-md px-3 py-1.5 whitespace-pre-wrap">{planFields.managerComments || "—"}</p>
                  )}
                </div>
              </div>
            ) : (
              <div className="overflow-x-auto bg-white/5 p-4 flex justify-center">
                <div style={{ transform: "scale(0.78)", transformOrigin: "top center" }}>
                  <style dangerouslySetInnerHTML={{ __html: actionPlanFormStyles }} />
                  <div dangerouslySetInnerHTML={{ __html: buildActionPlanFormBodyMarkup(doc.formData, images.logo, images.ribbon, images.footer, doc.signatures) }} />
                </div>
              </div>
            )}

            <div className="p-4 border-t border-white/10">
              <label className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wide mb-2 block">Signature</label>
              <canvas
                {...sigPad.canvasProps}
                className={`bg-white rounded-md border border-white/15 block mx-auto w-full max-w-md ${sigPad.canvasProps.className}`}
              />
              <div className="mt-2">
                <SignaturePadControls pad={sigPad} />
              </div>

              {error && (
                <p className="text-xs text-red-300 bg-red-500/10 border border-red-500/30 rounded-md px-2.5 py-2 mt-3">{error}</p>
              )}

              <button
                onClick={handleConfirmSign}
                disabled={signing}
                className="btn text-sm px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white mt-3 disabled:opacity-50"
              >
                {signing ? "Submitting…" : "Confirm & Sign"}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
