import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import {
  normalizeStorageUuid,
  resolveCustomerArchivePath,
  resolveDocumentStoragePath,
  resolveObjectStorageDirectory,
  resolveStoredDocumentPath
} from "../src/storage-paths.js";

const organizationId = "11111111-1111-4111-8111-111111111111";
const objectId = "22222222-2222-4222-8222-222222222222";
const documentId = "33333333-3333-4333-8333-333333333333";
const customerId = "44444444-4444-4444-8444-444444444444";
const root = "/var/lib/serviceflow/uploads";

test("normalizes valid UUID storage identifiers", () => {
  assert.equal(normalizeStorageUuid(organizationId.toUpperCase()), organizationId);
  assert.throws(() => normalizeStorageUuid("../../etc/passwd"));
});

test("resolves only the expected organization/object document location", () => {
  const key = `${organizationId}/${objectId}/${documentId}.pdf`;
  assert.equal(resolveDocumentStoragePath(root, organizationId, objectId, key),
    path.join(root, organizationId, objectId, `${documentId}.pdf`));
  for (const unsafe of [
    `../../${documentId}.pdf`,
    `/etc/passwd`,
    `C:\\Windows\\system.ini`,
    `${organizationId}/other/${documentId}.pdf`,
    `${organizationId}/${objectId}/../../secret.pdf`,
    `${organizationId}/${objectId}/${documentId}.exe`,
    `${organizationId}/${objectId}/nested/${documentId}.pdf`
  ]) {
    assert.throws(() => resolveDocumentStoragePath(root, organizationId, objectId, unsafe));
  }
});

test("resolves queued document paths only inside the owning organization", () => {
  const key = `${organizationId}/${objectId}/${documentId}.pdf`;
  assert.equal(resolveStoredDocumentPath(root, organizationId, key),
    path.join(root, organizationId, objectId, `${documentId}.pdf`));
  assert.throws(() => resolveStoredDocumentPath(root, organizationId, `../${objectId}/${documentId}.pdf`));
  assert.throws(() => resolveStoredDocumentPath(root, organizationId, `${organizationId}/../${documentId}.pdf`));
});

test("resolves an object cleanup directory only from UUID identifiers", () => {
  assert.equal(resolveObjectStorageDirectory(root, organizationId, objectId),
    path.join(root, organizationId, objectId));
  assert.throws(() => resolveObjectStorageDirectory(root, "../escape", objectId));
});

test("accepts only generated customer archive names", () => {
  const valid = `.archives/customer-${customerId}-2026-12-17T01-23-37-123Z.tar.gz`;
  assert.equal(resolveCustomerArchivePath(root, valid), path.join(root, valid));
  assert.throws(() => resolveCustomerArchivePath(root, ".archives/../../secret.tar.gz"));
  assert.throws(() => resolveCustomerArchivePath(root, `.archives/customer-${customerId}-latest.tar.gz`));
});
