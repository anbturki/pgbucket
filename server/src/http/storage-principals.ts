import type { ApiKey, ApiKeys } from "../application/api-keys";
import type { Caller } from "../application/caller";
import {
  principalOf,
  type StoragePrincipal,
  type VerifiedUser,
} from "../application/principal";
import {
  bearerTokenOf,
  UserTokenRefusedError,
  type UserTokens,
  userTokenRefusal,
} from "../application/user-tokens";
import { API_KEY_HEADER, KEY_KIND } from "../constants";
import { AppError } from "../errors";
import type { Logger } from "../logger";

const AUTHORIZATION = "authorization";

/** The caller id of a request with no key: no configured key's name may start with it. */
const KEYLESS: ApiKey = { name: "-", kind: KEY_KIND.none };

export interface StoragePrincipalsDeps {
  readonly apiKeys: ApiKeys;
  /** `null` when no key source is configured: every user token is refused. */
  readonly userTokens: UserTokens | null;
  readonly now: () => Date;
  readonly logger: Logger;
}

export interface Arrival {
  readonly requestId: string;
  readonly clientAddress: string;
  /** Whether the route answers a call that names no one: a public file, or a signed URL whose token is the whole right. */
  readonly keyless: boolean;
}

interface Credentials {
  readonly key: ApiKey | null;
  readonly token: string | null;
}

/** A client that sends its API key as the bearer too, as supabase-js does, sends no user token. */
function credentialsOf(apiKeys: ApiKeys, request: Request): Credentials {
  const sent = request.headers.get(API_KEY_HEADER);
  const bearer = bearerTokenOf(request.headers.get(AUTHORIZATION));
  const bearerKey = bearer === null ? null : apiKeys.find(bearer);
  const token = bearerKey === null ? bearer : null;
  if (sent === null) return { key: bearerKey, token };
  const key = apiKeys.find(sent);
  if (key === null) throw new AppError("api_key_invalid");
  return { key, token };
}

export function createStoragePrincipals(deps: StoragePrincipalsDeps) {
  async function userOf(token: string): Promise<VerifiedUser> {
    try {
      if (deps.userTokens === null) {
        throw new UserTokenRefusedError("user_tokens_off");
      }
      return await deps.userTokens.verify(token, deps.now());
    } catch (error) {
      if (!(error instanceof UserTokenRefusedError)) throw error;
      deps.logger.info({ reason: error.reason }, "user token refused");
      throw userTokenRefusal();
    }
  }

  return async function principalOfRequest(
    request: Request,
    arrival: Arrival,
  ): Promise<StoragePrincipal> {
    const { key, token } = credentialsOf(deps.apiKeys, request);
    const isAnonymous = key === null && token === null;
    if (isAnonymous && !arrival.keyless) throw new AppError("api_key_required");
    const { name, kind } = key ?? KEYLESS;
    const caller: Caller = {
      keyId: name,
      keyKind: kind,
      requestId: arrival.requestId,
      clientAddress: arrival.clientAddress,
    };
    const user = token === null ? null : await userOf(token);
    return principalOf(caller, user);
  };
}

export type StoragePrincipals = ReturnType<typeof createStoragePrincipals>;
