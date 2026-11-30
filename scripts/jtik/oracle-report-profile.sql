-- Run in the authorised staging PDB with an approved DBA observer account.
-- Example, after connecting to the reviewed PDB:
--   @scripts/jtik/oracle-report-profile.sql STL_LAB_FP_BENCHR
-- Compare two captures for deltas. No application grants or trace changes are needed.
WHENEVER SQLERROR EXIT SQL.SQLCODE
DEFINE stl_runtime = "&1"

SELECT SYS_CONTEXT('USERENV','CON_NAME') AS pdb_name FROM dual;

SELECT sql_id, child_number, plan_hash_value, executions, fetches,
       rows_processed, buffer_gets,
       ROUND(elapsed_time/1000) AS elapsed_ms,
       ROUND(cpu_time/1000) AS cpu_ms
FROM v$sql
WHERE parsing_schema_name=UPPER('&stl_runtime')
  AND (INSTR(sql_text,'STL_SYNTHETIC_SUBMISSIONS')>0
       OR INSTR(sql_text,'STL_IX_REPORT_SCOPE')>0
       OR INSTR(sql_text,'STL_AUDIT_LOGS')>0)
ORDER BY elapsed_time DESC FETCH FIRST 20 ROWS ONLY;

SELECT s.sid, s.serial#, s.status, s.state, s.wait_class, s.event,
       s.blocking_session,
       SUM(CASE WHEN n.name='SQL*Net roundtrips to/from client' THEN t.value END) AS client_roundtrips,
       SUM(CASE WHEN n.name='bytes sent via SQL*Net to client' THEN t.value END) AS bytes_sent,
       SUM(CASE WHEN n.name='session logical reads' THEN t.value END) AS logical_reads,
       SUM(CASE WHEN n.name='session pga memory max' THEN t.value END) AS max_pga_bytes
FROM v$session s
JOIN v$sesstat t ON t.sid=s.sid
JOIN v$statname n ON n.statistic#=t.statistic#
WHERE s.username=UPPER('&stl_runtime')
  AND n.name IN ('SQL*Net roundtrips to/from client','bytes sent via SQL*Net to client',
                 'session logical reads','session pga memory max')
GROUP BY s.sid,s.serial#,s.status,s.state,s.wait_class,s.event,s.blocking_session
ORDER BY s.sid;

-- For a SQL_ID/CHILD_NUMBER returned above, inspect access paths and predicates:
-- SELECT * FROM TABLE(DBMS_XPLAN.DISPLAY_CURSOR('<sql_id>', <child_number>, 'TYPICAL'));
UNDEFINE stl_runtime
