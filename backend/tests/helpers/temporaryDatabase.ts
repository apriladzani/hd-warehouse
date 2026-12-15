import { mock } from 'node:test';
import { createPool } from '../../src/db/index.ts';
import { MILLISECOND_COLUMN_DEFINITION, MILLISECOND_TIMESTAMP_TABLES } from '../../src/db/timestampPrecision.ts';
import { PASSWORD_RESET_COLUMNS, PURCHASE_CANCELLATION_COLUMNS, REQUEST_CANCELLATION_COLUMNS, USER_OUTLET_COLUMNS } from '../../src/db/repository.ts';
import { FINANCE_ACCOUNT_COLUMNS, FINANCE_TRANSACTION_AUDIT_COLUMNS, FINANCE_TRANSACTION_COLUMNS, seedFinanceAccounts } from '../../src/finance/transactionRepository.ts';
import { CASHFLOW_TABLES } from '../../src/finance/cashFlow.ts';
import { HDATTENDANCE_OUTLET_MAPPING_COLUMNS, HDATTENDANCE_RECORD_COLUMNS, HDATTENDANCE_SYNC_RUN_COLUMNS } from '../../src/finance/hdAttendanceSync.ts';
import { AUDIT_CHANGE_COLUMNS, AUDIT_FORMAT_COLUMNS, AUDIT_ITEM_COLUMNS, AUDIT_REPORT_COLUMNS, seedDefaultFormat } from '../../src/audit/auditRepository.ts';
import { FINANCE_OUTLET_MERGE_COLUMNS } from '../../src/finance/outletMerge.ts';
import { HDOUTLET_EXPENSE_MAPPING_COLUMNS, HDOUTLET_OUTLET_MAPPING_COLUMNS, HDOUTLET_REPORT_COLUMNS, HDOUTLET_SYNC_RUN_COLUMNS, seedExpenseMappings } from '../../src/finance/hdOutletSync.ts';

// Runs a test against the configured MySQL server without touching its data:
// every table is shadowed by a connection-local TEMPORARY copy that disappears
// when the connection closes, and the pool is redirected onto that one
// connection. Pool.execute is redirected too: the session/authentication reader
// goes through it rather than pool.query.
export const pool = createPool();
export const closePool = () => pool.end();

const TABLES = ['users', 'outlets', 'vendors', 'items', 'item_vendors', 'purchase_transactions', 'purchase_items',
  'requests', 'request_items', 'stock_movements', 'stock_opnames', 'manual_finance_entries', 'system_settings', 'activity_logs',
  'inventory_cost_periods', 'inventory_cost_snapshots', 'finance_period_snapshots', 'finance_period_outlet_snapshots',
  'finance_security', 'finance_access_sessions', 'finance_access_attempts'];

export async function withTemporaryDatabase(run: (connection: any) => Promise<void>) {
  const connection: any = await pool.getConnection();
  try {
    for (const table of TABLES) {
      const [definition]: any = await connection.query(`SHOW CREATE TABLE ${table}`);
      const ddl = definition[0]['Create Table'].replace('CREATE TABLE', 'CREATE TEMPORARY TABLE')
        .split('\n').filter((line: string) => !line.trimStart().startsWith('CONSTRAINT')).join('\n')
        .replace(/,\n\)/g, '\n)');
      await connection.query(ddl);
    }
    // Created at runtime by their ensure*Schema functions, so there is no real
    // table to copy: build the shadows from the same column definitions.
    await connection.query(`CREATE TEMPORARY TABLE password_reset_tokens (${PASSWORD_RESET_COLUMNS}) ENGINE=InnoDB`);
    await connection.query(`CREATE TEMPORARY TABLE request_cancellations (${REQUEST_CANCELLATION_COLUMNS}) ENGINE=InnoDB`);
    await connection.query(`CREATE TEMPORARY TABLE purchase_cancellations (${PURCHASE_CANCELLATION_COLUMNS}) ENGINE=InnoDB`);
    await connection.query(`CREATE TEMPORARY TABLE user_outlets (${USER_OUTLET_COLUMNS}) ENGINE=InnoDB`);
    await connection.query(`CREATE TEMPORARY TABLE finance_accounts (${FINANCE_ACCOUNT_COLUMNS}) ENGINE=InnoDB`);
    await connection.query(`CREATE TEMPORARY TABLE finance_transactions (${FINANCE_TRANSACTION_COLUMNS}) ENGINE=InnoDB`);
    await connection.query(`CREATE TEMPORARY TABLE finance_transaction_audits (${FINANCE_TRANSACTION_AUDIT_COLUMNS}) ENGINE=InnoDB`);
    for (const [table, columns] of [['hdoutlet_outlet_mappings', HDOUTLET_OUTLET_MAPPING_COLUMNS], ['hdoutlet_expense_mappings', HDOUTLET_EXPENSE_MAPPING_COLUMNS],
      ['hdoutlet_reports', HDOUTLET_REPORT_COLUMNS], ['hdoutlet_sync_runs', HDOUTLET_SYNC_RUN_COLUMNS],
      ['hdattendance_outlet_mappings', HDATTENDANCE_OUTLET_MAPPING_COLUMNS], ['hdattendance_records', HDATTENDANCE_RECORD_COLUMNS], ['hdattendance_sync_runs', HDATTENDANCE_SYNC_RUN_COLUMNS],
      ['audit_reports', AUDIT_REPORT_COLUMNS], ['audit_report_items', AUDIT_ITEM_COLUMNS], ['audit_formats', AUDIT_FORMAT_COLUMNS], ['audit_report_changes', AUDIT_CHANGE_COLUMNS], ['finance_outlet_merges', FINANCE_OUTLET_MERGE_COLUMNS], ...CASHFLOW_TABLES]) await connection.query(`CREATE TEMPORARY TABLE ${table} (${columns}) ENGINE=InnoDB`);
    // The ensure*Schema functions seed once per process; every temporary database needs its own seed.
    await seedFinanceAccounts(connection);
    await seedExpenseMappings(connection);
    await seedDefaultFormat(connection);
    // Added at runtime by ensureAdminOutletSchema, once per process; every temporary copy needs them.
    const [archived]: any = await connection.query("SHOW COLUMNS FROM outlets LIKE 'archived_at'");
    if (!archived.length) await connection.query('ALTER TABLE outlets ADD COLUMN archived_at TIMESTAMP NULL, ADD COLUMN archived_by VARCHAR(255) NULL');
    await connection.query('ALTER TABLE items MODIFY avg_purchase_price DECIMAL(18,6) NOT NULL DEFAULT 0');
    await connection.query('ALTER TABLE stock_movements MODIFY movement_type VARCHAR(40) NOT NULL');
    // Independent of whether the server itself has had db:migrate-timestamps run.
    for (const table of MILLISECOND_TIMESTAMP_TABLES) await connection.query(`ALTER TABLE \`${table}\` MODIFY COLUMN \`created_at\` ${MILLISECOND_COLUMN_DEFINITION}`);
    mock.method(pool, 'query', connection.query.bind(connection));
    mock.method(pool, 'execute', connection.execute.bind(connection));
    mock.method(pool, 'getConnection', async () => connection);
    mock.method(connection, 'release', () => {});
    await run(connection);
  } finally {
    mock.restoreAll();
    connection.destroy();
  }
}
