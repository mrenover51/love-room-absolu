import { PGlite } from "@electric-sql/pglite";
import { readFile, readdir } from "node:fs/promises";

export async function localDatabase(hooks = {}) {
  const db = new PGlite();
  // Supabase platform shells only. No external connection, credentials or email.
  await db.exec(`create role anon; create role authenticated; create role service_role;
    create schema auth; create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql as 'select null::uuid';
    create schema storage;
    create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
    create table storage.objects(id uuid,bucket_id text);
    create function public.gen_random_bytes(n integer) returns bytea language sql as
      'select substring(decode(repeat(replace(gen_random_uuid()::text,''-'',''''),n),''hex'') from 1 for n)';`);
  for (const file of (await readdir("supabase/migrations")).filter(x=>x.endsWith(".sql")).sort()) {
    // Neither extension is exercised by these fixtures; token randomness uses a
    // fixture-only helper. Production migrations retain the real extensions.
    const sql = (await readFile(`supabase/migrations/${file}`,"utf8"))
      .replace(/create extension if not exists (btree_gist|pgcrypto);/gi, "");
    try { await hooks.beforeMigration?.(db,file); await db.exec(sql); await hooks.afterMigration?.(db,file); }
    catch(error) { await db.close(); throw new Error(`Local migration failed: ${file}: ${error.message}`); }
  }
  return db;
}
