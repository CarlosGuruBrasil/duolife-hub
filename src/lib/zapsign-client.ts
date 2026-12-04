import type { ZapSignConfig } from './system-settings';

type JsonObject = Record<string, unknown>;

export type ZapSignDocumentStatus = 'pending' | 'signed' | 'refused' | 'expired';

export type ZapSignSigner = {
  status?: string | null;
};

export type ZapSignDocument = {
  token?: string | null;
  doc_token?: string | null;
  status?: string | null;
  original_file?: string | null;
  signed_file?: string | null;
  signed_file_url?: string | null;
  signers?: ZapSignSigner[] | null;
};

export class ZapSignApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly body: string
  ) {
    super(message);
  }
}

function asObject(value: unknown): JsonObject {
  return value && typeof value === 'object' ? (value as JsonObject) : {};
}

function readString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null;
}

export function extractZapSignSignedFile(value: unknown): string | null {
  const payload = asObject(value);
  const document = asObject(payload.document);
  const doc = asObject(payload.doc);

  return (
    readString(payload.signed_file) ||
    readString(document.signed_file) ||
    readString(doc.signed_file) ||
    readString(payload.signed_file_url) ||
    readString(document.signed_file_url) ||
    readString(doc.signed_file_url) ||
    readString(payload.original_file) ||
    readString(document.original_file) ||
    readString(doc.original_file)
  );
}

export function normalizeZapSignStatus(value: unknown, eventType = ''): ZapSignDocumentStatus {
  const payload = asObject(value);
  const document = asObject(payload.document);
  const doc = asObject(payload.doc);
  const event = asObject(payload.event);

  const rawStatus = String(
    readString(payload.status) ||
      readString(document.status) ||
      readString(doc.status) ||
      readString(event.status) ||
      ''
  ).toLowerCase();
  const rawEvent = eventType.toLowerCase();

  if (rawStatus === 'signed' || rawStatus === 'completed' || rawEvent.includes('doc_signed')) return 'signed';
  if (rawStatus === 'refused' || rawEvent.includes('doc_refused')) return 'refused';
  if (rawStatus === 'expired' || rawEvent.includes('doc_expired')) return 'expired';

  const signers = Array.isArray(payload.signers) ? payload.signers : Array.isArray(document.signers) ? document.signers : doc.signers;
  if (Array.isArray(signers) && signers.length > 0 && signers.every((signer) => asObject(signer).status === 'signed')) {
    return 'signed';
  }

  return 'pending';
}

export async function detailDocument(config: ZapSignConfig, docToken: string): Promise<ZapSignDocument> {
  const response = await fetch(`${config.baseUrl}/docs/${docToken}/`, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${config.apiToken}`,
    },
  });

  if (!response.ok) {
    const body = await response.text();
    throw new ZapSignApiError(`Falha na API da ZapSign: ${body}`, response.status, body);
  }

  return (await response.json()) as ZapSignDocument;
}
