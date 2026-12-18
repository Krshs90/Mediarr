CREATE TABLE "quality_profiles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"module" text NOT NULL,
	"name" text NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"qualities" jsonb NOT NULL,
	"upgrade_allowed" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "quality_profiles_module_name_unique" UNIQUE("module","name")
);
--> statement-breakpoint
/* Data migration (issue #205): copy the four per-module profile tables into
the shared table, preserving ids so existing assignments stay valid; the
module discriminator takes each old table's module. These statements sit
here by hand — the generator's diff would drop the old tables before the
copy (it emits table drops ahead of the FK repoint), and drizzle-kit
cannot generate data migrations. */
INSERT INTO "quality_profiles" ("id", "module", "name", "is_default", "qualities", "upgrade_allowed", "created_at")
SELECT "id", 'tv', "name", "is_default", "qualities", "upgrade_allowed", "created_at" FROM "tv_quality_profiles";--> statement-breakpoint
INSERT INTO "quality_profiles" ("id", "module", "name", "is_default", "qualities", "upgrade_allowed", "created_at")
SELECT "id", 'movies', "name", "is_default", "qualities", "upgrade_allowed", "created_at" FROM "movie_quality_profiles";--> statement-breakpoint
INSERT INTO "quality_profiles" ("id", "module", "name", "is_default", "qualities", "upgrade_allowed", "created_at")
SELECT "id", 'music', "name", "is_default", "qualities", "upgrade_allowed", "created_at" FROM "music_quality_profiles";--> statement-breakpoint
INSERT INTO "quality_profiles" ("id", "module", "name", "is_default", "qualities", "upgrade_allowed", "created_at")
SELECT "id", 'books', "name", "is_default", "qualities", "upgrade_allowed", "created_at" FROM "book_quality_profiles";--> statement-breakpoint
ALTER TABLE "book_authors" DROP CONSTRAINT "book_authors_quality_profile_id_book_quality_profiles_id_fk";--> statement-breakpoint
ALTER TABLE "movies" DROP CONSTRAINT "movies_quality_profile_id_movie_quality_profiles_id_fk";--> statement-breakpoint
ALTER TABLE "music_artists" DROP CONSTRAINT "music_artists_quality_profile_id_music_quality_profiles_id_fk";--> statement-breakpoint
ALTER TABLE "tv_series" DROP CONSTRAINT "tv_series_quality_profile_id_tv_quality_profiles_id_fk";--> statement-breakpoint
ALTER TABLE "book_authors" ADD CONSTRAINT "book_authors_quality_profile_id_quality_profiles_id_fk" FOREIGN KEY ("quality_profile_id") REFERENCES "public"."quality_profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "movies" ADD CONSTRAINT "movies_quality_profile_id_quality_profiles_id_fk" FOREIGN KEY ("quality_profile_id") REFERENCES "public"."quality_profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "music_artists" ADD CONSTRAINT "music_artists_quality_profile_id_quality_profiles_id_fk" FOREIGN KEY ("quality_profile_id") REFERENCES "public"."quality_profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tv_series" ADD CONSTRAINT "tv_series_quality_profile_id_quality_profiles_id_fk" FOREIGN KEY ("quality_profile_id") REFERENCES "public"."quality_profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
DROP TABLE "book_quality_profiles";--> statement-breakpoint
DROP TABLE "movie_quality_profiles";--> statement-breakpoint
DROP TABLE "music_quality_profiles";--> statement-breakpoint
DROP TABLE "tv_quality_profiles";