CREATE TABLE "movie_quality_profiles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"qualities" jsonb NOT NULL,
	"upgrade_allowed" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "movie_quality_profiles_name_unique" UNIQUE("name")
);
--> statement-breakpoint
ALTER TABLE "movies" ADD COLUMN "quality_profile_id" uuid;--> statement-breakpoint
ALTER TABLE "movies" ADD CONSTRAINT "movies_quality_profile_id_movie_quality_profiles_id_fk" FOREIGN KEY ("quality_profile_id") REFERENCES "public"."movie_quality_profiles"("id") ON DELETE set null ON UPDATE no action;