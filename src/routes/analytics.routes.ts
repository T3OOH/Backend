import { Router } from 'express';
import { analyticsController } from '../controllers/analytics.controller';
import { authMiddleware, MANAGEMENT_ROLES, MARKETING_ROLES, requireRoles } from '../middlewares/auth.middleware';

const analyticsRoutes = Router();

// Público: o site registra visitas anônimas e lê qual contêiner do Google Tag Manager carregar
analyticsRoutes.post('/events', analyticsController.track);
analyticsRoutes.get('/tags', analyticsController.getTags);

// Gestão e Marketing: painel de tráfego e origem dos leads (o cargo MARKETING não recebe dados pessoais)
analyticsRoutes.get('/summary', authMiddleware, requireRoles(...MARKETING_ROLES), analyticsController.summary);

// Gestão e Marketing: planilha de leads com dados de contato (exportação; decisão do usuário em 2026-12-09)
analyticsRoutes.get('/leads', authMiddleware, requireRoles(...MARKETING_ROLES), analyticsController.leads);

// Só a gestão troca o contêiner: ele roda código em todas as páginas públicas do site
analyticsRoutes.put('/tags', authMiddleware, requireRoles(...MANAGEMENT_ROLES), analyticsController.updateTags);

export { analyticsRoutes };
