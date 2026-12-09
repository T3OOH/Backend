import { Request, Response } from 'express';
import { Prisma, Role } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '../database/prisma';

const BOT_UA = /bot|crawl|spider|slurp|preview|headless|lighthouse|pagespeed|monitor|curl|wget|python|axios/i;

const eventSchema = z.object({
    type: z.enum(['pageview', 'whatsapp_click', 'phone_click', 'email_click']),
    path: z.string().trim().max(300),
    sessionId: z.string().trim().min(8).max(64),
    source: z.string().trim().max(80).optional().nullable(),
    medium: z.string().trim().max(80).optional().nullable(),
    campaign: z.string().trim().max(150).optional().nullable(),
    landingPage: z.string().trim().max(300).optional().nullable(),
    referrer: z.string().trim().max(300).optional().nullable(),
    device: z.enum(['mobile', 'tablet', 'desktop']).optional().nullable(),
    browser: z.string().trim().max(40).optional().nullable(),
    os: z.string().trim().max(40).optional().nullable(),
});

type Touch = { source?: string | null; medium?: string | null; campaign?: string | null; landingPage?: string | null; referrer?: string | null };
type LeadKind = 'CONTACT' | 'CHAT' | 'QUOTE' | 'SOLUTION' | 'ORDER' | 'SIGNUP';
/** Interações sem identificação (cliques gravados em analytics_events): entram só na planilha de leads. */
type InteractionKind = 'WHATSAPP' | 'PHONE' | 'EMAIL';
const INTERACTION: Record<string, { kind: InteractionKind; label: string }> = {
    whatsapp_click: { kind: 'WHATSAPP', label: 'Clique no WhatsApp' },
    phone_click: { kind: 'PHONE', label: 'Clique no telefone' },
    email_click: { kind: 'EMAIL', label: 'Clique no e-mail' },
};
/** Contatos e negócios abertos pelo chat do site começam com estes textos (ver assistente.service). */
const CHAT_ORIGIN = 'IA T3';
const CHAT_DEAL_TITLE = 'Dúvida no site (';

const LEAD_LABEL: Record<LeadKind, string> = {
    CONTACT: 'Contato',
    CHAT: 'Conversa com a IA T3',
    QUOTE: 'Orçamento pelo mapa',
    SOLUTION: 'Orçamento T3 Solution',
    ORDER: 'Pedido pelo catálogo',
    SIGNUP: 'Cadastro',
};

/** Contêiner do Google Tag Manager usado pela agência de tráfego (configuração do sistema). */
const TAGS_KEY = 'marketing.tags';
const tagsSchema = z.object({
    gtmId: z.string().trim().toUpperCase().regex(/^GTM-[A-Z0-9]{4,12}$/, 'Use o ID do contêiner, no formato GTM-XXXXXXX.').nullable(),
});
type Tags = z.infer<typeof tagsSchema>;

function readTags(value?: string | null): Tags {
    try {
        const parsed = tagsSchema.safeParse(JSON.parse(value ?? 'null'));
        if (parsed.success) return parsed.data;
    } catch { /* configuração ausente ou inválida */ }
    return { gtmId: null };
}

const asTouch = (value: Prisma.JsonValue | null): Touch | null =>
    value && typeof value === 'object' && !Array.isArray(value) ? (value as Touch) : null;

