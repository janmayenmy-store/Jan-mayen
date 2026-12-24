/**
 * LHDN MyInvois API client (e-Invoice SDK, sdk.myinvois.hasil.gov.my).
 *
 *   Login            POST {identity}/connect/token (OAuth 2.0 client credentials, scope InvoicingAPI). The token
 *                    lasts an hour and is reused: the SDK asks systems not to log in for each call.
 *   Submit           POST /api/v1.0/documentsubmissions  (≤ 100 documents, ≤ 5 MB, ≤ 300 KB each) → 202
 *   Get submission   GET  /api/v1.0/documentsubmissions/{uid}?pageNo&pageSize   (poll 3–5 s apart)
 *   Document details GET  /api/v1.0/documents/{uuid}/details   (validation results)
 *   Cancel           PUT  /api/v1.0/documents/state/{uuid}/state  { status: "cancelled", reason }
 *   Validate TIN     GET  /api/v1.0/taxpayer/validate/{tin}?idType&idValue
 *
 * The validation link printed on an e-Invoice (and encoded in its QR code) is {portal}/{uuid}/share/{longId}.
 *
 * Errors come back in the SDK's standard error shape; 429 carries Retry-After. Nothing here retries a submission
 * on its own: the SDK asks systems to read each result before sending again.
 */

export type MyInvoisEnvironment = "sandbox" | "production";
export type MyInvoisCredentials = { clientId: string; clientSecret: string };

export const MYINVOIS_HOSTS: Record<MyInvoisEnvironment, { api: string; identity: string; portal: string }> = {
  sandbox: { api: "https://preprod-api.myinvois.hasil.gov.my", identity: "https://preprod-api.myinvois.hasil.gov.my", portal: "https://preprod.myinvois.hasil.gov.my" },
  production: { api: "https://api.myinvois.hasil.gov.my", identity: "https://api.myinvois.hasil.gov.my", portal: "https://myinvois.hasil.gov.my" },
};

export const SUBMISSION_LIMITS = { documents: 100, totalBytes: 5 * 1024 * 1024, documentBytes: 300 * 1024 };

export const validationLink = (env: MyInvoisEnvironment, uuid: string, longId: string) => `${MYINVOIS_HOSTS[env].portal}/${encodeURIComponent(uuid)}/share/${encodeURIComponent(longId)}`;

/** An error MyInvois returned, with its code and details as the SDK's standard error response gives them. */
export class MyInvoisError extends Error {
  constructor(
    message: string,
    public status: number,
    public code: string | null,
    public details: unknown,
    public retryAfterSeconds: number | null = null,
    public correlationId: string | null = null,
  ) {
    super(message);
    this.name = "MyInvoisError";
  }
}

export type SubmitDocument = { format: "JSON"; document: string; documentHash: string; codeNumber: string };
export type SubmitResult = {
  submissionUid: string | null;
  acceptedDocuments: { uuid: string; invoiceCodeNumber: string }[];
  rejectedDocuments: { invoiceCodeNumber: string; error: unknown }[];
};
export type DocumentSummary = {
  uuid: string;
  submissionUid: string;
  longId?: string | null;
  internalId: string;
  status: "Submitted" | "Valid" | "Invalid" | "Cancelled" | string;
  dateTimeIssued?: string;
  dateTimeReceived?: string;
  dateTimeValidated?: string | null;
  cancelDateTime?: string | null;
  rejectRequestDateTime?: string | null;
  documentStatusReason?: string | null;
  totalPayableAmount?: number;
};
export type SubmissionStatus = {
  submissionUid: string;
  documentCount: number;
  dateTimeReceived: string;
  overallStatus: "in progress" | "valid" | "partially valid" | "invalid" | string;
  documentSummary: DocumentSummary[];
};
export type DocumentDetails = DocumentSummary & {
  validationResults?: { status: string; validationSteps?: { status: string; name: string; error?: { error?: string; errorCode?: string; propertyPath?: string; innerError?: unknown[] } | null }[] } | null;
};

