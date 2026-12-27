import { useEffect, useMemo, useState } from 'react';
import type { User } from '../types.ts';
import { createFinanceClient } from './api.ts';
import { reportQuery, type Accounts, type Filter, type Report } from './model.ts';
export type Remote<T> = { data: T | null; loading: boolean; error: string | null };
export function useFinance(user: User, filter: Filter) {
  const password = (user as User & { password?: string }).password;
  const client = useMemo(() => createFinanceClient(user), [user.email, user.role, password]);
  const key = reportQuery(filter);
  const [revision, setRevision] = useState(0);
  // While a new period or a reload is on its way the last report stays (loading
  // says it is an older one); it never outlives its user, nor an error.
  const [report, setReport] = useState<Remote<Report> & { key: string; client: unknown }>({ key: '', client: null, data: null, loading: true, error: null });
  const [accounts, setAccounts] = useState<Remote<Accounts> & { client: unknown }>({ client: null, data: null, loading: true, error: null });
  useEffect(() => {
    const controller = new AbortController();
    setReport(old => ({ key, client, data: old.client === client ? old.data : null, loading: true, error: null }));
    client.report(filter, controller.signal).then(data => { if (!controller.signal.aborted) setReport({ key, client, data, loading: false, error: null }); }).catch(error => { if (!controller.signal.aborted) setReport({ key, client, data: null, loading: false, error: error instanceof Error ? error.message : 'Gagal memuat Finance.' }); });
    return () => controller.abort();
  }, [client, key, revision]);
  useEffect(() => {
    const controller = new AbortController();
    setAccounts(old => ({ client, data: old.client === client ? old.data : null, loading: true, error: null }));
    client.accounts(controller.signal).then(data => { if (!controller.signal.aborted) setAccounts({ client, data, loading: false, error: null }); }).catch(error => { if (!controller.signal.aborted) setAccounts(old => ({ ...old, loading: false, error: error instanceof Error ? error.message : 'Gagal memuat akun.' })); });
    return () => controller.abort();
  }, [client, revision]);
  const fresh = { data: null, loading: true, error: null };
  return { report: report.client !== client ? fresh : report.key === key ? report : { data: report.data, loading: true, error: null }, accounts: accounts.client === client ? accounts : fresh, reload: () => setRevision(r => r + 1) };
}
