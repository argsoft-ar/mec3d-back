import {
  FiltrosHistorialPayouts,
  MotivoNoPagable,
  MovimientoPendienteVendedor,
  PayoutHistorialItem,
  PayoutLote,
  PayoutLoteResultado,
  PayoutLoteRow,
  PayoutsPorVendedor,
} from "../interfaces/admin.interface";
import {
  BilleteraResponse,
  EstadoMovimiento,
  MovimientoRow,
  PayoutPendiente,
} from "../interfaces/pago.interface";
import {
  PaginatedResponse,
  PaginationParams,
} from "../interfaces/pagination.interface";
import { movimientoRepository } from "../repositories/movimiento.repository";
import { payoutLoteRepository } from "../repositories/payout-lote.repository";
import { userRepository } from "../repositories/user.repository";
import { ConflictError, NotFoundError } from "../errors/app-error";
import { toCentavos } from "../utils/money.util";
import {
  cuentaEnCooldown,
  cuentaHabilitadaDesde,
  enRetencion,
} from "../utils/policy.util";
import { Db, withTransaction } from "../utils/transaction.util";

const ESTADOS_BILLETERA: EstadoMovimiento[] = [
  "retenido",
  "pendiente_payout",
  "pagado",
];

function mapMovimiento(row: MovimientoRow) {
  return {
    id: row.id,
    tipo: row.tipo,
    estado: row.estado,
    montoCentavos: toCentavos(row.monto_centavos),
    compraId: row.compra_id,
    ordenId: row.orden_id,
    creadoEn: row.creado_en,
    liberadoEn: row.liberado_en,
    liberableDesde: row.liberable_desde,
    pagadoEn: row.pagado_en,
  };
}

// --- Helpers de marcarLotePagado (mismo orden de validaciones y errores) ---

function assertTodosEncontrados(ids: string[], movs: MovimientoRow[]): void {
  if (movs.length === ids.length) return;
  const encontrados = new Set(movs.map((m) => m.id));
  const faltantes = ids.filter((id) => !encontrados.has(id));
  throw new NotFoundError(
    `Movimiento(s) no encontrado(s): ${faltantes.join(", ")}`,
  );
}

// Devuelve el lote existente si la referencia ya registró exactamente este conjunto (idempotencia);
// null si la referencia está libre. Lanza REFERENCIA_EN_USO si se usó para otro lote/payout.
async function resolverReferenciaExistente(
  client: Db,
  referencia: string,
  ids: string[],
): Promise<PayoutLoteResultado | null> {
  const existente = await payoutLoteRepository.getPorReferencia(
    client,
    referencia,
  );
  if (existente) {
    const delLote = await movimientoRepository.listarPorLote(
      client,
      existente.id,
    );
    const mismoConjunto =
      delLote.length === ids.length &&
      delLote.every((m) => ids.includes(m.id));
    if (!mismoConjunto) {
      throw new ConflictError(
        "La referencia ya se usó para otro lote de payouts",
        "REFERENCIA_EN_USO",
      );
    }
    return { lote: mapLote(existente, delLote), idempotente: true };
  }
  if (await movimientoRepository.existeReferenciaSinLote(client, referencia)) {
    throw new ConflictError(
      "La referencia ya se usó para otro payout",
      "REFERENCIA_EN_USO",
    );
  }
  return null;
}

function assertMovimientoPagable(mov: MovimientoRow): void {
  if (mov.estado === "pagado") {
    throw new ConflictError(
      `El movimiento ${mov.id} ya fue pagado con otra referencia`,
      "PAYOUT_YA_PAGADO",
    );
  }
  if (mov.estado !== "pendiente_payout" || !mov.usuario_id) {
    throw new ConflictError(
      `El movimiento ${mov.id} no está pendiente de payout`,
      "NO_PENDIENTE",
    );
  }
  if (enRetencion(mov.liberable_desde)) {
    const hasta = new Date(mov.liberable_desde as string).toISOString();
    throw new ConflictError(
      `El movimiento ${mov.id} está en período de retención hasta ${hasta}`,
      "EN_RETENCION",
    );
  }
}

function assertMovimientosPagables(movs: MovimientoRow[]): void {
  const usuarios = new Set(movs.map((m) => m.usuario_id));
  if (usuarios.size > 1) {
    throw new ConflictError(
      "Todos los movimientos del lote deben ser del mismo vendedor",
      "VENDEDORES_DISTINTOS",
    );
  }
  for (const mov of movs) assertMovimientoPagable(mov);
}

