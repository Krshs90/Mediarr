CREATE TABLE "movie_collections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tmdb_id" integer NOT NULL,
	"name" text NOT NULL,
	"monitored" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "movie_collections_tmdb_id_unique" UNIQUE("tmdb_id")
);
--> statement-breakpoint
ALTER TABLE "movies" ADD COLUMN "collection_id" uuid;--> statement-breakpoint
ALTER TABLE "movies" ADD CONSTRAINT "movies_collection_id_movie_collections_id_fk" FOREIGN KEY ("collection_id") REFERENCES "public"."movie_collections"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "movies_collection_id_index" ON "movies" USING btree ("collection_id");