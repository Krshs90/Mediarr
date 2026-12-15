CREATE TABLE "music_albums" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"artist_id" uuid NOT NULL,
	"title" text NOT NULL,
	"release_mbid" text,
	"release_group_id" text,
	"year" integer,
	"monitored" boolean DEFAULT true NOT NULL,
	"media_item_id" uuid,
	"quality" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "music_albums_release_mbid_unique" UNIQUE("release_mbid")
);
--> statement-breakpoint
CREATE TABLE "music_artists" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"artist_mbid" text,
	"name" text NOT NULL,
	"sort_name" text,
	"monitored" boolean DEFAULT true NOT NULL,
	"path" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "music_artists_artist_mbid_unique" UNIQUE("artist_mbid")
);
--> statement-breakpoint
CREATE TABLE "music_tracks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"album_id" uuid NOT NULL,
	"disc_number" integer DEFAULT 1 NOT NULL,
	"track_number" integer,
	"title" text,
	"duration_ms" integer,
	"isrc" text,
	"media_item_id" uuid,
	"file_path" text,
	"quality" jsonb,
	CONSTRAINT "music_tracks_album_id_disc_number_track_number_unique" UNIQUE("album_id","disc_number","track_number")
);
--> statement-breakpoint
ALTER TABLE "music_albums" ADD CONSTRAINT "music_albums_artist_id_music_artists_id_fk" FOREIGN KEY ("artist_id") REFERENCES "public"."music_artists"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "music_albums" ADD CONSTRAINT "music_albums_media_item_id_media_items_id_fk" FOREIGN KEY ("media_item_id") REFERENCES "public"."media_items"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "music_tracks" ADD CONSTRAINT "music_tracks_album_id_music_albums_id_fk" FOREIGN KEY ("album_id") REFERENCES "public"."music_albums"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "music_tracks" ADD CONSTRAINT "music_tracks_media_item_id_media_items_id_fk" FOREIGN KEY ("media_item_id") REFERENCES "public"."media_items"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "music_albums_artist_id_index" ON "music_albums" USING btree ("artist_id");--> statement-breakpoint
CREATE INDEX "music_albums_release_group_id_index" ON "music_albums" USING btree ("release_group_id");--> statement-breakpoint
CREATE INDEX "music_albums_media_item_id_index" ON "music_albums" USING btree ("media_item_id");--> statement-breakpoint
CREATE INDEX "music_tracks_isrc_index" ON "music_tracks" USING btree ("isrc");--> statement-breakpoint
CREATE INDEX "music_tracks_media_item_id_index" ON "music_tracks" USING btree ("media_item_id");