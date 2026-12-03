-- Cargo MARKETING: agência de tráfego pago com acesso só ao painel de Marketing
-- (tráfego sem dados pessoais, tags e eventos). Aditivo e idempotente.
ALTER TYPE "Role" ADD VALUE IF NOT EXISTS 'MARKETING';
