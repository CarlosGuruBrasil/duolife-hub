'use client';

import { useState, useEffect, Suspense } from 'react';
import { useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { VoltarLink } from '@/components/common/VoltarLink';
import CotacaoFormRC from '@/components/portal/CotacaoFormRC';
import { User, Building2 } from 'lucide-react';

interface PartnerOption {
  id: string;
  nome_fantasia: string;
  razao_social: string;
}

function AdminNovaCotacaoContent() {
  const searchParams = useSearchParams();
  const cotacaoId = searchParams.get('cotacaoId') || undefined;
  const paramProductId = searchParams.get('productId') || searchParams.get('product') || undefined;
  const rascunhoId = searchParams.get('rascunho') || undefined;

  const [partners, setPartners] = useState<PartnerOption[]>([]);
  const [selectedPartnerId, setSelectedPartnerId] = useState<string | null>(null);
  const [selectedProductId, setSelectedProductId] = useState<string | undefined>(paramProductId);
  const [productName, setProductName] = useState<string>('');
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    async function init() {
      try {
        let partnerIdFromCotacao: string | null = null;
        let foundProductName = '';

        if (cotacaoId) {
          try {
            const resCot = await fetch(`/api/cotacoes/${cotacaoId}`);
            const dataCot = await resCot.json();
            if (dataCot.ok && dataCot.cotacao) {
              if (dataCot.cotacao.partner_id) {
                partnerIdFromCotacao = dataCot.cotacao.partner_id;
              }
              if (dataCot.cotacao.product_id) {
                setSelectedProductId(dataCot.cotacao.product_id);
              }
              if (dataCot.cotacao.product_name) {
                foundProductName = dataCot.cotacao.product_name;
                setProductName(dataCot.cotacao.product_name);
              }
            }
          } catch (e) {
            console.error('Erro ao buscar cotação inicial:', e);
          }
        }

        // Retomada de rascunho: restaura parceiro simulado e produto do rascunho
        if (!cotacaoId && rascunhoId) {
          try {
            const resDraft = await fetch(`/api/portal/rascunhos/${encodeURIComponent(rascunhoId)}`);
            const dataDraft = await resDraft.json();
            if (resDraft.ok && dataDraft.rascunho) {
              if (dataDraft.rascunho.partner_id) partnerIdFromCotacao = dataDraft.rascunho.partner_id;
              if (dataDraft.rascunho.product_id && !paramProductId) setSelectedProductId(dataDraft.rascunho.product_id);
            }
          } catch (e) {
            console.error('Erro ao buscar rascunho:', e);
          }
        }

        const effectiveProductId = paramProductId || 'prod-rc-001';
        if (!foundProductName) {
          try {
            const resProd = await fetch('/api/portal/produtos');
            const dataProd = await resProd.json();
            if (dataProd.ok && Array.isArray(dataProd.produtos)) {
              const found = dataProd.produtos.find((p: any) => p.id === effectiveProductId);
              if (found?.name) {
                setProductName(found.name);
              }
            }
          } catch {
            // ignore
          }
        }

        const res = await fetch('/api/admin/parceiros');
        const data = await res.json();
        if (data.parceiros) {
          setPartners(data.parceiros);
        }

        if (partnerIdFromCotacao) {
          setSelectedPartnerId(partnerIdFromCotacao);
        }
      } catch (err) {
        console.error(err);
      } finally {
        setLoading(false);
      }
    }
    init();
  }, [cotacaoId, paramProductId, rascunhoId]);

  if (loading) {
    return <div className="p-8 text-center text-slate-500">Carregando dados...</div>;
  }

  if (!selectedPartnerId) {
    return (
      <div className="space-y-6">
        <div className="mb-6">
          <VoltarLink href="/admin/cotacoes" className="text-sm font-medium" style={{ color: 'var(--primary)' }}>
            ← Voltar para cotações
          </VoltarLink>
          <h1 className="text-2xl font-bold mt-3" style={{ color: 'var(--primary-dark)' }}>
            {cotacaoId
              ? `Continuar Cotação${productName ? ` — ${productName}` : ''}`
              : `Nova Proposta / Cotação${productName ? ` — ${productName}` : ''}`}
          </h1>
          <p className="text-gray-500 mt-1">
            Como administrador, você pode iniciar ou dar continuidade a uma cotação em nome de qualquer corretor parceiro, ou registrar como Venda Direta DuoLife.
          </p>
        </div>

        <div className="bg-white rounded-xl shadow p-6">
          <label className="block text-sm font-medium text-gray-700 mb-2">Selecione o Parceiro</label>
          <div className="space-y-3">
            {partners.map(p => (
              <button
                key={p.id}
                onClick={() => setSelectedPartnerId(p.id)}
                className="w-full text-left flex items-center gap-3 p-4 border rounded-lg hover:border-emerald-500 hover:bg-emerald-50 transition cursor-pointer"
              >
                <div className="bg-emerald-100 p-2 rounded-full text-emerald-600">
                  {p.nome_fantasia === 'DuoLife' ? <Building2 size={20} /> : <User size={20} />}
                </div>
                <div>
                  <div className="font-semibold text-gray-800">{p.nome_fantasia || p.razao_social}</div>
                  <div className="text-xs text-gray-500">{p.nome_fantasia === 'DuoLife' ? 'Venda Direta' : 'Corretor Parceiro'}</div>
                </div>
              </button>
            ))}
            {partners.length === 0 && (
              <div className="text-sm text-red-500">Nenhum parceiro encontrado no sistema.</div>
            )}
          </div>
        </div>
      </div>
    );
  }

  const selectedPartner = partners.find(p => p.id === selectedPartnerId);
  const currentProdId = selectedProductId || 'prod-rc-001';

  return (
    <div>
      <div className="mb-8 flex justify-between items-start">
        <div>
          <button 
            onClick={() => setSelectedPartnerId(null)}
            className="text-sm font-medium mb-3 inline-block cursor-pointer hover:underline" 
            style={{ color: 'var(--primary)' }}
          >
            ← Trocar parceiro
          </button>
          <h1 className="text-2xl font-bold" style={{ color: 'var(--primary-dark)' }}>
            {cotacaoId
              ? `Continuar Cotação / Proposta${productName ? ` — ${productName}` : ''}`
              : `Nova Proposta / Cotação${productName ? ` — ${productName}` : ''}`}
          </h1>
          <p className="text-gray-500 mt-1">
            Simulando como: <strong className="text-gray-800">{selectedPartner?.nome_fantasia || selectedPartner?.razao_social}</strong>
          </p>
        </div>
      </div>

      {!cotacaoId && (
        <div className="mb-6 bg-white p-4 rounded-xl border border-gray-200 shadow-xs">
          <label className="block text-xs font-bold text-gray-700 uppercase tracking-wider mb-2">
            Selecionar Produto para a Cotação
          </label>
          <div className="flex flex-wrap gap-3">
            <button
              type="button"
              onClick={() => setSelectedProductId('prod-rc-001')}
              className={`flex items-center gap-2 px-4 py-2.5 rounded-lg border text-sm font-semibold transition cursor-pointer ${
                currentProdId === 'prod-rc-001'
                  ? 'border-emerald-600 bg-emerald-50 text-emerald-950 shadow-xs'
                  : 'border-gray-200 bg-white text-gray-700 hover:bg-gray-50'
              }`}
            >
              <span>RC Advogados</span>
              <span className="rounded-full bg-emerald-100 text-emerald-800 px-2 py-0.5 text-xs font-medium">
                Ativo
              </span>
            </button>

            <button
              type="button"
              onClick={() => setSelectedProductId('prod-rc-med-001')}
              className={`flex items-center gap-2 px-4 py-2.5 rounded-lg border text-sm font-semibold transition cursor-pointer ${
                currentProdId === 'prod-rc-med-001'
                  ? 'border-amber-500 bg-amber-50 text-amber-950 shadow-xs'
                  : 'border-gray-200 bg-white text-gray-700 hover:bg-gray-50'
              }`}
            >
              <span>RC Médicos</span>
              <span className="rounded-full bg-amber-100 border border-amber-300 text-amber-800 px-2 py-0.5 text-xs font-bold">
                Em Desenvolvimento
              </span>
            </button>
          </div>
        </div>
      )}

      <div className="bg-white p-6 rounded-xl shadow mb-8">
        <CotacaoFormRC
          key={currentProdId}
          adminSelectedPartnerId={selectedPartnerId}
          initialCotacaoId={cotacaoId}
          productId={currentProdId}
        />
      </div>
    </div>
  );
}

export default function AdminNovaCotacaoPage() {
  return (
    <Suspense fallback={<div className="p-8 text-center text-slate-500">Carregando cotação...</div>}>
      <AdminNovaCotacaoContent />
    </Suspense>
  );
}
