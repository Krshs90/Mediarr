CREATE TABLE "book_authors" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"author_key" text,
	"name" text NOT NULL,
	"sort_name" text,
	"monitored" boolean DEFAULT true NOT NULL,
	"path" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "book_authors_author_key_unique" UNIQUE("author_key")
);
--> statement-breakpoint
CREATE TABLE "book_books" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"author_id" uuid NOT NULL,
	"title" text NOT NULL,
	"work_key" text,
	"year" integer,
	"monitored" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "book_books_work_key_unique" UNIQUE("work_key")
);
--> statement-breakpoint
CREATE TABLE "book_editions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"book_id" uuid NOT NULL,
	"edition_key" text,
	"isbn_10" text,
	"isbn_13" text,
	"format" text,
	"media_item_id" uuid,
	"file_path" text,
	"quality" jsonb,
	CONSTRAINT "book_editions_edition_key_unique" UNIQUE("edition_key")
);
--> statement-breakpoint
ALTER TABLE "book_books" ADD CONSTRAINT "book_books_author_id_book_authors_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."book_authors"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "book_editions" ADD CONSTRAINT "book_editions_book_id_book_books_id_fk" FOREIGN KEY ("book_id") REFERENCES "public"."book_books"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "book_editions" ADD CONSTRAINT "book_editions_media_item_id_media_items_id_fk" FOREIGN KEY ("media_item_id") REFERENCES "public"."media_items"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "book_books_author_id_index" ON "book_books" USING btree ("author_id");--> statement-breakpoint
CREATE INDEX "book_editions_book_id_index" ON "book_editions" USING btree ("book_id");--> statement-breakpoint
CREATE INDEX "book_editions_isbn_10_index" ON "book_editions" USING btree ("isbn_10");--> statement-breakpoint
CREATE INDEX "book_editions_isbn_13_index" ON "book_editions" USING btree ("isbn_13");--> statement-breakpoint
CREATE INDEX "book_editions_media_item_id_index" ON "book_editions" USING btree ("media_item_id");