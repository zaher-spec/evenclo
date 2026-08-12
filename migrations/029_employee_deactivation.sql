-- 029_employee_deactivation.sql
-- Employees could not be deactivated.
--
-- `employees` had no is_active column, and requireEmployee only verified the
-- JWT signature — no database lookup at all. With a 30-day token TTL, deleting
-- a departed employee's row left their existing session working for up to a
-- month, on the most privileged principal on the platform (create tenants,
-- delete tenants, create tenant users, read any event).
--
-- Tenant users already had this: roleGate re-reads role + is_active from the DB
-- on every request. This gives employees the same treatment.

ALTER TABLE employees ADD COLUMN IF NOT EXISTS is_active boolean NOT NULL DEFAULT true;

-- Deactivating is now the safe way to revoke access; deleting the row also
-- works (the lookup finds nothing and the session is rejected), but loses the
-- audit trail of who did what.
