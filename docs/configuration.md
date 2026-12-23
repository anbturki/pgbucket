# Configuration

Everything is an environment variable, read once at start. A missing or wrong value stops the server with its name.

A variable marked *secret* can also come from a file: set `<NAME>_FILE` to its path. The file must be readable by its owner alone (mode 600 or 400).

## Required

| Variable | What it is |
|---|---|
| `STORAGE_PUBLIC_URL` | Where clients reach the server, for example `https://files.example.com`. Signed links start with it |
| `STORAGE_DATABASE_URL` (secret) | A Postgres 18 database. The login owns the database, or may create schemas in it, and has `CREATEROLE`. It then owns the `storage` schema |
| `STORAGE_SECRET_KEYS` (secret) | `name=key` entries, separated by commas. A secret key skips every access rule: keep it on servers |
| `STORAGE_S3_BUCKET`, `STORAGE_S3_REGION` | The bucket that keeps the bytes |
| `STORAGE_S3_ACCESS_KEY_ID`, `STORAGE_S3_SECRET_ACCESS_KEY` (secret) | Its credentials |

A key is at least 32 characters. Names appear in logs, keys never do. To rotate one, add the new entry beside the old, move your callers, then remove the old.

## Callers

| Variable | Default | What it is |
|---|---|---|
| `STORAGE_PUBLISHABLE_KEYS` (secret) | none | `name=key` entries that are safe in a browser: each call runs under the access rules |
| `STORAGE_JWT_SECRET` (secret) | none | Checks user tokens signed with HS256 |
| `STORAGE_JWKS_URL` | none | Checks user tokens against published keys. Set this or `STORAGE_JWT_SECRET`; with neither, user tokens are refused |
| `STORAGE_JWT_ISSUER`, `STORAGE_JWT_AUDIENCE` | not checked | The `iss` and `aud` a user token must carry. Set them when the same keys sign tokens for other services |
| `STORAGE_JWKS_CACHE_SECONDS` | 600 | How long published keys are kept |
| `STORAGE_JWT_LEEWAY_SECONDS` | 5 | Clock difference allowed on a token's times |

## Bucket

| Variable | Default | What it is |
|---|---|---|
| `STORAGE_S3_ENDPOINT` | AWS S3 | The endpoint of another S3-compatible store |
| `STORAGE_S3_PUBLIC_ENDPOINT` | the endpoint | The address clients use for the store, when it differs. Large uploads go there directly |
| `STORAGE_S3_FORCE_PATH_STYLE` | `false` | `true` for stores without a host name per bucket |
| `STORAGE_S3_PREFIX` | none | Keeps every key under a folder |
| `STORAGE_S3_CAPABILITIES` | `conditional_writes,tus_data_store` | What the store offers. Add `equal_part_sizes` for Cloudflare R2 |
| `STORAGE_PLAINTEXT_HOSTS` | none | Hosts that may be reached without TLS, for a private network. Loopback always may |

## Limits

A bucket can be stricter than these, never looser. S3 takes at most 5 GiB in one request, so larger files need a resumable upload.

| Variable | Default | Allowed |
|---|---|---|
| `STORAGE_MAX_FILE_SIZE_BYTES` | 52428800 (50 MiB) | 1 to 5 TiB |
| `STORAGE_ALLOWED_MIME_TYPES` | any | types such as `image/png,video/*` |
| `STORAGE_PUBLIC_BUCKETS_ALLOWED` | `true` | `true`, `false` |
| `STORAGE_SIGNED_URL_DEFAULT_TTL_SECONDS` | 900 | 1 to 604800 |
| `STORAGE_SIGNED_URL_MAX_TTL_SECONDS` | 604800 | 1 to 604800 |
| `STORAGE_UPLOAD_SESSION_TTL_HOURS` | 24 | 1 to 168 |
| `STORAGE_MULTIPART_PART_SIZE_BYTES` | 16777216 (16 MiB) | 5 MiB to 5 GiB |
| `STORAGE_CACHE_CONTROL_MAX_AGE_SECONDS` | 31536000 | 1 to 31536000 |
| `STORAGE_USER_METADATA_MAX_BYTES` | 2048 | 1 to 8192 |
| `STORAGE_USER_METADATA_MAX_KEYS` | 32 | 1 to 100 |

## Server

| Variable | Default | What it is |
|---|---|---|
| `STORAGE_PORT` | 3951 | The port it listens on |
| `LOG_LEVEL` | `info` | `fatal`, `error`, `warn`, `info`, `debug` or `trace` |
| `STORAGE_DATABASE_CA_FILE` | none | The CA that signed the database's certificate |
| `STORAGE_DATABASE_POOL_SIZE` | 10 | Database connections |
| `STORAGE_DATABASE_CONNECT_TIMEOUT_MS` | 5000 | |
| `STORAGE_DATABASE_IDLE_TIMEOUT_MS` | 30000 | |
| `STORAGE_RESUMABLE_LOCK_POOL_SIZE` | 4 | More database connections, one held by each resumable request under way |
| `STORAGE_RESUMABLE_LOCK_WAIT_MS` | 5000 | How long a request waits for another on the same upload |
| `STORAGE_PUBLIC_CACHE_SECONDS` | 3600 | `Cache-Control` of a public file that sets none |
| `STORAGE_IDEMPOTENCY_TTL_SECONDS` | 86400 | How long an `Idempotency-Key` replays its answer |

## The sweep

Deleting a file deletes its row; the bytes go later, once no file, copy or open upload has named them for the whole grace.

| Variable | Default | What it is |
|---|---|---|
| `STORAGE_SWEEP_INTERVAL_MINUTES` | 60 | How often a pass runs. With several servers, one of them runs each pass |
| `STORAGE_SWEEP_GRACE_HOURS` | 168 (7 days) | How long unnamed bytes stay |
| `STORAGE_SWEEP_DRY_RUN` | `false` | `true` logs how many files and unfinished uploads are due, and deletes none of them. With many, freeing them takes several passes |

Before you restore an old database backup, set `STORAGE_SWEEP_DRY_RUN=true`: files newer than the backup have no row in it, and a pass would free their bytes. Keep the grace longer than the age of the oldest backup you would restore, so deleted files that the backup still lists have their bytes.

## Restoring a backup

Roles belong to the Postgres server, not to one database, so a dump does not carry them. In a new Postgres server:

1. Before `pg_restore`, create the server's login, a database it owns, and the roles: `create role anon nologin noinherit; create role authenticated nologin noinherit;`. A restore without the roles loses their grants and every access rule.
2. Restore into that empty database, then start pgbucket. It grants itself the two roles when its login may, which it may when it created them or is a superuser.
3. When it may not, `/readyz` answers 503 with the statements an administrator has to run in `run`, and the log has them too. Run them, and `/readyz` answers 200 without a restart. When it answers with a `detail` about missing grants, and you have just restored, the roles were not there during the restore: go back to step 1 with a new database.

## The database's search path

pgbucket sets its own `search_path` on every connection, `pg_catalog, public, pg_temp`, whatever the database or the login sets. An access rule or a trigger you write yourself can call a function in `public` by its bare name. For one in another schema, write the schema, and give a function whose body uses bare names its own `set search_path`.

Behind a connection pooler, use session mode. In transaction mode the search path and the upload locks do not stay with their connection.
