ALTER TYPE "public"."indexer_protocol" ADD VALUE 'scraper';--> statement-breakpoint
ALTER TABLE "indexers" ADD COLUMN "definition" text;