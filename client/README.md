# pgbucket client

The TypeScript client for [pgbucket](https://github.com/anbturki/pgbucket), a file storage server for Postgres and any S3-compatible bucket. It has no dependencies.

```sh
npm install pgbucket@next
```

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
```

Alpha: anything may change between versions.
