ALTER TABLE "download_grabs" ADD COLUMN "movie_id" uuid;--> statement-breakpoint
ALTER TABLE "movies" ADD COLUMN "last_wanted_search_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "download_grabs" ADD CONSTRAINT "download_grabs_movie_id_movies_id_fk" FOREIGN KEY ("movie_id") REFERENCES "public"."movies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "download_grabs_movie_id_index" ON "download_grabs" USING btree ("movie_id");