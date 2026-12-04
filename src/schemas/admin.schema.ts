import { z } from "zod";
import { paginationSchema } from "./pagination.schema";
import { uuidParamSchema } from "./common.schema";

const DIA_MS = 24 * 60 * 60 * 1000;
const FECHA_SOLO_DIA = /^\d{4}-\d{2}-\d{2}$/;

// Fecha ISO 8601: día (YYYY-MM-DD, se toma en UTC) o fecha-hora con zona (Z o ±hh:mm).
const fechaIsoSchema = z.union(
  [z.iso.date(), z.iso.datetime({ offset: true })],
  { error: "Debe ser una fecha ISO 8601 (YYYY-MM-DD o fecha-hora con zona)" },
);

// desde: inclusivo. hasta: inclusivo; si es solo día abarca el día completo.
const desdeSchema = fechaIsoSchema.transform((v) => new Date(v)).optional();
const hastaSchema = fechaIsoSchema
  .transform((v) =>
    FECHA_SOLO_DIA.test(v)
      ? new Date(new Date(v).getTime() + DIA_MS - 1)
      : new Date(v),
  )
  .optional();

const rangoValido = (q: { desde?: Date; hasta?: Date }) =>
  !q.desde || !q.hasta || q.desde.getTime() <= q.hasta.getTime();
const RANGO_INVALIDO = {
  message: "desde no puede ser posterior a hasta",
  path: ["desde"],
};

export const ESTADOS_COMPRA = [
  "pendiente_pago",
  "pagada",
  "completada",
  "reembolsada",
  "cancelada",
] as const;

export const MAX_BUSQUEDA_ADMIN = 100;

export const comprasAdminQuerySchema = z.object({
  query: paginationSchema.shape.query
    .extend({
      estado: z.enum(ESTADOS_COMPRA).optional(),
      tipo: z.enum(["descarga", "fabricacion"]).optional(),
      desde: desdeSchema,
      hasta: hastaSchema,
      q: z.string().trim().min(1).max(MAX_BUSQUEDA_ADMIN).optional(),
    })
    .refine(rangoValido, RANGO_INVALIDO),
});

export type ComprasAdminQuery = z.infer<typeof comprasAdminQuerySchema>["query"];

export const compraAdminParamSchema = uuidParamSchema;

export const MAX_MOVIMIENTOS_LOTE = 100;

export const payoutLoteSchema = z.object({
  body: z.object({
    movimientoIds: z
      .array(z.string().uuid("Cada movimientoId debe ser un UUID válido"))
      .min(1, "Debe indicar al menos un movimiento")
      .max(
        MAX_MOVIMIENTOS_LOTE,
        `Un lote admite hasta ${MAX_MOVIMIENTOS_LOTE} movimientos`,
      )
      .refine(
        (ids) => new Set(ids.map((id) => id.toLowerCase())).size === ids.length,
        "Los movimientos no pueden repetirse",
      )
      .transform((ids) => ids.map((id) => id.toLowerCase())),
    referencia: z.string().trim().min(1).max(255),
  }),
});

export type PayoutLoteBody = z.infer<typeof payoutLoteSchema>["body"];

export const payoutsPorVendedorQuerySchema = paginationSchema;

export const historialPayoutsQuerySchema = z.object({
  query: paginationSchema.shape.query
    .extend({
      usuarioId: z.string().uuid("usuarioId debe ser un UUID válido").optional(),
      desde: desdeSchema,
      hasta: hastaSchema,
      referencia: z.string().trim().min(1).max(255).optional(),
    })
    .refine(rangoValido, RANGO_INVALIDO),
});

export type HistorialPayoutsQuery = z.infer<
  typeof historialPayoutsQuerySchema
>["query"];

export const revisionesQuerySchema = z.object({
  query: paginationSchema.shape.query.extend({
    estado: z.enum(["pendientes", "resueltas"]).default("pendientes"),
  }),
});

export type RevisionesQuery = z.infer<typeof revisionesQuerySchema>["query"];

export const MAX_NOTA_REVISION = 1000;

export const resolverRevisionSchema = z.object({
  params: uuidParamSchema.shape.params,
  body: z.object({
    nota: z
      .string()
      .trim()
      .min(1, "La nota es obligatoria")
      .max(
        MAX_NOTA_REVISION,
        `La nota no puede superar los ${MAX_NOTA_REVISION} caracteres`,
      ),
  }),
});
