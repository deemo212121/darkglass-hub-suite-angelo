-- 0500: Truck Stock cost per unit.
--
-- What one unit of the part cost us. Used on the Truck Stock page for:
--   * stock value (Qty x Cost) in the summary cards, per branch;
--   * profit on the Sold tab for eBay orders (order earnings - Cost x Qty).
-- Blank (null) = not entered yet; those rows are left out of value / profit
-- and counted as "no cost" instead.
--
-- Nothing else changes: no data is touched, no trigger is changed.

alter table truck_stock add column if not exists unit_cost numeric(12,2);

alter table truck_stock drop constraint if exists truck_stock_unit_cost_check;
alter table truck_stock add constraint truck_stock_unit_cost_check check (unit_cost is null or unit_cost >= 0);

comment on column truck_stock.unit_cost is 'Cost of one unit (USD). Null = not entered.';

notify pgrst, 'reload schema';
