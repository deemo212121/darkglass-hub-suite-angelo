/**
 * External (no-login) signing bridge for hr_signable_documents — the
 * "type any name, sendable by link" path (see CustomFormBuilder... no,
 * see ReportHRDaily.tsx's Employee Warning Form "External Link" tab).
 *
 * The normal flow (SignDocumentPage.tsx) requires being logged into AHS
 * as the exact matching profile — fine for real teammates, useless for
 * anyone without an AHS account. This bridge is the anonymous equivalent,
 * same shape as customFormsBridge.ts's public form flow: reads/writes
 * with the service-role key since an anonymous visitor has no Supabase
 * session for RLS to scope to.
 *
 * Deliberately narrow: every operation here 404s unless recipient_id IS
 * NULL on the row — a document created through the normal (real-teammate)
 * flow can never be viewed or signed through this endpoint, so this can't
 * become a backdoor around that flow's login requirement. Migration 0076
 * enforces recipient_id/recipient_name are never both null at the DB
 * level; this bridge additionally requires recipient_id be exactly null
 * (not just falsy) before treating a document as externally signable.
 *
 * Flow:
 *  1. GET  /api/signable-documents?id=xxx — public, returns an external
 *     document's form data + current signatures, 404 otherwise.
 *  2. POST /api/signable-documents?id=xxx&action=sign — public, accepts
 *     the drawn signature (PNG) and the freshly-regenerated PDF as
 *     multipart/form-data, uploads both to Firebase Storage, updates the
 *     row, and notifies the document's creator the same way the Custom
 *     Forms webhook notifies HR. Also accepts any number of extra
 *     supporting-document files under `attachment_{fieldName}` (repeated
 *     entries under the same key = multiple files for that one field, e.g.
 *     front+back of an ID) — Contractor Data's SSN card/driver's license
 *     photos are the first user of this. Each gets uploaded the same way as
 *     the signature/PDF, and the resulting URLs are collected into
 *     `{fieldName: string[]}` and merged into the form_data patch under
 *     that exact field name, so e.g. `attachment_ssnCardUrls` files end up
 *     at `form_data.ssnCardUrls` — matching ContractorDataFormData's field
 *     name directly, no server-side knowledge of any specific document
 *     type's shape needed.
 */
import { getGoogleAccessToken, uploadFileToStorage } from "./jotformBridge";
import { describeDevice } from "@/lib/deviceLabel";
import { bellForNonHrRecipients } from "./notificationLogServer";

function sv(s: string) {
  return { stringValue: s };
}

interface EnvBag {
  supabaseUrl: string;
  supabaseServiceKey: string;
  projectId: string;
  serviceAccountEmail: string;
  privateKey: string;
  storageBucket?: string;
}

