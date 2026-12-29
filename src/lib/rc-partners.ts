import { sql } from '@/lib/pg';
import { isNet4LifePartner } from '@/lib/worksystem-sync';

/**
 * Parceiros da Net4Life que podem indicar uma venda de RC pelo WhatsApp.
 * O código é o do cadastro (whiteLabel.wixCode ou slug); sem eles, o nome sem acentos e espaços,
 * que é o formato dos códigos usados até aqui ("laianetavares").
 */
export type RcPartner = { id: string; nome: string; codigo: string };

const normalize = (v: string) => v.toLowerCase().normalize('NFD').replace(/[^a-z0-9]/g, '');

export async function listNet4LifeRcPartners(): Promise<RcPartner[]> {
  const rows = await sql<
    { id: string; razao_social: string; nome_fantasia: string | null; corretora_id: string | null; metadata: any }[]
  >`
    SELECT p.id, p.razao_social, p.nome_fantasia, p.corretora_id, p.metadata
    FROM partners p
    WHERE p.status = 'active'
    ORDER BY p.razao_social
  `;
  return rows
    .filter((r) => isNet4LifePartner(r.id, r.corretora_id))
    .map((r) => {
      const wl = (typeof r.metadata === 'string' ? JSON.parse(r.metadata) : r.metadata)?.whiteLabel ?? {};
      return {
        id: r.id,
        nome: r.nome_fantasia || r.razao_social,
        codigo: String(wl.wixCode || wl.slug || normalize(r.razao_social)),
      };
    });
}

export async function findNet4LifePartnerByCode(code: string): Promise<RcPartner | null> {
  const wanted = normalize(code);
  if (!wanted) return null;
  return (await listNet4LifeRcPartners()).find((p) => normalize(p.codigo) === wanted) ?? null;
}
