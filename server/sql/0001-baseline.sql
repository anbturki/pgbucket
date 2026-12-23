-- Buckets, objects, upload sessions, the name helpers and the delete guard are ported from
-- supabase/storage (https://github.com/supabase/storage, commit be3cecb4), Apache License
-- 2.0, and changed. Attribution and the list of changes: NOTICE.
--
-- The server connects as the owner of these tables, which row level security does not bind;
-- a call under the access rules runs as anon or authenticated instead. Tables with row level
-- security on and no grant below are the server's alone.

create table "storage"."installation" (
  "singleton" pg_catalog.bool primary key default true check ("singleton"),
  "id" pg_catalog.uuid not null default pg_catalog.gen_random_uuid(),
  "next_sweep_at" pg_catalog.timestamptz not null default pg_catalog.now()
);

insert into "storage"."installation" default values;

create table "storage"."buckets" (
  "id" pg_catalog.uuid primary key default pg_catalog.uuidv7(),
  "name" pg_catalog.text not null unique,
  "owner_id" pg_catalog.text,
  "access_level" pg_catalog.text not null default 'private'
    check ("access_level" in ('private', 'public_read')),
  "file_size_limit" pg_catalog.int8 check ("file_size_limit" > 0),
  "allowed_mime_types" pg_catalog.text[],
  "cors_origins" pg_catalog.text[],
  "created_at" pg_catalog.timestamptz not null default pg_catalog.now(),
  "updated_at" pg_catalog.timestamptz not null default pg_catalog.now()
);

create table "storage"."objects" (
  "id" pg_catalog.uuid primary key default pg_catalog.uuidv7(),
  "bucket_id" pg_catalog.uuid not null references "storage"."buckets" ("id"),
  "name" pg_catalog.text not null,
  "owner_id" pg_catalog.text,
  "byte_key" pg_catalog.text not null,
  "size" pg_catalog.int8 not null check ("size" >= 0),
  "mime_type" pg_catalog.text,
  "sha256" pg_catalog.text,
  "etag" pg_catalog.text,
  "cache_control" pg_catalog.text,
  "user_metadata" pg_catalog.jsonb,
  "version" pg_catalog.int4 not null default 1,
  "created_at" pg_catalog.timestamptz not null default pg_catalog.now(),
  "updated_at" pg_catalog.timestamptz not null default pg_catalog.now(),
  unique ("bucket_id", "name")
);

create index "objects_name_prefix" on "storage"."objects" ("bucket_id", "name" pg_catalog.text_pattern_ops);

-- A copied file shares its source's bytes: the sweep looks a key up here before it deletes any.
create index "objects_byte_key" on "storage"."objects" ("byte_key");

create table "storage"."upload_sessions" (
  "id" pg_catalog.uuid primary key default pg_catalog.uuidv7(),
  "bucket_id" pg_catalog.uuid not null references "storage"."buckets" ("id"),
  "name" pg_catalog.text not null,
  "byte_key" pg_catalog.text not null unique,
  "multipart_id" pg_catalog.text not null,
  "part_size" pg_catalog.int8 not null check ("part_size" > 0),
  "size_bytes" pg_catalog.int8 not null check ("size_bytes" > 0),
  "mime_type" pg_catalog.text not null,
  "cache_control" pg_catalog.text,
  "user_metadata" pg_catalog.jsonb,
  "upsert" pg_catalog.bool not null default false,
  "key_id" pg_catalog.text not null,
  "principal_kind" pg_catalog.text not null
    check ("principal_kind" in ('anon', 'authenticated', 'service')),
  "owner_id" pg_catalog.text,
  "expires_at" pg_catalog.timestamptz not null,
  "created_at" pg_catalog.timestamptz not null default pg_catalog.now()
);

create index "upload_sessions_bucket_id" on "storage"."upload_sessions" ("bucket_id");
create index "upload_sessions_expires_at" on "storage"."upload_sessions" ("expires_at");

create table "storage"."resumable_uploads" (
  "id" pg_catalog.uuid primary key default pg_catalog.uuidv7(),
  "byte_key" pg_catalog.text not null unique,
  "bucket_id" pg_catalog.uuid not null references "storage"."buckets" ("id"),
  "name" pg_catalog.text not null,
  "size_bytes" pg_catalog.int8 not null check ("size_bytes" >= 0),
  "mime_type" pg_catalog.text not null,
  "cache_control" pg_catalog.text,
  "user_metadata" pg_catalog.jsonb,
  "upsert" pg_catalog.bool not null default false,
  "key_id" pg_catalog.text not null,
  "principal_kind" pg_catalog.text not null
    check ("principal_kind" in ('anon', 'authenticated', 'service')),
  "owner_id" pg_catalog.text,
  "expires_at" pg_catalog.timestamptz not null,
  "created_at" pg_catalog.timestamptz not null default pg_catalog.now()
);

create index "resumable_uploads_bucket_id" on "storage"."resumable_uploads" ("bucket_id");
create index "resumable_uploads_expires_at" on "storage"."resumable_uploads" ("expires_at");

-- One answer per caller, method, route and key, written in the transaction of the change it answers.
create table "storage"."idempotency_records" (
  "caller" pg_catalog.text not null,
  "method" pg_catalog.text not null,
  "route" pg_catalog.text not null,
  "key" pg_catalog.text not null,
  "fingerprint" pg_catalog.text not null,
  "status" pg_catalog.int4 not null,
  "body" pg_catalog.jsonb not null,
  "created_at" pg_catalog.timestamptz not null default pg_catalog.now(),
  "expires_at" pg_catalog.timestamptz not null,
  primary key ("caller", "method", "route", "key")
);

create index "idempotency_records_expires_at" on "storage"."idempotency_records" ("expires_at");

-- The HMAC secrets signed URLs are signed with, each named in its tokens by its id. Rotating
-- deletes every row and adds one, so every URL signed before is refused.
create table "storage"."signing_keys" (
  "id" pg_catalog.text primary key,
  "secret" pg_catalog.bytea not null,
  "created_at" pg_catalog.timestamptz not null default pg_catalog.now()
);

-- When a sweep first found that no row names a key's bytes.
create table "storage"."byte_sweep_marks" (
  "byte_key" pg_catalog.text primary key,
  "marked_at" pg_catalog.timestamptz not null
);

alter table "storage"."installation" enable row level security;
alter table "storage"."buckets" enable row level security;
alter table "storage"."objects" enable row level security;
alter table "storage"."upload_sessions" enable row level security;
alter table "storage"."resumable_uploads" enable row level security;
alter table "storage"."idempotency_records" enable row level security;
alter table "storage"."signing_keys" enable row level security;
alter table "storage"."byte_sweep_marks" enable row level security;

create function "storage"."foldername"("name" pg_catalog.text)
  returns pg_catalog.text[]
  language plpgsql
  immutable
  set search_path = ''
as $function$
declare
  _parts pg_catalog.text[];
begin
  select pg_catalog.string_to_array(name, '/') into _parts;
  return _parts[1 : pg_catalog.array_length(_parts, 1) - 1];
end
$function$;

create function "storage"."filename"("name" pg_catalog.text)
  returns pg_catalog.text
  language plpgsql
  immutable
  set search_path = ''
as $function$
declare
  _parts pg_catalog.text[];
begin
  select pg_catalog.string_to_array(name, '/') into _parts;
  return _parts[pg_catalog.array_length(_parts, 1)];
end
$function$;

create function "storage"."extension"("name" pg_catalog.text)
  returns pg_catalog.text
  language plpgsql
  immutable
  set search_path = ''
as $function$
declare
  _parts pg_catalog.text[];
  _filename pg_catalog.text;
begin
  select pg_catalog.string_to_array(name, '/') into _parts;
  select _parts[pg_catalog.array_length(_parts, 1)] into _filename;
  return pg_catalog.reverse(pg_catalog.split_part(pg_catalog.reverse(_filename), '.', 1));
end
$function$;

create function "storage"."touch_updated_at"()
  returns trigger
  language plpgsql
  set search_path = ''
as $function$
begin
  new.updated_at = pg_catalog.now();
  return new;
end
$function$;

create trigger "buckets_touch_updated_at" before update on "storage"."buckets"
  for each row execute function "storage"."touch_updated_at"();
create trigger "objects_touch_updated_at" before update on "storage"."objects"
  for each row execute function "storage"."touch_updated_at"();

-- Rows hold the only reference to their bytes: a delete goes through the server,
-- which sets storage.allow_delete_query for its own transaction.
create function "storage"."protect_delete"()
  returns trigger
  language plpgsql
  set search_path = ''
as $function$
begin
  if coalesce(pg_catalog.current_setting('storage.allow_delete_query', true), 'false') operator(pg_catalog.<>) 'true' then
    raise exception 'Direct deletion from storage tables is not allowed. Use the Storage API instead.'
      using hint = 'This prevents accidental data loss from orphaned objects.',
            errcode = '42501';
  end if;
  return null;
end
$function$;

create trigger "protect_buckets_delete" before delete on "storage"."buckets"
  for each statement execute function "storage"."protect_delete"();
create trigger "protect_objects_delete" before delete on "storage"."objects"
  for each statement execute function "storage"."protect_delete"();

-- The caller_* helpers answer from the claims the server sets for each call. An access rule
-- names auth.uid(), auth.jwt() and auth.role(); the server writes them as these, so a rule
-- reaches nothing outside this schema and needs no auth schema.

create function "storage"."operation"()
  returns pg_catalog.text
  language sql
  stable
  set search_path = ''
as $function$
  select pg_catalog.current_setting('storage.operation', true)
$function$;

create function "storage"."allow_only_operation"("expected_operation" pg_catalog.text)
  returns pg_catalog.bool
  language sql
  stable
  set search_path = ''
as $function$
  with normalized as (
    select
      case when "storage"."operation"() operator(pg_catalog.~~) 'storage.%'
        then pg_catalog.substr("storage"."operation"(), 9)
        else "storage"."operation"() end as current_operation,
      case when expected_operation operator(pg_catalog.~~) 'storage.%'
        then pg_catalog.substr(expected_operation, 9)
        else expected_operation end as requested_operation
  )
  select case
    when requested_operation is null or requested_operation operator(pg_catalog.=) '' then false
    else coalesce(current_operation operator(pg_catalog.=) requested_operation, false)
  end
  from normalized
$function$;

create function "storage"."allow_any_operation"("expected_operations" pg_catalog.text[])
  returns pg_catalog.bool
  language sql
  stable
  set search_path = ''
as $function$
  select exists (
    select 1
    from pg_catalog.unnest(expected_operations) as expected(operation)
    where expected.operation is not null
      and expected.operation operator(pg_catalog.<>) ''
      and "storage"."allow_only_operation"(expected.operation)
  )
$function$;

create function "storage"."caller_jwt"()
  returns pg_catalog.jsonb
  language sql
  stable
  set search_path = ''
as $function$
  select coalesce(nullif(pg_catalog.current_setting('request.jwt.claims', true), ''), '{}')::pg_catalog.jsonb
$function$;

create function "storage"."caller_role"()
  returns pg_catalog.text
  language sql
  stable
  set search_path = ''
as $function$
  select "storage"."caller_jwt"() operator(pg_catalog.->>) 'role'
$function$;

-- Null for a key alone, and for a subject that is not a canonical UUID (RFC 9562 section 4),
-- never an error on the cast. A rule for other subjects compares auth.jwt() ->> 'sub'.
create function "storage"."caller_uid"()
  returns pg_catalog.uuid
  language sql
  stable
  set search_path = ''
as $function$
  select case
    when ("storage"."caller_jwt"() operator(pg_catalog.->>) 'sub')
        operator(pg_catalog.~*) '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    then ("storage"."caller_jwt"() operator(pg_catalog.->>) 'sub')::pg_catalog.uuid
  end
$function$;

-- Roles belong to the whole cluster, so another database or another tool may have made them.
do $roles$
declare
  _role pg_catalog.text;
begin
  foreach _role in array array['anon', 'authenticated'] loop
    if not exists (select 1 from pg_catalog.pg_roles where rolname = _role) then
      execute pg_catalog.format('create role %I nologin noinherit', _role);
    end if;
    if not pg_catalog.pg_has_role(current_user, _role, 'SET') then
      execute pg_catalog.format('grant %I to %I', _role, current_user);
    end if;
  end loop;
end
$roles$;

revoke all on all functions in schema "storage" from public;
grant usage on schema "storage" to "anon", "authenticated";
grant select, insert, update, delete on "storage"."buckets", "storage"."objects" to "anon", "authenticated";
grant execute on function
  "storage"."foldername"(pg_catalog.text),
  "storage"."filename"(pg_catalog.text),
  "storage"."extension"(pg_catalog.text),
  "storage"."operation"(),
  "storage"."allow_only_operation"(pg_catalog.text),
  "storage"."allow_any_operation"(pg_catalog.text[]),
  "storage"."caller_jwt"(),
  "storage"."caller_role"(),
  "storage"."caller_uid"()
  to "anon", "authenticated";
