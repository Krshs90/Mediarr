/* Data migration (issue #298): Jellyfin runtimes were read from the wrong
field, so every synced row lacks details.runTicks. Clearing the stored mtime
makes the next sync rewrite each Jellyfin row once and fill it in. Rows
synced without an mtime are rewritten anyway: their change_key now hashes
the runtime, so the stored key no longer matches. */
UPDATE "media_items" SET "updated_at" = NULL
FROM "media_libraries"
INNER JOIN "media_servers" ON "media_servers"."id" = "media_libraries"."media_server_id"
WHERE "media_items"."media_library_id" = "media_libraries"."id"
  AND "media_servers"."type" = 'jellyfin'
  AND "media_items"."updated_at" IS NOT NULL;
