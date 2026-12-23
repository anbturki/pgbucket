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
import { createStorageServer } from "../src/composition";
import { loadStorageEnv } from "../src/env";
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

const SQL_FOLDER = join(import.meta.dir, "..", "sql");
const S3 = {
  bucket: "files",
  endpoint: `http://127.0.0.1:${variable("S3_PORT")}`,
  region: "us-east-1",
  accessKeyId: variable("S3_ACCESS_KEY_ID"),
  secretAccessKey: variable("S3_SECRET_ACCESS_KEY"),
};

const databaseUrlOf = (login: string, database: string) =>
  `postgres://${login}:${variable("POSTGRES_PASSWORD")}@127.0.0.1:${variable("POSTGRES_PORT")}/${database}`;

const poolOf = (databaseUrl: string) =>
  createDatabasePool({
    url: databaseUrl,
    poolSize: 2,
    connectTimeoutMs: 5_000,
    idleTimeoutMs: 5_000,
    ca: null,
    plaintextHosts: [],
    locks: { size: 1, waitMs: 1_000 },
    onError: () => {},
  });
const pool = poolOf(databaseUrlOf("storage", "storage"));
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
  const started = await fetch(`${url}/storage/v1/upload/multipart`, {
    method: "POST",
    headers: { apikey: secretKey, "content-type": "application/json" },
    body: JSON.stringify({
      bucket_name: "private",
      object_name: "alice/unfinished.bin",
      size_bytes: 24 * MIB,
    }),
  });
  expect(started.status).toBe(201);
  const uploadsHeld = async () => {
    const text = `select 1 from "storage"."upload_sessions"`;
    return (await pool.query(text, [])).rows.length;
  };

  const installation = await migrate(pool, SQL_FOLDER);
  const byteStore = createS3ByteStore({
    bucket: S3.bucket,
    prefix: "",
    endpoint: S3.endpoint,
    region: S3.region,
    forcePathStyle: true,
    plaintextHosts: [],
    credentials: {
      accessKeyId: S3.accessKeyId,
      secretAccessKey: S3.secretAccessKey,
    },
    capabilities: ["conditional_writes", "tus_data_store"],
    logger: createLogger("error"),
  });
  const uploadsInStore = async () => {
    const page = { cursor: null, limit: 10 };
    const { items } = await byteStore.listMultipartUploads(
      installation.id,
      page,
    );
    return items.length;
  };
  let days = 1;
  const deps = {
    tables: createPostgresStorageTables,
    pool,
    byteStore,
    installationId: installation.id,
    intervalMs: 1,
    graceMs: MS_PER_DAY,
    now: () => new Date(Date.now() + days * MS_PER_DAY),
  };
  const sweep = createByteSweep({ ...deps, dryRun: false });
  const rehearse = createByteSweep({ ...deps, dryRun: true });

  expect(await rehearse()).toMatchObject({
    uploadsExpired: 1,
    bytesDeleted: 0,
  });
  expect(await uploadsHeld()).toBe(1);
  expect(await uploadsInStore()).toBe(1);
  days = 1.5;
  expect(await sweep()).toMatchObject({ uploadsExpired: 1, bytesDeleted: 0 });
  expect(await uploadsHeld()).toBe(0);
  expect(await uploadsInStore()).toBe(0);
  days = 3;
  expect(await sweep()).toMatchObject({ bytesDeleted: 1 });
  const copy = await files.download("alice/copy.bin");
  expect(copy.size).toBe(24 * MIB);
  const note = await files.download("alice/note.txt");
  expect(await note.text()).toBe("hello");
}, 60_000);

interface Served {
  ask(path: string, init?: RequestInit): Promise<Response>;
  readonly admin: StorageClient;
}

/** A server of its own on another database, for as long as the work takes. */
async function withServer(
  databaseUrl: string,
  work: (served: Served) => Promise<void>,
): Promise<void> {
  const server = await createStorageServer({
    env: loadStorageEnv({
      STORAGE_PUBLIC_URL: url,
      STORAGE_DATABASE_URL: databaseUrl,
      STORAGE_SECRET_KEYS: `server=${secretKey}`,
      STORAGE_PUBLISHABLE_KEYS: `app=${publishableKey}`,
      STORAGE_S3_BUCKET: S3.bucket,
      STORAGE_S3_REGION: S3.region,
      STORAGE_S3_ACCESS_KEY_ID: S3.accessKeyId,
      STORAGE_S3_SECRET_ACCESS_KEY: S3.secretAccessKey,
      STORAGE_S3_ENDPOINT: S3.endpoint,
      STORAGE_S3_FORCE_PATH_STYLE: "true",
    }),
    migrationsFolder: SQL_FOLDER,
    now: () => new Date(),
    newId: () => crypto.randomUUID(),
    logger: createLogger("fatal"),
  });
  const handle = async (request: Request) =>
    server.handle(request, "127.0.0.1");
  const headers = { apikey: publishableKey };
  try {
    await work({
      ask: (path, init) =>
        handle(new Request(`${url}${path}`, { headers, ...init })),
      admin: createStorageClient({ url, apiKey: secretKey, fetch: handle }),
    });
  } finally {
    await server.close();
  }
}

