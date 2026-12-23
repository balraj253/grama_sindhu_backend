-- 007_premium_plan: a fourth upgrade plan, "premium": 2 mobiles + 2 computers + the centre name board.
-- The price is in src/lib/pricing.ts; this only allows the new plan code.

ALTER TABLE users DROP CONSTRAINT IF EXISTS users_plan_check;
ALTER TABLE users ADD CONSTRAINT users_plan_check CHECK (plan IN ('mobile', 'desktop', 'both', 'premium'));

ALTER TABLE payments DROP CONSTRAINT IF EXISTS payments_plan_check;
ALTER TABLE payments ADD CONSTRAINT payments_plan_check CHECK (plan IN ('mobile', 'desktop', 'both', 'premium'));
