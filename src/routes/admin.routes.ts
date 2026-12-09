import { Router } from "express";
import {
  historialPayouts,
  listarPayoutsPendientes,
  listarPayoutsPorVendedor,
  marcarLotePagado,
  marcarPayoutPagado,
  reconciliarPagosPendientes,
  reintentarReembolsosPendientes,
} from "../controllers/billetera.controller";
import {
  listarDisputas,
  resolverDisputa,
} from "../controllers/orden-fabricacion.controller";
import {
  crearAdministrador,
  getCompra,
  getResumen,
  listarAdministradores,
  listarCompras,
  listarRevisionesOrdenes,
  listarRevisionesPagos,
  resolverRevisionOrden,
  resolverRevisionPago,
  revocarAdministrador,
} from "../controllers/admin.controller";
import {
  authenticateToken,
  requireAdmin,
} from "../middlewares/auth.middleware";
import { validateSchema } from "../middlewares/validate.middleware";
import { uuidParamSchema } from "../schemas/common.schema";
import {
  disputasQuerySchema,
  resolverDisputaSchema,
} from "../schemas/orden-fabricacion.schema";
import {
  marcarPayoutPagadoSchema,
  payoutsPendientesQuerySchema,
} from "../schemas/pago.schema";
import {
  comprasAdminQuerySchema,
  historialPayoutsQuerySchema,
  payoutLoteSchema,
  payoutsPorVendedorQuerySchema,
  resolverRevisionSchema,
  revisionesQuerySchema,
} from "../schemas/admin.schema";
import { crearAdministradorSchema } from "../schemas/auth.schema";

const router = Router();

// Todo lo de este router es solo para el rol 'admin' (requireAdmin relee el rol de la DB,
// así que una revocación tiene efecto inmediato aunque el JWT diga 'admin').
router.use(authenticateToken, requireAdmin);

router.get("/resumen", getResumen);

// ── Compras ──────────────────────────────────────────────────────────────────
router.get("/compras", validateSchema(comprasAdminQuerySchema), listarCompras);
router.get("/compras/:id", validateSchema(uuidParamSchema), getCompra);

// ── Payouts ──────────────────────────────────────────────────────────────────
router.get(
  "/payouts/pendientes",
  validateSchema(payoutsPendientesQuerySchema),
  listarPayoutsPendientes,
);

router.get(
  "/payouts/pendientes/por-vendedor",
  validateSchema(payoutsPorVendedorQuerySchema),
  listarPayoutsPorVendedor,
);

router.get(
  "/payouts/historial",
  validateSchema(historialPayoutsQuerySchema),
  historialPayouts,
);

router.post(
  "/payouts/lote",
  validateSchema(payoutLoteSchema),
  marcarLotePagado,
);

router.post(
  "/payouts/:id/marcar-pagado",
  validateSchema(uuidParamSchema),
  validateSchema(marcarPayoutPagadoSchema),
  marcarPayoutPagado,
);

router.post(
  "/pagos/reembolsos-pendientes/reintentar",
  reintentarReembolsosPendientes,
);

router.post("/pagos/reconciliar", reconciliarPagosPendientes);

router.get("/disputas", validateSchema(disputasQuerySchema), listarDisputas);

router.post(
  "/disputas/:ordenId/resolver",
  validateSchema(resolverDisputaSchema),
  resolverDisputa,
);

// ── Revisiones (solo marcan como revisado; nunca mueven fondos) ─────────────
router.get(
  "/revisiones/pagos",
  validateSchema(revisionesQuerySchema),
  listarRevisionesPagos,
);
router.post(
  "/revisiones/pagos/:id/resolver",
  validateSchema(resolverRevisionSchema),
  resolverRevisionPago,
);
router.get(
  "/revisiones/ordenes",
  validateSchema(revisionesQuerySchema),
  listarRevisionesOrdenes,
);
router.post(
  "/revisiones/ordenes/:id/resolver",
  validateSchema(resolverRevisionSchema),
  resolverRevisionOrden,
);

// ── Administradores ──────────────────────────────────────────────────────────
router.get("/administradores", listarAdministradores);
router.post(
  "/administradores",
  validateSchema(crearAdministradorSchema),
  crearAdministrador,
);
router.post(
  "/administradores/:id/revocar",
  validateSchema(uuidParamSchema),
  revocarAdministrador,
);

export default router;