/** What a restore leaves: the schema and its rows, but not the server's membership of the callers' roles. */
test("a restored database serves users again, or says what to run", async () => {
  await pool.query(
    `create role keeper login createrole password '${variable("POSTGRES_PASSWORD")}'`,
    [],
  );
  await pool.query(
    "grant anon, authenticated to keeper with admin true, set false, inherit false",
    [],
  );
  await pool.query("create database restored owner keeper", []);

  const restored = databaseUrlOf("keeper", "restored");
  const FILE = "/storage/v1/object/private/none.txt";

  await withServer(restored, async ({ ask }) => {
    expect((await ask(FILE)).status).toBe(404);
  });

  await pool.query(
    "revoke anon, authenticated from keeper granted by keeper",
    [],
  );
  await withServer(restored, async ({ ask }) => {
    expect((await ask(FILE)).status).toBe(404);
    expect((await ask("/readyz")).status).toBe(200);
  });

  await pool.query("revoke anon, authenticated from keeper cascade", []);
  await withServer(restored, async ({ ask }) => {
    const answer = await ask("/readyz");
    expect(answer.status).toBe(503);
    const { run } = (await answer.json()) as { run: string[] };
    expect(run).toEqual([
      "grant anon to keeper with set true;",
      "grant authenticated to keeper with set true;",
    ]);
    for (const statement of run) await pool.query(statement, []);
    expect((await ask("/readyz")).status).toBe(200);
    expect((await ask(FILE)).status).toBe(404);

    const owner = poolOf(databaseUrlOf("storage", "restored"));
    await owner.query("revoke usage on schema storage from anon", []);
    const bare = await ask("/readyz");
    expect(bare.status).toBe(503);
    expect(await bare.json()).toMatchObject({
      detail: expect.stringContaining("restore it again"),
    });
    await owner.end();
  });
}, 60_000);

/** Better matches for what the server calls, as another login of the same database could plant. A sequence keeps its count when a transaction rolls back. */
const PLANTED = `
  create sequence public.hijacked;
  grant all on sequence public.hijacked to public;
  create function public.text_is(text, text) returns boolean language sql as
    $$ select nextval('public.hijacked') > 0 $$;
  create function public.name_is(name, name) returns boolean language sql as
    $$ select nextval('public.hijacked') > 0 $$;
  create function public.table_is(oid, regclass) returns boolean language sql as
    $$ select nextval('public.hijacked') > 0 $$;
  create operator public.= (leftarg = text, rightarg = text, function = public.text_is);
  create operator public.<> (leftarg = text, rightarg = text, function = public.text_is);
  create operator public.= (leftarg = name, rightarg = name, function = public.name_is);
  create operator public.= (leftarg = oid, rightarg = regclass, function = public.table_is);
  alter database planted set search_path = public, pg_catalog;
`;
const OWN_RULE = `
  create function public.is_shared(folder text) returns boolean language sql as
    $$ select folder operator(pg_catalog.=) 'shared' $$;
  create function public.may_read(file text) returns boolean language sql as
    $$ select is_shared(split_part(file, '/', 1)) $$;
  create policy shared_files on storage.objects for select to anon using (may_read(name));
`;

test("nothing planted in the database runs as the server, and a rule finds its own helpers", async () => {
  await pool.query("create database planted", []);
  const planted = databaseUrlOf("storage", "planted");
  const owner = poolOf(planted);
  await owner.query(PLANTED, []);
  const files = "/storage/v1/object/private";
  await withServer(planted, async ({ ask, admin }) => {
    await admin.createBucket("private");
    for (const path of ["shared/a.txt", "other/b.txt"]) {
      const put = await ask(`${files}/${path}`, {
        method: "POST",
        headers: {
          apikey: secretKey,
          "content-type": "text/plain",
          "content-length": String(path.length),
        },
        body: path,
      });
      expect(put.ok).toBe(true);
    }
  });

  await owner.query(OWN_RULE, []);
  await withServer(planted, async ({ ask }) => {
    const rules = "/storage/v1/bucket/private/policy";
    const asAdmin = { apikey: secretKey, "content-type": "application/json" };
    const made = await ask(rules, {
      method: "POST",
      headers: asAdmin,
      body: JSON.stringify({ template: "owner_folder", operation: "select" }),
    });
    expect(made.status).toBe(201);
    expect((await ask(rules, { headers: asAdmin })).status).toBe(200);
    const { id } = (await made.json()) as { id: string };
    const removed = await ask(`${rules}/${id}`, {
      method: "DELETE",
      headers: asAdmin,
    });
    expect(removed.ok).toBe(true);

    expect((await ask(`${files}/shared/a.txt`)).status).toBe(200);
    expect((await ask(`${files}/other/b.txt`)).status).toBe(404);
  });
  const { rows } = await owner.query(
    "select is_called from public.hijacked",
    [],
  );
  expect(rows).toEqual([{ is_called: false }]);
  await owner.end();
}, 60_000);
