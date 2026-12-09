import {
  EstadoRevisionFiltro,
  ResolverRevisionResultado,
  RevisionOrdenItem,
  RevisionOrdenRow,
  RevisionPagoItem,
  RevisionPagoRow,
} from "../interfaces/admin.interface";
import {
  PaginatedResponse,
  PaginationParams,
} from "../interfaces/pagination.interface";
import { ordenFabricacionRepository } from "../repositories/orden-fabricacion.repository";
import { pagoRepository } from "../repositories/pago.repository";
import { ConflictError, NotFoundError } from "../errors/app-error";
import { toCentavos } from "../utils/money.util";
import { withTransaction } from "../utils/transaction.util";
import { mapResolucion } from "./admin.service";

function mapRevisionPago(row: RevisionPagoRow): RevisionPagoItem {
  return {
    id: row.id,
    compraId: row.compra_id,
    ordenId: row.orden_id,
    estado: row.estado,
    montoCentavos: toCentavos(row.monto_centavos),
    moneda: row.moneda,
    mpStatus: row.mp_status,
    reembolsoPendiente: row.reembolso_pendiente,
    motivo: row.revision_motivo,
    payoutsPagadosAlReembolsar: row.payouts_pagados_al_reembolsar,
    creadoEn: row.creado_en,
    actualizadoEn: row.actualizado_en,
    compra: {
      id: row.compra_id,
      estado: row.compra_estado,
      tipo: row.compra_tipo,
      montoCentavos:
        row.compra_monto_centavos === null
          ? null
          : toCentavos(row.compra_monto_centavos),
    },
    comprador: { id: row.comprador_id, email: row.comprador_email },
    disenador: { id: row.disenador_id, email: row.disenador_email },
    resolucion: mapResolucion(row),
  };
}

function mapRevisionOrden(row: RevisionOrdenRow): RevisionOrdenItem {
  return {
    id: row.id,
    compraId: row.compra_id,
    estado: row.estado,
    precioAcordado:
      row.precio_acordado === null ? null : Number(row.precio_acordado),
    motivo: row.revision_motivo,
    revisionDesde: row.revision_desde,
    confirmadaEn: row.confirmada_en,
    compra: {
      id: row.compra_id,
      estado: row.compra_estado,
      montoCentavos:
        row.compra_monto_centavos === null
          ? null
          : toCentavos(row.compra_monto_centavos),
    },
    comprador: { id: row.comprador_id, email: row.comprador_email },
    fabricante: { id: row.fabricante_id, email: row.fabricante_email },
    resolucion: mapResolucion(row),
  };
}

// Estado de revisión común a pagos y órdenes, leído con la fila bloqueada.
interface EstadoRevision {
  enRevision: boolean;
  resueltaEn: string | null | undefined;
  nota: string | null | undefined;
}

// Reglas compartidas: no en revisión -> 409; ya resuelta con la misma nota -> idempotente;
// con otra nota -> 409. Devuelve true si corresponde escribir la resolución.
function validarResolucion(estado: EstadoRevision, nota: string): boolean {
  if (!estado.enRevision) {
    throw new ConflictError("No está marcado para revisión", "NO_EN_REVISION");
  }
  if (estado.resueltaEn) {
    if (estado.nota === nota) return false;
    throw new ConflictError(
      "La revisión ya fue resuelta con otra nota",
      "REVISION_YA_RESUELTA",
    );
  }
  return true;
}

// Las revisiones solo se marcan como revisadas con una nota: NUNCA mueven fondos ni cambian
// el estado del pago o de la orden (eso pasa por disputas, reembolsos o payouts).
export const revisionService = {
  async listarPagos(
    pagination: PaginationParams,
    estado: EstadoRevisionFiltro,
  ): Promise<PaginatedResponse<RevisionPagoItem>> {
    const { page, limit } = pagination;
    const { rows, total } = await pagoRepository.listarRevisiones(
      estado,
      limit,
      (page - 1) * limit,
    );
    return {
      data: rows.map(mapRevisionPago),
      meta: { page, limit, total, totalPages: Math.ceil(total / limit) },
    };
  },

  async listarOrdenes(
    pagination: PaginationParams,
    estado: EstadoRevisionFiltro,
  ): Promise<PaginatedResponse<RevisionOrdenItem>> {
    const { page, limit } = pagination;
    const { rows, total } = await ordenFabricacionRepository.listarRevisiones(
      estado,
      limit,
      (page - 1) * limit,
    );
    return {
      data: rows.map(mapRevisionOrden),
      meta: { page, limit, total, totalPages: Math.ceil(total / limit) },
    };
  },

  // Lock de la fila del pago (una sola tabla: no compite con la jerarquía compra -> pago).
  async resolverPago(
    pagoId: string,
    adminId: string,
    nota: string,
  ): Promise<ResolverRevisionResultado<RevisionPagoItem>> {
    return withTransaction(async (client) => {
      const pago = await pagoRepository.lockById(client, pagoId);
      if (!pago) throw new NotFoundError("Pago no encontrado");
      const escribir = validarResolucion(
        {
          enRevision: pago.revision_admin,
          resueltaEn: pago.revision_resuelta_en,
          nota: pago.revision_nota,
        },
        nota,
      );
      if (
        escribir &&
        !(await pagoRepository.resolverRevision(client, pagoId, adminId, nota))
      ) {
        throw new ConflictError("No está marcado para revisión", "NO_EN_REVISION");
      }
      const row = await pagoRepository.getRevision(pagoId, client);
      if (!row) throw new NotFoundError("Pago no encontrado");
      return { data: mapRevisionPago(row), idempotente: !escribir };
    });
  },

  async resolverOrden(
    ordenId: string,
    adminId: string,
    nota: string,
  ): Promise<ResolverRevisionResultado<RevisionOrdenItem>> {
    return withTransaction(async (client) => {
      const orden = (await ordenFabricacionRepository.lockById(
        client,
        ordenId,
      )) as {
        requiere_revision_admin: boolean;
        revision_resuelta_en: string | null;
        revision_nota: string | null;
      } | null;
      if (!orden) throw new NotFoundError("Orden de fabricación no encontrada");
      const escribir = validarResolucion(
        {
          enRevision: orden.requiere_revision_admin,
          resueltaEn: orden.revision_resuelta_en,
          nota: orden.revision_nota,
        },
        nota,
      );
      if (
        escribir &&
        !(await ordenFabricacionRepository.resolverRevision(
          client,
          ordenId,
          adminId,
          nota,
        ))
      ) {
        throw new ConflictError("No está marcado para revisión", "NO_EN_REVISION");
      }
      const row = await ordenFabricacionRepository.getRevision(ordenId, client);
      if (!row) throw new NotFoundError("Orden de fabricación no encontrada");
      return { data: mapRevisionOrden(row), idempotente: !escribir };
    });
  },
};
