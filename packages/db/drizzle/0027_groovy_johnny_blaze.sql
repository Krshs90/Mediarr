ALTER TABLE "book_books" ADD COLUMN "last_wanted_search_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "download_grabs" ADD COLUMN "book_id" uuid;--> statement-breakpoint
ALTER TABLE "download_grabs" ADD CONSTRAINT "download_grabs_book_id_book_books_id_fk" FOREIGN KEY ("book_id") REFERENCES "public"."book_books"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "download_grabs_book_id_index" ON "download_grabs" USING btree ("book_id");