CREATE FUNCTION retain_synthetic_case_transfer_history() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.status = 'PENDING'
    AND NEW.status IN ('ACCEPTED', 'REJECTED')
    AND (to_jsonb(NEW) - ARRAY['status','resolved_at','decision_reason'])
      = (to_jsonb(OLD) - ARRAY['status','resolved_at','decision_reason'])
  THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Synthetic case transfer history is immutable'
    USING ERRCODE = '55000';
END;
$$;

CREATE TRIGGER synthetic_case_transfer_history_immutable
BEFORE UPDATE OR DELETE ON synthetic_case_transfers
FOR EACH ROW EXECUTE FUNCTION retain_synthetic_case_transfer_history();

CREATE TRIGGER synthetic_case_transfer_history_no_truncate
BEFORE TRUNCATE ON synthetic_case_transfers
FOR EACH STATEMENT EXECUTE FUNCTION retain_synthetic_case_transfer_history();
