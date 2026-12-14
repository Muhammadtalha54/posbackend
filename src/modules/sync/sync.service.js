/**
 * ============================================
 * Sync Microservice — Service
 * ============================================
 * 
 * Handles the offline-first sync logic:
 * 
 * UPLOAD: Desktop app sends batch of offline changes.
 *   - Each entity is upserted (no duplicates)
 *   - A sync_log entry is created for audit
 *   - Returns list of synced IDs
 * 
 * DOWNLOAD: Desktop app requests latest data.
 *   - Accepts ?last_sync_at timestamp
 *   - Returns all records updated after that time
 *   - Scoped to user_id only
 * ============================================
 */

const salesService = require('../sales/sales.service');
const purchasesService = require('../purchases/purchases.service');
const purchasesRepository = require('../purchases/purchases.repository');
const syncRepository = require('./sync.repository');

// Process dependencies in safe order within a batch:
// 0: categories (no FK deps)
// 1: product inserts (must exist before sales/purchases reference them)
// 2: sales, purchases, product updates/deletes (preserve chronological order so stock stays exact)
// 3: payment status updates (must run after sales/purchases exist)
function getEntityPriority(entity) {
  switch (entity.entity_type) {
    case 'category':
      return 0;
    case 'product':
      return entity.operation === 'insert' ? 1 : 2;
    case 'purchase':
    case 'sale':
      return 2;
    case 'purchase_paid':
    case 'sale_paid':
      return 3;
    default:
      return 99;
  }
}

// Only append-only transactional records should skip re-execution if already synced
const APPEND_ONLY_TYPES = new Set(['sale', 'purchase']);

const syncService = {
  /**
   * Process a batch upload from the desktop app
   * Each entity is upserted based on its type
   */
  async upload(userId, { entities }) {
    const results = [];

    // Preserve original index as tie-breaker so chronological order is maintained within each tier
    const orderedEntities = entities
      .map((entity, index) => ({ entity, index }))
      .sort((a, b) => {
        const pa = getEntityPriority(a.entity);
        const pb = getEntityPriority(b.entity);
        if (pa !== pb) return pa - pb;
        return a.index - b.index;
      });

    for (const { entity } of orderedEntities) {
      const { entity_type, client_id, queue_id, data } = entity;

      // Check idempotency ONLY for append-only entities (sale, purchase) so edits/deletes on products & categories always apply
      if (APPEND_ONLY_TYPES.has(entity_type)) {
        const existingLog = await syncRepository.getSyncLog(client_id);
        if (existingLog && existingLog.is_synced) {
          results.push({ queue_id, client_id, entity_type, synced: true });
          continue;
        }
      }

      try {
        // Route to appropriate upsert based on entity type
        switch (entity_type) {
          case 'product':
            await syncRepository.upsertProduct(client_id, userId, data);
            break;
          case 'category':
            await syncRepository.upsertCategory(client_id, userId, data);
            break;
          case 'sale':
            // The sale payload must include the offline created_at if possible
            await salesService.create(userId, { id: client_id, ...data });
            break;
          case 'sale_paid': {
            // Custom operation to mark sale as paid
            const targetSaleId = (data && data.sale_id) ? data.sale_id : client_id;
            await salesService.markAsPaid(userId, targetSaleId);
            break;
          }
          case 'purchase':
            await purchasesService.create(userId, { id: client_id, ...data });
            break;
          case 'purchase_paid': {
            const targetPurchaseId = (data && data.purchase_id) ? data.purchase_id : client_id;
            if (data && data.paid_amount !== undefined && data.due_amount !== undefined) {
              await purchasesRepository.updatePurchasePayment(
                targetPurchaseId,
                userId,
                Number(data.paid_amount),
                Number(data.due_amount),
                data.payment_status || (Number(data.due_amount) <= 0 ? 'paid' : 'partial')
              );
            } else {
              await purchasesService.markAsPaid(userId, targetPurchaseId);
            }
            break;
          }
          default:
            break;
        }

        // Log the sync operation
        await syncRepository.createSyncLog(client_id, userId, entity_type, data, true);

        results.push({ queue_id, client_id, entity_type, synced: true });
      } catch (err) {
        console.error(`Error syncing ${entity_type} ${client_id}:`, err.message);
        results.push({ queue_id, client_id, entity_type, synced: false, error: err.message });
      }
    }

    const syncedCount = results.filter((r) => r.synced).length;
    const failedCount = results.length - syncedCount;

    return {
      synced_count: syncedCount,
      failed_count: failedCount,
      results,
    };
  },

  /**
   * Get all records updated since the last sync
   * Desktop app uses this to pull latest cloud data
   */
  async download(userId, lastSyncAt) {
    const data = await syncRepository.getUpdatedRecords(userId, lastSyncAt);

    return {
      ...data,
      server_time: new Date().toISOString(),
    };
  },
};

module.exports = syncService;
