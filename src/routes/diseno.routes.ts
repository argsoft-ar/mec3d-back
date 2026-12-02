import { Router } from "express";
import {
  getAllProducts,
  getProductById,
  createProduct,
  updateProduct,
  partialUpdateProduct,
  deleteProduct,
  getMyProducts,
  getMyProductById,
  getDesignerResumen,
  getDesignerResumenPorNombre,
  getArchivoPreview,
  getPreviewPublico,
} from "../controllers/diseno.controller";
import { authenticateToken } from "../middlewares/auth.middleware";
import {
  busquedaLimiter,
  previewPublicoLimiter,
  productoEscrituraLimiter,
} from "../middlewares/rate-limit.middleware";
import { validateSchema } from "../middlewares/validate.middleware";
import {
  createProductSchema,
  updateProductSchema,
  partialUpdateProductSchema,
  uuidParamSchema,
  listProductsSchema,
  paginationSchema,
  disenadorIdParamSchema,
  nombreDisenadorParamSchema,
} from "../schemas";

const router = Router();

// Obtener mis productos (protegido por auth), paginado
router.get(
  "/mis-disenos",
  authenticateToken,
  validateSchema(paginationSchema),
  getMyProducts,
);

// Un diseño propio con archivoUrl (formulario de edición). Antes de cualquier /:id/...
router.get(
  "/mis-disenos/:id",
  authenticateToken,
  validateSchema(uuidParamSchema),
  getMyProductById,
);

// Resumen público de un diseñador (perfil / ficha de producto). /por-nombre va antes que
// /:disenadorId por claridad (tienen distinta cantidad de segmentos, no colisionan).
router.get(
  "/disenadores/por-nombre/:nombre/resumen",
  validateSchema(nombreDisenadorParamSchema),
  getDesignerResumenPorNombre,
);

router.get(
  "/disenadores/:disenadorId/resumen",
  validateSchema(disenadorIdParamSchema),
  getDesignerResumen,
);

// URL firmada (vida corta) del archivo para el preview 3D: dueño, comprador pagado o
// fabricante con orden activa pagada. Nunca se expone archivoUrl en lecturas públicas.
router.get(
  "/:id/archivo-preview",
  authenticateToken,
  validateSchema(uuidParamSchema),
  getArchivoPreview,
);

// Preview 3D degradado, público (sin login): solo sirve la versión simplificada, nunca el original.
router.get(
  "/:id/preview-publico",
  previewPublicoLimiter,
  validateSchema(uuidParamSchema),
  getPreviewPublico,
);

// Obtener todos los productos (público): paginación + búsqueda (q), filtros y orden (sortBy).
// busquedaLimiter solo cuenta las requests con q (sin q se saltea).
router.get(
  "/",
  busquedaLimiter,
  validateSchema(listProductsSchema),
  getAllProducts,
);

// Obtener un producto por id (público). Va después de /mis-disenos(/:id), /disenadores/..., /:id/archivo-preview y /:id/preview-publico.
router.get("/:id", validateSchema(uuidParamSchema), getProductById);

// Crear un producto (protegido por auth + Zod)
router.post(
  "/",
  authenticateToken,
  productoEscrituraLimiter,
  validateSchema(createProductSchema),
  createProduct,
);

// Actualizar un producto completo (protegido por auth + Zod + UUID)
router.put(
  "/:id",
  authenticateToken,
  productoEscrituraLimiter,
  validateSchema(uuidParamSchema),
  validateSchema(updateProductSchema),
  updateProduct,
);

// Actualización parcial de un producto (protegido por auth + Zod + UUID)
router.patch(
  "/:id",
  authenticateToken,
  productoEscrituraLimiter,
  validateSchema(uuidParamSchema),
  validateSchema(partialUpdateProductSchema),
  partialUpdateProduct,
);

// Eliminar un producto (protegido por auth + UUID)
router.delete(
  "/:id",
  authenticateToken,
  validateSchema(uuidParamSchema),
  deleteProduct,
);

export default router;