/** Leads dos quatro canais do site, com a origem gravada no envio (mais novos primeiro). */
async function collectLeads(since: Date) {
    const [contacts, quotes, orders, signups] = await Promise.all([
        prisma.contact.findMany({
            where: { createdAt: { gte: since } },
            select: { id: true, name: true, email: true, phone: true, company: true, message: true, status: true, origin: true, createdAt: true, attribution: true },
        }),
        prisma.crmDeal.findMany({
            where: { createdAt: { gte: since }, OR: [{ attribution: { not: Prisma.DbNull } }, { title: { startsWith: 'Cotação via' } }] },
            select: { id: true, title: true, createdAt: true, attribution: true, expectedValue: true, line: true, client: { select: { name: true, email: true, phone: true, company: true, city: true, state: true } } },
        }),
        prisma.order.findMany({
            where: { createdAt: { gte: since } },
            select: { id: true, status: true, createdAt: true, attribution: true, totalValue: true, user: { select: { name: true, email: true, phone: true, companyName: true } } },
        }),
        prisma.user.findMany({
            where: { createdAt: { gte: since }, role: { in: [Role.USER, Role.COMPANY] } },
            select: { id: true, name: true, email: true, phone: true, companyName: true, createdAt: true, attribution: true },
        }),
    ]);
    type Lead = {
        id: string; kind: LeadKind; name: string | null; email: string | null; phone: string | null; company: string | null;
        city: string | null; message: string | null; status: string | null; createdAt: Date; value: number | null; attribution: Touch | null;
    };
    const leads: Lead[] = [
        ...contacts.map((c) => ({ id: c.id, kind: (c.origin?.startsWith(CHAT_ORIGIN) ? 'CHAT' : 'CONTACT') as LeadKind, name: c.name, email: c.email, phone: c.phone, company: c.company, city: null, message: c.message, status: c.status, createdAt: c.createdAt, value: null, attribution: asTouch(c.attribution) })),
        ...quotes.map((d) => ({ id: d.id, kind: (d.title.startsWith(CHAT_DEAL_TITLE) ? 'CHAT' : d.line === 'SOLUTION' ? 'SOLUTION' : 'QUOTE') as LeadKind, name: d.client.name, email: d.client.email, phone: d.client.phone, company: d.client.company, city: [d.client.city, d.client.state].filter(Boolean).join(' - ') || null, message: d.title, status: null, createdAt: d.createdAt, value: d.expectedValue, attribution: asTouch(d.attribution) })),
        ...orders.map((o) => ({ id: o.id, kind: 'ORDER' as LeadKind, name: o.user.name, email: o.user.email, phone: o.user.phone, company: o.user.companyName, city: null, message: null, status: o.status, createdAt: o.createdAt, value: o.totalValue, attribution: asTouch(o.attribution) })),
        ...signups.map((u) => ({ id: u.id, kind: 'SIGNUP' as LeadKind, name: u.name, email: u.email, phone: u.phone, company: u.companyName, city: null, message: null, status: null, createdAt: u.createdAt, value: null, attribution: asTouch(u.attribution) })),
    ];
    return leads.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
}

/** Cliques no WhatsApp, telefone e e-mail do site (anônimos: sem nome nem IP), mais novos primeiro. */
async function collectInteractions(since: Date) {
    const events = await prisma.analyticsEvent.findMany({
        where: { createdAt: { gte: since }, eventType: { in: Object.keys(INTERACTION) } },
        select: { id: true, eventType: true, path: true, sessionId: true, source: true, medium: true, campaign: true, landingPage: true, deviceModel: true, createdAt: true },
        orderBy: { createdAt: 'desc' },
        take: 5000,
    });
    return events.map((e) => ({ ...e, ...INTERACTION[e.eventType] }));
}

/** Dia no fuso de Goiânia (AAAA-MM-DD). */
const dayKey = (date: Date) => new Date(date.getTime() - 3 * 3600 * 1000).toISOString().slice(0, 10);
const num = (v: unknown) => Number(v ?? 0);

