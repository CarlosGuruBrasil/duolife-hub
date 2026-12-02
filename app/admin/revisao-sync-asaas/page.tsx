import { redirect } from 'next/navigation';
import { verifyAdminAuth, isPlatformAdmin } from '@/lib/auth';
import { RevisaoSyncAsaasView } from './_client';

export const metadata = {
  title: 'Revisão Sync Asaas — Desenvolvimento | DuoLife Hub',
  description: 'Revisão caso a caso das cotações e vendas alteradas pela sincronização com o Asaas.',
};

export default async function RevisaoSyncAsaasPage({
  searchParams,
}: {
  searchParams: Promise<{ runId?: string }>;
}) {
  const user = await verifyAdminAuth();
  if (!user) redirect('/login');
  if (!isPlatformAdmin(user)) redirect('/admin');

  const { runId } = await searchParams;
  return <RevisaoSyncAsaasView initialRunId={runId ?? null} />;
}
