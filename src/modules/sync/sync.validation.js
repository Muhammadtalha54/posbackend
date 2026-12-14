/**
 * ============================================
 * Sync Microservice — Validation Schemas
 * ============================================
 */

const { z } = require('zod');

// Each entity in a sync upload batch
const syncEntitySchema = z.object({
  entity_type: z.enum(['product', 'sale', 'purchase', 'category', 'sale_paid', 'purchase_paid']),
  // Client-generated ID (UUID for entities, or composite key for sale_paid/purchase_paid)
  client_id: z.string().min(1, 'Client ID is required'),
  operation: z.string().optional(),
  queue_id: z.union([z.number(), z.string()]).optional(),
  data: z.record(z.any()),
});

// POST /sync/upload
const syncUploadSchema = z.object({
  entities: z.array(syncEntitySchema).min(1, 'At least one entity is required'),
});

module.exports = { syncUploadSchema };
