import {
  CompraAdminDetalle,
  CompraAdminItem,
  CompraAdminRow,
  FiltrosComprasAdmin,
  MovimientoAdmin,
  MovimientoAdminRow,
  OrdenAdmin,
  OrdenAdminRow,
  PagoAdmin,
  PagoAdminRow,
  ResolucionRevision,
  ResumenAdmin,
  UsuarioRef,
} from "../interfaces/admin.interface";
import {
  PaginatedResponse,
  PaginationParams,
} from "../interfaces/pagination.interface";
import { adminRepository } from "../repositories/admin.repository";
import { ordenFabricacionRepository } from "../repositories/orden-fabricacion.repository";
import { pagoRepository } from "../repositories/pago.repository";
import { NotFoundError } from "../errors/app-error";
import { toCentavos } from "../utils/money.util";

function usuarioRef(
  id: string | null,
  email: string | null,
): UsuarioRef | null {
  return id && email ? { id, email } : null;
}

// Resolución de una revisión admin (pagos u órdenes); null mientras está pendiente.
export function mapResolucion(row: {
  revision_resuelta_por: string | null;
  revision_resuelta_por_email: string | null;
  revision_resuelta_en: string | null;
  revision_nota: string | null;
}): ResolucionRevision | null {
  if (!row.revision_resuelta_en || !row.revision_resuelta_por) return null;
  return {
    admin: {
      id: row.revision_resuelta_por,
      email: row.revision_resuelta_por_email ?? "",
    },
    resueltaEn: row.revision_resuelta_en,
    nota: row.revision_nota ?? "",
  };
}

function mapCompra(row: CompraAdminRow): CompraAdminItem {
  return {
    id: row.id,
    fecha: row.fecha,
    tipo: row.tipo,
    estado: row.estado,
    montoCentavos:
      row.monto_centavos === null ? null : toCentavos(row.monto_centavos),
    moneda: row.moneda,
    comprador: { id: row.comprador_id, email: row.comprador_email },
    disenador: {
      id: row.disenador_id,
      email: row.disenador_email,
      username: row.disenador_username,
    },
    diseno: { id: row.diseno_id, titulo: row.diseno_titulo },
    ultimoPago:
      row.ultimo_pago_id && row.ultimo_pago_estado
        ? { id: row.ultimo_pago_id, estado: row.ultimo_pago_estado }
        : null,
    ordenActiva:
      row.orden_id && row.orden_estado && row.fabricante_id
        ? {
            id: row.orden_id,
            estado: row.orden_estado,
            fabricante: {
              id: row.fabricante_id,
              email: row.fabricante_email ?? "",
            },
          }
        : null,
  };
}

function mapPago(row: PagoAdminRow): PagoAdmin {
  return {
    id: row.id,
    ordenId: row.orden_id,
    mpPaymentId: row.mp_payment_id,
    mpPreferenceId: row.mp_preference_id,
    estado: row.estado,
    montoCentavos: toCentavos(row.monto_centavos),
    moneda: row.moneda,
    mpStatus: row.mp_status,
    mpStatusDetail: row.mp_status_detail,
    reembolsoPendiente: row.reembolso_pendiente,
    motivoReembolso: row.motivo_reembolso,
    mpRefundId: row.mp_refund_id,
    aprobadoEn: row.aprobado_en,
    reembolsadoEn: row.reembolsado_en,
    revision: {
      enRevision: row.revision_admin && !row.revision_resuelta_en,
      motivo: row.revision_motivo,
      payoutsPagadosAlReembolsar: row.payouts_pagados_al_reembolsar,
      resolucion: mapResolucion(row),
    },
    creadoEn: row.creado_en,
    actualizadoEn: row.actualizado_en,
  };
}

