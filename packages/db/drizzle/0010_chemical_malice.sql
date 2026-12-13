CREATE TABLE "movies" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tmdb_id" integer,
	"title" text NOT NULL,
	"sort_title" text,
	"overview" text,
	"poster_url" text,
	"year" integer,
	"monitored" boolean DEFAULT true NOT NULL,
	"path" text,
	"media_item_id" uuid,
	"file_path" text,
	"quality" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "movies_tmdb_id_unique" UNIQUE("tmdb_id")
);
--> statement-breakpoint
ALTER TABLE "movies" ADD CONSTRAINT "movies_media_item_id_media_items_id_fk" FOREIGN KEY ("media_item_id") REFERENCES "public"."media_items"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "movies_media_item_id_index" ON "movies" USING btree ("media_item_id");