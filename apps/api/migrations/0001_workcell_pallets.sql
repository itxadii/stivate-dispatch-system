CREATE TABLE "dispatch_workcell_pallets" (
	"dispatch_id" uuid NOT NULL,
	"workcell" text NOT NULL,
	"pallets" integer NOT NULL,
	CONSTRAINT "dispatch_workcell_pallets_dispatch_id_workcell_pk" PRIMARY KEY("dispatch_id","workcell"),
	CONSTRAINT "dispatch_workcell_pallets_ck" CHECK ("dispatch_workcell_pallets"."pallets" >= 0)
);
--> statement-breakpoint
ALTER TABLE "dispatch_workcell_pallets" ADD CONSTRAINT "dispatch_workcell_pallets_dispatch_id_dispatches_id_fk" FOREIGN KEY ("dispatch_id") REFERENCES "public"."dispatches"("id") ON DELETE cascade ON UPDATE no action;