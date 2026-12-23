import { afterAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { SignJWT } from "jose";
import { createStorageClient, type StorageClient } from "pgbucket";
import { createDatabasePool } from "../src/adapters/postgres-database-pool";
import { migrate } from "../src/adapters/postgres-migrations";
import { createPostgresStorageTables } from "../src/adapters/postgres-storage-tables";
import { createByteSweep } from "../src/application/byte-sweep";
import { createS3ByteStore } from "../src/bytes/s3-byte-store";
import { createLogger } from "../src/logger";

function variable(name: string): string {
  const value = process.env[name];
  if (value === undefined)
    throw new Error(`run through scripts/test.sh: ${name}`);
  return value;
}

const MIB = 1024 * 1024;
const MS_PER_DAY = 86_400_000;
const url = `http://127.0.0.1:${variable("STORAGE_PORT")}`;
const secretKey = variable("SECRET_KEY");
const publishableKey = variable("PUBLISHABLE_KEY");
const jwtSecret = new TextEncoder().encode(variable("JWT_SECRET"));

const admin = createStorageClient({ url, apiKey: secretKey });

function tokenOf(user: string, secret = jwtSecret): Promise<string> {
  return new SignJWT({})
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(user)
    .setExpirationTime("10m")
    .sign(secret);
}

function clientOf(user: string): StorageClient {
  return createStorageClient({
    url,
    apiKey: publishableKey,
    accessToken: () => tokenOf(user),
  });
}

const alice = clientOf("alice");
const bob = clientOf("bob");
const nobody = createStorageClient({ url, apiKey: publishableKey });

async function allow(bucket: string, operation: string): Promise<void> {
  const response = await fetch(`${url}/storage/v1/bucket/${bucket}/policy`, {
    method: "POST",
    headers: { apikey: secretKey, "content-type": "application/json" },
    body: JSON.stringify({ template: "owner_folder", operation }),
  });
  expect(response.status).toBe(201);
}

function bytesOf(size: number, seed: number): Uint8Array<ArrayBuffer> {
  return Uint8Array.from({ length: size }, (_, at) => (at * 31 + seed) % 251);
}

const sha256 = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");

const base64 = (text: string) => Buffer.from(text).toString("base64");

async function codeOf(attempt: Promise<unknown>): Promise<unknown> {
  const error = await attempt.then(
    () => null,
    (refusal: unknown) => refusal,
  );
  return error instanceof Error && "code" in error ? error.code : error;
}

/** Starts a TUS upload, cuts the connection part way, then finishes from the offset the server kept. */
async function uploadInterrupted(bytes: Uint8Array<ArrayBuffer>, name: string) {
  const headers = {
    apikey: publishableKey,
    authorization: `Bearer ${await tokenOf("alice")}`,
    "tus-resumable": "1.0.0",
  };
  const created = await fetch(`${url}/storage/v1/upload/resumable`, {
    method: "POST",
    headers: {
      ...headers,
      "upload-length": String(bytes.length),
      "upload-metadata": `bucketName ${base64("private")},objectName ${base64(name)}`,
    },
  });
  expect(created.status).toBe(201);
  const location = new URL(created.headers.get("location") ?? "", url).href;

  const sent = {
    ...headers,
    "content-type": "application/offset+octet-stream",
  };
  const cut = new AbortController();
  const half = bytes.slice(0, bytes.length / 2);
  const dropped = new ReadableStream<Uint8Array>({
    async start(controller) {
      controller.enqueue(half);
      await Bun.sleep(1_000);
      cut.abort();
    },
  });
  const interrupted = fetch(location, {
    method: "PATCH",
    headers: { ...sent, "upload-offset": "0" },
    body: dropped,
    signal: cut.signal,
  });
  expect(await codeOf(interrupted)).not.toBeNull();

  const held = await fetch(location, { method: "HEAD", headers });
  const offset = Number(held.headers.get("upload-offset"));
  expect(offset).toBeGreaterThan(0);
  expect(offset).toBeLessThan(bytes.length);
  const finished = await fetch(location, {
    method: "PATCH",
    headers: { ...sent, "upload-offset": String(offset) },
    body: bytes.slice(offset),
  });
  expect(finished.status).toBe(204);
}

/** Pauses the client's own upload once a part has landed, then resumes it. */
async function uploadPaused(bytes: Uint8Array<ArrayBuffer>, name: string) {
  const task = alice
    .from("private")
    .uploadResumable(name, bytes, { concurrency: 1 });
  let paused = false;
  task.on(({ bytesTransferred }) => {
    if (paused || bytesTransferred === 0) return;
    paused = task.pause();
  });
  while (!paused) await Bun.sleep(20);
  expect(task.snapshot.bytesTransferred).toBeLessThan(bytes.length);
  expect(task.resume()).toBe(true);
  return task.done;
}

const pool = createDatabasePool({
  url: `postgres://storage:${variable("POSTGRES_PASSWORD")}@127.0.0.1:${variable("POSTGRES_PORT")}/storage`,
  poolSize: 2,
  connectTimeoutMs: 5_000,
  idleTimeoutMs: 5_000,
  ca: null,
  plaintextHosts: [],
  locks: { size: 1, waitMs: 1_000 },
  onError: () => {},
});
afterAll(() => pool.end());

test("a user keeps files that only they, and the links they sign, can reach", async () => {
  await admin.createBucket("private");
  for (const operation of ["select", "insert", "update", "delete"]) {
    await allow("private", operation);
  }
  const files = alice.from("private");

  const note = new TextEncoder().encode("hello");
  const written = await files.upload("alice/note.txt", note);
  expect(written).toMatchObject({
    ownerId: "alice",
    size: note.length,
    sha256: sha256(note),
  });

  const film = bytesOf(24 * MIB, 1);
  await uploadInterrupted(film, "alice/film.bin");
  const album = bytesOf(40 * MIB, 2);
  await uploadPaused(album, "alice/album.bin");

  for (const [name, bytes] of [
    ["alice/film.bin", film],
    ["alice/album.bin", album],
  ] as const) {
    const signed = await files.createSignedUrl(name, { expiresIn: 60 });
    const response = await fetch(signed.url);
    expect(response.status).toBe(200);
    expect(sha256(await response.bytes())).toBe(sha256(bytes));
  }
}, 120_000);

test("a caller without access is refused", async () => {
  const path = "alice/note.txt";
  const text = new TextEncoder().encode("mine now");
  expect(await codeOf(bob.from("private").download(path))).toBe(
    "storage_object_not_found",
  );
  expect(await codeOf(bob.from("private").upload("alice/new.txt", text))).toBe(
    "storage_access_denied",
  );
  expect(await codeOf(nobody.from("private").download(path))).toBe(
    "storage_object_not_found",
  );
  expect(
    await codeOf(alice.createBucket("theirs", { accessLevel: "public_read" })),
  ).not.toBeNull();

  const object = `${url}/storage/v1/object`;
  const statusOf = async (target: string, headers = {}) =>
    (await fetch(target, { headers })).status;
  expect(await statusOf(`${object}/private/${path}`)).toBe(401);
  expect(await statusOf(`${object}/private/${path}`, { apikey: "wrong" })).toBe(
    401,
  );
  expect(await statusOf(`${object}/public/private/${path}`)).toBe(404);
  const forged = await tokenOf(
    "alice",
    new TextEncoder().encode("x".repeat(64)),
  );
  expect(
    await statusOf(`${object}/private/${path}`, {
      apikey: publishableKey,
      authorization: `Bearer ${forged}`,
    }),
  ).toBe(401);

  const signed = await alice.from("private").createSignedUrl(path);
  const other = signed.url.replace("note.txt", "film.bin");
  expect(await statusOf(other)).toBe(403);
}, 30_000);

/** Holds a table until a request waits for it inside its transaction, then ends that request's connection. */
const cutWaiting = (table: string) => `
  do $$ begin
    lock table ${table} in access exclusive mode;
    loop
      perform pg_terminate_backend(pid) from pg_stat_activity
        where wait_event_type = 'Lock' and datname = current_database();
      exit when found;
      perform pg_sleep(0.05);
      perform pg_stat_clear_snapshot();
    end loop;
  end $$`;

test("a connection lost inside a transaction fails one request, not the server", async () => {
  const ask = () =>
    fetch(`${url}/storage/v1/bucket`, { headers: { apikey: secretKey } });
  const cut = pool.query(cutWaiting("storage.buckets"), []);
  let answer = await ask();
  while (answer.ok) answer = await ask();
  await cut;
  expect(answer.status).toBe(500);
  expect((await ask()).status).toBe(200);
}, 30_000);

test("a sweep frees only the bytes no file names", async () => {
  const files = alice.from("private");
  await files.copy("alice/film.bin", "alice/copy.bin");
  await files.remove(["alice/film.bin"]);
  await files.remove(["alice/album.bin"]);

  const installation = await migrate(pool, join(import.meta.dir, "..", "sql"));
  const byteStore = createS3ByteStore({
    bucket: "files",
    prefix: "",
    endpoint: `http://127.0.0.1:${variable("S3_PORT")}`,
    region: "us-east-1",
    forcePathStyle: true,
    plaintextHosts: [],
    credentials: {
      accessKeyId: variable("S3_ACCESS_KEY_ID"),
      secretAccessKey: variable("S3_SECRET_ACCESS_KEY"),
    },
    capabilities: ["conditional_writes", "tus_data_store"],
    logger: createLogger("error"),
  });
  let days = 1;
  const sweep = createByteSweep({
    tables: createPostgresStorageTables,
    pool,
    byteStore,
    installationId: installation.id,
    intervalMs: 1,
    graceMs: MS_PER_DAY,
    dryRun: false,
    now: () => new Date(Date.now() + days * MS_PER_DAY),
  });

  expect(await sweep()).toMatchObject({ bytesDeleted: 0 });
  days = 3;
  expect(await sweep()).toMatchObject({ bytesDeleted: 1 });
  const copy = await files.download("alice/copy.bin");
  expect(copy.size).toBe(24 * MIB);
  const note = await files.download("alice/note.txt");
  expect(await note.text()).toBe("hello");
}, 60_000);
