-- ============================================================================
-- 0490 — Other Expenses: a breakdown under each expense.
--
-- company_expenses.breakdown: the lines that make up one bank expense
--   (e.g. a Car Rental charge split by who rented, where and when). Each
--   expense has its own headings (renamed / added on the page):
--   { "columns": ["Date", "Name", "Service", "Location"],
--     "amountLabel": "Amount",
--     "lines": [{ "cells": ["11/13/2026", "...", "...", "..."], "amount": 123.45 }] }
--   Shown when a row on Expenses → Other Expenses is expanded.
--
-- Run once in the Supabase SQL Editor. Only adds a column (empty for every
-- existing expense); nothing else changes. Safe to rerun.
-- ============================================================================

alter table company_expenses add column if not exists breakdown jsonb not null default '[]'::jsonb;

notify pgrst, 'reload schema';
