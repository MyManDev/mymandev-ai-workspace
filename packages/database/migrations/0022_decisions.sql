CREATE TABLE "decisions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"agent_id" uuid NOT NULL,
	"device_id" uuid NOT NULL,
	"client_event_id" uuid NOT NULL,
	"question" text NOT NULL,
	"choices" text[] NOT NULL,
	"answerer_user_id" uuid NOT NULL,
	"answerer_member_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"answer" text,
	"answered_by_member_id" uuid,
	"answered_at" timestamp with time zone,
	"answer_client_event_id" uuid,
	CONSTRAINT "decisions_device_client_event_key" UNIQUE("device_id","client_event_id"),
	CONSTRAINT "decisions_question_length" CHECK (char_length("decisions"."question") between 1 and 2000),
	CONSTRAINT "decisions_choices_check" CHECK (cardinality("decisions"."choices") in (0, 2, 3, 4) and array_position("decisions"."choices", null) is null and char_length("decisions"."choices"[1]) between 1 and 200 and char_length("decisions"."choices"[2]) between 1 and 200 and char_length("decisions"."choices"[3]) between 1 and 200 and char_length("decisions"."choices"[4]) between 1 and 200),
	CONSTRAINT "decisions_answer_length" CHECK (char_length("decisions"."answer") between 1 and 4000),
	CONSTRAINT "decisions_answer_check" CHECK (num_nonnulls("decisions"."answer", "decisions"."answered_by_member_id", "decisions"."answered_at", "decisions"."answer_client_event_id") in (0, 4)),
	CONSTRAINT "decisions_answered_by_check" CHECK ("decisions"."answered_by_member_id" = "decisions"."answerer_member_id"),
	CONSTRAINT "decisions_expiry_check" CHECK ("decisions"."expires_at" > "decisions"."created_at"),
	CONSTRAINT "decisions_answered_at_check" CHECK ("decisions"."answered_at" < "decisions"."expires_at")
);
--> statement-breakpoint
ALTER TABLE "decisions" ADD CONSTRAINT "decisions_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "decisions" ADD CONSTRAINT "decisions_run_id_agent_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."agent_runs"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "decisions" ADD CONSTRAINT "decisions_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agents"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "decisions" ADD CONSTRAINT "decisions_device_id_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."devices"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "decisions" ADD CONSTRAINT "decisions_run_agent_fk" FOREIGN KEY ("run_id","agent_id") REFERENCES "public"."agent_runs"("id","agent_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "decisions" ADD CONSTRAINT "decisions_agent_project_fk" FOREIGN KEY ("agent_id","project_id") REFERENCES "public"."agents"("id","project_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "decisions" ADD CONSTRAINT "decisions_agent_host_device_fk" FOREIGN KEY ("agent_id","device_id") REFERENCES "public"."agents"("id","host_device_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "decisions" ADD CONSTRAINT "decisions_agent_owner_fk" FOREIGN KEY ("agent_id","answerer_user_id") REFERENCES "public"."agents"("id","owner_user_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "decisions" ADD CONSTRAINT "decisions_answerer_member_user_fk" FOREIGN KEY ("answerer_member_id","answerer_user_id") REFERENCES "public"."workspace_members"("id","user_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "decisions_run_id_idx" ON "decisions" USING btree ("run_id");--> statement-breakpoint
CREATE INDEX "decisions_project_id_expires_at_idx" ON "decisions" USING btree ("project_id","expires_at");