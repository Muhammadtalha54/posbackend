-- ============================================
-- POS System — 005 Add Low Stock Threshold
-- ============================================

ALTER TABLE products ADD COLUMN IF NOT EXISTS low_stock_threshold INTEGER NOT NULL DEFAULT 10;
