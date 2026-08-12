-- 069_submission_fees.sql
-- Charging for a submission, which Egyptian societies routinely do.
--
-- IT REUSES `orders`, and the reason is the one CLAUDE.md gives for NOT reusing
-- it for exhibitor product sales: whose money is it. A booth's sale settles into
-- the exhibitor's account, so putting it through `orders` would confirm a
-- registration and draw a number from the ORGANIZER's invoice run for a sale
-- that was not theirs. A submission fee is the organizer's own money, collected
-- by the organizer, invoiced by the organizer — so every one of those
-- behaviours is correct here rather than wrong.
--
-- The two side effects of settlePaidOrder() are checked, not assumed:
--   • `UPDATE registrants SET status='confirmed' WHERE id = order.registrant_id`
--     — a fee order has registrant_id NULL, so this matches no rows. An author
--     who pays a submission fee is NOT thereby registered for the congress, and
--     that must stay true: registration is a separate purchase.
--   • the invoice sequence — correct, this is the organizer's revenue.
--
-- The fee is due ON SUBMISSION, not before it. Blocking the submit button on a
-- payment gateway means a gateway outage at 11pm on deadline night costs a
-- congress its abstracts; an unpaid submission is a row the committee can chase
-- or reject, which is a problem with an owner.

ALTER TABLE orders ADD COLUMN IF NOT EXISTS submission_id uuid
  REFERENCES submissions(id) ON DELETE SET NULL;
-- The webhook resolves its order first and then has to find the submission. One
-- partial index, because all but a handful of orders are ticket orders.
CREATE INDEX IF NOT EXISTS orders_submission_idx
  ON orders (submission_id) WHERE submission_id IS NOT NULL;

-- not_required -> the call charges nothing
-- due          -> filed and unpaid
-- paid         -> settled, by gateway or by hand
-- waived       -> the committee decided this author does not pay
ALTER TABLE submissions ADD COLUMN IF NOT EXISTS fee_status text NOT NULL DEFAULT 'not_required';
ALTER TABLE submissions ADD COLUMN IF NOT EXISTS fee_order_id uuid REFERENCES orders(id) ON DELETE SET NULL;
ALTER TABLE submissions ADD COLUMN IF NOT EXISTS fee_paid_at timestamptz;

ALTER TABLE submissions DROP CONSTRAINT IF EXISTS submissions_fee_status_chk;
ALTER TABLE submissions ADD CONSTRAINT submissions_fee_status_chk
  CHECK (fee_status IN ('not_required', 'due', 'paid', 'waived'));

-- "Who has not paid", the only question an organizer asks of this column.
CREATE INDEX IF NOT EXISTS submissions_fee_due_idx
  ON submissions (call_id) WHERE fee_status = 'due';