function readEnv(env?: Record<string, string | undefined>): EnvBag | { error: string } {
  const getEnv = (k: string): string | undefined => env?.[k] ?? (typeof process !== "undefined" ? process.env?.[k] : undefined);
  const g = globalThis as any;
  const supabaseUrl = (g.__SUPABASE_URL__ && g.__SUPABASE_URL__ !== "" ? g.__SUPABASE_URL__ : undefined) ?? getEnv("VITE_SUPABASE_URL");
  const supabaseServiceKey = (g.__SUPABASE_SERVICE_KEY__ && g.__SUPABASE_SERVICE_KEY__ !== "" ? g.__SUPABASE_SERVICE_KEY__ : undefined) ?? getEnv("SUPABASE_SERVICE_KEY");
  const projectId = (g.__FIREBASE_PROJECT_ID__ && g.__FIREBASE_PROJECT_ID__ !== "" ? g.__FIREBASE_PROJECT_ID__ : undefined) ?? getEnv("VITE_FIREBASE_PROJECT_ID");
  const serviceAccountEmail = (g.__FIREBASE_SA_EMAIL__ && g.__FIREBASE_SA_EMAIL__ !== "" ? g.__FIREBASE_SA_EMAIL__ : undefined) ?? getEnv("FIREBASE_SERVICE_ACCOUNT_EMAIL");
  const privateKey = (g.__FIREBASE_SA_PRIVATE_KEY__ && g.__FIREBASE_SA_PRIVATE_KEY__ !== "" ? g.__FIREBASE_SA_PRIVATE_KEY__ : undefined) ?? getEnv("FIREBASE_SERVICE_ACCOUNT_PRIVATE_KEY");
  const storageBucket = (g.__FIREBASE_STORAGE_BUCKET__ && g.__FIREBASE_STORAGE_BUCKET__ !== "" ? g.__FIREBASE_STORAGE_BUCKET__ : undefined) ?? getEnv("VITE_FIREBASE_STORAGE_BUCKET");

  if (!supabaseUrl) return { error: "Server missing VITE_SUPABASE_URL" };
  if (!supabaseServiceKey) return { error: "Server missing SUPABASE_SERVICE_KEY" };
  if (!projectId) return { error: "Server missing VITE_FIREBASE_PROJECT_ID" };
  if (!serviceAccountEmail) return { error: "Server missing FIREBASE_SERVICE_ACCOUNT_EMAIL" };
  if (!privateKey) return { error: "Server missing FIREBASE_SERVICE_ACCOUNT_PRIVATE_KEY" };
  return { supabaseUrl, supabaseServiceKey, projectId, serviceAccountEmail, privateKey, storageBucket };
}

interface DocRow {
  id: string;
  company_id: string;
  document_type: string;
  form_data: Record<string, unknown>;
  signatures: Record<string, { name: string; url: string; signedAt: string }>;
  status: string;
  recipient_id: string | null;
  recipient_name: string | null;
  recipient_slot: string;
  created_by: string | null;
  created_at: string;
}

async function fetchExternalDoc(env: EnvBag, id: string): Promise<DocRow | null> {
  const url =
    `${env.supabaseUrl}/rest/v1/hr_signable_documents` +
    `?select=id,company_id,document_type,form_data,signatures,status,recipient_id,recipient_name,recipient_slot,created_by,created_at` +
    `&id=eq.${encodeURIComponent(id)}&limit=1`;
  const res = await fetch(url, { headers: { apikey: env.supabaseServiceKey, Authorization: `Bearer ${env.supabaseServiceKey}` } });
  if (!res.ok) throw new Error(`Supabase document lookup failed (${res.status}): ${await res.text()}`);
  const rows = (await res.json()) as DocRow[];
  const row = rows[0];
  // Only ever serves a document created through the external ("type any
  // name") path — see this file's header comment.
  if (!row || row.recipient_id !== null) return null;
  return row;
}

interface NotifyProfileRow {
  id: string;
  firebase_uid: string;
  role: string;
  extra_roles: string[] | null;
}

/**
 * `hr_signable_documents.created_by` is a Supabase profiles.id, not a
 * Firebase uid — the Firestore notifications collection this bridge writes
 * to is keyed by Firebase uid (see NotificationsMenu.tsx's subscribeNotifications(uid, ...),
 * called with useAuth()'s uid). Resolves the creator's real Firebase uid,
 * plus every other active user carrying the HR role — primary or
 * extra_roles, same definition used everywhere else in the app — for the
 * opt-in "notify HR" broadcast (see Notifications Settings, migration 0090),
 * in one query.
 */
