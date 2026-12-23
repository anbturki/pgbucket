# pgbucket

A file storage server for Postgres and any S3-compatible bucket, and a TypeScript client.

- **Buckets**: private or public, each with its own size limit, file types and CORS origins
- **Access rules**: Postgres row level security, set and tested over HTTP
- **Signed links**: downloads and uploads that work with no key, for a while
- **Large files**: resumable uploads over [TUS](https://tus.io), or in parts sent straight to the bucket
- **Safe retries**: an `Idempotency-Key` on every JSON write and plain upload

**Status: alpha.** Anything may change between versions.

This project is provided as is. There is no promised support, response time or roadmap.

## Quickstart

You need Docker with Compose. From this folder:

Generate your keys and passwords.

```bash
sh scripts/setup.sh
```

Start Postgres, a local S3-compatible server and the storage server on `http://127.0.0.1:3951`.

```bash
docker compose up -d --build --wait
```

Load the keys into your terminal.

```bash
. ./.env
```

Create a private bucket.

```bash
curl -s http://127.0.0.1:3951/storage/v1/bucket -H "apikey: $SECRET_KEY" -H 'content-type: application/json' -d '{"name":"photos"}'
```

Let signed-in users add and read files in the folder named by their user id.

```bash
for operation in insert select; do curl -s http://127.0.0.1:3951/storage/v1/bucket/photos/policy -H "apikey: $SECRET_KEY" -H 'content-type: application/json' -d "{\"template\":\"owner_folder\",\"operation\":\"$operation\"}"; done
```

Make a token for a user called `alice`. In a real app it comes from your sign-in service.

```bash
TOKEN=$(docker compose exec -T server bun scripts/user-token.ts alice)
```

Upload a file as Alice.

```bash
curl -s http://127.0.0.1:3951/storage/v1/object/photos/alice/readme.md -H "apikey: $PUBLISHABLE_KEY" -H "authorization: Bearer $TOKEN" --data-binary @README.md -H 'content-type: text/markdown'
```

Sign a link to it. Anyone can open the `url` in the answer for 15 minutes.

```bash
curl -s http://127.0.0.1:3951/storage/v1/object/sign/photos/alice/readme.md -H "apikey: $PUBLISHABLE_KEY" -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' -d '{}'
```

Try the same file without Alice's token. The answer is 404: the file is not visible.

```bash
curl -s http://127.0.0.1:3951/storage/v1/object/photos/alice/readme.md -H "apikey: $PUBLISHABLE_KEY"
```

This removes everything, the files too:

```bash
docker compose down -v
```

## Client

Install the client with `npm install pgbucket@next`. It has no dependencies.

```ts
import { createStorageClient } from "pgbucket";

const storage = createStorageClient({
  url: "https://files.example.com",
  apiKey: "...", // a publishable key in a browser, a secret key on a server
  accessToken: async () => session.token, // your user's JWT; leave out for none
});

const photos = storage.from("photos");
await photos.upload("alice/cat.jpg", file);

const link = await photos.createSignedUrl("alice/cat.jpg", { expiresIn: 3600 });

const task = photos.uploadResumable("alice/film.mp4", film);
task.on(({ bytesTransferred, totalBytes }) => show(bytesTransferred / totalBytes));
task.pause();
task.resume();
await task.done;
```

Any TUS client works too, at `/storage/v1/upload/resumable`.

## Who can do what

| A request with | Runs as |
|---|---|
| a secret key | the server: no access rule applies |
| a user's token | that user, under the access rules |
| a publishable key alone | `anon`, under the access rules |
| nothing | nobody: only public files and signed links |

A new bucket has no rules, so only a secret key reaches it. A rule comes from a template (`owner_folder`, `owner_only`, `signed_in`, `public_read`) or is a condition of your own, such as `(storage.foldername(name))[1] = auth.jwt() ->> 'team'`. `POST /storage/v1/bucket/<name>/policy/test` answers whether a user could do something, without doing it.

## Running it

- The server is the image `ghcr.io/anbturki/pgbucket:next`, for amd64 and arm64.
- Every setting is in [docs/configuration.md](docs/configuration.md). The full HTTP reference is served as OpenAPI at `/storage/v1/openapi.json`.
- Put a reverse proxy in front for TLS and rate limits, and let it pass request bodies up to your largest file.
- Use a database of its own. Migrations run at start, and the server creates the roles `anon` and `authenticated` if the cluster has none.
- `uploadResumable` sends parts from the browser to the bucket, so the bucket's own CORS settings must allow `PUT` from your site. TUS uploads go through the server and need none.
- Browsers may call the server only from the origins a bucket lists in `cors_origins`.
- `/healthz` answers when the process is up, `/readyz` when Postgres and the bucket answer and users' calls can run.
- Back up Postgres and the bucket. Each is useless without the other. [Restoring](docs/configuration.md#restoring-a-backup) needs two roles made first.

## When to use something else

[Supabase Storage](https://github.com/supabase/storage), where parts of this server come from, is the better choice when you:

- already run Supabase
- need the S3 protocol, image resizing, or many tenants in one server
- want a project with a large community behind it

This server fits when you have Postgres and a bucket and want nothing else in front: keys, CORS and access rules are part of it.

## Development

You need [Bun](https://bun.com) and Docker.

```bash
bun install
```

```bash
bun run lint && bun run typecheck
```

This starts its own containers, runs the end-to-end test and removes them:

```bash
bun run test
```

See [CONTRIBUTING.md](CONTRIBUTING.md) and [SECURITY.md](SECURITY.md).

## License

[Apache-2.0](LICENSE). Code from other projects is listed in [NOTICE](NOTICE).
