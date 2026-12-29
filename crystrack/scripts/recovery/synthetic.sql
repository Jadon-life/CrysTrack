-- Only the throwaway networkless source in test_recovery.py. No hosted SQL.
CREATE ROLE authenticated NOLOGIN;
CREATE SCHEMA extensions;
CREATE EXTENSION pgcrypto SCHEMA extensions;
CREATE EXTENSION btree_gist;
CREATE SCHEMA auth;
CREATE SCHEMA storage;
CREATE SCHEMA crystrack_overview;
CREATE SCHEMA supabase_migrations;
CREATE TABLE supabase_migrations.schema_migrations(version text PRIMARY KEY, name text);
INSERT INTO supabase_migrations.schema_migrations VALUES ('0050','general_savings_allocation');
CREATE TABLE auth.users(id int PRIMARY KEY, email text UNIQUE);
INSERT INTO auth.users VALUES (1,'a@example.invalid'),(2,'b@example.invalid');
CREATE TABLE auth.identities(user_id int REFERENCES auth.users);
INSERT INTO auth.identities VALUES (1),(2);
CREATE TABLE public.recurring_tasks(id serial PRIMARY KEY,user_id int REFERENCES auth.users);
CREATE TABLE public.assignments(LIKE public.recurring_tasks INCLUDING ALL);
CREATE TABLE public.goals(LIKE public.recurring_tasks INCLUDING ALL);
INSERT INTO public.recurring_tasks(user_id) VALUES (2);
INSERT INTO public.assignments(user_id) VALUES (1);
INSERT INTO public.goals(user_id) VALUES (2);
ALTER TABLE public.recurring_tasks ENABLE ROW LEVEL SECURITY;
CREATE POLICY own ON public.recurring_tasks TO authenticated USING (user_id=current_setting('test.uid')::int);
GRANT SELECT ON public.recurring_tasks TO authenticated;
CREATE TABLE public.finance_targets(id int PRIMARY KEY, user_id int REFERENCES auth.users,
  current_amount numeric, target_amount numeric);
CREATE TABLE public.money_entries(id int PRIMARY KEY, user_id int REFERENCES auth.users,
  type text, flow_kind text, amount numeric, deleted_at timestamptz, note text);
INSERT INTO public.money_entries VALUES
  (1,1,'income','income',15000.00,NULL,'Source $10.00, at $1 = ₦1500 (reference quote at entry time)'),
  (2,1,'saving','saving',500.00,NULL,'NGN'),(3,2,'expense','expense',90.05,now(),NULL);
CREATE TABLE public.savings_goal_allocation_requests(id int PRIMARY KEY,target_id int REFERENCES public.finance_targets);
CREATE TABLE public.savings_goal_allocations(request_id int REFERENCES public.savings_goal_allocation_requests,
  source_entry_id int REFERENCES public.money_entries,amount numeric);
INSERT INTO public.finance_targets VALUES(1,1,250.00,5000.00);
INSERT INTO public.savings_goal_allocation_requests VALUES(1,1);
INSERT INTO public.savings_goal_allocations VALUES(1,2,250.00);
CREATE FUNCTION public.allocate_general_savings(uuid,numeric,uuid) RETURNS boolean LANGUAGE sql AS 'SELECT false';
CREATE FUNCTION public.guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
  AS $$ BEGIN RETURN NEW; END $$;
CREATE TRIGGER guard BEFORE INSERT ON public.money_entries FOR EACH ROW EXECUTE FUNCTION public.guard();
CREATE TABLE storage.buckets(id text PRIMARY KEY,public boolean);
INSERT INTO storage.buckets VALUES ('private',false),('empty',false);
CREATE TABLE storage.objects(id int PRIMARY KEY,bucket_id text REFERENCES storage.buckets,name text,metadata jsonb);
INSERT INTO storage.objects VALUES (1,'private','one/a + ₦.png','{"size":5}'),(2,'private','two/empty','{"size":0}');
