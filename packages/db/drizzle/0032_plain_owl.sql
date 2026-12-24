ALTER TABLE "download_grabs" ADD COLUMN "imported_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "download_imports" ADD COLUMN "scan_pending" boolean DEFAULT false NOT NULL;--> statement-breakpoint
/* Backfill (issue #294): grabs imported before this column existed take the
time their import was recorded, so an upgrade does not drop the shield of
something imported an hour earlier. */
UPDATE "download_grabs" SET "imported_at" = "download_imports"."created_at"
FROM "download_imports"
WHERE "download_imports"."client_id" = "download_grabs"."client_id"
  AND "download_imports"."torrent_id" = "download_grabs"."torrent_id"
  AND "download_imports"."status" = 'imported'
  AND "download_grabs"."status" = 'imported';