export type Fetcher = (url: string, init: RequestInit) => Promise<Response>;

const tokens = new Map<string, { token: string; expiresAt: number }>();
let fetchOverride: Fetcher | null = null;
let hostOverride: Partial<Record<MyInvoisEnvironment, { api: string; identity: string; portal: string }>> = {};

/** Tests only: route calls to a local mock server instead of LHDN. */
export function setMyInvoisTestTarget(target: { fetch?: Fetcher | null; hosts?: Partial<Record<MyInvoisEnvironment, { api: string; identity: string; portal: string }>> } | null) {
  fetchOverride = target?.fetch ?? null;
  hostOverride = target?.hosts ?? {};
  tokens.clear();
}

export class MyInvoisClient {
  private readonly hosts: { api: string; identity: string; portal: string };
  private readonly doFetch: Fetcher;

  constructor(
    public readonly environment: MyInvoisEnvironment,
    private readonly creds: MyInvoisCredentials,
  ) {
    if (!creds.clientId?.trim() || !creds.clientSecret?.trim()) throw new MyInvoisError("MyInvois client ID and secret are not set", 0, "NotConfigured", null);
    this.hosts = hostOverride[environment] ?? MYINVOIS_HOSTS[environment];
    this.doFetch = fetchOverride ?? ((url, init) => fetch(url, init));
  }

  private get tokenKey() {
    return `${this.environment}|${this.creds.clientId}`;
  }

  /** Logs in, or reuses the token from an earlier login until a minute before it expires. */
  async token(force = false): Promise<string> {
    const cached = tokens.get(this.tokenKey);
    if (!force && cached && cached.expiresAt > Date.now() + 60_000) return cached.token;
    const body = new URLSearchParams({ client_id: this.creds.clientId, client_secret: this.creds.clientSecret, grant_type: "client_credentials", scope: "InvoicingAPI" });
    const res = await this.doFetch(`${this.hosts.identity}/connect/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: body.toString(),
      signal: AbortSignal.timeout(30_000),
    });
    const data = (await res.json().catch(() => null)) as { access_token?: string; expires_in?: number; error?: string; error_description?: string } | null;
    if (!res.ok || !data?.access_token) {
      const reason = data?.error_description || data?.error || `HTTP ${res.status}`;
      throw new MyInvoisError(`MyInvois login failed: ${reason}. Check the client ID and secret for the ${this.environment}.`, res.status, data?.error ?? null, data, retryAfter(res));
    }
    tokens.set(this.tokenKey, { token: data.access_token, expiresAt: Date.now() + (data.expires_in ?? 3600) * 1000 });
    return data.access_token;
  }

  private async call<T>(method: string, path: string, body?: unknown, retried = false): Promise<{ status: number; data: T }> {
    const token = await this.token();
    const res = await this.doFetch(`${this.hosts.api}${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json", "Accept-Language": "en", ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(60_000),
    });
    // An expired or revoked token: log in once more and repeat a read. A submission is never repeated here.
    if (res.status === 401 && !retried && method === "GET") {
      tokens.delete(this.tokenKey);
      return this.call<T>(method, path, body, true);
    }
    const text = await res.text();
    const data = text ? safeJson(text) : null;
    if (!res.ok) throw toError(res, data);
    return { status: res.status, data: data as T };
  }

  async submit(documents: SubmitDocument[]): Promise<SubmitResult> {
    if (!documents.length) throw new MyInvoisError("Nothing to submit", 0, null, null);
    if (documents.length > SUBMISSION_LIMITS.documents) throw new MyInvoisError(`A submission holds at most ${SUBMISSION_LIMITS.documents} documents`, 0, "MaximumSizeExceeded", null);
    const { data } = await this.call<SubmitResult>("POST", "/api/v1.0/documentsubmissions", { documents });
    return { submissionUid: data?.submissionUid ?? null, acceptedDocuments: data?.acceptedDocuments ?? [], rejectedDocuments: data?.rejectedDocuments ?? [] };
  }