// Devuelve la cuenta de Mercado Pago destino si está configurada y fuera del cooldown de 24 h.
async function obtenerCuentaPagable(
  client: Db,
  usuarioId: string,
): Promise<string> {
  const cuenta = await userRepository.getCuentaPayout(client, usuarioId);
  if (!cuenta?.cuenta_mercadopago) {
    throw new ConflictError(
      "El vendedor no tiene una cuenta de Mercado Pago configurada",
      "CUENTA_NO_CONFIGURADA",
    );
  }
  if (cuentaEnCooldown(cuenta.cuenta_mercadopago_actualizada_en)) {
    throw new ConflictError(
      `La cuenta del vendedor cambió hace menos de 24 h: pagable desde ${cuentaHabilitadaDesde(cuenta.cuenta_mercadopago_actualizada_en)?.toISOString()}`,
      "CUENTA_EN_COOLDOWN",
    );
  }
  return cuenta.cuenta_mercadopago;
}

async function insertarLote(
  client: Db,
  data: Parameters<typeof payoutLoteRepository.insertar>[1],
): Promise<string> {
  try {
    return await payoutLoteRepository.insertar(client, data);
  } catch (error) {
    // Otra transacción registró la misma referencia (con movimientos disjuntos) en paralelo.
    if ((error as { code?: string }).code === "23505") {
      throw new ConflictError(
        "La referencia ya se usó para otro lote de payouts",
        "REFERENCIA_EN_USO",
      );
    }
    throw error;
  }
}

