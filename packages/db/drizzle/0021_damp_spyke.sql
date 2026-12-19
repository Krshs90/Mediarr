CREATE TYPE "public"."download_import_status" AS ENUM('imported', 'failed');--> statement-breakpoint
CREATE TABLE "download_imports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"client_id" uuid NOT NULL,
	"torrent_id" text NOT NULL,
	"name" text NOT NULL,
	"module_id" "root_folder_module",
	"status" "download_import_status" NOT NULL,
	"reason" text,
	"files_imported" integer DEFAULT 0 NOT NULL,
	"files_skipped" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "download_imports_client_id_torrent_id_unique" UNIQUE("client_id","torrent_id")
);
--> statement-breakpoint
ALTER TABLE "download_imports" ADD CONSTRAINT "download_imports_client_id_download_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."download_clients"("id") ON DELETE cascade ON UPDATE no action;