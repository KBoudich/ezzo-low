CREATE TABLE "deploy_locks" (
	"stack_id" uuid NOT NULL,
	"stage" text NOT NULL,
	"holder_user_id" text NOT NULL,
	"holder_name" text NOT NULL,
	"run_id" text NOT NULL,
	"graph_hash" text NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "deploy_locks_stack_id_stage_pk" PRIMARY KEY("stack_id","stage")
);
--> statement-breakpoint
CREATE TABLE "workspace_environments" (
	"workspace_id" uuid NOT NULL,
	"stage" text NOT NULL,
	"aws_account_id" text,
	"oidc_role_arn" text,
	"cloudflare_account_id" text,
	"min_deploy_role" text DEFAULT 'architect' NOT NULL,
	"updated_by" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "workspace_environments_workspace_id_stage_pk" PRIMARY KEY("workspace_id","stage")
);
--> statement-breakpoint
ALTER TABLE "deploy_locks" ADD CONSTRAINT "deploy_locks_stack_id_stacks_id_fk" FOREIGN KEY ("stack_id") REFERENCES "public"."stacks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_environments" ADD CONSTRAINT "workspace_environments_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;