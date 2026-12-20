ALTER TABLE "download_grabs" ADD COLUMN "album_id" uuid;--> statement-breakpoint
ALTER TABLE "music_albums" ADD COLUMN "last_wanted_search_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "download_grabs" ADD CONSTRAINT "download_grabs_album_id_music_albums_id_fk" FOREIGN KEY ("album_id") REFERENCES "public"."music_albums"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "download_grabs_album_id_index" ON "download_grabs" USING btree ("album_id");