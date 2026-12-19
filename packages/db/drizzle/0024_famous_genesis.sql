CREATE TYPE "public"."download_grab_status" AS ENUM('sent', 'imported', 'failed');--> statement-breakpoint
CREATE TABLE "download_grab_episodes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"grab_id" uuid NOT NULL,
	"episode_id" uuid NOT NULL,
	CONSTRAINT "download_grab_episodes_grab_id_episode_id_unique" UNIQUE("grab_id","episode_id")
);
--> statement-breakpoint
CREATE TABLE "download_grabs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"module_id" "root_folder_module" NOT NULL,
	"series_id" uuid,
	"title" text NOT NULL,
	"download_url" text NOT NULL,
	"guid" text,
	"size" bigint,
	"seeders" integer,
	"category" integer,
	"client_id" uuid NOT NULL,
	"torrent_id" text,
	"status" "download_grab_status" NOT NULL,
	"reason" text,
	"root_folder_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "tv_episodes" ADD COLUMN "last_wanted_search_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "download_grab_episodes" ADD CONSTRAINT "download_grab_episodes_grab_id_download_grabs_id_fk" FOREIGN KEY ("grab_id") REFERENCES "public"."download_grabs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "download_grab_episodes" ADD CONSTRAINT "download_grab_episodes_episode_id_tv_episodes_id_fk" FOREIGN KEY ("episode_id") REFERENCES "public"."tv_episodes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "download_grabs" ADD CONSTRAINT "download_grabs_series_id_tv_series_id_fk" FOREIGN KEY ("series_id") REFERENCES "public"."tv_series"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "download_grabs" ADD CONSTRAINT "download_grabs_client_id_download_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."download_clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "download_grabs" ADD CONSTRAINT "download_grabs_root_folder_id_root_folders_id_fk" FOREIGN KEY ("root_folder_id") REFERENCES "public"."root_folders"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "download_grab_episodes_episode_id_index" ON "download_grab_episodes" USING btree ("episode_id");--> statement-breakpoint
CREATE INDEX "download_grabs_series_id_index" ON "download_grabs" USING btree ("series_id");--> statement-breakpoint
CREATE INDEX "download_grabs_client_id_torrent_id_index" ON "download_grabs" USING btree ("client_id","torrent_id");