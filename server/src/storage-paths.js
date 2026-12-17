import path from "node:path";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DOCUMENT_NAME = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.(?:pdf|doc|docx|xls|xlsx|odt|ods|txt|rtf|csv|png|jpg|jpeg)$/i;
const ARCHIVE_NAME = /^customer-[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z\.tar\.gz$/i;

export function normalizeStorageUuid(value) {
  if (typeof value !== "string" || !UUID.test(value)) {
    throw new Error("Invalid storage identifier");
  }
  return value.toLowerCase();
}

export function resolveObjectStorageDirectory(uploadRoot, organizationId, objectId) {
  const organization = normalizeStorageUuid(organizationId);
  const object = normalizeStorageUuid(objectId);
  return path.join(uploadRoot, organization, object);
}

export function resolveStoredDocumentPath(uploadRoot, organizationId, storageKey) {
  const organization = normalizeStorageUuid(organizationId);
  if (typeof storageKey !== "string") throw new Error("Invalid document storage key");
  const parts = storageKey.split("/");
  if (parts.length !== 3 || parts[0].toLowerCase() !== organization || !UUID.test(parts[1]) || !DOCUMENT_NAME.test(parts[2])) {
    throw new Error("Invalid document storage key");
  }
  return path.join(uploadRoot, organization, normalizeStorageUuid(parts[1]), parts[2]);
}

export function resolveDocumentStoragePath(uploadRoot, organizationId, objectId, storageKey) {
  const object = normalizeStorageUuid(objectId);
  const resolved = resolveStoredDocumentPath(uploadRoot, organizationId, storageKey);
  if (path.basename(path.dirname(resolved)).toLowerCase() !== object) throw new Error("Invalid document storage key");
  return resolved;
}

export function resolveCustomerArchivePath(uploadRoot, archivePath) {
  if (typeof archivePath !== "string" || !archivePath.startsWith(".archives/")) {
    throw new Error("Invalid customer archive path");
  }
  const fileName = archivePath.slice(".archives/".length);
  if (!ARCHIVE_NAME.test(fileName)) throw new Error("Invalid customer archive path");
  return path.join(uploadRoot, ".archives", fileName);
}
