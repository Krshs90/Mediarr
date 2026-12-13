CREATE TYPE "public"."indexer_protocol" AS ENUM('torznab', 'newznab');--> statement-breakpoint
CREATE TABLE "indexers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"protocol" "indexer_protocol" NOT NULL,
	"base_url" text NOT NULL,
	"api_key" text NOT NULL,
	"categories" jsonb NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "indexers_name_unique" UNIQUE("name")
);