async function fetchHrRoleAndCreatorFirebaseUids(
  env: EnvBag,
  companyId: string,
  createdByProfileId: string | null
): Promise<{ creatorFirebaseUid: string | null; hrFirebaseUids: string[] }> {
  const idFilter = createdByProfileId ? `id.eq.${encodeURIComponent(createdByProfileId)},` : "";
  const url =
    `${env.supabaseUrl}/rest/v1/profiles` +
    `?select=id,firebase_uid,role,extra_roles&company_id=eq.${encodeURIComponent(companyId)}&is_active=eq.true` +
    `&or=(${idFilter}role.eq.HR,role.eq.HR_MANAGER,extra_roles.cs.{HR},extra_roles.cs.{HR_MANAGER})`;
  const res = await fetch(url, { headers: { apikey: env.supabaseServiceKey, Authorization: `Bearer ${env.supabaseServiceKey}` } });
  if (!res.ok) throw new Error(`profiles lookup failed (${res.status}): ${await res.text()}`);
  const rows = (await res.json()) as NotifyProfileRow[];
  const creatorRow = createdByProfileId ? rows.find((r) => r.id === createdByProfileId) : undefined;
  const isHrRole = (r: NotifyProfileRow) =>
    [r.role, ...(r.extra_roles ?? [])].some((x) => ["HR", "HR_MANAGER"].includes((x ?? "").toUpperCase()));
  const hrFirebaseUids = rows.filter((r) => isHrRole(r) && r.id !== createdByProfileId).map((r) => r.firebase_uid).filter(Boolean);
  return { creatorFirebaseUid: creatorRow?.firebase_uid ?? null, hrFirebaseUids };
}

async function fetchNotifyHrOnWarningFormSetting(env: EnvBag, companyId: string): Promise<boolean> {
  const url = `${env.supabaseUrl}/rest/v1/companies?select=settings&id=eq.${encodeURIComponent(companyId)}&limit=1`;
  const res = await fetch(url, { headers: { apikey: env.supabaseServiceKey, Authorization: `Bearer ${env.supabaseServiceKey}` } });
  if (!res.ok) return false;
  const rows = (await res.json()) as Array<{ settings?: Record<string, unknown> }>;
  return rows[0]?.settings?.notifyAdminsWarningForm === true;
}

async function writeSignableDocNotification(env: EnvBag, accessToken: string, uid: string, docId: string, fields: { title: string; body: string; link: string }): Promise<void> {
  const dedupeId = `signable_${docId}_signed`;
  const res = await fetch(
    `https://firestore.googleapis.com/v1/projects/${env.projectId}/databases/(default)/documents/notifications/${uid}/items?documentId=${encodeURIComponent(dedupeId)}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${accessToken}` },
      body: JSON.stringify({
        fields: {
          kind: sv("signable_document_signed"),
          title: sv(fields.title),
          body: sv(fields.body),
          uid: sv(uid),
          isRead: { booleanValue: false },
          createdAt: { timestampValue: new Date().toISOString() },
          link: sv(fields.link),
          submissionId: sv(docId),
        },
      }),
    }
  );
  if (!res.ok && res.status !== 409) throw new Error(`notification write failed (${res.status}): ${await res.text()}`);
}