export const analyticsController = {
    /** Registro anônimo de visita (sem cookies de terceiros e sem IP). */
    async track(req: Request, res: Response) {
        if (BOT_UA.test(req.get('user-agent') ?? '')) return res.status(204).end();
        const parsed = eventSchema.safeParse(req.body);
        if (!parsed.success) return res.status(204).end();
        const e = parsed.data;
        // Áreas internas não entram na conta do tráfego do site
        if (/^\/(dashboard|crm)(\/|$)/.test(e.path)) return res.status(204).end();

        await prisma.analyticsEvent.create({
            data: {
                eventType: e.type,
                path: e.path,
                sessionId: e.sessionId,
                source: e.source?.toLowerCase() || 'direto',
                medium: e.medium?.toLowerCase() || null,
                campaign: e.campaign || null,
                landingPage: e.landingPage || null,
                referer: e.referrer || null,
                deviceModel: e.device || null,
                browser: e.browser || null,
                os: e.os || null,
            },
        });
        return res.status(204).end();
    },

    /** Público: contêiner do Google Tag Manager que o site carrega depois do consentimento. */
    async getTags(_req: Request, res: Response) {
        const setting = await prisma.systemSetting.findUnique({ where: { key: TAGS_KEY } });
        res.set('Cache-Control', 'public, max-age=300');
        return res.json(readTags(setting?.value));
    },

    /** Gestão: define (ou remove, com null) o contêiner do Google Tag Manager. */
    async updateTags(req: Request, res: Response) {
        const parsed = tagsSchema.safeParse(req.body);
        if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Configuração inválida.' });
        const value = JSON.stringify(parsed.data);
        await prisma.systemSetting.upsert({ where: { key: TAGS_KEY }, update: { value }, create: { key: TAGS_KEY, value, group: 'marketing' } });
        return res.json(parsed.data);
    },

    /**
     * Painel de tráfego: visitas, origens, páginas e leads com origem.
     * O cargo MARKETING (agência) recebe os leads sem nome, e-mail e empresa (LGPD: só o necessário).
     */
    async summary(req: Request, res: Response) {
        const semDadosPessoais = req.user?.role === Role.MARKETING;
        const days = Math.min(365, Math.max(1, Number(req.query.days) || 30));
        const since = new Date(Date.now() - days * 24 * 3600 * 1000);

        const [totals, daily, sources, pages, devices, campaigns, landings] = await Promise.all([
            prisma.$queryRaw<{ pageviews: bigint; sessions: bigint; whatsapp: bigint }[]>`
                SELECT COUNT(*) FILTER (WHERE "eventType" = 'pageview') AS pageviews,
                       COUNT(DISTINCT "sessionId") FILTER (WHERE "eventType" = 'pageview') AS sessions,
                       COUNT(*) FILTER (WHERE "eventType" = 'whatsapp_click') AS whatsapp
                FROM analytics_events WHERE "createdAt" >= ${since}`,
            prisma.$queryRaw<{ day: string; sessions: bigint; pageviews: bigint }[]>`
                SELECT to_char(("createdAt" - interval '3 hours')::date, 'YYYY-MM-DD') AS day,
                       COUNT(DISTINCT "sessionId") AS sessions, COUNT(*) AS pageviews
                FROM analytics_events WHERE "createdAt" >= ${since} AND "eventType" = 'pageview'
                GROUP BY 1 ORDER BY 1`,
            prisma.$queryRaw<{ source: string; medium: string | null; sessions: bigint; whatsapp: bigint }[]>`
                SELECT COALESCE(source, 'direto') AS source, medium,
                       COUNT(DISTINCT "sessionId") FILTER (WHERE "eventType" = 'pageview') AS sessions,
                       COUNT(*) FILTER (WHERE "eventType" = 'whatsapp_click') AS whatsapp
                FROM analytics_events WHERE "createdAt" >= ${since}
                GROUP BY 1, 2 ORDER BY 3 DESC LIMIT 30`,
            prisma.$queryRaw<{ path: string; views: bigint; sessions: bigint }[]>`
                SELECT path, COUNT(*) AS views, COUNT(DISTINCT "sessionId") AS sessions
                FROM analytics_events WHERE "createdAt" >= ${since} AND "eventType" = 'pageview'
                GROUP BY 1 ORDER BY 2 DESC LIMIT 15`,
            prisma.$queryRaw<{ device: string | null; sessions: bigint }[]>`
                SELECT "deviceModel" AS device, COUNT(DISTINCT "sessionId") AS sessions
                FROM analytics_events WHERE "createdAt" >= ${since} AND "eventType" = 'pageview'
                GROUP BY 1 ORDER BY 2 DESC`,
            prisma.$queryRaw<{ campaign: string; source: string; sessions: bigint }[]>`
                SELECT campaign, COALESCE(source, 'direto') AS source, COUNT(DISTINCT "sessionId") AS sessions
                FROM analytics_events WHERE "createdAt" >= ${since} AND "eventType" = 'pageview' AND campaign IS NOT NULL
                GROUP BY 1, 2 ORDER BY 3 DESC LIMIT 20`,
            prisma.$queryRaw<{ path: string; sessions: bigint }[]>`
                SELECT "landingPage" AS path, COUNT(DISTINCT "sessionId") AS sessions
                FROM analytics_events WHERE "createdAt" >= ${since} AND "eventType" = 'pageview' AND "landingPage" IS NOT NULL
                GROUP BY 1 ORDER BY 2 DESC LIMIT 10`,
        ]);

        const leads = await collectLeads(since);

        // Leads sem origem são de antes do rastreamento (ou de navegador que bloqueou o envio)
        const sourceOf = (l: (typeof leads)[number]) => l.attribution?.source?.toLowerCase() || 'sem registro';

        const leadsBySource = new Map<string, number>();
        const leadsByDay = new Map<string, number>();
        const leadsByKind = new Map<LeadKind, number>();
        for (const l of leads) {
            leadsBySource.set(sourceOf(l), (leadsBySource.get(sourceOf(l)) ?? 0) + 1);
            leadsByDay.set(dayKey(l.createdAt), (leadsByDay.get(dayKey(l.createdAt)) ?? 0) + 1);
            leadsByKind.set(l.kind, (leadsByKind.get(l.kind) ?? 0) + 1);
        }

        // Série diária completa (dias sem visita entram com zero)
        const dailyMap = new Map(daily.map((d) => [d.day, d]));
        const series = Array.from({ length: days }, (_, i) => {
            const day = dayKey(new Date(Date.now() - (days - 1 - i) * 24 * 3600 * 1000));
            const d = dailyMap.get(day);
            return { day, sessions: num(d?.sessions), pageviews: num(d?.pageviews), leads: leadsByDay.get(day) ?? 0 };
        });

        // Origens: visitas do tráfego + leads com a mesma origem
        const bySource = new Map<string, { source: string; mediums: Set<string>; sessions: number; whatsapp: number; leads: number }>();
        for (const s of sources) {
            const row = bySource.get(s.source) ?? { source: s.source, mediums: new Set<string>(), sessions: 0, whatsapp: 0, leads: 0 };
            if (s.medium) row.mediums.add(s.medium);
            row.sessions += num(s.sessions);
            row.whatsapp += num(s.whatsapp);
            bySource.set(s.source, row);
        }
        for (const [source, count] of leadsBySource) {
            const row = bySource.get(source) ?? { source, mediums: new Set<string>(), sessions: 0, whatsapp: 0, leads: 0 };
            row.leads = count;
            bySource.set(source, row);
        }

        const t = totals[0];
        const sessions = num(t?.sessions);
        return res.json({
            days,
            totals: {
                sessions,
                pageviews: num(t?.pageviews),
                whatsappClicks: num(t?.whatsapp),
                leads: leads.length,
                conversion: sessions ? leads.length / sessions : 0,
                leadsByKind: Object.fromEntries((Object.keys(LEAD_LABEL) as LeadKind[]).map((k) => [k, leadsByKind.get(k) ?? 0])),
            },
            series,
            sources: [...bySource.values()]
                .map(({ mediums, ...r }) => ({ ...r, medium: [...mediums].join(', ') || null, conversion: r.sessions ? r.leads / r.sessions : null }))
                .sort((a, b) => b.sessions - a.sessions || b.leads - a.leads),
            pages: pages.map((p) => ({ path: p.path, views: num(p.views), sessions: num(p.sessions) })),
            landings: landings.map((p) => ({ path: p.path, sessions: num(p.sessions) })),
            devices: devices.map((d) => ({ device: d.device || 'desconhecido', sessions: num(d.sessions) })),
            campaigns: campaigns.map((c) => ({ campaign: c.campaign, source: c.source, sessions: num(c.sessions) })),
            leads: leads.slice(0, 100).map((l) => ({
                id: l.id,
                kind: l.kind,
                kindLabel: LEAD_LABEL[l.kind],
                name: semDadosPessoais ? null : l.name,
                email: semDadosPessoais ? null : l.email,
                company: semDadosPessoais ? null : l.company,
                value: l.value,
                createdAt: l.createdAt,
                source: sourceOf(l),
                medium: l.attribution?.medium ?? null,
                campaign: l.attribution?.campaign ?? null,
                landingPage: l.attribution?.landingPage ?? null,
                referrer: l.attribution?.referrer ?? null,
            })),
        });
    },
    /**
     * Gestão: planilha de leads de todas as interações do site, para exportar.
     * Com contato: formulário, IA T3, orçamentos, pedidos e cadastros (nome, e-mail, telefone, mensagem).
     * Anônimas: cliques no WhatsApp, telefone e e-mail (página, origem e aparelho; sem dado pessoal).
     * Período em dias (padrão 90, até 3650); no máximo 5000 linhas de cada grupo.
     */
    async leads(req: Request, res: Response) {
        const days = Math.min(3650, Math.max(1, Number(req.query.days) || 90));
        const since = new Date(Date.now() - days * 24 * 3600 * 1000);
        const [leads, interactions] = await Promise.all([collectLeads(since), collectInteractions(since)]);
        const rows = [
            ...leads.slice(0, 5000).map((l) => ({
                id: l.id,
                kind: l.kind as LeadKind | InteractionKind,
                kindLabel: LEAD_LABEL[l.kind],
                identified: true,
                name: l.name,
                email: l.email,
                phone: l.phone,
                company: l.company,
                city: l.city,
                message: l.message,
                status: l.status,
                value: l.value,
                createdAt: l.createdAt,
                page: l.attribution?.landingPage ?? null,
                device: null as string | null,
                visitId: null as string | null,
                source: l.attribution?.source?.toLowerCase() || 'sem registro',
                medium: l.attribution?.medium ?? null,
                campaign: l.attribution?.campaign ?? null,
                landingPage: l.attribution?.landingPage ?? null,
            })),
            ...interactions.map((e) => ({
                id: e.id,
                kind: e.kind as LeadKind | InteractionKind,
                kindLabel: e.label,
                identified: false,
                name: null, email: null, phone: null, company: null, city: null, message: null, status: null, value: null,
                createdAt: e.createdAt,
                page: e.path,
                device: e.deviceModel,
                // Visitas com o mesmo código são a mesma pessoa na mesma aba (aleatório, sem dado pessoal)
                visitId: e.sessionId ? e.sessionId.slice(0, 8) : null,
                source: e.source?.toLowerCase() || 'direto',
                medium: e.medium,
                campaign: e.campaign,
                landingPage: e.landingPage,
            })),
        ].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
        res.set('Cache-Control', 'no-store');
        return res.json({ days, total: leads.length + interactions.length, identified: leads.length, interactions: interactions.length, leads: rows });
    },
};
