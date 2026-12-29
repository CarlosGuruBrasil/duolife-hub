import { redirect } from 'next/navigation';
import { verifyAdminAuth, isPlatformAdmin } from '@/lib/auth';
import { SplitAdminView } from './_client';

export const metadata = {
  title: 'Split de pagamentos | DuoLife Hub',
  description: 'Gestão do split Asaas por produto e tabela de preços.',
};

export default async function SplitPage() {
  const user = await verifyAdminAuth();
  if (!user) redirect('/login');
  return <SplitAdminView canManage={isPlatformAdmin(user)} />;
}
