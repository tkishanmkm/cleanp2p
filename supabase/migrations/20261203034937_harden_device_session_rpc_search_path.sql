-- Prevent SECURITY DEFINER device-session RPCs from resolving objects through public/auth search-path shadowing.
-- All referenced objects in these functions are already schema-qualified or pg_catalog built-ins.
ALTER FUNCTION public.enforce_and_list_device_sessions()
  SET search_path TO '';

ALTER FUNCTION public.revoke_device_session(uuid)
  SET search_path TO '';