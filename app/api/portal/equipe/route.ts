import { NextRequest, NextResponse } from 'next/server';
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { sql } from '@/lib/pg';
import {
  canManageTeam,
  canManageCorretoraWide,
  isIndividualPartnerManager,
  isInternalUser,
  verifyPartnerAuth,
  unauthorized,
} from '@/lib/auth';
import { ensureSchema } from '@/lib/schema';
import { logger } from '@/lib/logger';
import { issuePasswordResetEmail } from '@/lib/password-reset';

const createVendedorSchema = z.object({
  type: z.enum(['partner', 'member']).optional(),
  partnerId: z.string().trim().optional().nullable(),
  managerUserId: z.string().trim().optional().nullable(),
  name: z.string().trim().min(2, 'Nome é obrigatório'),
  email: z.string().trim().email('E-mail inválido'),
  phone: z.string().trim().optional().nullable(),
  cpfCnpj: z.string().trim().optional().nullable(),
  personType: z.enum(['pf', 'pj']).default('pf'),
  role: z.enum(['broker', 'manager', 'partner']).default('broker'),
  password: z.string().optional().nullable(),
  sendInviteEmail: z.boolean().default(true),
});

export async function GET(req: NextRequest) {
  const user = await verifyPartnerAuth();
  if (!user || !canManageTeam(user)) {
    return unauthorized();
  }

  await ensureSchema();

  const isCorretoraWide = canManageCorretoraWide(user);
  const isPartnerManager = isIndividualPartnerManager(user);

  if (!isCorretoraWide && !isPartnerManager) {
    return NextResponse.json({ error: 'Acesso negado à gestão de equipe' }, { status: 403 });
  }

  // Identifica a corretora alvo
  let corretoraId = user.corretoraId || req.nextUrl.searchParams.get('corretoraId') || null;
  if (!corretoraId && user.partnerId) {
    const [p] = await sql`SELECT corretora_id FROM partners WHERE id = ${user.partnerId}`;
    corretoraId = p?.corretora_id || null;
  }
  if (!corretoraId && isInternalUser(user)) {
    const [defaultCorretora] = await sql`SELECT id FROM corretoras WHERE status = 'active' ORDER BY created_at ASC LIMIT 1`;
    corretoraId = defaultCorretora?.id || null;
  }

  if (!corretoraId) {
    return NextResponse.json({ error: 'Nenhuma corretora vinculada' }, { status: 400 });
  }

  try {
    const [corretora] = await sql`
      SELECT id, nome_fantasia, razao_social, email, status
      FROM corretoras
      WHERE id = ${corretoraId}
    `;

    if (!corretora) {
      return NextResponse.json({ error: 'Corretora não encontrada' }, { status: 404 });
    }

    // Se for diretor/gerente de um parceiro individual, restringe estritamente ao seu próprio user.partnerId
    const vendedores = isPartnerManager
      ? await sql`
          SELECT
            p.id AS partner_id,
            p.razao_social,
            p.nome_fantasia,
            p.cpf,
            p.cnpj,
            p.person_type,
            COALESCE(pu.email, p.email) AS email,
            p.phone,
            p.status AS partner_status,
            p.created_at,
            pu.id AS user_id,
            pu.name AS user_name,
            pu.email AS user_email,
            pu.role AS user_role,
            pu.is_active AS user_active,
            pu.last_login_at,
            pu.manager_user_id,
            pu.notify_invoice_due_soon,
            pu.notify_invoice_overdue,
            m.name AS manager_name,
            COALESCE(sales_agg.total_vendas, 0) AS total_vendas,
            COALESCE(sales_agg.volume_vendas, 0) AS volume_vendas,
            COALESCE(quotes_agg.total_cotacoes, 0) AS total_cotacoes
          FROM partners p
          LEFT JOIN partner_users pu ON pu.partner_id = p.id
          LEFT JOIN partner_users m ON m.id = pu.manager_user_id
          LEFT JOIN (
            SELECT partner_user_id, COUNT(*) AS total_vendas, SUM(premio_total) AS volume_vendas
            FROM sales
            WHERE partner_id = ${user.partnerId}
            GROUP BY partner_user_id
          ) sales_agg ON sales_agg.partner_user_id = pu.id
          LEFT JOIN (
            SELECT partner_user_id, COUNT(*) AS total_cotacoes
            FROM cotacoes
            WHERE partner_id = ${user.partnerId}
            GROUP BY partner_user_id
          ) quotes_agg ON quotes_agg.partner_user_id = pu.id
          WHERE p.id = ${user.partnerId}
            AND (pu.partner_id = ${user.partnerId} OR pu.partner_id IS NULL)
          ORDER BY pu.is_active DESC, pu.created_at DESC
        `
      : await sql`
          SELECT
            p.id AS partner_id,
            p.razao_social,
            p.nome_fantasia,
            p.cpf,
            p.cnpj,
            p.person_type,
            p.email,
            p.phone,
            p.status AS partner_status,
            p.created_at,
            pu.id AS user_id,
            pu.name AS user_name,
            pu.email AS user_email,
            pu.role AS user_role,
            pu.is_active AS user_active,
            pu.last_login_at,
            pu.manager_user_id,
            pu.notify_invoice_due_soon,
            pu.notify_invoice_overdue,
            m.name AS manager_name,
            COALESCE(sales_agg.total_vendas, 0) AS total_vendas,
            COALESCE(sales_agg.volume_vendas, 0) AS volume_vendas,
            COALESCE(quotes_agg.total_cotacoes, 0) AS total_cotacoes
          FROM partners p
          LEFT JOIN partner_users pu ON pu.partner_id = p.id
          LEFT JOIN partner_users m ON m.id = pu.manager_user_id
          LEFT JOIN (
            SELECT partner_id, COUNT(*) AS total_vendas, SUM(premio_total) AS volume_vendas
            FROM sales
            WHERE corretora_id = ${corretoraId}
            GROUP BY partner_id
          ) sales_agg ON sales_agg.partner_id = p.id
          LEFT JOIN (
            SELECT partner_id, COUNT(*) AS total_cotacoes
            FROM cotacoes
            WHERE corretora_id = ${corretoraId}
            GROUP BY partner_id
          ) quotes_agg ON quotes_agg.partner_id = p.id
          WHERE p.corretora_id = ${corretoraId}
          ORDER BY pu.is_active DESC, p.created_at DESC
        `;

    const partners = isPartnerManager
      ? await sql`
          SELECT p.id, p.corretora_id, p.razao_social, p.nome_fantasia, p.cpf, p.cnpj, p.person_type, p.email, p.phone, p.status, p.created_at
          FROM partners p
          WHERE p.id = ${user.partnerId}
          ORDER BY p.created_at DESC
        `
      : await sql`
          SELECT p.id, p.corretora_id, p.razao_social, p.nome_fantasia, p.cpf, p.cnpj, p.person_type, p.email, p.phone, p.status, p.created_at
          FROM partners p
          WHERE p.corretora_id = ${corretoraId}
          ORDER BY p.created_at DESC
        `;

    const members = isPartnerManager
      ? await sql`
          SELECT pu.id, pu.partner_id, pu.name, pu.email, pu.role, pu.is_active, pu.manager_user_id, pu.last_login_at, pu.created_at
          FROM partner_users pu
          WHERE pu.partner_id = ${user.partnerId}
          ORDER BY pu.is_active DESC, pu.created_at ASC
        `
      : await sql`
          SELECT pu.id, pu.partner_id, pu.name, pu.email, pu.role, pu.is_active, pu.manager_user_id, pu.last_login_at, pu.created_at
          FROM partner_users pu
          JOIN partners p ON p.id = pu.partner_id
          WHERE p.corretora_id = ${corretoraId}
          ORDER BY pu.is_active DESC, pu.created_at ASC
        `;

    // Lista de possíveis gestores (restrito ao parceiro se for gestor de parceiro individual)
    const managers = isPartnerManager
      ? await sql`
          SELECT pu.id, pu.name, pu.role
          FROM partner_users pu
          JOIN partners p ON p.id = pu.partner_id
          WHERE p.id = ${user.partnerId}
            AND pu.partner_id = ${user.partnerId}
            AND pu.role IN ('director', 'manager')
            AND pu.is_active = true
          ORDER BY pu.name ASC
        `
      : await sql`
          SELECT pu.id, pu.name, pu.role
          FROM partner_users pu
          JOIN partners p ON p.id = pu.partner_id
          WHERE p.corretora_id = ${corretoraId}
            AND pu.role IN ('director', 'manager')
            AND pu.is_active = true
          ORDER BY pu.name ASC
        `;

    const stats = {
      totalVendedores: vendedores.length,
      ativos: vendedores.filter((v) => v.user_active).length,
      inativos: vendedores.filter((v) => !v.user_active).length,
      totalCotacoes: vendedores.reduce((acc, v) => acc + Number(v.total_cotacoes || 0), 0),
      totalVendas: vendedores.reduce((acc, v) => acc + Number(v.total_vendas || 0), 0),
      volumeTotal: vendedores.reduce((acc, v) => acc + Number(v.volume_vendas || 0), 0),
    };

    return NextResponse.json({
      ok: true,
      corretora: {
        id: corretora.id,
        nome_fantasia: corretora.nome_fantasia,
        razao_social: corretora.razao_social,
      },
      vendedores,
      partners,
      members,
      managers,
      stats,
    });
  } catch (err) {
    logger.error({ err }, 'portal.equipe.get.error');
    return NextResponse.json({ error: 'Erro ao listar equipe de vendedores' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  const user = await verifyPartnerAuth();
  if (!user || !canManageTeam(user)) {
    return unauthorized();
  }

  await ensureSchema();

  const isCorretoraWide = canManageCorretoraWide(user);
  const isPartnerManager = isIndividualPartnerManager(user);

  if (!isCorretoraWide && !isPartnerManager) {
    return NextResponse.json({ error: 'Acesso negado à gestão de equipe' }, { status: 403 });
  }

  let corretoraId = user.corretoraId;
  if (!corretoraId && user.partnerId) {
    const [p] = await sql`SELECT corretora_id FROM partners WHERE id = ${user.partnerId}`;
    corretoraId = p?.corretora_id || null;
  }
  if (!corretoraId && isInternalUser(user)) {
    const [defaultCorretora] = await sql`SELECT id FROM corretoras WHERE status = 'active' ORDER BY created_at ASC LIMIT 1`;
    corretoraId = defaultCorretora?.id || null;
  }

  if (!corretoraId) {
    return NextResponse.json({ error: 'Nenhuma corretora vinculada' }, { status: 400 });
  }

  try {
    const body = await req.json();
    const parsed = createVendedorSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: parsed.error.issues[0]?.message || 'Dados inválidos' }, { status: 400 });
    }

    const {
      type,
      partnerId: requestedPartnerId,
      managerUserId,
      name,
      email,
      phone,
      cpfCnpj,
      personType,
      role,
      password,
      sendInviteEmail,
    } = parsed.data;
    const cleanEmail = email.toLowerCase().trim();

    // Regra de isolamento Multi-Tenant para Diretor/Gerente de um Parceiro Individual:
    // - Bloqueia type === 'partner' (apenas corretora/admin pode cadastrar novas empresas parceiras)
    // - Força partnerId = user.partnerId e bloqueia tentativa de usar outro partnerId
    if (isPartnerManager) {
      if (type === 'partner') {
        return NextResponse.json(
          { error: 'Apenas a corretora ou administração pode cadastrar novas empresas parceiras' },
          { status: 403 }
        );
      }
      if (requestedPartnerId && requestedPartnerId !== user.partnerId) {
        return NextResponse.json(
          { error: 'Acesso negado: você só pode cadastrar membros na sua própria empresa parceira' },
          { status: 403 }
        );
      }
    }

    // Verifica unicidade de e-mail em partner_users, corretora_users e admin_users
    const [existingPartnerUser] = await sql`SELECT id FROM partner_users WHERE email = ${cleanEmail}`;
    if (existingPartnerUser) {
      return NextResponse.json({ error: 'Já existe um vendedor cadastrado com este e-mail' }, { status: 409 });
    }

    const [existingCorretoraUser] = await sql`SELECT id FROM corretora_users WHERE email = ${cleanEmail}`;
    if (existingCorretoraUser) {
      return NextResponse.json({ error: 'Este e-mail pertence a um gestor de corretora' }, { status: 409 });
    }

    const [existingAdminUser] = await sql`SELECT id FROM admin_users WHERE email = ${cleanEmail}`;
    if (existingAdminUser) {
      return NextResponse.json({ error: 'Este e-mail pertence a um usuário administrativo' }, { status: 409 });
    }

    // Define senha
    const plainPassword =
      password && password.trim().length >= 6
        ? password.trim()
        : crypto.randomBytes(6).toString('hex'); // 12 caracteres hex se não definida
    const passwordHash = await bcrypt.hash(plainPassword, 10);

    // Determina se estamos adicionando um membro a um parceiro existente ou criando um novo parceiro na corretora
    const shouldCreateMemberOnly = isPartnerManager || type === 'member' || Boolean(requestedPartnerId);

    let targetPartner: any = null;

    if (shouldCreateMemberOnly) {
      const targetPartnerId = isPartnerManager ? user.partnerId! : requestedPartnerId;
      if (!targetPartnerId) {
        return NextResponse.json({ error: 'Parceiro de destino é obrigatório para cadastro de membro' }, { status: 400 });
      }

      const [existingPartner] = await sql`
        SELECT id, razao_social, nome_fantasia, email, status, created_at
        FROM partners
        WHERE id = ${targetPartnerId}
          AND corretora_id = ${corretoraId}
        LIMIT 1
      `;

      if (!existingPartner) {
        return NextResponse.json({ error: 'Empresa parceira não encontrada nesta corretora' }, { status: 404 });
      }

      if (managerUserId) {
        const [validManager] = await sql`
          SELECT id FROM partner_users
          WHERE id = ${managerUserId}
            AND partner_id = ${targetPartnerId}
            AND is_active = true
          LIMIT 1
        `;
        if (!validManager) {
          return NextResponse.json({ error: 'Gestor informado não pertence a este parceiro' }, { status: 400 });
        }
      }

      targetPartner = existingPartner;
    } else {
      // Gestor da corretora / Admin interno criando uma nova empresa parceira na corretora
      const digitsOnly = (cpfCnpj || '').replace(/\D/g, '');
      const isPj = personType === 'pj' || digitsOnly.length > 11;
      const cpf = !isPj && digitsOnly.length === 11 ? digitsOnly : null;
      const cnpj = isPj && digitsOnly.length === 14 ? digitsOnly : null;

      const [newPartner] = await sql`
        INSERT INTO partners (
          corretora_id,
          razao_social,
          nome_fantasia,
          cnpj,
          cpf,
          person_type,
          email,
          phone,
          status,
          metadata
        )
        VALUES (
          ${corretoraId},
          ${name},
          ${name},
          ${cnpj},
          ${cpf},
          ${isPj ? 'pj' : 'pf'},
          ${cleanEmail},
          ${phone || null},
          'active',
          '{"source": "portal_equipe"}'::jsonb
        )
        RETURNING id, razao_social, nome_fantasia, email, status, created_at
      `;

      // Concede acesso imediato a todos os produtos ativos da plataforma
      await sql`
        INSERT INTO partner_product_availability (partner_id, product_id, is_active)
        SELECT ${newPartner.id}, id, true
        FROM products
        WHERE is_active = true
        ON CONFLICT (partner_id, product_id) DO NOTHING
      `;

      targetPartner = newPartner;
    }

    // Cria credencial de login em partner_users vinculada ao targetPartner.id
    const [newUser] = await sql`
      INSERT INTO partner_users (
        partner_id,
        name,
        email,
        password_hash,
        role,
        manager_user_id,
        permissions,
        is_active,
        created_at,
        updated_at
      )
      VALUES (
        ${targetPartner.id},
        ${name},
        ${cleanEmail},
        ${passwordHash},
        ${role},
        ${managerUserId || null},
        '{}'::jsonb,
        true,
        NOW(),
        NOW()
      )
      RETURNING id, partner_id, name, email, role, is_active, created_at
    `;

    // Convite pelo gatilho CONVITE_ACESSO: o usuário recebe um link para criar a própria senha.
    // A senha provisória nunca vai por e-mail; só é devolvida à tela se o convite não sair.
    let emailEnviado = false;
    let emailError: string | undefined;
    if (sendInviteEmail) {
      try {
        await issuePasswordResetEmail({
          userId: newUser.id,
          userType: 'partner',
          email: cleanEmail,
          userName: name,
          partnerId: targetPartner.id,
          purpose: 'invite',
        });
        emailEnviado = true;
      } catch (emailErr) {
        emailError = emailErr instanceof Error ? emailErr.message : 'Falha ao enviar convite';
        logger.warn({ err: emailErr }, 'portal.equipe.invite_email_failed');
      }
    }

    return NextResponse.json({
      ok: true,
      partner: targetPartner,
      user: newUser,
      passwordGenerated: !emailEnviado && !password ? plainPassword : undefined,
      emailSent: emailEnviado,
      emailError,
    });
  } catch (err) {
    logger.error({ err }, 'portal.equipe.post.error');
    return NextResponse.json({ error: 'Erro ao cadastrar vendedor' }, { status: 500 });
  }
}
