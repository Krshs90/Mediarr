CREATE TABLE "music_quality_profiles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"qualities" jsonb NOT NULL,
	"upgrade_allowed" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "music_quality_profiles_name_unique" UNIQUE("name")
);
--> statement-breakpoint
ALTER TABLE "music_artists" ADD COLUMN "quality_profile_id" uuid;--> statement-breakpoint
ALTER TABLE "music_artists" ADD CONSTRAINT "music_artists_quality_profile_id_music_quality_profiles_id_fk" FOREIGN KEY ("quality_profile_id") REFERENCES "public"."music_quality_profiles"("id") ON DELETE set null ON UPDATE no action;