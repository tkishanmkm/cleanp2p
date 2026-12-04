CREATE OR REPLACE FUNCTION public.step85_delay_replay_insert()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_catalog.pg_sleep(2);
  RETURN NEW;
END;
$$;
CREATE TRIGGER step85_delay_replay_insert
BEFORE INSERT ON internal.deposit_confirmation_worker_requests
FOR EACH ROW EXECUTE FUNCTION public.step85_delay_replay_insert();