  async getSubmission(submissionUid: string, pageNo = 1, pageSize = 100): Promise<SubmissionStatus> {
    const { data } = await this.call<SubmissionStatus>("GET", `/api/v1.0/documentsubmissions/${encodeURIComponent(submissionUid)}?pageNo=${pageNo}&pageSize=${pageSize}`);
    return data;
  }

  async getDocumentDetails(uuid: string): Promise<DocumentDetails> {
    const { data } = await this.call<DocumentDetails>("GET", `/api/v1.0/documents/${encodeURIComponent(uuid)}/details`);
    return data;
  }

  async cancel(uuid: string, reason: string): Promise<{ uuid: string; status: string }> {
    const { data } = await this.call<{ uuid: string; status: string }>("PUT", `/api/v1.0/documents/state/${encodeURIComponent(uuid)}/state`, { status: "cancelled", reason: reason.slice(0, 300) });
    return data;
  }

  /** True when LHDN knows the TIN with that ID (400/404 mean it does not match). */
  async validateTin(tin: string, idType: string, idValue: string): Promise<boolean> {
    try {
      await this.call("GET", `/api/v1.0/taxpayer/validate/${encodeURIComponent(tin)}?idType=${encodeURIComponent(idType)}&idValue=${encodeURIComponent(idValue)}`);
      return true;
    } catch (e) {
      if (e instanceof MyInvoisError && (e.status === 400 || e.status === 404)) return false;
      throw e;
    }
  }

  validationLink(uuid: string, longId: string) {
    return `${this.hosts.portal}/${encodeURIComponent(uuid)}/share/${encodeURIComponent(longId)}`;
  }
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return { raw: text.slice(0, 2000) };
  }
}

function retryAfter(res: Response) {
  const v = res.headers.get("Retry-After");
  if (!v) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : Math.max(0, Math.round((Date.parse(v) - Date.now()) / 1000)) || null;
}

/** The SDK's standard error: { error: { errorCode, error, errorMS, propertyName, propertyPath, innerError[] } }. */
function toError(res: Response, data: unknown) {
  const e = ((data as { error?: unknown } | null)?.error ?? data) as { errorCode?: string; error?: string; message?: string; details?: unknown; innerError?: unknown } | string | null;
  const code = typeof e === "object" && e ? (e.errorCode ?? null) : null;
  const text = typeof e === "string" ? e : (e?.error ?? e?.message ?? null);
  const wait = retryAfter(res);
  const message =
    res.status === 429
      ? `MyInvois is limiting requests; try again${wait ? ` in ${wait} seconds` : " shortly"}`
      : res.status === 401
        ? "MyInvois refused the login token. Check the client ID and secret."
        : `MyInvois answered ${res.status}${code ? ` ${code}` : ""}${text ? `: ${text}` : ""}`;
  return new MyInvoisError(message, res.status, code, data, wait, res.headers.get("correlationId"));
}

/** Errors LHDN reported for an invalid document, as plain messages. */
export function validationErrors(details: DocumentDetails | null | undefined): { field: string; message: string }[] {
  const out: { field: string; message: string }[] = [];
  for (const step of details?.validationResults?.validationSteps ?? []) {
    if (step.status?.toLowerCase() !== "invalid" || !step.error) continue;
    const walk = (err: { error?: string; errorCode?: string; propertyPath?: string; innerError?: unknown[] } | null | undefined) => {
      if (!err) return;
      const inner = (err.innerError ?? []) as (typeof err)[];
      if (inner.length) inner.forEach(walk);
      else out.push({ field: err.propertyPath || step.name, message: [err.errorCode, err.error].filter(Boolean).join(": ") || step.name });
    };
    walk(step.error);
  }
  return out;
}