export async function handleSignableDocumentsRequest(request: Request, env?: Record<string, string | undefined>): Promise<Response> {
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

  const url = new URL(request.url);
  const id = url.searchParams.get("id");
  if (!id) return json({ error: "Missing id" }, 400);

  const envResult = readEnv(env);
  if ("error" in envResult) return json(envResult, 500);
  const envBag = envResult;
  // For the app error log if signing fails (AHS Server Status, migration 0387).
  let docForLog: { company_id: string; document_type: string; recipient_name: string | null } | null = null;

  try {
    const doc = await fetchExternalDoc(envBag, id);
    if (!doc) return json({ error: "Document not found." }, 404);
    docForLog = doc as any;

    if (request.method === "GET") {
      return json({
        id: doc.id,
        documentType: doc.document_type,
        formData: doc.form_data,
        signatures: doc.signatures ?? {},
        status: doc.status,
        recipientSlot: doc.recipient_slot,
        recipientName: doc.recipient_name,
        createdAt: doc.created_at,
      });
    }

    if (request.method !== "POST" || url.searchParams.get("action") !== "sign") {
      return json({ error: "Method not allowed" }, 405);
    }

    if (doc.status !== "pending_signature") {
      return json({ error: "This document has already been signed or is no longer awaiting signature." }, 409);
    }
    if (!envBag.storageBucket) return json({ error: "Server missing VITE_FIREBASE_STORAGE_BUCKET" }, 500);

    const formData = await request.formData();
    const signatureFile = formData.get("signatureFile");
    const pdfFile = formData.get("pdfFile");
    if (!(signatureFile instanceof File) || !(pdfFile instanceof File)) {
      return json({ error: "Missing signature or PDF file." }, 400);
    }
    // Only the Manager's Action Plan Form's "manager" slot sends this — the
    // recipient fills in the plan sections themselves alongside signing
    // (see SignActionPlanFormPage.tsx/ExternalSignActionPlanFormPage.tsx),
    // unlike every other document type here where HR pre-fills everything
    // and the recipient only signs.
    const formDataPatchRaw = formData.get("formData");
    let formDataPatch: Record<string, unknown> | undefined;
    if (typeof formDataPatchRaw === "string") {
      try {
        formDataPatch = JSON.parse(formDataPatchRaw);
      } catch {
        return json({ error: "Malformed formData patch." }, 400);
      }
    }

    const accessToken = await getGoogleAccessToken(envBag.serviceAccountEmail, envBag.privateKey);
    const stamp = Date.now();
    const signatureUrl = await uploadFileToStorage(
      envBag.storageBucket,
      accessToken,
      `companies/${doc.company_id}/signable-documents/${doc.id}/signature-${doc.recipient_slot}-${stamp}.png`,
      "image/png",
      new Uint8Array(await signatureFile.arrayBuffer())
    );
    const pdfUrl = await uploadFileToStorage(
      envBag.storageBucket,
      accessToken,
      `companies/${doc.company_id}/signable-documents/${doc.id}/signed-${stamp}.pdf`,
      "application/pdf",
      new Uint8Array(await pdfFile.arrayBuffer())
    );

    // Any number of `attachment_{fieldName}` entries (repeated under the
    // same key = multiple files for that field, e.g. front+back of an ID)
    // — see this file's header comment. Uploaded the same way as the
    // signature/PDF above, then merged into the form_data patch under
    // their exact field name.
    const attachmentUrlsByField: Record<string, string[]> = {};
    let attachmentIndex = 0;
    for (const [key, value] of formData.entries()) {
      if (!key.startsWith("attachment_") || !(value instanceof File)) continue;
      const fieldName = key.slice("attachment_".length);
      const ext = value.name.includes(".") ? value.name.split(".").pop() : "bin";
      const url = await uploadFileToStorage(
        envBag.storageBucket,
        accessToken,
        `companies/${doc.company_id}/signable-documents/${doc.id}/${fieldName}-${attachmentIndex}-${stamp}.${ext}`,
        value.type || "application/octet-stream",
        new Uint8Array(await value.arrayBuffer())
      );
      (attachmentUrlsByField[fieldName] ??= []).push(url);
      attachmentIndex += 1;
    }

    const signedAt = new Date().toISOString();
    const signatures = { ...(doc.signatures ?? {}), [doc.recipient_slot]: { name: doc.recipient_name ?? "Signed", url: signatureUrl, signedAt } };

    const patchRes = await fetch(`${envBag.supabaseUrl}/rest/v1/hr_signable_documents?id=eq.${encodeURIComponent(doc.id)}`, {
      method: "PATCH",
      headers: { apikey: envBag.supabaseServiceKey, Authorization: `Bearer ${envBag.supabaseServiceKey}`, "Content-Type": "application/json", Prefer: "return=minimal" },
      body: JSON.stringify({
        signatures,
        status: "signed",
        pdf_url: pdfUrl,
        signed_at: signedAt,
        ...(formDataPatch || Object.keys(attachmentUrlsByField).length > 0 ? { form_data: { ...formDataPatch, ...attachmentUrlsByField } } : {}),
      }),
    });
    if (!patchRes.ok) throw new Error(`hr_signable_documents update failed (${patchRes.status}): ${await patchRes.text()}`);

    try {
      // Name field shape varies by document type: warning/promotion/etc.
      // and W-8BEN/I-9 use employeeName, W-4/W-4R split into
      // firstNameMiddleInitial + lastName, W-9 uses a plain name field.
      const fd = doc.form_data as { employeeName?: string; name?: string; firstNameMiddleInitial?: string; lastName?: string };
      const formTitle =
        fd?.employeeName ||
        fd?.name ||
        [fd?.firstNameMiddleInitial, fd?.lastName].filter(Boolean).join(" ").trim() ||
        doc.recipient_name ||
        "an employee";
      const DOC_TYPE_LABELS: Record<string, { name: string; tab: string }> = {
        warning_form: { name: "Employee Warning Form", tab: "warningForm" },
        promotion_form: { name: "Employee Promotion / Role Change Form", tab: "promotionForm" },
        action_plan_form: { name: "Manager's Action Plan Form", tab: "actionPlanForm" },
        termination_form: { name: "Notice of Termination", tab: "terminationForm" },
        w8ben: { name: "Form W-8BEN", tab: "w8ben" },
        w4: { name: "Form W-4", tab: "w8ben" },
        w9: { name: "Form W-9", tab: "w8ben" },
        w4r: { name: "Form W-4R", tab: "w8ben" },
        i9: { name: "Form I-9 (Section 1)", tab: "i9" },
        wage_ack: { name: "Acknowledgment of Wage", tab: "wageAck" },
        car_iq_agreement: { name: "Car IQ Technician Agreement", tab: "carIqAgreement" },
        vehicle_agreement: { name: "Company Vehicle Use Agreement", tab: "vehicleAgreement" },
        employee_confidentiality: { name: "Employee Confidentiality and Non-Disclosure Agreement", tab: "employeeConfidentiality" },
        meal_rest_break: { name: "Employee Meal and Rest Break Policy Acknowledgment", tab: "mealRestBreak" },
        pto_ack: { name: "Employee Paid Time Off (PTO) and Sick Leave Policy Acknowledgment", tab: "ptoAck" },
        parts_responsibility: { name: "Parts Responsibility and Technician Floor Protection Acknowledgment Form", tab: "partsResponsibility" },
        mileage_fuel: { name: "Personal Vehicle Mileage and Fuel Policy Agreement", tab: "mileageFuel" },
        location_consent: { name: "Employee Mobile App Location Sharing Consent Agreement", tab: "locationConsent" },
        damage: { name: "Damage, Part Loss, and Tool Penalty Commission Deduction Agreement", tab: "damage" },
        contractor_data: { name: "Employee Data", tab: "contractorData" },
        contractor_data_us: { name: "Contractor Data (US)", tab: "contractorDataUs" },
        direct_deposit: { name: "Direct Deposit Authorization", tab: "directDeposit" },
        substance_screening: { name: "Substance Screening & Conduct Agreement", tab: "substanceScreening" },
        nda_form: { name: "Non-Disclosure Agreement", tab: "ndaForm" },
        vehicle_use_agreement: { name: "Vehicle Use Agreement", tab: "vehicleUseAgreement" },
        contractor_addendum: { name: "Master Independent Contractor Subcontractor Agreement Addendum", tab: "contractorAddendum" },
        confidentiality_noncompete_agreement: { name: "Master Confidentiality, Non-Solicitation & Affirmative Duty Agreement", tab: "confidentialityNonCompeteAgreement" },
        master_w2_office_agreement: { name: "Master W-2 Office & Logistics Agreement", tab: "masterW2OfficeAgreement" },
        master_ph_contractor_agreement: { name: "Master PH Contractor Agreement", tab: "masterPhContractorAgreement" },
      };
      // Admin Hub Solutions copies (form_data.brand = "ahs", sent from HR Paperworks → AHS Forms PH) open their own AHS tab there.
      const AHS_FORM_TABS: Record<string, { name: string; tab: string }> = {
        master_ph_contractor_agreement: { name: "Master PH Contractor Agreement (AHS)", tab: "ahsPhAgreement" },
        confidentiality_noncompete_agreement: { name: "Master Confidentiality, Non-Solicitation & Affirmative Duty Agreement (AHS)", tab: "ahsConfidentiality" },
        master_w2_office_agreement: { name: "Master W-2 Office & Logistics Agreement (AHS)", tab: "ahsW2Office" },
        direct_deposit: { name: "Direct Deposit Authorization (AHS)", tab: "ahsDirectDeposit" },
        valid_id_form: { name: "Valid ID (AHS)", tab: "ahsValidId" },
      };
      // The Mexico and US versions of the contractor agreement (form_data.country "mx" — HR Paperworks → New Automation Forms → Mexico Staff; "us" — AHS Forms US) open their own tabs.
      const agreementCountry = doc.document_type === "master_ph_contractor_agreement" ? (doc.form_data as { country?: string } | null)?.country : undefined;
      const countryLabel = agreementCountry === "mx"
        ? { name: "Master Mexico Contractor Agreement", tab: "mxContractorAgreement" }
        : agreementCountry === "us"
        ? { name: "Master US Contractor Agreement", tab: "usContractorAgreement" }
        : undefined;
      const ahsLabel = countryLabel ?? ((doc.form_data as { brand?: string } | null)?.brand === "ahs" ? AHS_FORM_TABS[doc.document_type] : undefined);
      const docLabel = ahsLabel ?? DOC_TYPE_LABELS[doc.document_type] ?? DOC_TYPE_LABELS.warning_form;
      const notifyFields = {
        title: `Signed by ${doc.recipient_name ?? "recipient"}`,
        body: `${docLabel.name} for ${formTitle} has been signed.`,
        link: ahsLabel ? `/m/hr/hr-paperworks?tab=${ahsLabel.tab}` : `/m/hr/hr-dashboard?tab=${docLabel.tab}`,
      };
      const [{ creatorFirebaseUid, hrFirebaseUids }, notifyHrEnabled] = await Promise.all([
        fetchHrRoleAndCreatorFirebaseUids(envBag, doc.company_id, doc.created_by),
        fetchNotifyHrOnWarningFormSetting(envBag, doc.company_id),
      ]);

      if (creatorFirebaseUid) {
        // A non-HR sender (e.g. a manager) can't see the Firebase bell — give them the normal bell too.
        await bellForNonHrRecipients({ supabaseUrl: envBag.supabaseUrl, serviceKey: envBag.supabaseServiceKey }, doc.company_id, [creatorFirebaseUid], {
          ...notifyFields, eventKey: "hr.signable_doc_signed", idempotencyKey: `signed_${doc.id}`,
        });
        await writeSignableDocNotification(envBag, accessToken, creatorFirebaseUid, doc.id, notifyFields);
      }

      // Opt-in broadcast — see Notifications Settings (migration 0090).
      if (notifyHrEnabled && hrFirebaseUids.length > 0) {
        await Promise.all(
          hrFirebaseUids.map((uid) =>
            writeSignableDocNotification(envBag, accessToken, uid, doc.id, notifyFields).catch((err) =>
              console.error("[signable-documents] hr notification failed for", uid, err)
            )
          )
        );
      }
    } catch (err) {
      console.error("[signable-documents] creator/hr notification failed (signature was still saved):", err);
    }

    return json({ success: true, pdfUrl });
  } catch (err) {
    console.error("[signable-documents] error:", err);
    if (request.method === "POST" && docForLog) {
      // Save it for AHS Server Status — the signer has no account, so the
      // name is the one this link was sent to. Best effort.
      await fetch(`${envBag.supabaseUrl}/rest/v1/app_error_log`, {
        method: "POST",
        headers: { apikey: envBag.supabaseServiceKey, Authorization: `Bearer ${envBag.supabaseServiceKey}`, "Content-Type": "application/json", Prefer: "return=minimal" },
        body: JSON.stringify({
          company_id: docForLog.company_id,
          user_name: docForLog.recipient_name ? `${docForLog.recipient_name} (signing link)` : "Signer (signing link)",
          area: "signing",
          action: `Signing ${String(docForLog.document_type).replace(/_/g, " ")} by link`,
          message: err instanceof Error ? err.message : "Request failed",
          device: describeDevice(request.headers.get("user-agent") ?? ""),
          page: `/api/signable-documents?id=${id}`,
        }),
      }).catch(() => undefined);
    }
    return json({ error: err instanceof Error ? err.message : "Request failed" }, 500);
  }
}
