CREATE TYPE "public"."download_client_type" AS ENUM('transmission');--> statement-breakpoint
CREATE TABLE "download_clients" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"type" "download_client_type" NOT NULL,
	"url" text NOT NULL,
	"username" text,
	"password" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"health" jsonb,
	CONSTRAINT "download_clients_name_unique" UNIQUE("name")
);