export const billeteraService = {
  // Solo movimientos del propio usuario (usuario_id = JWT), nunca de la plataforma ni de terceros.
  async getMiBilletera(
    userId: string,
    pagination: PaginationParams,
    estado?: EstadoMovimiento,
  ): Promise<BilleteraResponse> {
    const { page, limit } = pagination;
    const estados = estado ? [estado] : ESTADOS_BILLETERA;

    const [{ rows, total }, sumas, usuario] = await Promise.all([
      movimientoRepository.listarPorUsuario(
        userId,
        estados,
        limit,
        (page - 1) * limit,
      ),
      movimientoRepository.sumasPorEstado(userId),
      userRepository.findById(userId),
    ]);

    return {
      data: rows.map(mapMovimiento),
      meta: { page, limit, total, totalPages: Math.ceil(total / limit) },
      resumen: {
        retenidoCentavos: sumas.retenido,
        pendientePayoutCentavos: sumas.pendiente_payout,
        pagadoCentavos: sumas.pagado,
        cuentaMercadopagoConfigurada: Boolean(usuario?.cuenta_mercadopago),
        cuentaMercadopagoEnCooldown: cuentaEnCooldown(
          usuario?.cuenta_mercadopago_actualizada_en,
        ),
        cuentaMercadopagoHabilitadaDesde:
          cuentaHabilitadaDesde(
            usuario?.cuenta_mercadopago_actualizada_en,
          )?.toISOString() ?? null,
      },
    };
  },

  async listarPayoutsPendientes(
    pagination: PaginationParams,
  ): Promise<PaginatedResponse<PayoutPendiente>> {
    const { page, limit } = pagination;
    const { rows, total } = await movimientoRepository.listarPayoutsPendientes(
      limit,
      (page - 1) * limit,
    );
    return {
      data: rows.map((row) => {
        const retenido = enRetencion(row.liberable_desde);
        const cooldown = cuentaEnCooldown(
          row.cuenta_mercadopago_actualizada_en,
        );
        return {
          id: row.id,
          tipo: row.tipo,
          montoCentavos: toCentavos(row.monto_centavos),
          compraId: row.compra_id,
          ordenId: row.orden_id,
          liberadoEn: row.liberado_en,
          liberableDesde: row.liberable_desde,
          enRetencion: retenido,
          cuentaEnCooldown: cooldown,
          cuentaHabilitadaDesde:
            cuentaHabilitadaDesde(
              row.cuenta_mercadopago_actualizada_en,
            )?.toISOString() ?? null,
          pagable: !retenido && !cooldown && Boolean(row.cuenta_mercadopago),
          usuario: {
            id: row.usuario_id as string,
            email: row.email,
            cuentaMercadopago: row.cuenta_mercadopago,
          },
        };
      }),
      meta: { page, limit, total, totalPages: Math.ceil(total / limit) },
    };
  },

  // Registro manual de una transferencia ya hecha al vendedor. Idempotente: repetir la misma
  // referencia sobre un movimiento ya pagado devuelve el mismo resultado; otra referencia es 409.
  // Rechaza payouts en retención o hacia una cuenta cambiada hace menos de 24 h, y deja
  // auditados la cuenta destino y el admin que lo registró.
  async marcarPayoutPagado(
    movimientoId: string,
    referencia: string,
    adminId: string | null,
  ): Promise<ReturnType<typeof mapMovimiento>> {
    return withTransaction(async (client) => {
      const mov = await movimientoRepository.lockPorId(client, movimientoId);
      if (!mov) throw new NotFoundError("Movimiento no encontrado");

      if (mov.estado === "pagado") {
        if (mov.payout_referencia === referencia) return mapMovimiento(mov);
        throw new ConflictError(
          "El payout ya fue registrado con otra referencia",
        );
      }
      if (mov.estado !== "pendiente_payout" || !mov.usuario_id) {
        throw new ConflictError("El movimiento no está pendiente de payout");
      }
      // La referencia de un lote identifica una única transferencia: no se reutiliza suelta.
      if (await payoutLoteRepository.existeReferencia(client, referencia)) {
        throw new ConflictError(
          "La referencia ya se usó para un lote de payouts",
          "REFERENCIA_EN_USO",
        );
      }
      if (enRetencion(mov.liberable_desde)) {
        throw new ConflictError(
          `El payout está en período de retención hasta ${new Date(mov.liberable_desde as string).toISOString()}`,
        );
      }

      const cuenta = await userRepository.getCuentaPayout(
        client,
        mov.usuario_id,
      );
      if (!cuenta?.cuenta_mercadopago) {
        throw new ConflictError(
          "El vendedor no tiene una cuenta de Mercado Pago configurada",
        );
      }
      if (cuentaEnCooldown(cuenta.cuenta_mercadopago_actualizada_en)) {
        throw new ConflictError(
          `La cuenta del vendedor cambió hace menos de 24 h: pagable desde ${cuentaHabilitadaDesde(cuenta.cuenta_mercadopago_actualizada_en)?.toISOString()}`,
        );
      }

      const pagado = await movimientoRepository.marcarPagado(
        client,
        movimientoId,
        referencia,
        {
          destino: cuenta.cuenta_mercadopago,
          adminId,
        },
      );
      if (!pagado)
        throw new ConflictError("El movimiento no está pendiente de payout");
      return mapMovimiento(pagado);
    });
  },

  // Payouts pendientes agrupados por vendedor, con lo que se puede pagar ya (ids para el lote)
  // y el motivo de lo que todavía no.
  async listarPayoutsPorVendedor(
    pagination: PaginationParams,
  ): Promise<PaginatedResponse<PayoutsPorVendedor>> {
    const { page, limit } = pagination;
    const { rows, total } =
      await movimientoRepository.listarVendedoresConPendientes(
        limit,
        (page - 1) * limit,
      );
    const movimientos = await movimientoRepository.listarPendientesDeVendedores(
      rows.map((r) => r.usuario_id),
    );
    const ahora = new Date();

    const data = rows.map((v): PayoutsPorVendedor => {
      const cooldown = cuentaEnCooldown(
        v.cuenta_mercadopago_actualizada_en,
        ahora,
      );
      const motivosCuenta: MotivoNoPagable[] = [];
      if (!v.cuenta_mercadopago) motivosCuenta.push("cuenta_no_configurada");
      else if (cooldown) motivosCuenta.push("cuenta_en_cooldown");

      const propios = movimientos
        .filter((m) => m.usuario_id === v.usuario_id)
        .map((m): MovimientoPendienteVendedor => {
          const motivos = [...motivosCuenta];
          if (enRetencion(m.liberable_desde, ahora)) motivos.push("en_retencion");
          return {
            id: m.id,
            tipo: m.tipo,
            montoCentavos: toCentavos(m.monto_centavos),
            compraId: m.compra_id,
            ordenId: m.orden_id,
            liberadoEn: m.liberado_en,
            liberableDesde: m.liberable_desde,
            pagable: motivos.length === 0,
            motivos,
          };
        });
      const pagables = propios.filter((m) => m.pagable);

      return {
        usuario: {
          id: v.usuario_id,
          email: v.email,
          username: v.username,
          cuentaMercadopago: v.cuenta_mercadopago,
        },
        cuentaEnCooldown: cooldown,
        cuentaHabilitadaDesde:
          cuentaHabilitadaDesde(
            v.cuenta_mercadopago_actualizada_en,
          )?.toISOString() ?? null,
        cantidad: Number(v.cantidad),
        totalCentavos: toCentavos(v.total),
        pagableCentavos: pagables.reduce((s, m) => s + m.montoCentavos, 0),
        movimientosPagables: pagables.map((m) => m.id),
        movimientosNoPagables: propios
          .filter((m) => !m.pagable)
          .map((m) => ({
            id: m.id,
            montoCentavos: m.montoCentavos,
            motivos: m.motivos,
          })),
        movimientos: propios,
      };
    });

    return {
      data,
      meta: { page, limit, total, totalPages: Math.ceil(total / limit) },
    };
  },

  // Una transferencia que cubre varios payouts del MISMO vendedor. Todo o nada: si un solo
  // movimiento no es pagable se revierte la transacción. Idempotente por referencia: misma
  // referencia + mismo conjunto exacto ya pagado en ese lote devuelve el lote existente.
  // Locks: solo movimientos, en orden de id (último nivel de compra -> orden -> pago -> movimientos).
  async marcarLotePagado(
    movimientoIds: string[],
    referencia: string,
    adminId: string,
  ): Promise<PayoutLoteResultado> {
    const ids = [...new Set(movimientoIds.map((id) => id.toLowerCase()))];
    return withTransaction(async (client) => {
      const movs = await movimientoRepository.lockVariosPorId(client, ids);
      assertTodosEncontrados(ids, movs);

      const resultadoIdempotente = await resolverReferenciaExistente(
        client,
        referencia,
        ids,
      );
      if (resultadoIdempotente) return resultadoIdempotente;

      assertMovimientosPagables(movs);

      const usuarioId = movs[0].usuario_id as string;
      const destino = await obtenerCuentaPagable(client, usuarioId);

      const montoTotal = movs.reduce(
        (s, m) => s + toCentavos(m.monto_centavos),
        0,
      );
      const loteId = await insertarLote(client, {
        usuarioId,
        referencia,
        destino,
        montoTotalCentavos: montoTotal,
        cantidad: movs.length,
        adminId,
      });

      const pagados = await movimientoRepository.marcarPagadosLote(
        client,
        ids,
        referencia,
        { destino, adminId, loteId },
      );
      if (pagados.length !== ids.length) {
        throw new ConflictError(
          "Algún movimiento del lote dejó de ser pagable",
          "NO_PENDIENTE",
        );
      }

      const lote = await payoutLoteRepository.getById(loteId, client);
      if (!lote) throw new NotFoundError("Lote no encontrado");
      return {
        lote: mapLote(
          lote,
          [...pagados].sort((a, b) => a.id.localeCompare(b.id)),
        ),
        idempotente: false,
      };
    });
  },

  async historialPayouts(
    pagination: PaginationParams,
    filtros: FiltrosHistorialPayouts,
  ): Promise<PaginatedResponse<PayoutHistorialItem>> {
    const { page, limit } = pagination;
    const { rows, total } = await movimientoRepository.listarHistorialPayouts(
      filtros,
      limit,
      (page - 1) * limit,
    );
    return {
      data: rows.map((r) => ({
        id: r.id,
        tipo: r.tipo,
        montoCentavos: toCentavos(r.monto_centavos),
        compraId: r.compra_id,
        ordenId: r.orden_id,
        pagadoEn: r.pagado_en,
        referencia: r.payout_referencia,
        destino: r.payout_destino,
        loteId: r.payout_lote_id,
        vendedor: {
          id: r.usuario_id,
          email: r.usuario_email,
          username: r.usuario_username,
        },
        admin:
          r.payout_admin_id && r.payout_admin_email
            ? { id: r.payout_admin_id, email: r.payout_admin_email }
            : null,
      })),
      meta: { page, limit, total, totalPages: Math.ceil(total / limit) },
    };
  },
};

function mapLote(row: PayoutLoteRow, movs: MovimientoRow[]): PayoutLote {
  return {
    id: row.id,
    referencia: row.referencia,
    destino: row.destino,
    montoTotalCentavos: toCentavos(row.monto_total_centavos),
    cantidad: row.cantidad,
    creadoEn: row.creado_en,
    usuario: {
      id: row.usuario_id,
      email: row.usuario_email,
      username: row.usuario_username,
    },
    admin: { id: row.admin_id, email: row.admin_email },
    movimientos: movs.map((m) => ({
      id: m.id,
      tipo: m.tipo,
      estado: m.estado,
      montoCentavos: toCentavos(m.monto_centavos),
      compraId: m.compra_id,
      ordenId: m.orden_id,
      pagadoEn: m.pagado_en,
    })),
  };
}
