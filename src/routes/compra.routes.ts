import { Router } from "express";
import {
  crearCompra,
  getMisCompras,
  descargarArchivo,
  pagarCompra,
  cancelarCompra,
  getEstadoPago,
  getEstadoCompraDiseno,
  ocultarCompra,
} from "../controllers/compra.controller";
import { authenticateToken } from "../middlewares/auth.middleware";
import {
  ocultarCompraLimiter,
  pagoLimiter,
} from "../middlewares/rate-limit.middleware";
import { validateSchema } from "../middlewares/validate.middleware";
import { uuidParamSchema } from "../schemas/common.schema";
import {
  crearCompraSchema,
  estadoCompraDisenoSchema,
} from "../schemas/compra.schema";

const router = Router();

// Crear una compra: en descarga devuelve además el initPoint de Checkout Pro
router.post(
  "/",
  authenticateToken,
  pagoLimiter,
  validateSchema(crearCompraSchema),
  crearCompra,
);

// Listado de compras del comprador autenticado ("Mis Compras")
router.get("/mis-compras", authenticateToken, getMisCompras);

// Estado de la descarga del usuario sobre un diseño (antes de las rutas /:id)
router.get(
  "/diseno/:disenoId/estado",
  authenticateToken,
  validateSchema(estadoCompraDisenoSchema),
  getEstadoCompraDiseno,
);

// Nuevo intento de pago de una compra 'pendiente_pago' (en fabricación, con el trato cerrado)
router.post(
  "/:id/pagar",
  authenticateToken,
  pagoLimiter,
  validateSchema(uuidParamSchema),
  pagarCompra,
);

// El comprador cancela una compra 'pendiente_pago' (y, en fabricación, sus órdenes abiertas)
router.post(
  "/:id/cancelar",
  authenticateToken,
  pagoLimiter,
  validateSchema(uuidParamSchema),
  cancelarCompra,
);

// Estado de la compra y de su último pago (solo el dueño): el front lo consulta al volver de MP
router.get(
  "/:id/estado-pago",
  authenticateToken,
  validateSchema(uuidParamSchema),
  getEstadoPago,
);

// Descarga del archivo comprado: IDOR check contra id_comprador en el service,
// no filtra por eliminado_en (una compra pagada no debe perder el acceso al archivo).
router.get(
  "/:id/descargar",
  authenticateToken,
  validateSchema(uuidParamSchema),
  descargarArchivo,
);

// Borrado lógico: el comprador oculta de "Mis compras" una compra reembolsada o cancelada
// sin orden de fabricación activa (204, idempotente; 404 si no es suya).
router.delete(
  "/:id",
  authenticateToken,
  ocultarCompraLimiter,
  validateSchema(uuidParamSchema),
  ocultarCompra,
);

export default router;
