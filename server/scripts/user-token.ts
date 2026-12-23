import { SignJWT } from "jose";

const [subject] = process.argv.slice(2);
const secret = process.env.STORAGE_JWT_SECRET;
if (subject === undefined || secret === undefined) {
  process.stderr.write(
    "usage: STORAGE_JWT_SECRET=... bun scripts/user-token.ts <user id>\n",
  );
  process.exit(1);
}

/** For trying the server out: a real app's users get their tokens from its sign-in service. */
const token = await new SignJWT({ role: "authenticated" })
  .setProtectedHeader({ alg: "HS256" })
  .setSubject(subject)
  .setIssuedAt()
  .setExpirationTime("1h")
  .sign(new TextEncoder().encode(secret));
process.stdout.write(`${token}\n`);