function mapMovimiento(row: MovimientoAdminRow): MovimientoAdmin {
  return {
    id: row.id,
    pagoId: row.pago_id,
    ordenId: row.orden_id,
    tipo: row.tipo,
    estado: row.estado,
    montoCentavos: toCentavos(row.monto_centavos),
    usuario: usuarioRef(row.usuario_id, row.usuario_email),
    payoutReferencia: row.payout_referencia,
    payoutDestino: row.payout_destino,
    payoutAdmin: usuarioRef(row.payout_admin_id, row.payout_admin_email),
    payoutLoteId: row.payout_lote_id,
    creadoEn: row.creado_en,
    liberadoEn: row.liberado_en,
    liberableDesde: row.liberable_desde,
    pagadoEn: row.pagado_en,
  };
}

function mapOrden(row: OrdenAdminRow): OrdenAdmin {
  return {
    id: row.id,
    estado: row.estado,
    fabricante: { id: row.fabricante_id, email: row.fabricante_email },
    precioAcordado:
      row.precio_acordado === null ? null : Number(row.precio_acordado),
    creadoEn: row.creado_en,
    cerradoEn: row.cerrado_en,
    confirmadaEn: row.confirmada_en,
    entregadoEn: row.entregado_en,
    disputa: row.disputa_motivo
      ? {
          motivo: row.disputa_motivo,
          abiertaPor: usuarioRef(
            row.disputa_abierta_por,
            row.disputa_abierta_por_email,
          ),
          abiertaEn: row.disputa_abierta_en,
          resolucion: row.disputa_resolucion,
          resueltaPor: usuarioRef(
            row.disputa_resuelta_por,
            row.disputa_resuelta_por_email,
          ),
          resueltaEn: row.disputa_resuelta_en,
          nota: row.disputa_nota,
        }
      : null,
    revision: {
      enRevision: row.requiere_revision_admin && !row.revision_resuelta_en,
      motivo: row.revision_motivo,
      desde: row.revision_desde,
      resolucion: mapResolucion(row),
    },
  };
}

export const adminService = {
  async resumen(): Promise<ResumenAdmin> {
    const r = await adminRepository.resumen();
    return {
      totalCobradoCentavos: toCentavos(r.total_cobrado),
      pagosAprobados: Number(r.pagos_aprobados),
      comisionesPlataformaCentavos: toCentavos(r.comisiones),
      retenidoCentavos: toCentavos(r.retenido),
      pendientePayoutCentavos: toCentavos(r.pendiente_payout),
      pendientePayoutPagableCentavos: toCentavos(r.pendiente_payout_pagable),
      pagadoCentavos: toCentavos(r.pagado),
      disputasAbiertas: Number(r.disputas_abiertas),
      reembolsosPendientes: Number(r.reembolsos_pendientes),
      pagosEnRevision: Number(r.pagos_en_revision),
      ordenesEnRevision: Number(r.ordenes_en_revision),
      generadoEn: new Date().toISOString(),
    };
  },

  async listarCompras(
    pagination: PaginationParams,
    filtros: FiltrosComprasAdmin,
  ): Promise<PaginatedResponse<CompraAdminItem>> {
    const { page, limit } = pagination;
    const { rows, total } = await adminRepository.listarCompras(
      filtros,
      limit,
      (page - 1) * limit,
    );
    return {
      data: rows.map(mapCompra),
      meta: { page, limit, total, totalPages: Math.ceil(total / limit) },
    };
  },

  async getCompra(id: string): Promise<CompraAdminDetalle> {
    const compra = await adminRepository.getCompra(id);
    if (!compra) throw new NotFoundError("Compra no encontrada");
    const [pagos, movimientos, ordenes] = await Promise.all([
      pagoRepository.listarPorCompraAdmin(id),
      adminRepository.listarMovimientosDeCompra(id),
      ordenFabricacionRepository.listarPorCompraAdmin(id),
    ]);
    return {
      ...mapCompra(compra),
      material: compra.material_nombre,
      pagadaEn: compra.pagada_en,
      canceladaEn: compra.cancelada_en,
      entregaConfirmada: compra.entrega_confirmada,
      entregadoEn: compra.entregado_en,
      fondosLiberados: compra.fondos_liberados,
      fondosLiberadosEn: compra.fondos_liberados_en,
      pagos: pagos.map(mapPago),
      movimientos: movimientos.map(mapMovimiento),
      ordenes: ordenes.map(mapOrden),
    };
  },
};
